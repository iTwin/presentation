/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import "./StrataKitPropertiesWidget.css";

import { useState } from "react";
import {
  Button,
  CircularProgress,
  FormControlLabel,
  IconButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Switch,
  Typography,
} from "@mui/material";
import { svgArrowLeft } from "@stratakit/icons/arrow-left";
import { svgBISElement } from "@stratakit/icons/bis-element";
import { svgCheckmark } from "@stratakit/icons/checkmark";
import { svgCursorClick } from "@stratakit/icons/cursor-click";
import { svgIModel } from "@stratakit/icons/imodel";
import { svgSettings } from "@stratakit/icons/settings";
import { Icon } from "@stratakit/mui";
import { useSavedChanges } from "./Editing";
import { getClassCounts } from "./ElementViews";
import { getInstanceKeyString } from "./InstanceLabels";
import { MainLayout } from "./layouts/MainLayout";
import { usePinnedProperties } from "./PinnedProperties";
import { getElementIModels, SIMULATED_IMODEL_NAME } from "./SimulatedIModel";
import { translate } from "./Translate";
import { usePersistedState, usePropertiesData } from "./UsePropertiesData";

import type { IModelConnection } from "@itwin/core-frontend";
import type { Key } from "./UsePropertiesData";

/**
 * A StrataKit-based properties widget prototype, backed by `@itwin/presentation-content`, for exploring how users
 * could access properties of the selection with fewer clicks. The properties are shown by the "Main" layout (see
 * `layouts/MainLayout.tsx`), under a header that tells what's selected:
 * - an identity header for the selected element(s), with an action for selecting an element opened from a link,
 * - related elements shown as links, that show the related element's properties in the panel, with a way back,
 * - owned aspects shown separately, and empty values hidden, unless "Show empty values" is on.
 * A bar on top switches test data for what the test iModel doesn't have, which isn't meant to be part of a real
 * properties widget.
 */
export function StrataKitPropertiesWidget({ imodel }: { imodel: IModelConnection }) {
  const [showEmptyValues, setShowEmptyValues] = usePersistedState("show-empty-values", false);
  const [sampleNestedValues, setSampleNestedValues] = usePersistedState("sample-nested-values", true);
  const [simulateOtherIModel, setSimulateOtherIModel] = usePersistedState("simulate-other-imodel", false);
  const data = usePropertiesData({ imodel, demoData: { sampleNestedValues, simulateOtherIModel } });
  const pinned = usePinnedProperties();

  // Committed changes are kept here, so that they're shown whenever their elements are selected again.
  const savedChanges = useSavedChanges();
  const { status, viewVersion } = data;
  const renderBody = () => {
    switch (status.kind) {
      case "over-limit":
        return <Message>{translate("too-many-elements-selected")}</Message>;
      case "error":
        return (
          <Message>
            <Typography variant="body-sm" color="error">
              {status.error instanceof Error ? status.error.message : String(status.error)}
            </Typography>
            <Button size="small" onClick={status.reload}>
              {translate("reload")}
            </Button>
          </Message>
        );
      case "no-selection":
        return <Message>{translate("no-elements-selected")}</Message>;
      case "loading":
        return (
          <Message>
            <CircularProgress size={24} aria-label={translate("loading")} />
          </Message>
        );
      case "ready": {
        return (
          <MainLayout
            // The layout's state (expansion, filter, edits) resets for properties of other elements.
            key={viewVersion}
            title={getSelectionTitle({
              instanceKeys: status.viewModel.instanceKeys,
              instanceLabels: data.instanceLabels,
              classLabels: data.classLabels,
            })}
            viewModel={status.viewModel}
            content={status.content}
            loader={data.loader}
            hideEmptyValues={!showEmptyValues}
            instanceLabels={data.instanceLabels}
            classLabels={data.classLabels}
            getIModelName={data.getIModelName}
            pinned={pinned}
            onShowProperties={data.showProperties}
            onSelectInstance={data.selectInstance}
            onSelectInstances={data.selectInstances}
            savedChanges={savedChanges}
          />
        );
      }
    }
  };

  const { navigationStack } = data;
  const currentInstance = navigationStack.length > 0 ? navigationStack[navigationStack.length - 1] : undefined;
  return (
    <div className="StrataKitPropertiesWidget">
      <ExperimentBar
        sampleNestedValues={sampleNestedValues}
        onSampleNestedValuesChange={setSampleNestedValues}
        simulateOtherIModel={simulateOtherIModel}
        onSimulateOtherIModelChange={setSimulateOtherIModel}
      />
      {status.kind === "ready" ? (
        <Header
          getIModelName={data.getIModelName}
          instanceKeys={status.viewModel.instanceKeys}
          instanceLabels={data.instanceLabels}
          classLabels={data.classLabels}
          previousInstance={navigationStack.length > 1 ? navigationStack[navigationStack.length - 2] : undefined}
          canGoBack={navigationStack.length > 0}
          onGoBack={data.goBack}
          onSelect={currentInstance ? () => data.selectInstance(currentInstance) : undefined}
          settingsMenu={<SettingsMenu showEmptyValues={showEmptyValues} onShowEmptyValuesChange={setShowEmptyValues} />}
        />
      ) : null}
      <div className="StrataKitPropertiesWidget-body">{renderBody()}</div>
    </div>
  );
}

