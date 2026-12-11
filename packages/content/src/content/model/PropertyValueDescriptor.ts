/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { parseFullClassName } from "@itwin/presentation-shared";

import type {
  EC,
  ECSchemaProvider,
  NavigationValueDescriptor,
  PrimitiveValueDescriptor,
  StructValueDescriptor,
  ValueDescriptor,
} from "@itwin/presentation-shared";

/** The set of primitive value types supported by a `PrimitiveValueDescriptor`. */
type PrimitiveValueType = PrimitiveValueDescriptor["type"];

/**
 * Builds a {@link ValueDescriptor} describing the value shape of an EC property.
 *
 * Returns `undefined` when the property's type is not supported by the content pipeline
 * (currently `Binary` and `IGeometry` primitives) — callers should drop such properties.
 *
 * Array properties are wrapped as `{ kind: "array", elementType }` around their scalar element
 * shape, carrying the schema's `minOccurs` (when above `0`) and `maxOccurs` (when bounded) limits.
 * Struct properties become `{ kind: "struct", className, members }` carrying the struct class's full name.
 * Navigation properties become `{ kind: "navigation", targetClassName }` carrying the
 * relationship's target-constraint class (the runtime value stays a bare id). Enumeration properties
 * become a `primitive` descriptor of their backing type with the enumeration's metadata preserved on
 * `enumeration` (the runtime value stays the raw backing value). A primitive property's
 * `extendedTypeName` (e.g. `"Json"`, `"BeGuid"`), when set, is preserved on `extendedType`.
 *
 * @internal
 */
export function createValueDescriptorFromProperty(property: EC.Property): ValueDescriptor | undefined {
  const scalar = createScalarValueDescriptor(property);
  if (scalar === undefined) {
    return undefined;
  }
  if (property.isArray()) {
    return {
      kind: "array",
      elementType: scalar,
      ...(property.minOccurs > 0 ? { minOccurs: property.minOccurs } : undefined),
      ...(property.maxOccurs !== undefined ? { maxOccurs: property.maxOccurs } : undefined),
    };
  }
  return scalar;
}

/** Builds the descriptor for a property's scalar shape, ignoring array-ness. */
function createScalarValueDescriptor(property: EC.Property): ValueDescriptor | undefined {
  if (property.isNavigation()) {
    return createNavigationValueDescriptor(property);
  }
  if (property.isEnumeration()) {
    return createEnumerationValueDescriptor(property);
  }
  if (property.isStruct()) {
    return createStructValueDescriptor(property);
  }
  if (property.isPrimitive()) {
    const type = toPrimitiveValueType(property.primitiveType);
    if (type === undefined) {
      return undefined;
    }
    return createPrimitiveValueDescriptor(type, property.kindOfQuantity?.fullName, property.extendedTypeName);
  }
  return undefined;
}

function createNavigationValueDescriptor(property: EC.NavigationProperty): ValueDescriptor | undefined {
  const relationship = property.relationshipClass;
  const constraint = property.direction === "Forward" ? relationship.target : relationship.source;
  const constraintClass = constraint.abstractConstraint;
  if (!constraintClass) {
    return undefined;
  }
  const required = constraint.multiplicity.lowerLimit > 0;
  return {
    kind: "navigation",
    targetClassName: constraintClass.fullName,
    ...(required ? { required: true as const } : undefined),
  };
}

function createEnumerationValueDescriptor(property: EC.EnumerationProperty): PrimitiveValueDescriptor {
  const enumeration = property.enumeration;
  // EC enumerations are backed by either `int` or `string`. The abstract metadata only exposes the
  // coarse `"String" | "Number"` distinction, so numeric enumerations map to `Integer`.
  if (enumeration) {
    return enumeration.type === "String"
      ? {
          kind: "primitive",
          type: "String",
          enumeration: {
            name: enumeration.fullName,
            isStrict: enumeration.isStrict,
            enumerators: enumeration.enumerators.map((enumerator) => toEnumerator<string>(enumerator)),
          },
        }
      : {
          kind: "primitive",
          type: "Integer",
          enumeration: {
            name: enumeration.fullName,
            isStrict: enumeration.isStrict,
            enumerators: enumeration.enumerators.map((enumerator) => toEnumerator<number>(enumerator)),
          },
        };
  }
  return { kind: "primitive", type: "String" };
}

function toEnumerator<TValue extends string | number>(
  enumerator: EC.Enumerator<string | number>,
): { value: TValue; label: string; description?: string } {
  return {
    label: enumerator.label ?? enumerator.name,
    value: enumerator.value as TValue,
    ...(enumerator.description !== undefined ? { description: enumerator.description } : undefined),
  };
}

function createStructValueDescriptor(property: EC.StructProperty): StructValueDescriptor {
  const members: StructValueDescriptor["members"] = [];
  for (const member of property.structClass.getProperties()) {
    const type = createValueDescriptorFromProperty(member);
    if (type === undefined) {
      continue;
    }
    members.push({ name: member.name, label: member.label ?? member.name, type });
  }
  return { kind: "struct", className: property.structClass.fullName, members };
}

function createPrimitiveValueDescriptor(
  type: PrimitiveValueType,
  kindOfQuantity: string | undefined,
  extendedType: string | undefined,
): PrimitiveValueDescriptor {
  switch (type) {
    case "Integer":
    case "Double":
    case "Long":
      return {
        kind: "primitive",
        type,
        ...(kindOfQuantity !== undefined ? { kindOfQuantity } : undefined),
        ...(extendedType !== undefined ? { extendedType } : undefined),
      };
    default:
      return { kind: "primitive", type, ...(extendedType !== undefined ? { extendedType } : undefined) };
  }
}

