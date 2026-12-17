/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { Datasets } from "presentation-performance-test-utilities/datasets";
import { run } from "presentation-performance-test-utilities/utils";
import { SnapshotDb } from "@itwin/core-backend";
import { createECSchemaProvider, createECSqlQueryExecutor } from "@itwin/presentation-core-interop";
import { createIModelContentConfiguration } from "../../content/extensions/IModelContentConfiguration.js";

import type { Dataset, IModelName } from "presentation-performance-test-utilities/datasets";
import type { RunOptions } from "presentation-performance-test-utilities/utils";
import type { ECSchemaProvider, ECSqlQueryExecutor } from "@itwin/presentation-shared";
import type { ContentConfiguration } from "../../content/Content.js";
import type { ReadonlyContentDescriptor } from "../../content/model/ContentDescriptor.js";
import type { DirectPropertyField, PropertyField, RelatedPropertyField } from "../../content/model/Field.js";

/**
 * Returns the property fields of the given descriptor, optionally only those of the given property. They're typed as
 * mutable, so they can be used in sorting and filtering options.
 */
export function getPropertyFields({
  descriptor,
  propertyName,
}: {
  descriptor: ReadonlyContentDescriptor;
  propertyName?: string;
}): PropertyField[] {
  return Object.values(descriptor.fields).filter(
    (field): field is PropertyField =>
      field.kind === "property" && (propertyName === undefined || field.propertyName === propertyName),
  );
}

/** Returns property fields of the given descriptor that aren't reached over a relationship path. */
export function getDirectPropertyFields(props: Parameters<typeof getPropertyFields>[0]): DirectPropertyField[] {
  return getPropertyFields(props).filter((field): field is DirectPropertyField => !field.related);
}

/** Returns property fields of the given descriptor that are reached over a relationship path. */
export function getRelatedPropertyFields(props: Parameters<typeof getPropertyFields>[0]): RelatedPropertyField[] {
  return getPropertyFields(props).filter((field): field is RelatedPropertyField => !!field.related);
}

/** Number of items the content provider loads per page. Tests that load only the first page read this many items. */
export const PAGE_SIZE = 1000;

export interface ContentTestContext<TName extends IModelName = IModelName> {
  imodel: SnapshotDb;
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor;
  /** The dataset that `imodel` was opened from. */
  dataset: Dataset<TName>;
  config: ContentConfiguration;
}

/**
 * Schema-provider states to compare content loading with. A fresh provider resets schema-provider caches on every
 * call, but not database or operating-system caches.
 */
export const SCHEMA_PROVIDER_SCENARIOS = [
  {
    name: "fresh schema provider",
    getIModelAccess: ({ imodel }: ContentTestContext): ContentTestContext["imodelAccess"] => ({
      ...createECSchemaProvider(imodel),
      ...createECSqlQueryExecutor(imodel),
    }),
  },
  { name: "reused schema provider", getIModelAccess: ({ imodelAccess }: ContentTestContext) => imodelAccess },
] as const;
export type SchemaProviderScenario = (typeof SCHEMA_PROVIDER_SCENARIOS)[number];

export function runContentTest<T, TName extends IModelName>(
  props: Omit<RunOptions<T>, "setup" | "cleanup"> & {
    imodelName: TName;
    setup(context: ContentTestContext<TName>): T | Promise<T>;
  },
) {
  run({
    ...props,
    setup: async () => {
      const dataset = Datasets.getDataset({ name: props.imodelName });
      const imodel = SnapshotDb.openFile(dataset.imodelPath);
      try {
        const imodelAccess = { ...createECSchemaProvider(imodel), ...createECSqlQueryExecutor(imodel) };
        const config = await createIModelContentConfiguration({ imodelAccess });
        return { imodel, context: await props.setup({ imodel, dataset, imodelAccess, config }) };
      } catch (error) {
        imodel.close();
        throw error;
      }
    },
    test: async ({ context }) => props.test(context),
    cleanup: ({ imodel }) => imodel.close(),
  });
}