function getSelectionTitle(props: {
  instanceKeys: Key[];
  instanceLabels: Map<string, string>;
  classLabels: Map<string, string>;
}): string {
  const { instanceKeys, instanceLabels, classLabels } = props;
  return instanceKeys.length === 1
    ? instanceLabels.get(getInstanceKeyString(instanceKeys[0])) || classLabels.get(instanceKeys[0].className) || ""
    : translate("elements-count", { number: `${instanceKeys.length}` });
}

/**
 * Switches test data for what the test iModel doesn't have: struct and array values, and an element of another iModel.
 * Not meant to be part of a real properties widget.
 */
function ExperimentBar(props: {
  sampleNestedValues: boolean;
  onSampleNestedValuesChange: (enabled: boolean) => void;
  simulateOtherIModel: boolean;
  onSimulateOtherIModelChange: (enabled: boolean) => void;
}) {
  const renderSwitch = (checked: boolean, onChange: (checked: boolean) => void, label: string, title: string) => (
    <FormControlLabel
      className="StrataKitPropertiesWidget-experimentSwitch"
      control={<Switch checked={checked} onChange={(e) => onChange(e.target.checked)} />}
      label={
        <Typography variant="caption-md" color="textSecondary" title={title}>
          {label}
        </Typography>
      }
    />
  );
  return (
    <div className="StrataKitPropertiesWidget-experimentBar">
      {renderSwitch(
        props.sampleNestedValues,
        props.onSampleNestedValuesChange,
        translate("experiments.sample-values"),
        translate("experiments.sample-values-description"),
      )}
      {renderSwitch(
        props.simulateOtherIModel,
        props.onSimulateOtherIModelChange,
        translate("experiments.other-imodel"),
        translate("experiments.other-imodel-description", { name: SIMULATED_IMODEL_NAME }),
      )}
    </div>
  );
}

