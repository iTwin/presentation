/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { LRUMap } from "@itwin/core-bentley";
import { parseFullClassName } from "./Utils.js";

import type { ECSqlBinding } from "./ECSqlCore.js";
import type { DeepReadonly } from "./MappedTypes.js";

/**
 * An interface for an object that knows how to get an ECSchema from an iModel.
 *
 * @see `createECSchemaProvider` in `@itwin/presentation-core-interop`.
 * @public
 */
export interface ECSchemaProvider {
  getSchema(schemaName: string): Promise<EC.Schema | undefined>;

  /**
   * Checks whether the class identified by `derivedClassFullName` is the same as, or derives from, the class
   * identified by `candidateBaseClassFullName`. A class is considered to derive from itself.
   *
   * The result may be returned synchronously when the class hierarchy information is already available, or as a
   * promise otherwise.
   */
  classDerivesFrom(
    derivedClassFullName: EC.FullClassNameDotNotation,
    candidateBaseClassFullName: EC.FullClassNameDotNotation,
  ): Promise<boolean> | boolean;

  /**
   * Returns a tree of classes, derived from the given class, whose visibility is changed through `HiddenClass`
   * or `HiddenSchema` custom attributes. See `HiddenClassesTreeNode` for details on the tree structure.
   *
   * Building the tree requires traversing the whole derived classes' hierarchy, so implementations are expected
   * to cache the result per selected class and share it between callers - including concurrent ones.
   *
   * Query authors should use `ECSql.createHiddenClassesFilter` to exclude instances of hidden classes from their queries.
   * Implementations may use `createHiddenClassesTree` to build the tree.
   *
   * @throws Error if the selected class or any of its derived classes' schemas can't be found.
   */
  getHiddenClassesTree(selectClassName: EC.FullClassNameDotNotation): Promise<DeepReadonly<HiddenClassesTreeNode[]>>;
}

/**
 * A node in a tree of classes, derived from some selected class, whose schema-defined visibility differs from
 * their parent's. Visibility is defined through `CoreCustomAttributes.HiddenClass` and `CoreCustomAttributes.HiddenSchema`
 * custom attributes.
 *
 * The tree is relative to the selected class, which is the visibility boundary: `HiddenClass` attributes on the selected
 * class and on its base classes are ignored, so the selected class and its descendants are visible unless a descendant
 * is hidden through its own `HiddenClass` attribute or the `HiddenSchema` attribute of its schema.
 *
 * - Root nodes are the outermost derived classes that are hidden (`state: "hide"`).
 * - Children of a `"hide"` node are its derived classes that are explicitly shown (`state: "show"`), overriding
 *   the inherited hiding.
 * - Children of a `"show"` node are its derived classes that are hidden again, and so on.
 *
 * Derived classes whose visibility matches their parent's are not included - their descendants are attached
 * directly to the closest included ancestor. An empty tree means all instances of the selected class are visible.
 *
 * @see `ECSchemaProvider.getHiddenClassesTree`
 * @see `ECSql.createHiddenClassesFilter`
 * @public
 */
export type HiddenClassesTreeNode = HiddenClassesTreeNodeShown | HiddenClassesTreeNodeHidden;
/** @public */
interface HiddenClassesTreeNodeShown {
  /** Full name of the class this node represents. */
  fullName: EC.FullClassNameDotNotation;
  /** Visibility state of the class and its derived classes, unless overridden by `children`. */
  state: "show";
  /** Derived classes whose visibility state differs from this node's `state`. */
  children: HiddenClassesTreeNodeHidden[];
}
/** @public */
interface HiddenClassesTreeNodeHidden {
  /** Full name of the class this node represents. */
  fullName: EC.FullClassNameDotNotation;
  /** Visibility state of the class and its derived classes, unless overridden by `children`. */
  state: "hide";
  /** Derived classes whose visibility state differs from this node's `state`. */
  children: HiddenClassesTreeNodeShown[];
}

