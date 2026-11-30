/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { createClassBasedInstanceLabelSelectClauseFactory } from "./ClassBasedInstanceLabelSelectClauseFactory.js";
import {
  ALIAS_PREFIX,
  concatenate,
  createECInstanceIdSuffixSelectors,
  createInstanceNavigationPropertyIdSelector,
  createInstancePropertyValueSelector,
} from "./Utils.js";

import type { IInstanceLabelSelectClauseFactory } from "../InstanceLabelSelectClauseFactory.js";
import type { ECSchemaProvider } from "../Metadata.js";
import type { ClassBasedLabelSelectClause } from "./ClassBasedInstanceLabelSelectClauseFactory.js";

/**
 * Props for `createBisInstanceLabelSelectClauseFactory`.
 * @public
 */
interface BisInstanceLabelSelectClauseFactoryProps {
  imodelAccess: Pick<ECSchemaProvider, "classDerivesFrom">;
}

/**
 * Creates a label select clause according to BIS instance label rules.
 * @see https://www.itwinjs.org/presentation/advanced/defaultbisrules/#label-overrides
 * @public
 */
export function createBisInstanceLabelSelectClauseFactory(
  props: BisInstanceLabelSelectClauseFactoryProps,
): IInstanceLabelSelectClauseFactory {
  const clauses: ClassBasedLabelSelectClause[] = [];
  const factory = createClassBasedInstanceLabelSelectClauseFactory({ imodelAccess: props.imodelAccess, clauses });
  clauses.push(
    {
      className: "BisCore.GeometricElement",
      clause: async ({ classAlias, ...rest }) => `
        COALESCE(
          ${createInstancePropertyValueSelector(classAlias, "CodeValue")},
          ${concatenate(
            rest,
            [
              { selector: createInstancePropertyValueSelector(classAlias, "UserLabel") },
              ...createECInstanceIdSuffixSelectors(classAlias),
            ],
            `${createInstancePropertyValueSelector(classAlias, "UserLabel")} IS NOT NULL`,
          )}
        )
      `,
    },
    {
      className: "BisCore.Element",
      clause: async ({ classAlias }) => `
        COALESCE(
          ${createInstancePropertyValueSelector(classAlias, "UserLabel")},
          ${createInstancePropertyValueSelector(classAlias, "CodeValue")}
        )
      `,
    },
    {
      className: "BisCore.Model",
      clause: async ({ classAlias, ...rest }) => {
        const elementAlias = `${ALIAS_PREFIX}e`;
        return `(
        SELECT ${await factory.createSelectClause({ ...rest, classAlias: elementAlias, className: "BisCore.Element" })}
        FROM [bis].[Element] AS ${elementAlias}
        WHERE ${elementAlias}.[ECInstanceId] = ${createInstanceNavigationPropertyIdSelector(classAlias, "ModeledElement")}
      )`;
      },
    },
  );
  return factory;
}
