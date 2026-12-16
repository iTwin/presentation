/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { svgCheckmark } from "@stratakit/icons/checkmark";
import { svgChevronDown } from "@stratakit/icons/chevron-down";
import { svgChevronRight } from "@stratakit/icons/chevron-right";
import { svgCopy } from "@stratakit/icons/copy";
import { svgCursorSelect } from "@stratakit/icons/cursor-select";
import { svgDocumentReference } from "@stratakit/icons/document-reference";
import { svgIModel } from "@stratakit/icons/imodel";
import { svgLink } from "@stratakit/icons/link";
import { svgMinus } from "@stratakit/icons/minus";
import { svgWindowPopout } from "@stratakit/icons/window-popout";

export const inspectorIcons = { checkmark: svgCheckmark, copy: svgCopy } as const;

export const industryIcons = {
  checkmark: svgCheckmark,
  chevronDown: svgChevronDown,
  chevronRight: svgChevronRight,
  cursorSelect: svgCursorSelect,
  documentReference: svgDocumentReference,
  iModel: svgIModel,
  link: svgLink,
  minus: svgMinus,
  windowPopout: svgWindowPopout,
} as const;
