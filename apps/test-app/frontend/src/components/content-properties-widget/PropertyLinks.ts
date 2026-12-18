/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { matchLinks } from "@itwin/components-react";

export const ELEMENT_LINK_RENDERER = "element-link";
export const TEXT_LINKS_RENDERER = "content-properties-text-links";

export const linkProtocols = ["http:", "https:", "mailto:", "pw:"];

export function matchPropertyLinks(text: string) {
  return matchLinks(text).filter(({ schema }) => linkProtocols.includes(schema));
}
