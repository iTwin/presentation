/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import {
  hideTypeDefinitionElementInternalPropertiesTransformer,
  renamePhysicalTypePhysicalMaterialTransformer,
  showElementParentNavigationPropertyTransformer,
  showExternalSourceAspectPropsTransformer,
  showTypeDefinitionNavigationPropertiesTransformer,
} from "./BisCoreDescriptorTransformers.js";
import { createBisCoreElementReferencesFieldsProvider } from "./BisCoreElementReferencesFieldsProvider.js";
import { createBisCoreAspectsFieldsProvider, createBisCoreFieldsProvider } from "./BisCoreFieldsProviders.js";
import { createBisCoreLinksFieldsProvider } from "./BisCoreLinksFieldsProvider.js";
import { type BisCoreLocalizedStrings, DEFAULT_BIS_CORE_LOCALIZED_STRINGS } from "./BisCoreLocalizedStrings.js";

import type { ECSchemaProvider, ECSqlQueryExecutor } from "@itwin/presentation-shared";
import type { ContentConfiguration } from "../../Content.js";

/**
 * Props for `createBisCoreContentConfiguration`.
 */
export interface CreateBisCoreContentConfigurationProps {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;

  /**
   * Overrides for the default English strings used by the labels and categories BisCore's fields
   * providers and descriptor transformers contribute. Defaults to English when omitted.
   */
  localizedStrings?: Partial<BisCoreLocalizedStrings>;

  /**
   * When `true`, related elements (direct links, groups, 2d/3d type definitions, and represented elements)
   * are not expanded into nested fields. Instead, direct URL links are exposed as a label/URL array, other
   * links and `BisCore.ElementRefersToElements` relationships are exposed as arrays of labeled instance
   * references, and 2d/3d type definitions are shown as navigation properties.
   *
   * Defaults to `false`.
   */
  compactRelatedElements?: boolean;
}

/**
 * Creates a `ContentConfiguration` with BisCore-specific content enhancements for `BisCore.Element`
 * targets: owned aspect fields, element/group/model-source links, external-source information
 * (source identifier, document links, secondary sources), 2d/3d type definitions, represented
 * drawing and graphical elements, and BisCore-specific field metadata adjustments (hidden internal
 * type-definition properties, the renamed `PhysicalMaterial` property).
 *
 * When `compactRelatedElements` is `true`, related elements aren't expanded into nested fields.
 * Instead, direct URL links are a label/URL array, other links and forward/reverse element references
 * are arrays of labeled instance references, and 2d/3d type definitions are shown as navigation
 * properties.
 *
 * Owned aspect fields are also contributed on nested content: related elements whose full property
 * set is surfaced in content — e.g. an element's links, its type definition, the elements it
 * represents, or an external source's document link — get their own owned-aspect fields too.
 * Contributions that surface only a few named properties of a related element (the model-source
 * and secondary-source links) don't.
 *
 * The returned configuration can be combined with other configurations (e.g. by concatenating
 * provider and transformer arrays) before being passed to
 * `resolveContentSources` and `createContentProvider`.
 */
export async function createBisCoreContentConfiguration(
  props: CreateBisCoreContentConfigurationProps,
): Promise<
  Required<Pick<ContentConfiguration, "imodelFieldsProviders" | "externalFieldsProviders" | "descriptorTransformers">>
> {
  const { imodelAccess, compactRelatedElements = false } = props;
  const localizedStrings = { ...DEFAULT_BIS_CORE_LOCALIZED_STRINGS, ...props.localizedStrings };
  return {
    imodelFieldsProviders: [
      createBisCoreAspectsFieldsProvider(),
      createBisCoreFieldsProvider(localizedStrings, { compactRelatedElements }),
    ],
    externalFieldsProviders:
      compactRelatedElements && (await imodelAccess.getSchema("BisCore"))
        ? [
            createBisCoreLinksFieldsProvider(imodelAccess, localizedStrings),
            createBisCoreElementReferencesFieldsProvider(imodelAccess),
          ]
        : [],
    descriptorTransformers: [
      hideTypeDefinitionElementInternalPropertiesTransformer,
      renamePhysicalTypePhysicalMaterialTransformer,
      showExternalSourceAspectPropsTransformer,
      ...(compactRelatedElements
        ? [showTypeDefinitionNavigationPropertiesTransformer, showElementParentNavigationPropertyTransformer]
        : []),
    ],
  };
}
