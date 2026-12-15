/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

/**
 * A scene, shaped like scenes of the iTwin Platform Scenes API (see `@itwin/scenes-client`): metadata, and objects of
 * the scene. The test app can't call the Scenes API, so the panel shows this sample scene.
 */
export interface Scene {
  id: string;
  displayName: string;
  description: string;
  /** Name of the iTwin the scene is of. */
  iTwinName: string;
  createdBy: string;
  creationTime: string;
  lastModified: string;
  /** Who can see the scene: its creator, members of its iTwin, or anyone with a link. */
  visibility: "private" | "iTwin" | "public";
  /** Whether 2D layers are stacked in a custom order, rather than in the order of the layers panel. */
  customLayerOrder: boolean;
  defaultViewId: string;
  objects: SceneObject[];
}

export type SceneObject = SceneLayer | SceneResource | SceneView;

/** Organizes resources of the scene, and shows or hides them together. */
export interface SceneLayer {
  kind: "Layer";
  id: string;
  displayName: string;
  visible: boolean;
}

/** References data of an iTwin, or global data, e.g. an iModel, reality data, 3D tiles or a map layer. */
export interface SceneResource {
  kind: "RepositoryResource";
  id: string;
  displayName: string;
  /** The layer the resource is in. */
  parentId: string;
  visible: boolean;
  /** Transparency, in percent. */
  transparency: number;
  data: {
    class: "iModels" | "RealityData" | "Cesium" | "GeographicInformationSystem";
    /** The type of the data, as the repository names it, e.g. "3D Tiles". */
    type: string;
    /** Where the data comes from. */
    source: string;
    description?: string;
    attribution?: string;
  };
}

/** A camera position the scene can be viewed from. */
export interface SceneView {
  kind: "View3d";
  id: string;
  displayName: string;
}

export const SAMPLE_SCENE: Scene = {
  id: "8c361895-93ee-4e52-ba61-f51f2efa88f3",
  displayName: "Construction Site Overview",
  description: "Buildings and utilities of the Riverside campus, on the latest site scan, for weekly progress reviews",
  iTwinName: "Riverside Campus",
  createdBy: "Alex Morgan",
  creationTime: "2026-03-13T09:24:00Z",
  lastModified: "2026-12-11T15:02:00Z",
  visibility: "iTwin",
  customLayerOrder: false,
  defaultViewId: "view-aerial",
  objects: [
    { kind: "Layer", id: "layer-buildings", displayName: "Buildings", visible: true },
    { kind: "Layer", id: "layer-utilities", displayName: "Utilities", visible: true },
    { kind: "Layer", id: "layer-context", displayName: "Context", visible: true },
    {
      kind: "RepositoryResource",
      id: "resource-main-building",
      displayName: "Main Building",
      parentId: "layer-buildings",
      visible: true,
      transparency: 0,
      data: { class: "iModels", type: "iModel", source: "Riverside Campus iModels" },
    },
    {
      kind: "RepositoryResource",
      id: "resource-utility-lines",
      displayName: "Utility Lines",
      parentId: "layer-utilities",
      visible: true,
      transparency: 30,
      data: { class: "iModels", type: "iModel", source: "Riverside Campus iModels" },
    },
    {
      kind: "RepositoryResource",
      id: "resource-site-scan",
      displayName: "Site Scan, December",
      parentId: "layer-context",
      visible: true,
      transparency: 0,
      data: {
        class: "RealityData",
        type: "Cesium3DTiles",
        source: "Riverside Campus reality data",
        description: "Reality mesh of the construction site, captured by drone on 2 December 2026",
      },
    },
    {
      kind: "RepositoryResource",
      id: "resource-osm-buildings",
      displayName: "Cesium OSM Buildings",
      parentId: "layer-context",
      visible: false,
      transparency: 0,
      data: {
        class: "Cesium",
        type: "3D Tiles",
        source: "Cesium ion",
        description:
          "3D buildings of the whole world, derived from OpenStreetMap, with data of each building, such as its name, address and use",
        attribution: "© OpenStreetMap contributors",
      },
    },
    {
      kind: "RepositoryResource",
      id: "resource-parcels",
      displayName: "Land Parcels",
      parentId: "layer-context",
      visible: true,
      transparency: 50,
      data: { class: "GeographicInformationSystem", type: "ArcGIS feature service", source: "Chester County GIS" },
    },
    { kind: "View3d", id: "view-aerial", displayName: "Aerial view" },
    { kind: "View3d", id: "view-entrance", displayName: "Main entrance" },
  ],
};
