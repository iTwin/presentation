/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createDefaultValueFormatter,
  createIModelInstanceLabelSelectClauseFactory,
  ECSql,
  formatConcatenatedValue,
  getClass,
  parseFullClassName,
  parseInstanceLabel,
} from "@itwin/presentation-shared";

import type { DeepReadonly, EC, ECSchemaProvider, ECSqlQueryExecutor, InstanceKey } from "@itwin/presentation-shared";

type IModelAccess = ECSqlQueryExecutor & ECSchemaProvider;

/** Creates a string that uniquely identifies an instance within an iModel. */
export function getInstanceKeyString(key: DeepReadonly<InstanceKey>): string {
  return `${key.className}:${key.id}`;
}

const labelFormatter = createDefaultValueFormatter();

/**
 * Loads display labels of given instances, using the default iModel instance label rules. Returns a map keyed by
 * `getInstanceKeyString`. Labels of instances that weren't found are missing from the map.
 */
export async function loadInstanceLabels(props: {
  imodelAccess: IModelAccess;
  keys: ReadonlyArray<DeepReadonly<InstanceKey>>;
}): Promise<Map<string, string>> {
  const { imodelAccess, keys } = props;
  const idsByClass = new Map<EC.FullClassNameDotNotation, Set<string>>();
  for (const key of keys) {
    let ids = idsByClass.get(key.className);
    if (!ids) {
      ids = new Set();
      idsByClass.set(key.className, ids);
    }
    ids.add(key.id);
  }
  const labelsFactory = createIModelInstanceLabelSelectClauseFactory({ imodelAccess });
  const labels = new Map<string, string>();
  await Promise.all(
    [...idsByClass].map(async ([className, ids]) => {
      const labelSelector = await labelsFactory.createSelectClause({ classAlias: "this", className });
      const reader = imodelAccess.createQueryReader(
        {
          ecsql: `
            SELECT [this].[ECInstanceId], ${labelSelector}
            FROM IdSet(:ids) [ids]
            CROSS JOIN ${ECSql.createClassSelector(className)} [this] ON [this].[ECInstanceId] = [ids].[id]
          `,
          bindings: { ids: { type: "idset", value: ids } },
        },
        { rowFormat: "Indexes" },
      );
      for await (const row of reader) {
        const label = await formatConcatenatedValue({
          value: parseInstanceLabel(row[1] as string | undefined),
          valueFormatter: labelFormatter,
        });
        labels.set(getInstanceKeyString({ className, id: row[0] as string }), label);
      }
    }),
  );
  return labels;
}

/** At most this many instances are offered for a reference, e.g. categories for the category of an element. */
const MAX_INSTANCE_OPTIONS = 200;

/** Instances that references can point to, by iModel and class, so that they're loaded once. */
const instanceOptionsCache = new WeakMap<
  IModelAccess,
  Map<string, Promise<Array<{ key: DeepReadonly<InstanceKey>; label: string }>>>
>();

/**
 * Creates a function that loads instances that a reference can point to: instances of its target class, or of classes
 * deriving from it, with their labels, sorted by label. Instances of every class are loaded once.
 */
export function useInstanceOptionsLoader(imodelAccess: IModelAccess) {
  return useCallback(
    async (className: string) => {
      let cache = instanceOptionsCache.get(imodelAccess);
      if (!cache) {
        cache = new Map();
        instanceOptionsCache.set(imodelAccess, cache);
      }
      let options = cache.get(className);
      if (!options) {
        options = loadInstanceOptions({ imodelAccess, className: className as EC.FullClassNameDotNotation });
        cache.set(className, options);
      }
      return options;
    },
    [imodelAccess],
  );
}

async function loadInstanceOptions(props: { imodelAccess: IModelAccess; className: EC.FullClassNameDotNotation }) {
  const { imodelAccess, className } = props;
  const keys: Array<DeepReadonly<InstanceKey>> = [];
  const reader = imodelAccess.createQueryReader(
    {
      ecsql: `
        SELECT [this].[ECInstanceId], ec_classname([this].[ECClassId], 's.c')
        FROM ${ECSql.createClassSelector(className)} [this]
        LIMIT ${MAX_INSTANCE_OPTIONS}
      `,
    },
    { rowFormat: "Indexes" },
  );
  for await (const row of reader) {
    keys.push({ className: row[1] as EC.FullClassNameDotNotation, id: row[0] as string });
  }
  const labels = await loadInstanceLabels({ imodelAccess, keys });
  return keys
    .map((key) => ({ key, label: labels.get(getInstanceKeyString(key)) || key.id }))
    .sort((lhs, rhs) => lhs.label.localeCompare(rhs.label));
}

/** Loads display labels of given instances. Labels of previously loaded instances stay available while loading. */
export function useInstanceLabels(props: {
  imodelAccess: IModelAccess;
  keys: ReadonlyArray<DeepReadonly<InstanceKey>>;
}): Map<string, string> {
  const { imodelAccess, keys } = props;
  const [labels, setLabels] = useState(() => new Map<string, string>());
  const missingKeys = useMemo(() => keys.filter((key) => !labels.has(getInstanceKeyString(key))), [keys, labels]);
  useEffect(() => {
    if (missingKeys.length === 0) {
      return undefined;
    }
    let cancelled = false;
    loadInstanceLabels({ imodelAccess, keys: missingKeys }).then(
      (loaded) => {
        if (cancelled) {
          return;
        }
        setLabels((prev) => {
          const next = new Map(prev);
          loaded.forEach((label, key) => next.set(key, label));
          // Remember instances without labels too, so they're not requested again.
          missingKeys.forEach((key) => !next.has(getInstanceKeyString(key)) && next.set(getInstanceKeyString(key), ""));
          return next;
        });
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [imodelAccess, missingKeys]);
  return labels;
}

/** Loads display labels of ECClasses, falling back to class names. Returns a map keyed by full class name. */
export function useClassLabels(props: {
  imodelAccess: IModelAccess;
  classNames: ReadonlyArray<EC.FullClassNameDotNotation>;
}): Map<string, string> {
  const { imodelAccess, classNames } = props;
  const [labels, setLabels] = useState(() => new Map<string, string>());
  const missingClassNames = useMemo(
    () => [...new Set(classNames)].filter((className) => !labels.has(className)),
    [classNames, labels],
  );
  useEffect(() => {
    if (missingClassNames.length === 0) {
      return undefined;
    }
    let cancelled = false;
    void Promise.all(
      missingClassNames.map(async (className) => {
        try {
          const ecClass = await getClass(imodelAccess, className);
          return [className, ecClass.label ?? ecClass.name] as const;
        } catch {
          return [className, parseFullClassName(className).className] as const;
        }
      }),
    ).then((loaded) => {
      if (!cancelled) {
        setLabels((prev) => new Map([...prev, ...loaded]));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [imodelAccess, missingClassNames]);
  return labels;
}
