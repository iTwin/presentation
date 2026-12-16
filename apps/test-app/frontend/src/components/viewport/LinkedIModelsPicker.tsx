/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { IModelStatus } from "@itwin/core-bentley";
import { Range3d, Transform } from "@itwin/core-geometry";
import { createECSchemaProvider, createECSqlQueryExecutor, createIModelKey } from "@itwin/presentation-core-interop";
import { enableUnifiedSelectionSyncWithIModel } from "@itwin/unified-selection";
import { MyAppFrontend } from "../../frontendApi/MyAppFrontend";

import type { Id64String } from "@itwin/core-bentley";
import type {
  IModelConnection,
  ScreenViewport,
  SpatialIModelDisplayReference,
  SpatialIModelDisplayReferences,
} from "@itwin/core-frontend";

interface LinkedIModel {
  path: string;
  imodel: IModelConnection;
  viewedModels: Id64String[];
  viewedCategories: Id64String[];
  /** Range of `viewedModels` in the linked iModel's coordinates. */
  range: Range3d;
}

export interface LinkedIModelsPickerProps {
  primaryIModelPath?: string;
  viewport?: ScreenViewport;
}

/** Opens additional iModels and links them to the viewport's spatial view. */
export function LinkedIModelsPicker({ primaryIModelPath, viewport }: LinkedIModelsPickerProps) {
  const [availablePaths, setAvailablePaths] = useState<string[]>([]);
  const [linked, setLinked] = useState<LinkedIModel[]>([]);
  const [isOpening, setIsOpening] = useState(false);
  const [primaryRange, setPrimaryRange] = useState<Range3d | undefined>();

  useEffect(() => {
    if (!viewport) {
      return;
    }
    let disposed = false;
    void queryIds(viewport.iModel, SPATIAL_MODELS_QUERY)
      .then(async (modelIds) => queryModelsRange(viewport.iModel, modelIds))
      .then((range) => !disposed && setPrimaryRange(range));
    return () => {
      disposed = true;
    };
  }, [viewport]);

  useEffect(() => {
    void MyAppFrontend.getSampleImodels().then(setAvailablePaths);
  }, []);

  // close linked iModels when the component unmounts (e.g. primary iModel changes)
  const linkedRef = useRef(linked);
  useEffect(() => {
    linkedRef.current = linked;
  }, [linked]);
  useEffect(
    () => () => {
      linkedRef.current.forEach(({ imodel }) => void imodel.close());
    },
    [],
  );

  // sync linked iModels' selection sets with unified selection storage, like it's done for the primary iModel
  useEffect(() => {
    const disposers = linked.map(({ imodel }) =>
      enableUnifiedSelectionSyncWithIModel({
        imodelAccess: {
          ...createECSqlQueryExecutor(imodel),
          ...createECSchemaProvider(imodel),
          key: createIModelKey(imodel),
          hiliteSet: imodel.hilited,
          selectionSet: imodel.selectionSet,
        },
        selectionStorage: MyAppFrontend.selectionStorage,
        activeScopeProvider: () => "element",
      }),
    );
    return () => disposers.forEach((dispose) => dispose());
  }, [linked]);

  useEffect(() => {
    if (!viewport) {
      return;
    }
    let links: Array<{ refs: SpatialIModelDisplayReferences; ref: SpatialIModelDisplayReference }> = [];
    const unlinkAll = () => {
      links.forEach(({ refs, ref }) => refs.unlink(ref));
      links = [];
    };
    const linkAll = () => {
      unlinkAll();
      const refs = viewport.view.iModelRefs;
      if (!refs.isSpatial) {
        return;
      }
      // place linked iModels side by side to the right of the primary iModel, aligned at its min Y and Z
      let right = primaryRange?.high.x ?? 0;
      links = linked.map(({ imodel, viewedModels, viewedCategories, range }) => {
        const ref = refs.link({ iModel: imodel, viewedModels, viewedCategories });
        if (primaryRange && !primaryRange.isNull && !range.isNull) {
          const placed = ref.linearTransformToParent.multiplyRange(range);
          const gap = 0.1 * Math.max(primaryRange.xLength(), placed.xLength());
          const transform = Transform.createTranslationXYZ(
            right + gap - placed.low.x,
            primaryRange.low.y - placed.low.y,
            primaryRange.low.z - placed.low.z,
          );
          right += gap + placed.xLength();
          // `premultiply` applies the translation in the primary iModel's coordinates, after the linked iModel's placement
          ref.modelDisplayTransformProvider = { getModelDisplayTransform: () => ({ transform, premultiply: true }) };
        }
        return { refs, ref };
      });
    };
    linkAll();
    const removeListener = viewport.onChangeView.addListener(linkAll);
    return () => {
      removeListener();
      unlinkAll();
    };
  }, [viewport, linked, primaryRange]);

  const onLink = async (path: string) => {
    if (!path) {
      return;
    }
    setIsOpening(true);
    try {
      const imodel = await MyAppFrontend.openIModel(path);
      if (!imodel) {
        return;
      }
      const [viewedModels, viewedCategories] = await Promise.all([
        queryIds(imodel, SPATIAL_MODELS_QUERY),
        queryIds(imodel, "SELECT ECInstanceId FROM bis.SpatialCategory"),
      ]);
      const range = await queryModelsRange(imodel, viewedModels);
      setLinked((prev) => [...prev, { path, imodel, viewedModels, viewedCategories, range }]);
    } finally {
      setIsOpening(false);
    }
  };

  const onUnlink = (entry: LinkedIModel) => {
    setLinked((prev) => prev.filter((x) => x !== entry));
    void entry.imodel.close();
  };

  const subscribeToViewChange = useCallback(
    (cb: () => void) => (viewport ? viewport.onChangeView.addListener(cb) : () => {}),
    [viewport],
  );
  const isSpatialView = useSyncExternalStore(subscribeToViewChange, () => !!viewport?.view.iModelRefs.isSpatial);
  const linkablePaths = availablePaths.filter(
    (path) => path !== primaryIModelPath && !linked.some((x) => x.path === path),
  );

  return (
    <div className="LinkedIModelsPicker">
      <select value="" disabled={!isSpatialView || isOpening} onChange={(e) => void onLink(e.target.value)}>
        <option value="">
          {isOpening ? "Opening..." : isSpatialView ? "Link iModel..." : "Linking requires a spatial view"}
        </option>
        {linkablePaths.map((path) => (
          <option key={path} value={path}>
            {getFileName(path)}
          </option>
        ))}
      </select>
      {linked.map((entry) => (
        <div key={entry.path} className="LinkedIModel">
          <span>{getFileName(entry.path)}</span>
          <button title="Unlink" onClick={() => onUnlink(entry)}>
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

const SPATIAL_MODELS_QUERY = "SELECT ECInstanceId FROM bis.GeometricModel3d WHERE NOT IsPrivate";

async function queryModelsRange(imodel: IModelConnection, modelIds: Id64String[]): Promise<Range3d> {
  const range = Range3d.createNull();
  if (modelIds.length === 0) {
    return range;
  }
  for (const { status, extents } of await imodel.models.queryExtents(modelIds)) {
    if (status === IModelStatus.Success) {
      range.extendRange(Range3d.fromJSON(extents));
    }
  }
  return range;
}

function getFileName(path: string) {
  return path.split(/[\\/]/).pop() ?? path;
}

async function queryIds(imodel: IModelConnection, ecsql: string): Promise<Id64String[]> {
  const ids: Id64String[] = [];
  for await (const row of imodel.createQueryReader(ecsql)) {
    ids.push(row[0]);
  }
  return ids;
}
