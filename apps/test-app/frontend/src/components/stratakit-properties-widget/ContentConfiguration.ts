/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { createIModelContentConfiguration, defineIModelFieldsProvider } from "@itwin/presentation-content";

import type { ContentConfiguration } from "@itwin/presentation-content";
import type { ECSchemaProvider, ECSqlQueryExecutor } from "@itwin/presentation-shared";

/** ID of the fields provider in the default iModel content configuration, that contributes owned aspect fields. */
const BIS_CORE_ASPECTS_PROVIDER_ID = "biscore-aspects_v1";

/**
 * Creates the default iModel content configuration, except that owned aspect properties are shown as properties of
 * related aspect instances, placing them into categories of their own, rather than as if they belonged to the element.
 */
export async function createPropertiesContentConfiguration(props: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
}): Promise<ContentConfiguration> {
  const config = await createIModelContentConfiguration({ imodelAccess: props.imodelAccess });
  return {
    ...config,
    imodelFieldsProviders: config.imodelFieldsProviders?.map((provider) =>
      provider.id === BIS_CORE_ASPECTS_PROVIDER_ID
        ? defineIModelFieldsProvider({
            ...provider,
            // A different ID, so that its content isn't mixed up with content of the default provider.
            id: "test-app-separate-aspects_v1",
            async getContribution(contributionProps) {
              const contribution = await provider.getContribution(contributionProps);
              return contribution
                ? {
                    ...contribution,
                    relatedProperties: contribution.relatedProperties?.map((declaration) => ({
                      ...declaration,
                      relationshipMeaning: "relatedInstance",
                    })),
                  }
                : undefined;
            },
          })
        : provider,
    ),
  };
}
