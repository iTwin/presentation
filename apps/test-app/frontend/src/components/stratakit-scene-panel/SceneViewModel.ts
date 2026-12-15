/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { findSavedValue } from "../stratakit-properties-widget/Editing";
import { getInstanceKeyString } from "../stratakit-properties-widget/InstanceLabels";
import { formatNumber } from "../stratakit-properties-widget/Numbers";
import { translate } from "../stratakit-properties-widget/Translate";

import type { EditorValue } from "../stratakit-properties-widget/Editing";
import type { NumberFormat } from "../stratakit-properties-widget/Numbers";
import type { PropertyCategoryModel, PropertyRowModel } from "../stratakit-properties-widget/PropertiesViewModel";
import type { Key } from "../stratakit-properties-widget/UsePropertiesData";
import type { Scene, SceneLayer, SceneObject, SceneResource, SceneView } from "./SampleScene";

/**
 * Maps a scene, or one of its resources, to the model of the StrataKit property list, the same model that properties
 * of iModel elements are mapped to (see `PropertiesViewModel`), so that one list shows both. Tabs of today's scene
 * panels ("Overview" and "2D layers", "Information" and "Settings") are sections of the list.
 */

const SCENE_CLASS = "Scenes.Scene";
export const RESOURCE_CLASS = "Scenes.RepositoryResource";

export function getSceneKey(scene: Scene): Key {
  return { className: SCENE_CLASS, id: scene.id };
}

export function getResourceKey(resource: SceneResource): Key {
  return { className: RESOURCE_CLASS, id: resource.id };
}

/** Pin IDs of properties, whose committed values are shown in other places too, e.g. names in links and headers. */
export const NAME_PROPERTY = "name";
const LAYER_PROPERTY = "layer";

const TRANSPARENCY_FORMAT: NumberFormat = {
  integer: { min: 0, max: 100 },
  quantity: { fractionDigits: 0, unitSuffix: " %" },
};

/** The committed value of a property of a scene object (see `SavedChanges`), or its value in the scene. */
export function getCommittedValue(
  saved: ReadonlyMap<string, EditorValue>,
  key: Key,
  pinId: string,
  original: EditorValue,
): EditorValue {
  const found = findSavedValue(saved, pinId, getInstanceKeyString(key));
  return found ? found.value : original;
}

export function getResources(scene: Scene) {
  return scene.objects.filter((object): object is SceneResource => object.kind === "RepositoryResource");
}

export function createSceneCategories(scene: Scene, saved: ReadonlyMap<string, EditorValue>): PropertyCategoryModel[] {
  const layers = scene.objects.filter((object): object is SceneLayer => object.kind === "Layer");
  const views = scene.objects.filter((object): object is SceneView => object.kind === "View3d");
  const resources = getResources(scene);
  return [
    createCategory("overview", translate("scene-panel.overview"), [
      createTextRow(NAME_PROPERTY, translate("scene-panel.name"), scene.displayName, true),
      createTextRow("description", translate("scene-panel.description"), scene.description, true),
      createEnumRow(
        "visibility",
        translate("scene-panel.visibility"),
        scene.visibility,
        (["private", "iTwin", "public"] as const).map((value) => ({
          value,
          label: translate(`scene-panel.visibility-${value}`),
        })),
      ),
      createTextRow("created-by", translate("scene-panel.created-by"), scene.createdBy, false),
      createTextRow("created", translate("scene-panel.created"), formatDate(scene.creationTime), false),
      createTextRow("last-modified", translate("scene-panel.last-modified"), formatDate(scene.lastModified), false),
    ]),
    // Layers are groups, each with its visibility, and links to its resources, which open them in the panel.
    createCategory(
      "layers",
      translate("scene-panel.layers"),
      [],
      layers.map((layer) =>
        createCategory(`layers/${layer.id}`, layer.displayName, [
          createBooleanRow(`layers/${layer.id}/visible`, translate("scene-panel.visible"), layer.visible),
          ...resources
            .filter(
              (resource) =>
                getCommittedValue(saved, getResourceKey(resource), LAYER_PROPERTY, resource.parentId) === layer.id,
            )
            .map((resource) => createResourceLink(resource, saved)),
        ]),
      ),
    ),
    createCategory(
      "display",
      translate("scene-panel.display"),
      [
        createBooleanRow("custom-layer-order", translate("scene-panel.custom-layer-order"), scene.customLayerOrder),
        createEnumRow(
          "default-view",
          translate("scene-panel.default-view"),
          scene.defaultViewId,
          views.map((view) => ({ value: view.id, label: view.displayName })),
        ),
      ],
      [],
      translate("scene-panel.display-description"),
    ),
  ];
}