/**
 * An interface for a class hierarchy inspector that can be used to determine if one class derives from another.
 * @see `createCachingECClassHierarchyInspector`
 * @deprecated in 2.0. Use `ECSchemaProvider` instead - it now exposes `classDerivesFrom` directly.
 * @public
 */
export interface ECClassHierarchyInspector {
  classDerivesFrom(
    derivedClassFullName: EC.FullClassNameDotNotation,
    candidateBaseClassFullName: EC.FullClassNameDotNotation,
  ): Promise<boolean> | boolean;
}

/**
 * Creates a new `ECClassHierarchyInspector` that caches results of `derivesFrom` calls.
 *
 * @public
 * @deprecated in 2.0. Use `createECSchemaProvider` from `@itwin/presentation-core-interop` instead - the created
 * `ECSchemaProvider` exposes `classDerivesFrom` directly, without the need for a separate class hierarchy inspector.
 */
export function createCachingECClassHierarchyInspector(props: {
  /** Schema provider used to load schemas and their classes. */
  schemaProvider: ECSchemaProvider;
  /** Optional cache size, describing the number of derived/base class combinations to store in cache. Defaults to `0`, which means no caching. */
  cacheSize?: number;
  // oxlint-disable-next-line @typescript-eslint/no-deprecated
}): ECClassHierarchyInspector {
  const map = new LRUMap<string, Promise<boolean> | boolean>(props.cacheSize ?? 0);
  function createCacheKey(derivedClassName: EC.FullClassNameDotNotation, baseClassName: EC.FullClassNameDotNotation) {
    return `${derivedClassName}/${baseClassName}`;
  }
  return {
    classDerivesFrom(
      derivedClassFullName: EC.FullClassNameDotNotation,
      candidateBaseClassFullName: EC.FullClassNameDotNotation,
    ): Promise<boolean> | boolean {
      const cacheKey = createCacheKey(derivedClassFullName, candidateBaseClassFullName);
      let result = map.get(cacheKey);
      if (result === undefined) {
        result = getClass(props.schemaProvider, derivedClassFullName).then((derivedClass) => {
          const { schemaName: candidateBaseClassSchemaName, className: candidateBaseClassName } =
            parseFullClassName(candidateBaseClassFullName);
          const resolvedResult = derivedClass.is(candidateBaseClassName, candidateBaseClassSchemaName);
          map.set(cacheKey, resolvedResult);
          return resolvedResult;
        });
        map.set(cacheKey, result);
      }
      return result;
    },
  };
}

/**
 * A namespace containing various [EC types](https://www.itwinjs.org/bis/ec/).
 * @public
 * @see `ECSchemaProvider`
 */
export namespace EC {
  export type FullClassNameDotNotation = `${string}.${string}`;
  export type FullClassNameColonNotation = `${string}:${string}`;
  export type FullClassName = FullClassNameColonNotation | FullClassNameDotNotation;

  /**
   * Schema version components.
   * Note: comparison order is write > read > minor (not left-to-right).
   * @public
   */
  export interface SchemaVersion {
    /** First component in "read.write.minor" string format. */
    read: number;
    /** Second component in "read.write.minor" string format (most significant for compatibility). */
    write: number;
    /** Third component in "read.write.minor" string format. */
    minor: number;
  }

  /**
   * Represents an ECSchema that contains classes, relationships, etc.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/schema/
   * @public
   */
  export interface Schema {
    name: string;
    description?: string;
    /** The schema version. Format: `"read.write.minor"`, comparison order: write > read > minor. */
    version: SchemaVersion;
    isHidden: boolean;
    getClass(name: string): Class | undefined;
    getEnumeration(name: string): Enumeration | undefined;
    getKindOfQuantity(name: string): KindOfQuantity | undefined;
    getPropertyCategory(name: string): PropertyCategory | undefined;
  }

