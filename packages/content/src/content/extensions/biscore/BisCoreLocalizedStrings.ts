/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

/**
 * Localizable labels for the fields and categories contributed by the BisCore content
 * configuration (`createBisCoreContentConfiguration` / `createIModelContentConfiguration`).
 *
 * @public
 */
export interface BisCoreLocalizedStrings {
  /** Label of the array field containing the groups an element belongs to. */
  groups: string;
  /** Label of the array field containing the members of a group element. */
  groupMembers: string;
  /** Label of the array field containing the element's links. */
  links: string;
  /** Label of the array field referencing the element's links that have no URL. */
  otherLinks: string;
  /** Label of the array field referencing the elements a graphical element represents. */
  representedElements: string;
  /** Label of the category nesting BisCore's element source-related fields. */
  sourceInformation: string;
  /** Label of the category nesting the element's model-source repository link's fields. */
  modelSource: string;
  /** Label of the category nesting a source group's member sources' document-link fields. */
  secondarySources: string;
  /** Label of the category nesting an external source's own document-link fields. */
  documentLink: string;
}

/**
 * Default English strings used by the BisCore content configuration when no `localizedStrings`
 * overrides are provided.
 */
export const DEFAULT_BIS_CORE_LOCALIZED_STRINGS: BisCoreLocalizedStrings = {
  groups: "Groups",
  groupMembers: "Group Members",
  links: "Links",
  otherLinks: "Other Links",
  representedElements: "Represented Elements",
  sourceInformation: "Source Information",
  modelSource: "Model Source",
  secondarySources: "Secondary Sources",
  documentLink: "Document Link",
};
