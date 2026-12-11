/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { createBisCoreContentConfiguration } from "./biscore/BisCoreContentConfiguration.js";
import { createHiddenSchemaMembersDescriptorTransformer } from "./HiddenSchemaMembersTransformer.js";
import { createEmbeddedPresentationRulesConfiguration } from "./presentation-rules/EmbeddedRulesets.js";

import type { ECSchemaProvider, ECSqlQueryExecutor } from "@itwin/presentation-shared";
import type { ContentConfiguration } from "../Content.js";
import type { BisCoreLocalizedStrings } from "./biscore/BisCoreLocalizedStrings.js";

/**
 * Props for `createIModelContentConfiguration`.
 *
 * @public
 */
export interface CreateIModelContentConfigurationProps {
  /** Access to the iModel for reading its embedded content configuration and inspecting its schemas. */
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;

  /**
   * Overrides for the default English labels of fields and categories contributed by BisCore.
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
 * Builds the default `ContentConfiguration` for producing content from an iModel: BisCore-specific
 * content enhancements plus any configuration embedded in the iModel itself — e.g. related and
 * calculated properties, and adjustments to field labels, categories, and visibility.
 *
 * When `compactRelatedElements` is `true`, the BisCore configuration exposes direct URL links as a
 * `biscore-links_v1:links` array of `{ label, url }` entries, other direct links as
 * `biscore-links_v1:otherLinks`, and `BisCore.ElementRefersToElements` relationships as
 * `biscore-element-references_v1:references`, while showing 2d/3d type definitions as navigation
 * properties instead of expanding related elements into nested fields.
 *
 * The returned configuration can be passed to `resolveContentSources` and `createContentProvider`,
 * and can be further combined with other configurations (e.g. by concatenating
 * provider and transformer arrays).
 *
 * @public
 */
export async function createIModelContentConfiguration(
  props: CreateIModelContentConfigurationProps,
): Promise<ContentConfiguration> {
  const { imodelAccess, localizedStrings, compactRelatedElements } = props;
  const bisCore = await createBisCoreContentConfiguration({ imodelAccess, localizedStrings, compactRelatedElements });
  const embedded = await createEmbeddedPresentationRulesConfiguration({ imodelAccess });
  const hiddenSchemaTransformer = createHiddenSchemaMembersDescriptorTransformer();
  return {
    imodelFieldsProviders: [...bisCore.imodelFieldsProviders, ...embedded.imodelFieldsProviders],
    ...(bisCore.externalFieldsProviders.length > 0
      ? { externalFieldsProviders: bisCore.externalFieldsProviders }
      : undefined),
    descriptorTransformers: [
      ...bisCore.descriptorTransformers,
      ...embedded.descriptorTransformers,
      hiddenSchemaTransformer,
    ],
  };
}