  /**
   * Represents an ECSchema item - a class, relationship, etc.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/schemaitem/
   * @public
   */
  export interface SchemaItem {
    schema: Schema;
    fullName: FullClassNameDotNotation;
    name: string;
    label?: string;
    description?: string;
  }

  /**
   * Represents an ECClass.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/ecclass/
   * @public
   */
  export interface Class extends SchemaItem {
    baseClass?: Class;
    isHidden?: boolean;
    is(className: string, schemaName: string): boolean;
    is(other: Class): boolean;
    getProperty(name: string): Property | undefined;
    getProperties(): Array<Property>;
    /** Gets only the properties defined directly on this class, excluding those inherited from base classes. */
    getOwnProperties(): Array<Property>;
    isEntityClass(): this is EntityClass;
    isRelationshipClass(): this is RelationshipClass;
    isStructClass(): this is StructClass;
    isMixin(): this is Mixin;
    getDerivedClassNames(props?: { onlyDirect?: boolean }): EC.FullClassNameDotNotation[];
  }

  /**
   * Represents an entity class.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/entityclass/
   * @public
   */
  export interface EntityClass extends Class {
    /** Gets the mixins applied directly to this entity class. */
    getMixins(): Mixin[];
  }

  /**
   * Represents a struct class.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/structclass/
   * @public
   */
  export type StructClass = Class;

  /**
   * Represents a mixin.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/mixin/
   * @public
   */
  export type Mixin = Class;

  /**
   * Represents a kind of quantity.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/kindofquantity/
   * @public
   */
  export interface KindOfQuantity extends SchemaItem {
    relativeError: number;
    persistenceUnit: string;
  }

  /**
   * Represents a property category used to group related properties.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/propertycategory/
   * @public
   */
  export interface PropertyCategory extends SchemaItem {
    /** Determines the display order of the category relative to other categories. Higher priority categories are displayed first. */
    priority: number;
  }

  /**
   * Represents a relationship constraint multiplicity.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/relationshipmultiplicity/
   * @public
   */
  export interface RelationshipConstraintMultiplicity {
    lowerLimit: number;
    /** `"unbounded"` when the constraint declares no upper bound (`*`). */
    upperLimit: number | "unbounded";
  }

  /**
   * Represents a relationship constraint.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/relationshipconstraint/
   * @public
   */
  export interface RelationshipConstraint {
    multiplicity: RelationshipConstraintMultiplicity;
    polymorphic: boolean;
    roleLabel?: string;
    constraintClasses: Class[];
    abstractConstraint?: EntityClass | Mixin | RelationshipClass;
  }

  /**
   * Represents a relationship class.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/relationshipclass/
   * @public
   */
  export interface RelationshipClass extends Class {
    direction: "Forward" | "Backward";
    source: RelationshipConstraint;
    target: RelationshipConstraint;
  }

  /**
   * Represents an enumerator.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/enumerator/
   * @public
   */
  export interface Enumerator<T> {
    name: string;
    value: T;
    label?: string;
    description?: string;
  }

  /**
   * Represents an enumeration.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/enumeration/
   * @public
   */
  export interface Enumeration extends SchemaItem {
    enumerators: Array<Enumerator<string | number>>;
    type: "String" | "Number";
    isStrict: boolean;
  }

  /**
   * Represents a property.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/property/
   * @public
   */
  export interface Property {
    name: string;
    description?: string;
    class: Class;
    label?: string;
    isHidden: boolean;
    /** Whether the schema declares the property as read-only. `undefined` means the metadata provider doesn't supply it. */
    isReadOnly?: boolean;
    kindOfQuantity?: KindOfQuantity;
    category?: PropertyCategory;

    isArray(): this is ArrayProperty;
    isStruct(): this is StructProperty;
    isPrimitive(): this is PrimitiveProperty;
    isEnumeration(): this is EnumerationProperty;
    isNavigation(): this is NavigationProperty;
  }