/** Maps an `EC.PrimitiveType` to a `PrimitiveValueType`, or `undefined` for unsupported types. */
function toPrimitiveValueType(type: EC.PrimitiveType): PrimitiveValueType | undefined {
  if (type === "Binary" || type === "IGeometry") {
    return undefined;
  }
  return type;
}

/**
 * Narrows a navigation property's descriptor (`targetClassName` and `required`) for concrete
 * `valueClassNames` by inspecting derived relationship subclasses of `property.relationshipClass`.
 * When every class in `valueClassNames` matches one or more derived relationships, returns the
 * lowest common base class of their target constraints (provided it derives from the base
 * relationship's target constraint) and marks `required: true` when all matched target constraints
 * have a non-zero lower multiplicity; otherwise keeps the base relationship's descriptor.
 *
 * @internal
 */
export async function resolveNavigationValueDescriptor(props: {
  imodelAccess: ECSchemaProvider;
  property: EC.NavigationProperty;
  valueClassNames: readonly EC.FullClassNameDotNotation[];
}): Promise<NavigationValueDescriptor | undefined> {
  const { imodelAccess, property, valueClassNames } = props;
  const baseRel = property.relationshipClass;
  const isForward = property.direction === "Forward";
  const baseConstraint = isForward ? baseRel.target : baseRel.source;
  const baseTarget = baseConstraint.abstractConstraint;
  if (!baseTarget) {
    return undefined;
  }
  const baseRequired = baseConstraint.multiplicity.lowerLimit > 0;
  const baseDescriptor: NavigationValueDescriptor = {
    kind: "navigation",
    targetClassName: baseTarget.fullName,
    ...(baseRequired ? { required: true as const } : undefined),
  };
  const derivedNames = baseRel.getDerivedClassNames();
  if (derivedNames.length === 0 || valueClassNames.length === 0) {
    return baseDescriptor;
  }

  const derivedRels = (
    await Promise.all(
      derivedNames.map(async (fullName) => {
        const { schemaName, className } = parseFullClassName(fullName);
        const cls = (await imodelAccess.getSchema(schemaName))?.getClass(className);
        return cls?.isRelationshipClass() ? cls : undefined;
      }),
    )
  ).filter((rel): rel is EC.RelationshipClass => rel !== undefined);

  if (derivedRels.length === 0) {
    return baseDescriptor;
  }

  const targetClasses: EC.Class[] = [];
  let allRequired = true;
  for (const valueClassName of valueClassNames) {
    const matchedTargets: EC.Class[] = [];
    for (const rel of derivedRels) {
      const sourceConstraint = isForward ? rel.source : rel.target;
      const targetConstraint = isForward ? rel.target : rel.source;
      if (await constraintAcceptsClass(imodelAccess, sourceConstraint, valueClassName)) {
        const targets = targetConstraint.abstractConstraint
          ? [targetConstraint.abstractConstraint]
          : targetConstraint.constraintClasses;
        if (targets.length === 0) {
          return baseDescriptor;
        }
        if (targetConstraint.multiplicity.lowerLimit === 0) {
          allRequired = false;
        }
        matchedTargets.push(...targets);
      }
    }
    if (matchedTargets.length === 0) {
      return baseDescriptor;
    }
    targetClasses.push(...matchedTargets);
  }

  const commonTarget = await findLowestCommonBaseClass(imodelAccess, targetClasses);
  if (!commonTarget || !(await imodelAccess.classDerivesFrom(commonTarget.fullName, baseTarget.fullName))) {
    return baseDescriptor;
  }
  return {
    kind: "navigation",
    targetClassName: commonTarget.fullName,
    ...(allRequired ? { required: true as const } : undefined),
  };
}

async function constraintAcceptsClass(
  imodelAccess: ECSchemaProvider,
  constraint: EC.RelationshipConstraint,
  className: EC.FullClassNameDotNotation,
): Promise<boolean> {
  const classes =
    constraint.constraintClasses.length > 0
      ? constraint.constraintClasses
      : constraint.abstractConstraint
        ? [constraint.abstractConstraint]
        : [];
  for (const constraintClass of classes) {
    if (constraint.polymorphic) {
      if (await imodelAccess.classDerivesFrom(className, constraintClass.fullName)) {
        return true;
      }
    } else if (className === constraintClass.fullName) {
      return true;
    }
  }
  return false;
}

async function findLowestCommonBaseClass(
  imodelAccess: ECSchemaProvider,
  classes: readonly EC.Class[],
): Promise<EC.Class | undefined> {
  const unique = [...new Map(classes.map((cls) => [cls.fullName, cls])).values()];
  if (unique.length === 0) {
    return undefined;
  }
  if (unique.length === 1) {
    return unique[0];
  }
  let candidate: EC.Class | undefined = unique[0];
  while (candidate) {
    let allDerive = true;
    for (let i = 1; i < unique.length; ++i) {
      if (!(await imodelAccess.classDerivesFrom(unique[i].fullName, candidate.fullName))) {
        allDerive = false;
        break;
      }
    }
    if (allDerive) {
      return candidate;
    }
    candidate = candidate.baseClass;
  }
  return undefined;
}
