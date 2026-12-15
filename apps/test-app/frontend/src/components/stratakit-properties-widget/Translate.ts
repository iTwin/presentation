/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { IModelApp } from "@itwin/core-frontend";

/**
 * Translates a string of the StrataKit property grid, stored under `Sample:stratakit-property-grid`. Arguments aren't
 * HTML-escaped, because React escapes rendered text (otherwise e.g. "18/12/2025" would show as "18&#x2F;12&#x2F;2025").
 */
export function translate(key: string, args?: Record<string, string>): string {
  return IModelApp.localization.getLocalizedString(
    `Sample:stratakit-property-grid.${key}`,
    args ? { ...args, interpolation: { escapeValue: false } } : undefined,
  );
}
