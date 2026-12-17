/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from "vitest";
import {
  buildTargetQueryParts,
  createTargetFromClause,
  TARGET_FILTER_JOIN_ALIAS,
} from "../../../content/query/TargetQuery.js";

import type { ContentTarget } from "../../../content/ContentTarget.js";

const primaryClass = "TestSchema.TestClass";
const defaultSource = { primaryClassName: primaryClass, only: false, primaryClassAlias: "this" } as const;

describe("buildTargetQueryParts", () => {
  it("selects the primary class for target without filters", () => {
    expect(buildTargetQueryParts({ primaryClass })).to.deep.equal({ source: defaultSource });
  });

  it("returns the IdSet binding and its IDs for instance ids", () => {
    const target: ContentTarget = { primaryClass, instanceIds: ["0x1", "0x2"] };
    expect(buildTargetQueryParts(target)).to.deep.equal({
      source: { ...defaultSource, instanceIds: { binding: TARGET_FILTER_JOIN_ALIAS, ids: new Set(["0x1", "0x2"]) } },
      bindings: { [TARGET_FILTER_JOIN_ALIAS]: { type: "idset", value: ["0x1", "0x2"] } },
    });
  });

  it("builds where clause and bindings for instance filter", () => {
    const target: ContentTarget = {
      primaryClass,
      instanceFilter: { expression: "this.Area > :minArea", bindings: { minArea: { type: "double", value: 100 } } },
    };
    expect(buildTargetQueryParts(target)).to.deep.equal({
      source: defaultSource,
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
      source: defaultSource,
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
      source: {
        ...defaultSource,
        primaryClassAlias: "other",
        instanceIds: { binding: `${TARGET_FILTER_JOIN_ALIAS}_other`, ids: new Set(["0x1"]) },
      },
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
      source: { primaryClassName: "TestSchema.DerivedClass", only: true, primaryClassAlias: "this" },
    });
  });
});

describe("createTargetFromClause", () => {
  it("selects from the primary class polymorphically by default", () => {
    expect(createTargetFromClause(defaultSource)).to.equal("FROM [TestSchema].[TestClass] [this]");
  });

  it("excludes subclasses for an exact source", () => {
    expect(createTargetFromClause({ ...defaultSource, only: true })).to.equal(
      "FROM ONLY [TestSchema].[TestClass] [this]",
    );
  });

  it("starts from the target's IdSet", () => {
    expect(
      createTargetFromClause({ ...defaultSource, instanceIds: { binding: "ids", ids: new Set(["0x1"]) } }),
    ).to.equal(
      "FROM IdSet(:ids) [ids] CROSS JOIN [TestSchema].[TestClass] [this] ON [this].[ECInstanceId] = [ids].[id]",
    );
  });

  it("starts from the given IdSet binding", () => {
    expect(createTargetFromClause({ ...defaultSource, only: true }, "page")).to.equal(
      "FROM IdSet(:page) [page] CROSS JOIN ONLY [TestSchema].[TestClass] [this] ON [this].[ECInstanceId] = [page].[id]",
    );
  });
});
