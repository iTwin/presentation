/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import "../stratakit-properties-widget/StrataKitPropertiesWidget.css";

import { useEffect, useMemo, useRef, useState } from "react";
import { FormControlLabel, IconButton, Switch, Typography } from "@mui/material";
import { svgArrowLeft } from "@stratakit/icons/arrow-left";
import { svgGlobe } from "@stratakit/icons/globe";
import { svgIModel } from "@stratakit/icons/imodel";
import { svgMap } from "@stratakit/icons/map";
import { svgRealityMesh } from "@stratakit/icons/reality-mesh";
import { svgScene } from "@stratakit/icons/scene";
import { Icon } from "@stratakit/mui";
import { useEditSession, useSavedChanges, withSavedValues } from "../stratakit-properties-widget/Editing";
import { getInstanceKeyString } from "../stratakit-properties-widget/InstanceLabels";
import { PropertyList } from "../stratakit-properties-widget/PropertyList";
import { FilterField, usePropertyListState } from "../stratakit-properties-widget/PropertyListState";
import { translate } from "../stratakit-properties-widget/Translate";
import { usePersistedState } from "../stratakit-properties-widget/UsePropertiesData";
import { SAMPLE_SCENE } from "./SampleScene";
import {
  createResourceCategories,
  createSceneCategories,
  getCommittedValue,
  getResourceKey,
  getResources,
  getSceneKey,
  NAME_PROPERTY,
  RESOURCE_CLASS,
} from "./SceneViewModel";

import type { EditorValue, SavedChanges } from "../stratakit-properties-widget/Editing";
import type { PropertyCategoryModel } from "../stratakit-properties-widget/PropertiesViewModel";
import type { PropertyListHandle } from "../stratakit-properties-widget/PropertyList";
import type { Key } from "../stratakit-properties-widget/UsePropertiesData";
import type { SceneResource } from "./SampleScene";

const RESOURCE_ICONS: Record<SceneResource["data"]["class"], string> = {
  iModels: svgIModel,
  RealityData: svgRealityMesh,
  Cesium: svgGlobe,
  GeographicInformationSystem: svgMap,
};

const NO_INSTANCE_LABELS = new Map<string, string>();

/**
 * An example of the StrataKit properties panel showing a scene of the iTwin Platform, rather than iModel elements, to
 * try out one panel for the different properties panels of apps (appui#1564): the scene's own properties, its layers
 * with links to their resources, and display settings; and a resource's information and settings, opened from its link,
 * with Back. The list, search, the "Edit" switch, changes applied right away, and errors are the same as for elements.
 * The test app can't call the Scenes API, so it shows a sample scene (see `SampleScene.ts`).
 */
export function StrataKitScenePanel() {
  const scene = SAMPLE_SCENE;
  // Committed changes, kept while moving between the scene and its resources.
  const savedChanges = useSavedChanges();
  const saved = savedChanges.values;
  const [resourceId, setResourceId] = useState<string>();
  const resource = getResources(scene).find((candidate) => candidate.id === resourceId);
  const sceneKey = getSceneKey(scene);
  const sceneName = getName(saved, sceneKey, scene.displayName);
  const objectKey = resource ? getResourceKey(resource) : sceneKey;
  const categories = useMemo(
    () => (resource ? createResourceCategories(scene, resource) : createSceneCategories(scene, saved)),
    [scene, resource, saved],
  );
  const title = resource ? getName(saved, objectKey, resource.displayName) : sceneName;
  return (
    <div className="StrataKitPropertiesWidget">
      <div className="StrataKitPropertiesWidget-header">
        {resource ? (
          <IconButton
            size="small"
            label={translate("back-to", { label: sceneName })}
            onClick={() => setResourceId(undefined)}
          >
            <Icon href={svgArrowLeft} />
          </IconButton>
        ) : (
          <Icon href={svgScene} size="large" className="StrataKitPropertiesWidget-headerIcon" />
        )}
        <div className="StrataKitPropertiesWidget-identity">
          <Typography variant="body-md" render={<h2 />} className="StrataKitPropertiesWidget-title" title={title}>
            {title}
          </Typography>
          <span className="StrataKitPropertiesWidget-source">
            <Icon href={resource ? RESOURCE_ICONS[resource.data.class] : svgScene} />
            <Typography variant="body-sm" color="textSecondary" className="StrataKitPropertiesWidget-ellipsis">
              {resource
                ? translate("scene-panel.resource-in-scene", {
                    kind: translate(`scene-panel.resource-${resource.data.class}`),
                    scene: sceneName,
                  })
                : translate("scene-panel.scene-of-itwin", { itwin: scene.iTwinName })}
            </Typography>
          </span>
        </div>
      </div>
      <div className="StrataKitPropertiesWidget-body">
        <ObjectProperties
          // The list's state (search, expansion, typed in values) resets for another scene object.
          key={getInstanceKeyString(objectKey)}
          label={title}
          objectKey={objectKey}
          categories={categories}
          savedChanges={savedChanges}
          onOpenResource={setResourceId}
        />
      </div>
    </div>
  );
}

