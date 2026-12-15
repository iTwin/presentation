/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from "vitest";
import { ECSql } from "@itwin/presentation-shared";
import {
  buildTargetQueryParts,
  createTargetFromClause,
  TARGET_FILTER_JOIN_ALIAS,
} from "../../../content/query/TargetQuery.js";

import type { ContentTarget } from "../../../content/ContentTarget.js";

describe("buildTargetQueryParts", () => {
  const primaryClass = "TestSchema.TestClass";
  const primaryClassSelector = ECSql.createClassSelector(primaryClass);

  it("selects the primary class for target without filters", () => {
    expect(buildTargetQueryParts({ primaryClass })).to.deep.equal({ primaryClassSelector, primaryClassAlias: "this" });
  });

  it("returns the IdSet binding and its IDs for instance ids", () => {
    const target: ContentTarget = { primaryClass, instanceIds: ["0x1", "0x2"] };
    expect(buildTargetQueryParts(target)).to.deep.equal({
      primaryClassSelector,
      primaryClassAlias: "this",
      instanceIds: { binding: TARGET_FILTER_JOIN_ALIAS, ids: new Set(["0x1", "0x2"]) },
      bindings: { [TARGET_FILTER_JOIN_ALIAS]: { type: "idset", value: ["0x1", "0x2"] } },
    });
  });

  it("builds where clause and bindings for instance filter", () => {
    const target: ContentTarget = {
      primaryClass,
      instanceFilter: { expression: "this.Area > :minArea", bindings: { minArea: { type: "double", value: 100 } } },
    };
    expect(buildTargetQueryParts(target)).to.deep.equal({
      primaryClassSelector,
      primaryClassAlias: "this",
      where: "[this].Area > :minArea",
      bindings: { minArea: { type: "double", value: 100 } },
    });
  });

  it("rewrites custom primary class aliases", () => {
    const target: ContentTarget = {
      primaryClass,
      instanceFilter: { expression: "x.Area > :minArea AND [x].Name = :name", primaryClassAlias: "x" },
    };
    expect(buildTargetQueryParts(target)).to.deep.equal({
      primaryClassSelector,
      primaryClassAlias: "this",
      where: "[this].Area > :minArea AND [this].Name = :name",
    });
  });

  it("suffixes the IdSet binding when a custom primary alias is given", () => {
    const target: ContentTarget = {
      primaryClass,
      instanceIds: ["0x1"],
      instanceFilter: { expression: "this.Area > :minArea", bindings: { minArea: { type: "double", value: 100 } } },
    };
    expect(buildTargetQueryParts(target, { primaryAlias: "other" })).to.deep.equal({
      primaryClassSelector,
      primaryClassAlias: "other",
      instanceIds: { binding: `${TARGET_FILTER_JOIN_ALIAS}_other`, ids: new Set(["0x1"]) },
      where: "[other].Area > :minArea",
      bindings: {
        [`${TARGET_FILTER_JOIN_ALIAS}_other`]: { type: "idset", value: ["0x1"] },
        minArea: { type: "double", value: 100 },
      },
    });
  });

  it("selects an exact narrower class", () => {
    const result = buildTargetQueryParts(
      { primaryClass },
      { primaryClassName: "TestSchema.DerivedClass", polymorphic: false },
    );
    expect(result).to.deep.equal({
      primaryClassSelector: "ONLY [TestSchema].[DerivedClass]",
      primaryClassAlias: "this",
    });
  });
});

describe("createTargetFromClause", () => {
  const source = { primaryClassSelector: "ONLY [TestSchema].[DerivedClass]", primaryClassAlias: "this" };

  it("selects from the primary class", () => {
    expect(createTargetFromClause(source)).to.equal("FROM ONLY [TestSchema].[DerivedClass] [this]");
  });

  it("starts from the target's IdSet", () => {
    expect(createTargetFromClause({ ...source, instanceIds: { binding: "ids", ids: new Set(["0x1"]) } })).to.equal(
      "FROM IdSet(:ids) [ids] CROSS JOIN ONLY [TestSchema].[DerivedClass] [this] ON [this].[ECInstanceId] = [ids].[id]",
    );
  });

  it("starts from the given IdSet binding", () => {
    expect(createTargetFromClause(source, "page")).to.equal(
      "FROM IdSet(:page) [page] CROSS JOIN ONLY [TestSchema].[DerivedClass] [this] ON [this].[ECInstanceId] = [page].[id]",
    );
  });
});
