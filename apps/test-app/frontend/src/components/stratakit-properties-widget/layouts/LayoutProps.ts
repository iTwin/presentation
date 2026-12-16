/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import type { Content } from "@itwin/presentation-content-react";
import type { SavedChanges } from "../Editing";
import type { ElementsView } from "../ElementViews";
import type { PinnedProperties } from "../PinnedProperties";
import type { PropertiesViewModel } from "../PropertiesViewModel";
import type { Key, PropertiesLoader } from "../UsePropertiesData";

export interface ExpandCollapseSignal {
  action: "expand" | "collapse";
  version: number;
}

/** Props of the properties widget's layout (see `MainLayout`). */
export interface LayoutProps {
  /** Label of the element, or elements, whose properties are shown. */
  title: string;
  viewModel: PropertiesViewModel;
  /** The content the view model was created from, e.g. to show properties of each element separately. */
  content: Content;
  /** Loads properties the same way as `content` was loaded. */
  loader: PropertiesLoader;
  hideEmptyValues: boolean;
  isEditing: boolean;
  onEditingChange: (editing: boolean) => void;
  /** How multiple selected elements are displayed (controlled from Settings menu). */
  elementsView: ElementsView;
  /** When true on multi-selection, shows only properties whose values differ across selected elements. */
  onlyDifferences: boolean;
  /** Trigger from header toolbar to expand or collapse all categories and nested rows. */
  expandCollapseSignal?: ExpandCollapseSignal;
  instanceLabels: Map<string, string>;
  /** Labels of classes, by full class name. */
  classLabels: Map<string, string>;
  /** Name of the iModel that an element of the selection is in. */
  getIModelName: (key: Key) => string;
  pinned: PinnedProperties;
  /** Shows properties of a referenced instance in the widget, replacing the current properties, with a way back. */
  onShowProperties: (key: Key, roleLabel?: string) => void;
  onSelectInstance: (key: Key) => void;
  /** Replaces the selection with the given instances, e.g. ones having one of differing values of a property. */
  onSelectInstances: (keys: Key[]) => void;
  /** Committed changes, kept by the widget, so that they're shown whenever their elements are selected. */
  savedChanges: SavedChanges;
}
