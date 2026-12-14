/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

// Core data model
export type { ContentTarget, ContentSource, NonEmptyRelationshipPath } from "./content/ContentTarget.js";
export type { ContentDescriptor, ReadonlyContentDescriptor } from "./content/model/ContentDescriptor.js";
export type {
  Field,
  CalculatedField,
  ExternalField,
  ReadonlyField,
  ReadonlyPropertyField,
  ReadonlyCalculatedField,
  ReadonlyExternalField,
} from "./content/model/Field.js";
export { CategoryDefinition } from "./content/model/Category.js";
export type { ContentItem } from "./content/model/ContentItem.js";
export { PropertyField } from "./content/model/Field.js";

// Extension points
export { DEFAULT_FIELDS_PROVIDER_PRIORITY } from "./content/extensions/BaseFieldsProvider.js";
export { defineIModelFieldsProvider } from "./content/extensions/IModelFieldsProvider.js";
export { defineExternalFieldsProvider } from "./content/extensions/ExternalFieldsProvider.js";
export {
  defineDescriptorTransformer,
  DEFAULT_DESCRIPTOR_TRANSFORMER_PRIORITY,
} from "./content/extensions/DescriptorTransformer.js";
export { createHiddenSchemaMembersDescriptorTransformer } from "./content/extensions/HiddenSchemaMembersTransformer.js";

// Pipeline
export type { ContentConfiguration, RelatedInstanceItem } from "./content/Content.js";
export { resolveContentSources, createContentProvider } from "./content/Content.js";
export { getDistinctFieldValues } from "./content/DistinctValues.js";

// Default iModel configuration
export { createIModelContentConfiguration } from "./content/extensions/IModelContentConfiguration.js";
export type { BisCoreLocalizedStrings } from "./content/extensions/biscore/BisCoreLocalizedStrings.js";
export {
  getNavigationRoleLabels,
  loadBisCoreRelatedElements,
} from "./content/extensions/biscore/BisCoreRelatedElements.js";
export type {
  DirectNavigationLink,
  RelatedElementGroup,
  RelatedElementItem,
  RelatedElementsData,
  RelatedElementSearchHit,
  RelatedElementsSearchResult,
  RelatedLinkItem,
  RelatedLinksCollection,
  RelatedLinksPage,
} from "./content/extensions/biscore/BisCoreRelatedElements.js";

// Consumer utilities
export { mapItems, reduceItems } from "./content/Utilities.js";

// Content transformation
export type { PropertyGridEntry } from "./content/transform/PropertyGrid.js";
export { transformContent } from "./content/transform/TransformContent.js";
