/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { createContext, useContext, useEffect, useState } from "react";
import { IModelApp } from "@itwin/core-frontend";
import { getClass, normalizeFullClassName } from "@itwin/presentation-shared";
import { Tooltip, Typography } from "@mui/material";
import { svg2D, svg2DLarge } from "@stratakit/icons/2d";
import { svg3DObject, svg3DObjectLarge } from "@stratakit/icons/3d-object";
import { svgAnnotation, svgAnnotationLarge } from "@stratakit/icons/annotation";
import { svgBISCategory3D, svgBISCategory3DLarge } from "@stratakit/icons/bis-category-3d";
import { svgBISCategorySubcategory, svgBISCategorySubcategoryLarge } from "@stratakit/icons/bis-category-subcategory";
import {
  svgBISDefinitionsContainer,
  svgBISDefinitionsContainerLarge,
} from "@stratakit/icons/bis-definitions-container";
import { svgBISElement, svgBISElementLarge } from "@stratakit/icons/bis-element";
import { svgBISItemGeneric, svgBISItemGenericLarge } from "@stratakit/icons/bis-item-generic";
import { svgBISSubject, svgBISSubjectLarge } from "@stratakit/icons/bis-subject";
import { svgCategory, svgCategoryLarge } from "@stratakit/icons/category";
import { svgDocument, svgDocumentLarge } from "@stratakit/icons/document";
import { svgFolder, svgFolderLarge } from "@stratakit/icons/folder";
import { svgGroup, svgGroupLarge } from "@stratakit/icons/group";
import { svgIModel, svgIModelLarge } from "@stratakit/icons/imodel";
import { svgLink, svgLinkLarge } from "@stratakit/icons/link";
import { svgModel, svgModelLarge } from "@stratakit/icons/model";
import { svgModelCube, svgModelCubeLarge } from "@stratakit/icons/model-cube";
import { svgProductionDrawing, svgProductionDrawingLarge } from "@stratakit/icons/production-drawing";
import { svgProductionSheet, svgProductionSheetLarge } from "@stratakit/icons/production-sheet";
import { svgProperties, svgPropertiesLarge } from "@stratakit/icons/properties";
import { svgSavedViews, svgSavedViewsLarge } from "@stratakit/icons/saved-views";
import { Icon } from "@stratakit/mui";

import type { ReactElement, ReactNode } from "react";
import type { EC, ECSchemaProvider, InstanceKey } from "@itwin/presentation-shared";

const ROOT_SUBJECT_ID = "0x1";

export interface BisCoreIcon {
  regular: string;
  large: string;
}

const imodelIcon: BisCoreIcon = { regular: svgIModel, large: svgIModelLarge };
const subjectIcon: BisCoreIcon = { regular: svgBISSubject, large: svgBISSubjectLarge };
const spatialCategoryIcon: BisCoreIcon = { regular: svgBISCategory3D, large: svgBISCategory3DLarge };
const drawingCategoryIcon: BisCoreIcon = { regular: svgCategory, large: svgCategoryLarge };
const subCategoryIcon: BisCoreIcon = { regular: svgBISCategorySubcategory, large: svgBISCategorySubcategoryLarge };
const viewDefinitionIcon: BisCoreIcon = { regular: svgSavedViews, large: svgSavedViewsLarge };
const definitionIcon: BisCoreIcon = { regular: svgBISDefinitionsContainer, large: svgBISDefinitionsContainerLarge };
const sheetIcon: BisCoreIcon = { regular: svgProductionSheet, large: svgProductionSheetLarge };
const drawingIcon: BisCoreIcon = { regular: svgProductionDrawing, large: svgProductionDrawingLarge };
const documentIcon: BisCoreIcon = { regular: svgDocument, large: svgDocumentLarge };
const linkIcon: BisCoreIcon = { regular: svgLink, large: svgLinkLarge };
const groupIcon: BisCoreIcon = { regular: svgGroup, large: svgGroupLarge };
const partitionIcon: BisCoreIcon = { regular: svgFolder, large: svgFolderLarge };
const annotationIcon: BisCoreIcon = { regular: svgAnnotation, large: svgAnnotationLarge };
const geometricElement3dIcon: BisCoreIcon = { regular: svg3DObject, large: svg3DObjectLarge };
const geometricElement2dIcon: BisCoreIcon = { regular: svg2D, large: svg2DLarge };
const geometricModel3dIcon: BisCoreIcon = { regular: svgModelCube, large: svgModelCubeLarge };
const geometricModel2dIcon: BisCoreIcon = { regular: svgModel, large: svgModelLarge };
const aspectIcon: BisCoreIcon = { regular: svgProperties, large: svgPropertiesLarge };
const elementIcon: BisCoreIcon = { regular: svgBISElement, large: svgBISElementLarge };
const genericIcon: BisCoreIcon = { regular: svgBISItemGeneric, large: svgBISItemGenericLarge };