/** Properties of the scene, or of a resource, with search and the "Edit" switch, like properties of elements. */
function ObjectProperties(props: {
  label: string;
  objectKey: Key;
  categories: PropertyCategoryModel[];
  savedChanges: SavedChanges;
  onOpenResource: (resourceId: string) => void;
}) {
  const { label, objectKey, savedChanges, onOpenResource } = props;
  const listState = usePropertyListState();
  const elementKeys = useMemo(() => [objectKey], [objectKey]);
  const session = useEditSession({ elementKeys, saved: savedChanges });
  const [isEditing, setIsEditing] = usePersistedState("scene-panel-editing", false);
  const listRef = useRef<PropertyListHandle>(null);
  // A value to edit, once its field is shown, when editing is started from a value, e.g. by double-clicking it.
  const pendingEditPinId = useRef<string>(undefined);
  useEffect(() => {
    if (isEditing && pendingEditPinId.current !== undefined) {
      listRef.current?.revealRow(pendingEditPinId.current);
      pendingEditPinId.current = undefined;
    }
  }, [isEditing]);
  const categories = useMemo(
    () => withSavedValues({ categories: props.categories, savedValues: session.savedValues, elementKeys }),
    [props.categories, session.savedValues, elementKeys],
  );
  return (
    <>
      <div className="StrataKitPropertiesWidget-toolbar">
        <FilterField
          value={listState.filter}
          onChange={listState.changeFilter}
          placeholder={translate("find-property-placeholder")}
        />
        <FormControlLabel
          className="StrataKitPropertiesWidget-editSwitch"
          control={
            <Switch
              checked={isEditing}
              onChange={(e) => {
                // Typed in values are committed as their field loses focus, so only invalid ones are dropped.
                if (!e.target.checked) {
                  session.cancelAll();
                }
                setIsEditing(e.target.checked);
              }}
            />
          }
          label={translate("edit-mode")}
        />
      </div>
      <PropertyList
        label={label}
        categories={categories}
        filter={listState.deferredFilter}
        hideEmptyValues
        expansion={listState.expansion}
        onExpansionChange={listState.onExpansionChange}
        instanceLabels={NO_INSTANCE_LABELS}
        onShowProperties={(key) => key.className === RESOURCE_CLASS && onOpenResource(key.id)}
        editSession={isEditing ? session : undefined}
        onStartEditing={(pinId) => {
          pendingEditPinId.current = pinId;
          setIsEditing(true);
        }}
        handleRef={listRef}
      />
      {/* Errors are announced, as their fields aren't focused anymore when they show (see `EditSession.commit`). */}
      <div className="StrataKitPropertiesWidget-visuallyHidden" role="status">
        {session.announcement ? <span key={session.announcement.id}>{session.announcement.text}</span> : null}
      </div>
    </>
  );
}

function getName(saved: ReadonlyMap<string, EditorValue>, key: Key, original: string) {
  const name = getCommittedValue(saved, key, NAME_PROPERTY, original);
  return typeof name === "string" && name ? name : original;
}
