/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useState } from "react";
import {
  Button,
  FormControl,
  FormControlLabel,
  FormLabel,
  IconButton,
  Popover,
  Radio,
  RadioGroup,
  Stack,
  Tooltip,
} from "@mui/material";
import { Icon } from "@stratakit/mui";

export type WidgetView = "changed" | "initial";
export type EditingMode = "off" | "on";

/** Experimental features that can be switched on and off in the widget. */
export interface WidgetSettings {
  view: WidgetView;
  editingMode: EditingMode;
}

export const DEFAULT_WIDGET_SETTINGS: WidgetSettings = { view: "changed", editingMode: "on" };

const settingsSvg = new URL("@stratakit/icons/settings.svg", import.meta.url).href;

/** A settings button that opens a popover for picking widget features. */
export function WidgetSettingsButton(props: {
  settings: WidgetSettings;
  onChange: (settings: WidgetSettings) => void;
  mockEditsCount?: number;
  onResetMockEdits?: () => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement>();
  return (
    <>
      <Tooltip title="Widget settings">
        <IconButton aria-label="Widget settings" size="small" onClick={(e) => setAnchor(e.currentTarget)}>
          <Icon href={settingsSvg} />
        </IconButton>
      </Tooltip>
      <Popover
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(undefined)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        <Stack className="ContentPropertiesWidget-settings">
          <FormControl>
            <FormLabel id="widget-view-label">View</FormLabel>
            <RadioGroup
              aria-labelledby="widget-view-label"
              value={props.settings.view}
              onChange={(_, value) => props.onChange({ ...props.settings, view: value as WidgetView })}
            >
              <FormControlLabel value="changed" control={<Radio />} label="Changed" />
              <FormControlLabel value="initial" control={<Radio />} label="Initial" />
            </RadioGroup>
          </FormControl>
          {props.settings.view === "changed" ? (
            <FormControl>
              <FormLabel id="widget-editing-label">Editing (mock)</FormLabel>
              <RadioGroup
                aria-labelledby="widget-editing-label"
                value={props.settings.editingMode}
                onChange={(_, value) => props.onChange({ ...props.settings, editingMode: value as EditingMode })}
              >
                <FormControlLabel value="off" control={<Radio />} label="Off" />
                <FormControlLabel value="on" control={<Radio />} label="On" />
              </RadioGroup>
            </FormControl>
          ) : null}
          {props.mockEditsCount && props.onResetMockEdits ? (
            <Button
              size="small"
              variant="outlined"
              onClick={() => {
                props.onResetMockEdits?.();
                setAnchor(undefined);
              }}
            >
              Reset mock edits ({props.mockEditsCount})
            </Button>
          ) : null}
        </Stack>
      </Popover>
    </>
  );
}