/** Ordered most-specific-first so subclasses and mixins match before their base classes. */
const BIS_CORE_ICON_RULES: ReadonlyArray<readonly [EC.FullClassNameDotNotation, BisCoreIcon]> = [
  ["BisCore.Subject", subjectIcon],
  ["BisCore.SpatialCategory", spatialCategoryIcon],
  ["BisCore.DrawingCategory", drawingCategoryIcon],
  ["BisCore.Category", spatialCategoryIcon],
  ["BisCore.SubCategory", subCategoryIcon],
  ["BisCore.ViewDefinition", viewDefinitionIcon],
  ["BisCore.DefinitionElement", definitionIcon],
  ["BisCore.Sheet", sheetIcon],
  ["BisCore.Drawing", drawingIcon],
  ["BisCore.Document", documentIcon],
  ["BisCore.LinkElement", linkIcon],
  ["BisCore.GroupInformationElement", groupIcon],
  ["BisCore.InformationPartitionElement", partitionIcon],
  ["BisCore.ITextAnnotation", annotationIcon],
  ["BisCore.GeometricElement3d", geometricElement3dIcon],
  ["BisCore.GeometricElement2d", geometricElement2dIcon],
  ["BisCore.GeometricModel3d", geometricModel3dIcon],
  ["BisCore.GeometricModel2d", geometricModel2dIcon],
  ["BisCore.Model", geometricModel3dIcon],
  ["BisCore.ElementAspect", aspectIcon],
  ["BisCore.Element", elementIcon],
];

type HierarchyProvider = Pick<ECSchemaProvider, "classDerivesFrom">;
type SchemaLookupProvider = Pick<ECSchemaProvider, "getSchema">;
type InstanceMetadataProvider = HierarchyProvider & SchemaLookupProvider;

const cacheByProvider = new WeakMap<HierarchyProvider, Map<EC.FullClassNameDotNotation, BisCoreIcon>>();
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

function getCachedBisCoreInstanceIcon(schemaProvider: HierarchyProvider, key: InstanceKey): BisCoreIcon | undefined {
  const fullClassName = normalizeFullClassName(key.className);
  if (fullClassName === "BisCore.Subject" && key.id === ROOT_SUBJECT_ID) {
    return imodelIcon;
  }
  return cacheByProvider.get(schemaProvider)?.get(fullClassName);
}

/** Resolves StrataKit icon symbols (regular 16px and large 24px) for any iModel instance based on its `BisCore` base class. */
export async function getBisCoreInstanceIcon(
  schemaProvider: HierarchyProvider,
  key: InstanceKey,
): Promise<BisCoreIcon> {
  const fullClassName = normalizeFullClassName(key.className);
  if (fullClassName === "BisCore.Subject" && key.id === ROOT_SUBJECT_ID) {
    return imodelIcon;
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

  for (const [baseClassName, icon] of BIS_CORE_ICON_RULES) {
    if (await schemaProvider.classDerivesFrom(fullClassName, baseClassName)) {
      cache.set(fullClassName, icon);
      return icon;
    }
  }

  cache.set(fullClassName, genericIcon);
  return genericIcon;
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
  const [resolved, setResolved] = useState<{ cacheKey: string; icon: BisCoreIcon }>();
  const cacheKey = `${className}:${id}`;

  useEffect(() => {
    if (!schemaProvider || cached) {
      return;
    }
    let cancelled = false;
    void getBisCoreInstanceIcon(schemaProvider, { className, id } as InstanceKey).then((resolvedIcon) => {
      if (!cancelled) {
        setResolved({ cacheKey, icon: resolvedIcon });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [schemaProvider, cached, cacheKey, className, id]);

  const icon = cached ?? (resolved?.cacheKey === cacheKey ? resolved.icon : genericIcon);
  return <Icon key={icon.regular} className="ContentPropertiesWidget-navigation-icon" href={icon.regular} />;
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
    <span className="ContentPropertiesWidget-navigation-value">
      <BisCoreInstanceIcon instanceKey={props.instanceKey} />
      <span className="ContentPropertiesWidget-navigation-value-text">
        <Tooltip
          describeChild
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
          {props.link}
        </Tooltip>
        <Typography
          variant="caption-md"
          color="textSecondary"
          noWrap
          className="ContentPropertiesWidget-navigation-class"
          render={<span />}
        >
          {classLabel ?? "\u00a0"}
        </Typography>
      </span>
    </span>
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
        <Typography variant="caption-md" color="textSecondary" render={<div />}>
          {props.relationship}
        </Typography>
      ) : null}
      <div className="ContentPropertiesWidget-navigation-tooltip-header">
        {props.icon}
        <div className="ContentPropertiesWidget-navigation-tooltip-text">
          <Typography variant="caption-lg" render={<div />}>
            {props.label}
          </Typography>
          {props.classLabel ? (
            <Typography variant="caption-md" color="textSecondary" render={<div />}>
              {props.classLabel}
            </Typography>
          ) : null}
        </div>
      </div>
      <Typography
        variant="caption-md"
        color="textSecondary"
        className="ContentPropertiesWidget-navigation-tooltip-hint"
        render={<div />}
      >
        {props.hint}
      </Typography>
    </div>
  );
}