export function createResourceCategories(scene: Scene, resource: SceneResource): PropertyCategoryModel[] {
  const layers = scene.objects.filter((object: SceneObject): object is SceneLayer => object.kind === "Layer");
  const { data } = resource;
  return [
    createCategory("information", translate("scene-panel.information"), [
      createTextRow(NAME_PROPERTY, translate("scene-panel.name"), resource.displayName, true),
      createTextRow("type", translate("scene-panel.type"), data.type, false),
      createTextRow("source", translate("scene-panel.source"), data.source, false),
      createTextRow("description", translate("scene-panel.description"), data.description, false),
      createTextRow("attribution", translate("scene-panel.attribution"), data.attribution, false),
    ]),
    createCategory("settings", translate("scene-panel.settings"), [
      createBooleanRow("visible", translate("scene-panel.visible"), resource.visible),
      createEnumRow(
        LAYER_PROPERTY,
        translate("scene-panel.layer"),
        resource.parentId,
        layers.map((layer) => ({ value: layer.id, label: layer.displayName })),
      ),
      {
        id: "transparency",
        label: translate("scene-panel.transparency"),
        value: { kind: "text", text: formatNumber(resource.transparency, TRANSPARENCY_FORMAT) },
        editor: { kind: "number", value: `${resource.transparency}`, format: TRANSPARENCY_FORMAT },
      },
    ]),
  ];
}

/** A link to a resource of a layer, labeled with the kind of the resource, e.g. "iModel", and named by the resource. */
function createResourceLink(resource: SceneResource, saved: ReadonlyMap<string, EditorValue>): PropertyRowModel {
  const key = getResourceKey(resource);
  const name = getCommittedValue(saved, key, NAME_PROPERTY, resource.displayName);
  return {
    id: `resources/${resource.id}`,
    label: translate(`scene-panel.resource-${resource.data.class}`),
    value: { kind: "link", text: typeof name === "string" && name ? name : resource.displayName, key },
  };
}

function createCategory(
  id: string,
  label: string,
  rows: PropertyRowModel[],
  childCategories: PropertyCategoryModel[] = [],
  description?: string,
): PropertyCategoryModel {
  return { id, label, rows, childCategories, defaultExpanded: true, ...(description ? { description } : undefined) };
}

function createTextRow(id: string, label: string, text: string | undefined, editable: boolean): PropertyRowModel {
  return {
    id,
    label,
    value: text ? { kind: "text", text } : { kind: "empty" },
    ...(editable ? { editor: { kind: "text", value: text ?? "" } } : undefined),
  };
}

function createBooleanRow(id: string, label: string, value: boolean): PropertyRowModel {
  return { id, label, value: { kind: "text", text: `${value}` }, editor: { kind: "boolean", value } };
}

function createEnumRow(
  id: string,
  label: string,
  value: string,
  options: Array<{ value: string; label: string }>,
): PropertyRowModel {
  return {
    id,
    label,
    value: { kind: "text", text: options.find((option) => option.value === value)?.label ?? value },
    editor: { kind: "enum", value, options },
  };
}

function formatDate(isoDate: string) {
  return new Date(isoDate).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
