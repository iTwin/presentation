/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

export type IModelRole = "primary" | "linked";

export interface IModelSource {
  id: string;
  name: string;
  shortName?: string;
  role: IModelRole;
  discipline?: string;
  version?: string;
}

export interface AncestorRef {
  id: string;
  label: string;
  className: string;
  code?: string;
  iModelId: string;
}

export interface StructField {
  key: string;
  label: string;
  value: PropertyValue;
}

export type PropertyValue =
  | { kind: "string"; value: string; multiline?: boolean }
  | { kind: "quantity"; formatted: string; rawValue?: number; unit?: string }
  | { kind: "number"; value: number; unit?: string }
  | { kind: "point3d"; x: number; y: number; z: number; unit?: string }
  | { kind: "boolean"; value: boolean; trueLabel?: string; falseLabel?: string }
  | { kind: "date"; iso: string; formatted?: string }
  | { kind: "url"; href: string; label?: string }
  | { kind: "navigation"; targetElementId: string; targetLabel: string; targetClass: string; targetIModelId?: string }
  | { kind: "struct"; fields: StructField[] }
  | { kind: "array"; items: PropertyValue[] }
  | { kind: "empty"; reason?: string };

export type CategoryIconKey =
  | "general"
  | "geometry"
  | "physical"
  | "metadata"
  | "linked"
  | "spatial"
  | "classification"
  | "systems";

export interface PropertyItem {
  key: string;
  label: string;
  value: PropertyValue;
  description?: string;
  /** Hint that this value works cleanly in a 2-column metric tile pair. */
  compact?: boolean;
}

export interface PropertyCategory {
  id: string;
  label: string;
  icon?: CategoryIconKey;
  properties: PropertyItem[];
  subcategories?: PropertyCategory[];
}

export interface ElementSummary {
  id: string;
  label: string;
  className: string;
  iModelId: string;
}

export interface ElementRecord {
  id: string;
  label: string;
  className: string;
  code: string;
  iModelId: string;
  ancestors: AncestorRef[];
  categories: PropertyCategory[];
}

export interface ElementPropertyEntry {
  element: ElementRecord;
  iModel: IModelSource;
  value: PropertyValue;
}

export interface MergedProperty {
  key: string;
  label: string;
  description?: string;
  compact?: boolean;
  /** True when all present entries hold an identical value and cover every selected element. */
  isUniform: boolean;
  /** True when present across all selected elements (even if differing). */
  presentCount: number;
  totalElements: number;
  /** Representative value when uniform (or when only one distinct non-missing value exists across subset). */
  uniformValue?: PropertyValue;
  /** All entries in selection order (used for differing values & subset provenance). */
  entries: ElementPropertyEntry[];
  /** True when all entries are empty/unset. */
  allEmpty: boolean;
}

export interface MergedCategory {
  id: string;
  label: string;
  icon?: CategoryIconKey;
  properties: MergedProperty[];
  subcategories: MergedCategory[];
}

export type StackPushReason = "ancestor" | "navigation" | "spotlight";

export interface StackEntry {
  elementId: string;
  reason: StackPushReason;
  viaLabel?: string;
}

export interface ExternalReturnContext {
  label: string;
  onReturn: () => void;
  /** Optional base multi-selection summaries so the element filmstrip stays usable during level-1 spotlighting. */
  filmstripElements?: ElementSummary[];
}

export interface PropertyInspectorProps {
  /** Currently selected element(s) in the host viewport (or level-1 spotlit element). */
  selectedElements: ElementRecord[];
  /** Map of iModelId -> IModelSource metadata (Primary & Linked iModels). */
  iModels: Record<string, IModelSource>;
  /** Resolver for ancestors and navigation link targets by element ID. */
  resolveElement: (elementId: string) => ElementRecord | undefined;
  /** Optional async loader for navigation targets or ancestors not yet loaded in memory. */
  onRequestElement?: (elementId: string) => Promise<ElementRecord | undefined>;
  /** Optional hook invoked when spotlighting a single element from a multi-selection (e.g. SelectionStorage level 1). */
  onSelectSingleFromMulti?: (elementId: string) => void;
  /** Return context when single-element inspection is driven externally (e.g. SelectionStorage level 1). */
  externalReturnContext?: ExternalReturnContext;
  /** Whether element properties are currently loading. */
  loading?: boolean;
  /** Optional error state to display. */
  error?: { message: string; detail?: string; onRetry?: () => void };
  /** Optional over-limit state to display. */
  overLimit?: { count: number; limit: number; onInspectSample?: () => void };
  /** Optional className on the inspector root. */
  className?: string;
}