  /**
   * Defines array property attributes.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/arrayproperty/
   * @public
   */
  export interface ArrayPropertyAttributes {
    minOccurs: number;
    maxOccurs?: number;
  }

  /**
   * Defines a structs array property.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/structarrayproperty/
   * @public
   */
  export type StructArrayProperty = StructProperty & ArrayPropertyAttributes;
  /**
   * Defines an enumerations array property.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/enumerationarrayproperty/
   * @public
   */
  export type EnumerationArrayProperty = EnumerationProperty & ArrayPropertyAttributes;
  /**
   * Defines a primitives array property.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/primitivearrayproperty/
   * @public
   */
  export type PrimitiveArrayProperty = PrimitiveProperty & ArrayPropertyAttributes;
  /**
   * Defines an array property.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/anyarrayproperty/
   * @public
   */
  export type ArrayProperty = StructArrayProperty | EnumerationArrayProperty | PrimitiveArrayProperty;

  /**
   * Defines a struct property.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/structproperty/
   * @public
   */
  export interface StructProperty extends Property {
    structClass: StructClass;
  }

  /**
   * Defines an enumeration property.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/enumerationproperty/
   * @public
   */
  export interface EnumerationProperty extends Property {
    enumeration?: Enumeration;
    extendedTypeName?: string;
  }

  /**
   * Defines a navigation property.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/navigationproperty/
   * @public
   */
  export interface NavigationProperty extends Property {
    relationshipClass: RelationshipClass;
    direction: "Forward" | "Backward";
  }

  /**
   * Defines a primitive property type.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/primitivetype/
   * @public
   */
  export type PrimitiveType =
    | "Binary"
    | "Boolean"
    | "DateTime"
    | "Double"
    | "Integer"
    | "Long"
    | "Point2d"
    | "Point3d"
    | "String"
    | "IGeometry";

  /**
   * Defines a primitive property.
   * @see https://www.itwinjs.org/reference/ecschema-metadata/metadata/primitiveproperty/
   * @public
   */
  export interface PrimitiveProperty extends Property {
    primitiveType: PrimitiveType;
    extendedTypeName?: string;
  }
}

/**
 * A union of all primitive value types supported by the Presentation packages.
 *
 * Compared to `EC.PrimitiveType`:
 * - Adds `"Id"` to support id properties such as `ECInstanceId` or `ECClassId`, which have no equivalent in `EC.PrimitiveType`.
 * - Excludes `"Binary"` and `"IGeometry"`, as properties of those types are not supported by the Presentation packages.
 *
 * @public
 */
export type PrimitiveValueType = "Id" | Exclude<EC.PrimitiveType, "Binary" | "IGeometry">;

/**
 * A type descriptor for a value's shape.
 *
 * - `PrimitiveValueDescriptor`: a scalar primitive.
 * - `StructValueDescriptor`: a named struct with typed members.
 * - `ArrayValueDescriptor`: an ordered collection of a single element type.
 * - `NavigationValueDescriptor`: a reference to another EC instance, carrying the reference's target class name.
 *
 * @public
 */
export type ValueDescriptor =
  | PrimitiveValueDescriptor
  | StructValueDescriptor
  | ArrayValueDescriptor
  | NavigationValueDescriptor;

/**
 * Describes a scalar primitive value.
 *
 * When the value is backed by an enumeration (only possible for `String`-, `Integer`- and
 * `Long`-typed values), `enumeration` carries the enumeration's metadata (its declared enumerators
 * and their labels) so consumers can map raw values to display labels without re-reading schema. The
 * `type` discriminates the enumerator value type (`String` → `string`, `Integer | Long` → `number`).
 *
 * `extendedType` carries the property's raw `extendedTypeName` (e.g. `"Json"`, `"BeGuid"`), when set,
 * to let consumers refine how a `type`-typed value should be interpreted without re-reading schema.
 *
 * @public
 */
