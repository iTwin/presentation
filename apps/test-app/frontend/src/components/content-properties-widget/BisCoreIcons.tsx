/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { createContext, useContext, useEffect, useState } from "react";
import { IModelApp } from "@itwin/core-frontend";
import { getClass, normalizeFullClassName } from "@itwin/presentation-shared";
import { Tooltip } from "@mui/material";
import { Icon } from "@stratakit/mui";

import type { ReactElement, ReactNode } from "react";
import type { EC, ECSchemaProvider, InstanceKey } from "@itwin/presentation-shared";

const ROOT_SUBJECT_ID = "0x1";

const imodelSvg = new URL("@stratakit/icons/imodel.svg", import.meta.url).href;
const subjectSvg = new URL("@stratakit/icons/bis-subject.svg", import.meta.url).href;
const spatialCategorySvg = new URL("@stratakit/icons/bis-category-3d.svg", import.meta.url).href;
const drawingCategorySvg = new URL("@stratakit/icons/category.svg", import.meta.url).href;
const subCategorySvg = new URL("@stratakit/icons/bis-category-subcategory.svg", import.meta.url).href;
const viewDefinitionSvg = new URL("@stratakit/icons/saved-views.svg", import.meta.url).href;
const definitionSvg = new URL("@stratakit/icons/bis-definitions-container.svg", import.meta.url).href;
const sheetSvg = new URL("@stratakit/icons/production-sheet.svg", import.meta.url).href;
const drawingSvg = new URL("@stratakit/icons/production-drawing.svg", import.meta.url).href;
const documentSvg = new URL("@stratakit/icons/document.svg", import.meta.url).href;
const linkSvg = new URL("@stratakit/icons/link.svg", import.meta.url).href;
const groupSvg = new URL("@stratakit/icons/group.svg", import.meta.url).href;
const partitionSvg = new URL("@stratakit/icons/folder.svg", import.meta.url).href;
const annotationSvg = new URL("@stratakit/icons/annotation.svg", import.meta.url).href;
const geometricElement3dSvg = new URL("@stratakit/icons/3d-object.svg", import.meta.url).href;
const geometricElement2dSvg = new URL("@stratakit/icons/2d.svg", import.meta.url).href;
const geometricModel3dSvg = new URL("@stratakit/icons/model-cube.svg", import.meta.url).href;
const geometricModel2dSvg = new URL("@stratakit/icons/model.svg", import.meta.url).href;
const aspectSvg = new URL("@stratakit/icons/properties.svg", import.meta.url).href;
const elementSvg = new URL("@stratakit/icons/bis-element.svg", import.meta.url).href;
const genericSvg = new URL("@stratakit/icons/bis-item-generic.svg", import.meta.url).href;

/** Ordered most-specific-first so subclasses and mixins match before their base classes. */
const BIS_CORE_ICON_RULES: ReadonlyArray<readonly [EC.FullClassNameDotNotation, string]> = [
  ["BisCore.Subject", subjectSvg],
  ["BisCore.SpatialCategory", spatialCategorySvg],
  ["BisCore.DrawingCategory", drawingCategorySvg],
  ["BisCore.Category", spatialCategorySvg],
  ["BisCore.SubCategory", subCategorySvg],
  ["BisCore.ViewDefinition", viewDefinitionSvg],
  ["BisCore.DefinitionElement", definitionSvg],
  ["BisCore.Sheet", sheetSvg],
  ["BisCore.Drawing", drawingSvg],
  ["BisCore.Document", documentSvg],
  ["BisCore.LinkElement", linkSvg],
  ["BisCore.GroupInformationElement", groupSvg],
  ["BisCore.InformationPartitionElement", partitionSvg],
  ["BisCore.ITextAnnotation", annotationSvg],
  ["BisCore.GeometricElement3d", geometricElement3dSvg],
  ["BisCore.GeometricElement2d", geometricElement2dSvg],
  ["BisCore.GeometricModel3d", geometricModel3dSvg],
  ["BisCore.GeometricModel2d", geometricModel2dSvg],
  ["BisCore.Model", geometricModel3dSvg],
  ["BisCore.ElementAspect", aspectSvg],
  ["BisCore.Element", elementSvg],
];

type HierarchyProvider = Pick<ECSchemaProvider, "classDerivesFrom">;
type SchemaLookupProvider = Pick<ECSchemaProvider, "getSchema">;
type InstanceMetadataProvider = HierarchyProvider & SchemaLookupProvider;

const cacheByProvider = new WeakMap<HierarchyProvider, Map<EC.FullClassNameDotNotation, string>>();
const classLabelCacheByProvider = new WeakMap<SchemaLookupProvider, Map<EC.FullClassNameDotNotation, string>>();

function getCachedInstanceClassLabel(schemaProvider: SchemaLookupProvider, className: string): string | undefined {
  return classLabelCacheByProvider.get(schemaProvider)?.get(normalizeFullClassName(className));
}

/** Resolves and caches the display label of an ECClass. */
export async function getInstanceClassLabel(schemaProvider: SchemaLookupProvider, className: string): Promise<string> {
  const fullClassName = normalizeFullClassName(className);
  let cache = classLabelCacheByProvider.get(schemaProvider);
  if (!cache) {
    cache = new Map();
    classLabelCacheByProvider.set(schemaProvider, cache);
  }
  const cached = cache.get(fullClassName);
  if (cached) {
    return cached;
  }
  const ecClass = await getClass(schemaProvider, fullClassName);
  const label = ecClass.label ?? ecClass.name;
  cache.set(fullClassName, label);
  return label;
}

