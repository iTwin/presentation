/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IModelApp } from "@itwin/core-frontend";
import { getNavigationRoleLabels, loadBisCoreRelatedElements } from "@itwin/presentation-content";
import {
  createDefaultValueFormatter,
  createIModelInstanceLabelSelectClauseFactory,
  formatConcatenatedValue,
} from "@itwin/presentation-shared";

import type { IModelConnection } from "@itwin/core-frontend";
import type { DirectNavigationLink, RelatedElementsData } from "@itwin/presentation-content";
import type { Content } from "@itwin/presentation-content-react";
import type {
  DeepReadonly,
  ECSchemaProvider,
  ECSqlQueryExecutor,
  InstanceKey,
  NavigationValue,
  Value,
  ValueDescriptor,
} from "@itwin/presentation-shared";

const labelFormatter = createDefaultValueFormatter();

export interface UseRelatedElementsProps {
  enabled: boolean;
  targetKey: DeepReadonly<InstanceKey> | undefined;
  content: Content | undefined;
  imodel: IModelConnection;
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor & { imodelKey: string };
}

export interface RelatedElementsState {
  data: RelatedElementsData | undefined;
  count: number | undefined;
  error: unknown;
  isLoading: boolean;
  revision: number;
  retry: () => void;
}

/**
 * Lazily loads BisCore related-element groups for a single displayed element only when `enabled` is true
 * (e.g. when the Relationships tab is active), caching the result per `(imodel, content, retryToken)`.
 */
export function useRelatedElements(props: UseRelatedElementsProps): RelatedElementsState {
  const { enabled, targetKey, content, imodel, imodelAccess } = props;
  const labelFactory = useMemo(() => createIModelInstanceLabelSelectClauseFactory({ imodelAccess }), [imodelAccess]);

  const [state, setState] = useState<{
    imodel?: IModelConnection;
    content?: Content;
    retryToken?: number;
    revision: number;
    data?: RelatedElementsData;
    count?: number;
    error?: unknown;
  }>({ revision: 0 });

  const [retryToken, setRetryToken] = useState(0);
  const activeLoadRef = useRef<{ imodel: IModelConnection; content: Content; retryToken: number } | undefined>(
    undefined,
  );
  const unmountedRef = useRef(false);

  const retry = useCallback(() => {
    activeLoadRef.current = undefined;
    setState((prev) => ({ revision: prev.revision }));
    setRetryToken((token) => token + 1);
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      activeLoadRef.current = undefined;
    };
  }, []);

  useEffect(() => {
    if (!enabled || !targetKey || !content || content.items.length !== 1) {
      return;
    }
    if (
      activeLoadRef.current?.imodel === imodel &&
      activeLoadRef.current.content === content &&
      activeLoadRef.current.retryToken === retryToken
    ) {
      return;
    }

    activeLoadRef.current = { imodel, content, retryToken };
    const isCurrent = () =>
      !unmountedRef.current &&
      activeLoadRef.current?.imodel === imodel &&
      activeLoadRef.current.content === content &&
      activeLoadRef.current.retryToken === retryToken;

    const target: InstanceKey = { className: targetKey.className, id: targetKey.id };
    const linksLabel = IModelApp.localization.getLocalizedString("Sample:property-grid.links", {
      defaultValue: "Links",
    });

    void (async () => {
      const roleLabels = await getNavigationRoleLabels(imodelAccess, content.descriptor);
      const directLinks = await extractDirectNavigationLinks(content, roleLabels);
      return loadBisCoreRelatedElements({ target, imodelAccess, linksLabel, labelFactory, directLinks });
    })().then(
      (data) => {
        if (!isCurrent()) {
          return;
        }
        setState((prev) => ({
          imodel,
          content,
          retryToken,
          data,
          count: data.totalCount,
          revision: prev.revision + 1,
        }));
      },
      (error: unknown) => {
        if (!isCurrent()) {
          return;
        }
        setState((prev) => ({ imodel, content, retryToken, error, revision: prev.revision + 1 }));
      },
    );
  }, [enabled, targetKey, content, imodel, imodelAccess, labelFactory, retryToken]);

  const canLoad = Boolean(enabled && targetKey && content && content.items.length === 1);
  const isMatched = Boolean(
    content && state.imodel === imodel && state.content === content && state.retryToken === retryToken,
  );

  return {
    data: isMatched ? state.data : undefined,
    count: isMatched ? state.count : undefined,
    error: isMatched ? state.error : undefined,
    isLoading: canLoad && !isMatched,
    revision: state.revision,
    retry,
  };
}

/** Extracts populated direct navigation links from `Content` without depending on AppUI `PropertyData`. */
async function extractDirectNavigationLinks(
  content: Content,
  roleLabels: ReadonlyMap<string, string>,
): Promise<DirectNavigationLink[]> {
  const item = content.items[0];
  const links: DirectNavigationLink[] = [];

  const collectValue = async (
    value: DeepReadonly<Value>,
    type: DeepReadonly<ValueDescriptor>,
    roleLabel: string,
  ): Promise<void> => {
    if (value === undefined) {
      return;
    }

    switch (type.kind) {
      case "navigation": {
        if (Array.isArray(value)) {
          for (const element of value) {
            await collectValue(element as DeepReadonly<Value>, type, roleLabel);
          }
          return;
        }
        const navigation = value as DeepReadonly<NavigationValue>;
        if (navigation.key.id && navigation.key.className) {
          const displayValue = await formatConcatenatedValue({
            value: navigation.label as NavigationValue["label"],
            valueFormatter: labelFormatter,
          });
          links.push({
            key: { className: navigation.key.className, id: navigation.key.id },
            displayValue: displayValue || navigation.key.id,
            roleLabel,
          });
        }
        return;
      }
      case "array": {
        if (!Array.isArray(value)) {
          return;
        }
        for (const element of value) {
          await collectValue(element as DeepReadonly<Value>, type.elementType, roleLabel);
        }
        return;
      }
      case "struct": {
        if (Array.isArray(value)) {
          for (const element of value) {
            await collectValue(element as DeepReadonly<Value>, type, roleLabel);
          }
          return;
        }
        if (typeof value !== "object") {
          return;
        }
        const struct = value as DeepReadonly<Record<string, Value>>;
        for (const member of type.members) {
          await collectValue(struct[member.name], member.type, member.label);
        }
        return;
      }
      case "primitive":
        return;
    }
  };

  for (const field of Object.values(content.descriptor.fields)) {
    if (field.hidden || (field.kind === "property" && field.related?.deferred)) {
      continue;
    }
    const rawValue = item.values[field.id];
    if (rawValue === undefined) {
      continue;
    }
    const roleLabel = roleLabels.get(field.id) ?? field.label;
    await collectValue(rawValue, field.type, roleLabel);
  }

  return links;
}