export type PrimitiveValueDescriptor = { kind: "primitive"; extendedType?: string } & (
  | {
      /** The primitive value type. */
      type: Extract<PrimitiveValueType, "String">;
      kindOfQuantity?: undefined;
      /** Metadata of the enumeration backing this value, when it is enumeration-backed. */
      enumeration?: EnumerationInfo<string>;
    }
  | {
      /** The primitive value type. */
      type: Extract<PrimitiveValueType, "Integer" | "Long">;
      /**
       * Full name of the KindOfQuantity associated with this property (e.g., `"Units.LENGTH"`).
       * Determines how the value should be formatted and which units to display.
       */
      kindOfQuantity?: string;
      /** Metadata of the enumeration backing this value, when it is enumeration-backed. */
      enumeration?: EnumerationInfo<number>;
    }
  | {
      /** The primitive value type. */
      type: Extract<PrimitiveValueType, "Double">;
      /**
       * Full name of the KindOfQuantity associated with this property (e.g., `"Units.LENGTH"`).
       * Determines how the value should be formatted and which units to display.
       */
      kindOfQuantity?: string;
      enumeration?: undefined;
    }
  | {
      /** The primitive value type. */
      type: Exclude<PrimitiveValueType, "Integer" | "Long" | "Double" | "String">;
      kindOfQuantity?: undefined;
      enumeration?: undefined;
    }
);

/**
 * Metadata about the enumeration backing a primitive value. Preserved on a
 * `PrimitiveValueDescriptor` so consumers can map raw enum values to their display labels
 * without re-reading schema.
 * @public
 */
interface EnumerationInfo<TValue extends string | number = string | number> {
  /** Name of the enumeration type (e.g., `"MySchema.MyEnum"` for schema-backed enums). */
  name: string;
  /** When `true`, values are restricted to the declared enumerators. */
  isStrict: boolean;
  /** The declared enumerators. */
  enumerators: EnumeratorInfo<TValue>[];
}

/**
 * A single enumerator of an `EnumerationInfo`.
 * @public
 */
interface EnumeratorInfo<TValue extends string | number = string | number> {
  /** Display label for the enumerator. */
  label: string;
  /** The enumerator's raw value (string- or integer-backed, per the owning descriptor's `type`). */
  value: TValue;
  /** Optional description. */
  description?: string;
}

/**
 * Describes a named struct value with typed members.
 * @public
 */
export interface StructValueDescriptor {
  kind: "struct";
  /** Full name of the struct class that defines this value's shape. */
  className: EC.FullClassNameDotNotation;
  /** The list of named, typed members that make up this struct. */
  members: StructMember[];
}

/**
 * Describes a single member of a `StructValueDescriptor`.
 * @public
 */
interface StructMember {
  /** The member's property name. */
  name: string;
  /** A human-readable label for display purposes. */
  label: string;
  /** The type descriptor for this member's value. */
  type: ValueDescriptor;
}

/**
 * Describes an ordered collection of values of a single element type.
 * @public
 */
export interface ArrayValueDescriptor {
  kind: "array";
  /** The type descriptor for each element in the array. */
  elementType: ValueDescriptor;
  /** Minimum number of elements the array must contain, when constrained. */
  minOccurs?: number;
  /** Maximum number of elements the array may contain, when constrained. `undefined` means unbounded. */
  maxOccurs?: number;
}

/**
 * Describes a navigation property value — a reference to another EC instance.
 * The runtime value is the referenced instance's id (`Id64String`); this descriptor
 * additionally carries the reference's target class name as metadata, so consumers can
 * build selects against the referenced instance (e.g. to resolve its label).
 * @public
 */
export interface NavigationValueDescriptor {
  kind: "navigation";
  /**
   * Full name of the relationship's target-constraint class the navigation points at
   * (the referenced instance's class, or its base constraint class).
   */
  targetClassName: EC.FullClassNameDotNotation;
  /** When `true`, the relationship's target constraint has a non-zero lower multiplicity (cannot be cleared to null). */
  required?: true;
}