function getCachedBisCoreInstanceIcon(schemaProvider: HierarchyProvider, key: InstanceKey): string | undefined {
  const fullClassName = normalizeFullClassName(key.className);
  if (fullClassName === "BisCore.Subject" && key.id === ROOT_SUBJECT_ID) {
    return imodelSvg;
  }
  return cacheByProvider.get(schemaProvider)?.get(fullClassName);
}

/** Resolves a StrataKit icon URL for any iModel instance based on its `BisCore` base class. */
export async function getBisCoreInstanceIcon(schemaProvider: HierarchyProvider, key: InstanceKey): Promise<string> {
  const fullClassName = normalizeFullClassName(key.className);
  if (fullClassName === "BisCore.Subject" && key.id === ROOT_SUBJECT_ID) {
    return imodelSvg;
  }

  let cache = cacheByProvider.get(schemaProvider);
  if (!cache) {
    cache = new Map();
    cacheByProvider.set(schemaProvider, cache);
  }

  const cached = cache.get(fullClassName);
  if (cached) {
    return cached;
  }

  for (const [baseClassName, href] of BIS_CORE_ICON_RULES) {
    if (await schemaProvider.classDerivesFrom(fullClassName, baseClassName)) {
      cache.set(fullClassName, href);
      return href;
    }
  }

  cache.set(fullClassName, genericSvg);
  return genericSvg;
}

const InstanceMetadataContext = createContext<InstanceMetadataProvider | undefined>(undefined);

/** Supplies the schema provider used by navigation link renderers. */
export function BisCoreIconProvider(props: { schemaProvider: InstanceMetadataProvider; children: ReactNode }) {
  return (
    <InstanceMetadataContext.Provider value={props.schemaProvider}>{props.children}</InstanceMetadataContext.Provider>
  );
}

/** Renders the `BisCore` type icon for an instance key using the surrounding `BisCoreIconProvider`. */
export function BisCoreInstanceIcon(props: { instanceKey: { className: string; id: string } }) {
  const schemaProvider = useContext(InstanceMetadataContext);
  const { className, id } = props.instanceKey;
  const cached = schemaProvider
    ? getCachedBisCoreInstanceIcon(schemaProvider, { className, id } as InstanceKey)
    : undefined;
  const [resolved, setResolved] = useState<{ cacheKey: string; href: string }>();
  const cacheKey = `${className}:${id}`;

  useEffect(() => {
    if (!schemaProvider || cached) {
      return;
    }
    let cancelled = false;
    void getBisCoreInstanceIcon(schemaProvider, { className, id } as InstanceKey).then((iconHref) => {
      if (!cancelled) {
        setResolved({ cacheKey, href: iconHref });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [schemaProvider, cached, cacheKey, className, id]);

  const href = cached ?? (resolved?.cacheKey === cacheKey ? resolved.href : genericSvg);
  return <Icon key={href} className="ContentPropertiesWidget-navigation-icon" href={href} />;
}

function useInstanceClassLabel(className: string): string | undefined {
  const schemaProvider = useContext(InstanceMetadataContext);
  const cached = schemaProvider ? getCachedInstanceClassLabel(schemaProvider, className) : undefined;
  const [resolved, setResolved] = useState<{ className: string; label: string }>();

  useEffect(() => {
    if (!schemaProvider || cached) {
      return;
    }
    let cancelled = false;
    void getInstanceClassLabel(schemaProvider, className).then((label) => {
      if (!cancelled) {
        setResolved({ className, label });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [schemaProvider, cached, className]);

  return cached ?? (resolved?.className === className ? resolved.label : undefined);
}

/** Wraps a navigation link with its type icon, target class label below the link, and a structured tooltip. */
export function NavigationLinkValue(props: {
  link: ReactElement;
  label: string;
  instanceKey: { className: string; id: string };
}) {
  const classLabel = useInstanceClassLabel(props.instanceKey.className);
  return (
    <Tooltip
      title={
        <InstanceTooltipContent
          icon={<BisCoreInstanceIcon instanceKey={props.instanceKey} />}
          label={props.label}
          classLabel={classLabel}
          hint={IModelApp.localization.getLocalizedString("Sample:property-grid.click-to-view-properties", {
            defaultValue: "Click to view properties",
          })}
        />
      }
    >
      <span className="ContentPropertiesWidget-navigation-value">
        <BisCoreInstanceIcon instanceKey={props.instanceKey} />
        <span className="ContentPropertiesWidget-navigation-value-text">
          {props.link}
          <span className="ContentPropertiesWidget-navigation-class">{classLabel ?? "\u00a0"}</span>
        </span>
      </span>
    </Tooltip>
  );
}

/** Structured tooltip content showing an optional relationship, icon, instance label, class label, and action hint. */
export function InstanceTooltipContent(props: {
  relationship?: string;
  icon?: ReactNode;
  label: string;
  classLabel?: string;
  hint: string;
}) {
  return (
    <div className="ContentPropertiesWidget-navigation-tooltip">
      {props.relationship ? (
        <div className="ContentPropertiesWidget-navigation-tooltip-relationship">{props.relationship}</div>
      ) : null}
      <div className="ContentPropertiesWidget-navigation-tooltip-header">
        {props.icon}
        <div className="ContentPropertiesWidget-navigation-tooltip-text">
          <div className="ContentPropertiesWidget-navigation-tooltip-label">{props.label}</div>
          {props.classLabel ? (
            <div className="ContentPropertiesWidget-navigation-tooltip-class">{props.classLabel}</div>
          ) : null}
        </div>
      </div>
      <div className="ContentPropertiesWidget-navigation-tooltip-hint">{props.hint}</div>
    </div>
  );
}
