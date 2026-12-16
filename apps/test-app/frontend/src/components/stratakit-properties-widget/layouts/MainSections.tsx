/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useId } from "react";
import { Chip, IconButton, Typography } from "@mui/material";
import { svgStar, svgStarFilled } from "@stratakit/icons/star";
import { Icon } from "@stratakit/mui";
import { getInstanceKeyString } from "../InstanceLabels";
import { getPinId, PropertyValue } from "../PropertyList";
import { translate } from "../Translate";

import type { PropertyRowModel } from "../PropertiesViewModel";
import type { Key } from "../UsePropertiesData";
import type { LayoutProps } from "./LayoutProps";

/*
 * Sections above the property list of the "Main" layout: pinned properties, and related elements.
 */

/** A titled section above the property list. */
export function SummarySection(props: { title: string; description?: string; children: React.ReactNode }) {
  const titleId = useId();
  return (
    <section className="StrataKitPropertiesWidget-summarySection" aria-labelledby={titleId}>
      <Typography id={titleId} variant="body-sm" render={<h3 />} className="StrataKitPropertiesWidget-sectionTitle">
        {props.title}
      </Typography>
      {props.description ? (
        <Typography variant="caption-md" color="textSecondary">
          {props.description}
        </Typography>
      ) : null}
      {props.children}
    </section>
  );
}

/** A short, non-virtualized list of label and value pairs, each with a pin toggle, or another action. */
export function CompactRows(
  props: LayoutProps & { rows: PropertyRowModel[]; renderAction?: (row: PropertyRowModel) => React.ReactNode },
) {
  const { rows, pinned, instanceLabels, onShowProperties, renderAction } = props;
  if (rows.length === 0) {
    return (
      <Typography variant="body-sm" color="textSecondary">
        {translate("no-pinned-properties")}
      </Typography>
    );
  }
  return (
    <dl className="StrataKitPropertiesWidget-compactRows">
      {rows.map((row) => {
        const pinId = getPinId(row);
        const isPinned = pinned.ids.has(pinId);
        return (
          <div key={row.id} className="StrataKitPropertiesWidget-compactRow">
            <dt className="StrataKitPropertyList-label" title={row.label}>
              {row.label}
            </dt>
            <dd className="StrataKitPropertyList-valueCell">
              <PropertyValue
                value={row.value}
                filter=""
                instanceLabels={instanceLabels}
                instanceKey={row.instanceKey}
                rowLabel={row.label}
                onShowProperties={onShowProperties}
              />
              {renderAction ? (
                renderAction(row)
              ) : (
                <IconButton
                  size="small"
                  className="StrataKitPropertiesWidget-pinToggle"
                  label={translate(isPinned ? "unpin" : "pin")}
                  aria-pressed={isPinned}
                  onClick={() => pinned.toggle(pinId)}
                >
                  <Icon href={isPinned ? svgStarFilled : svgStar} />
                </IconButton>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/**
 * Elements related to the selection in other ways than through its properties, as chips that show the related
 * element's properties. Elements that properties point to, e.g. the model and category, are links in their rows.
 */
export function RelatedChips(props: LayoutProps) {
  const { instanceLabels, onShowProperties } = props;
  const chips: Array<{ id: string; label: string; roleLabel: string; key: Key }> = [];
  for (const row of props.viewModel.relatedElements) {
    if (row.value.kind === "instances") {
      for (const key of row.value.keys) {
        const keyString = getInstanceKeyString(key);
        chips.push({
          id: `${row.id}/${keyString}`,
          label: `${row.label}: ${instanceLabels.get(keyString) || key.id}`,
          roleLabel: row.label,
          key,
        });
      }
    }
  }
  if (chips.length === 0) {
    return null;
  }
  return (
    <SummarySection title={translate("related-elements")}>
      <div className="StrataKitPropertiesWidget-chips">
        {chips.map((chip) => (
          <Chip
            key={chip.id}
            size="small"
            label={chip.label}
            onClick={() => onShowProperties(chip.key, chip.roleLabel)}
          />
        ))}
      </div>
    </SummarySection>
  );
}
