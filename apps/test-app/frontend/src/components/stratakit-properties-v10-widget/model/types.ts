/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

export type IModelRole = "primary" | "linked";

export interface IModelInfo {
  readonly id: string;
  readonly name: string;
  readonly discipline: string;
  readonly role: IModelRole;
}

export interface ElementSummary {
  readonly id: string;
  readonly label: string;
  readonly className: string;
  readonly iModel: IModelInfo;
}

export type PropertyValue =
  | { readonly kind: "empty" }
  | { readonly kind: "text"; readonly value: string; readonly multiline?: boolean; readonly mono?: boolean }
  | { readonly kind: "number"; readonly value: number; readonly formatted: string }
  | { readonly kind: "quantity"; readonly value: number; readonly unit: string; readonly formatted: string }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "date"; readonly iso: string; readonly formatted: string }
  | { readonly kind: "enum"; readonly label: string; readonly code?: string }
  | { readonly kind: "url"; readonly href: string; readonly label: string }
  | {
      readonly kind: "elementRef";
      readonly targetId: string;
      readonly label: string;
      readonly refKind: "category" | "model" | "material" | "element";
    }
  | { readonly kind: "struct"; readonly summary: string; readonly fields: readonly StructField[] }
  | { readonly kind: "array"; readonly items: readonly PropertyValue[] };

export interface StructField {
  readonly id: string;
  readonly label: string;
  readonly value: PropertyValue;
}

export interface PropertyItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly value: PropertyValue;
}

export interface PropertyCategory {
  readonly id: string;
  readonly title: string;
  readonly defaultOpen?: boolean;
  readonly properties: readonly PropertyItem[];
  readonly subcategories?: readonly PropertyCategory[];
}

export interface ElementRecord {
  readonly id: string;
  readonly label: string;
  readonly className: string;
  readonly iModel: IModelInfo;
  /** Ordered from root ancestor down to direct parent (excludes this element). */
  readonly ancestors: readonly ElementSummary[];
  readonly categories: readonly PropertyCategory[];
}

export type InspectorScenarioId =
  | "single-primary"
  | "single-linked"
  | "multi-same"
  | "multi-mixed"
  | "empty"
  | "loading"
  | "error"
  | "over-limit";

export type InspectorInputState =
  | { readonly kind: "empty" }
  | { readonly kind: "loading" }
  | {
      readonly kind: "error";
      readonly message: string;
      readonly detail: string;
      readonly retryElementIds: readonly [string, ...string[]];
    }
  | {
      readonly kind: "over-limit";
      readonly count: number;
      readonly limit: number;
      readonly sampleElementIds: readonly [string, ...string[]];
    }
  | { readonly kind: "elements"; readonly elementIds: readonly [string, ...string[]] };

export interface ScenarioDefinition {
  readonly id: InspectorScenarioId;
  readonly label: string;
  readonly shortLabel: string;
  readonly input: InspectorInputState;
}

export interface PerElementPropertyValue {
  readonly element: ElementSummary;
  readonly value: PropertyValue;
}

export type DisplayPropertyValue =
  | { readonly kind: "uniform"; readonly value: PropertyValue }
  | { readonly kind: "varying"; readonly entries: readonly PerElementPropertyValue[] };

export interface DisplayPropertyRow {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly displayValue: DisplayPropertyValue;
}

export interface DisplayCategory {
  readonly id: string;
  readonly title: string;
  readonly defaultOpen: boolean;
  readonly rows: readonly DisplayPropertyRow[];
  readonly subcategories: readonly DisplayCategory[];
  readonly totalPropertyCount: number;
}
