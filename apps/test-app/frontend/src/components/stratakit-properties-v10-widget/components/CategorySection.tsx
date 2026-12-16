/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import Typography from "@mui/material/Typography";
import { Icon } from "@stratakit/mui";
import { HighlightText } from "./HighlightText";
import { PropertyRow } from "./PropertyRow";

import svgChevronRight from "@stratakit/icons/chevron-right.svg";

import type { DisplayCategory } from "../model/types";

interface CategorySectionProps {
  readonly category: DisplayCategory;
  readonly depth: number;
  readonly isExpanded: (categoryId: string, defaultOpen: boolean) => boolean;
  readonly onToggleCategory: (categoryId: string, currentlyOpen: boolean) => void;
  readonly isMultiIModel: boolean;
  readonly searchQuery: string;
  readonly onInspectElement: (elementId: string) => void;
  readonly onAnnounce: (message: string) => void;
}

export function CategorySection({
  category,
  depth,
  isExpanded,
  onToggleCategory,
  isMultiIModel,
  searchQuery,
  onInspectElement,
  onAnnounce,
}: CategorySectionProps) {
  const open = isExpanded(category.id, category.defaultOpen);
  const nested = depth > 0;
  const headingId = `pi2-cat-heading-${category.id}`;
  const regionId = `pi2-cat-region-${category.id}`;
  const hasSearch = searchQuery.trim().length > 0;

  return (
    <section className={nested ? "pi2-subcategory" : "pi2-category"} aria-labelledby={headingId}>
      <button
        id={headingId}
        type="button"
        className={`pi2-category-header${nested ? " pi2-category-header--nested" : ""}`}
        aria-expanded={open}
        aria-controls={regionId}
        onClick={() => onToggleCategory(category.id, open)}
      >
        <span className="pi2-category-title-wrap">
          <Typography
            variant={nested ? "caption-lg" : "subtitle-sm"}
            render={nested ? <h4 /> : <h3 />}
            className="pi2-truncate"
            style={{ margin: 0 }}
          >
            <HighlightText text={category.title} query={searchQuery} />
          </Typography>
          {hasSearch ? (
            <Typography variant="caption-sm" color="textTertiary" className="pi2-value-tabular">
              {category.totalPropertyCount}
            </Typography>
          ) : null}
        </span>

        <span className="pi2-category-chevron" data-expanded={open}>
          <Icon href={svgChevronRight} />
        </span>
      </button>

      {open ? (
        <div id={regionId} className={nested ? undefined : "pi2-category-content"}>
          {category.rows.length > 0 ? (
            <div className="pi2-rows">
              {category.rows.map((row) => (
                <PropertyRow
                  key={row.id}
                  row={row}
                  nested={nested}
                  isMultiIModel={isMultiIModel}
                  searchQuery={searchQuery}
                  onInspectElement={onInspectElement}
                  onAnnounce={onAnnounce}
                />
              ))}
            </div>
          ) : null}

          {category.subcategories.length > 0 ? (
            <div className="pi2-subcategory-list">
              {category.subcategories.map((sub) => (
                <CategorySection
                  key={sub.id}
                  category={sub}
                  depth={depth + 1}
                  isExpanded={isExpanded}
                  onToggleCategory={onToggleCategory}
                  isMultiIModel={isMultiIModel}
                  searchQuery={searchQuery}
                  onInspectElement={onInspectElement}
                  onAnnounce={onAnnounce}
                />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