/**
 * Describes a single step through an ECRelationship from source ECClass to target ECClass.
 * @public
 */
export interface RelationshipPathStep {
  /** Full name of the source ECClass */
  sourceClassName: EC.FullClassNameDotNotation;
  /** Full name of the target ECClass */
  targetClassName: EC.FullClassNameDotNotation;
  /** Full name of the ECRelationshipClass */
  relationshipName: EC.FullClassNameDotNotation;
  /**
   * Indicates that the relationship direction be reversed. This should be set to `true` when step direction
   * doesn't match relationship direction, e.g. relationship is from source `A` to target `B` and the step
   * describes a step from `B` to `A`.
   */
  relationshipReverse?: boolean;
  /**
   * Optional filter applied to instances at this step.
   * Only instances matching the filter will be included when traversing this relationship.
   * The filter expression can reference target class properties and, for non-navigation-property
   * relationships (link table relationships), also relationship class properties.
   * Referencing relationship class properties via `relationshipAlias` is not supported for
   * navigation-property steps because the relationship table is not part of the query in that case.
   */
  instanceFilter?: {
    /**
     * ECSQL WHERE clause expression (without the WHERE keyword).
     *
     * Use `targetAlias` (defaults to `"this"`) followed by a dot to reference properties
     * of the filtered class, and `relationshipAlias` (defaults to `"rel"`) to reference
     * properties on the relationship class. At query generation time, the pipeline replaces
     * all `{alias}.` occurrences (in both their bare `{alias}.` and bracket-quoted `[{alias}].`
     * forms) with the actual query aliases.
     *
     * @example
     * ```
     * expression: "this.Area > :minArea AND rel.Priority > 0"
     * ```
     */
    expression: string;

    /**
     * The placeholder used in `expression` to reference the target class (`targetClassName`).
     * Every occurrence of `{targetAlias}.` in the expression, whether bare (`{targetAlias}.`)
     * or bracket-quoted (`[{targetAlias}].`), will be replaced with the actual query alias at
     * query generation time.
     *
     * @default "this"
     */
    targetAlias?: string;

    /**
     * The placeholder used in `expression` to reference the relationship class (`relationshipName`).
     * Every occurrence of `{relationshipAlias}.` in the expression, whether bare (`{relationshipAlias}.`)
     * or bracket-quoted (`[{relationshipAlias}].`), will be replaced with the actual relationship alias
     * at query generation time.
     *
     * Only meaningful for non-navigation-property (link table) relationships. When the step uses a
     * navigation property, the relationship table is not part of the query, so any reference via
     * this alias will produce invalid ECSQL.
     *
     * @default "rel"
     */
    relationshipAlias?: string;

    /**
     * Bind values for the expression, keyed by parameter name.
     */
    bindings?: Record<string, ECSqlBinding>;
  };
}

/**
 * Describes a path from source ECClass to target ECClass through multiple ECRelationships.
 * @public
 */
export type RelationshipPath<TStep extends RelationshipPathStep = RelationshipPathStep> = TStep[];

/**
 * Finds a class with the specified full class name using the given `ECSchemaProvider`.
 * @throws Error if the schema or class is not found.
 * @public
 */
export async function getClass(
  schemaProvider: Pick<ECSchemaProvider, "getSchema">,
  fullClassName: EC.FullClassNameDotNotation,
): Promise<EC.Class> {
  const { schemaName, className } = parseFullClassName(fullClassName);
  const schema = await schemaProvider.getSchema(schemaName);
  if (!schema) {
    throw new Error(`Schema "${schemaName}" not found.`);
  }
  const lookupClass = schema.getClass(className);
  if (!lookupClass) {
    throw new Error(`Class "${className}" not found in schema "${schemaName}".`);
  }
  return lookupClass;
}