function Header(props: {
  getIModelName: (key: Key) => string;
  instanceKeys: Key[];
  instanceLabels: Map<string, string>;
  classLabels: Map<string, string>;
  previousInstance?: Key;
  canGoBack: boolean;
  onGoBack: () => void;
  onSelect?: () => void;
  settingsMenu: React.ReactNode;
}) {
  const { getIModelName, instanceKeys, instanceLabels, classLabels, previousInstance, canGoBack } = props;
  const { onGoBack, onSelect } = props;
  const isSingle = instanceKeys.length === 1;
  const classNames = [...new Set(instanceKeys.map((key) => key.className))];
  const title = getSelectionTitle({ instanceKeys, instanceLabels, classLabels });
  const subtitle = isSingle
    ? (classLabels.get(instanceKeys[0].className) ?? "")
    : classNames.length === 1
      ? (classLabels.get(classNames[0]) ?? "")
      : translate("classes-count", { number: `${classNames.length}` });
  // Elements of different classes are counted by class, and the list of them is in the tooltip, like for iModels.
  const subtitleTitle =
    classNames.length > 1
      ? [...getClassCounts(instanceKeys)]
          .map(([className, count]) =>
            translate("class-elements-count", { class: classLabels.get(className) ?? className, number: `${count}` }),
          )
          .join("\n")
      : subtitle;
  // Elements of different iModels are counted by iModel, and the list of them is in the tooltip.
  const imodels = getElementIModels(instanceKeys, getIModelName);
  const imodelText =
    imodels.length === 1 ? imodels[0].name : translate("imodels-count", { number: `${imodels.length}` });
  const imodelTitle =
    imodels.length === 1
      ? translate("source-imodel", { name: imodels[0].name })
      : imodels.map(({ name, count }) => translate("imodel-elements-count", { name, number: `${count}` })).join("\n");
  const backLabel = previousInstance
    ? translate("back-to", { label: instanceLabels.get(getInstanceKeyString(previousInstance)) ?? "" })
    : translate("back-to-selection");

  return (
    <div className="StrataKitPropertiesWidget-header">
      {canGoBack ? (
        <IconButton size="small" label={backLabel} onClick={onGoBack}>
          <Icon href={svgArrowLeft} />
        </IconButton>
      ) : (
        <Icon href={svgBISElement} size="large" className="StrataKitPropertiesWidget-headerIcon" />
      )}
      <div className="StrataKitPropertiesWidget-identity">
        <Typography variant="body-md" render={<h2 />} className="StrataKitPropertiesWidget-title" title={title}>
          {title}
        </Typography>
        <div className="StrataKitPropertiesWidget-subtitle">
          <Typography
            variant="body-sm"
            color="textSecondary"
            className="StrataKitPropertiesWidget-ellipsis"
            title={subtitleTitle}
          >
            {subtitle}
          </Typography>
          <span className="StrataKitPropertiesWidget-source" title={imodelTitle}>
            <Icon href={svgIModel} />
            <Typography variant="body-sm" color="textSecondary" className="StrataKitPropertiesWidget-ellipsis">
              {imodelText}
            </Typography>
          </span>
        </div>
      </div>
      <div className="StrataKitPropertiesWidget-headerActions">
        {onSelect ? (
          <IconButton size="small" label={translate("select-instance")} onClick={onSelect}>
            <Icon href={svgCursorClick} />
          </IconButton>
        ) : null}
        {props.settingsMenu}
      </div>
    </div>
  );
}

/** The header's menu of view options, which has only "Show empty values", as other options are app configuration. */
function SettingsMenu(props: { showEmptyValues: boolean; onShowEmptyValuesChange: (show: boolean) => void }) {
  const { showEmptyValues, onShowEmptyValuesChange } = props;
  const [anchor, setAnchor] = useState<HTMLElement>();
  return (
    <>
      <IconButton
        size="small"
        label={translate("settings.label")}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(e.currentTarget)}
      >
        <Icon href={svgSettings} />
      </IconButton>
      <Menu
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(undefined)}
        slotProps={{ list: { dense: true } }}
      >
        <MenuItem
          role="menuitemcheckbox"
          aria-checked={showEmptyValues}
          selected={showEmptyValues}
          onClick={() => onShowEmptyValuesChange(!showEmptyValues)}
        >
          <ListItemIcon>{showEmptyValues ? <Icon href={svgCheckmark} /> : null}</ListItemIcon>
          <ListItemText>{translate("settings.show-empty-values")}</ListItemText>
        </MenuItem>
      </Menu>
    </>
  );
}

function Message({ children }: { children: React.ReactNode }) {
  return (
    <div className="StrataKitPropertiesWidget-message">
      {typeof children === "string" ? (
        <Typography variant="body-sm" color="textSecondary">
          {children}
        </Typography>
      ) : (
        children
      )}
    </div>
  );
}
