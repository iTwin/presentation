/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { StrengthDirection } from "@itwin/ecschema-metadata";
import { parseFullClassName } from "@itwin/presentation-shared";

import type { IModelConnection } from "@itwin/core-frontend";
import type { SchemaView } from "@itwin/ecschema-metadata";
import type { ReadonlyContentDescriptor, ReadonlyPropertyField } from "@itwin/presentation-content";

/** Reads the role at the end we're navigating from, so it reads as "<source> <role> <destination>". */
export function getRelationshipLabel(relationship: SchemaView.Class | undefined, forward: boolean, fallback: string) {
  const role =
    relationship?.isRelationship() && (forward ? relationship.source : relationship.target)?.roleLabel.trim();
  const label = role || fallback;
  return label.charAt(0).toLocaleUpperCase() + label.slice(1);
}

export async function getNavigationRoleLabels(imodel: IModelConnection, descriptor: ReadonlyContentDescriptor) {
  const fields = Object.values(descriptor.fields).filter(
    (field): field is ReadonlyPropertyField =>
      field.kind === "property" && field.type.kind === "navigation" && !field.hidden,
  );
  const labels = new Map<string, string>();
  if (fields.length) {
    const schemas = [...new Set(fields.map((field) => parseFullClassName(field.propertyClassName).schemaName))];
    const view = await imodel.getSchemaView({ schemas });
    for (const field of fields) {
      const property = view.findClass(field.propertyClassName)?.getProperty(field.propertyName);
      if (property?.isNavigation()) {
        const role = getRelationshipLabel(
          property.relationshipClass,
          property.direction === StrengthDirection.Forward,
          "",
        );
        if (role) {
          labels.set(field.id, role);
        }
      }
    }
  }
  return labels;
}
