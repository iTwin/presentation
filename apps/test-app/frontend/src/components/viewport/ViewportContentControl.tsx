/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import "./ViewportContentControl.css";

import { useCallback, useEffect, useState } from "react";
import { IModelApp } from "@itwin/core-frontend";
import { ViewportComponent } from "@itwin/imodel-components-react";
import { MyAppFrontend } from "../../frontendApi/MyAppFrontend";
import { LinkedIModelsPicker } from "./LinkedIModelsPicker";
import { SelectionScopePicker } from "./SelectionScopePicker";
import ViewDefinitionSelector from "./ViewDefinitionSelector";

import type { ComponentProps } from "react";
import type { Id64String } from "@itwin/core-bentley";
import type { IModelConnection, ScreenViewport } from "@itwin/core-frontend";

export interface ViewportContentComponentProps extends Pick<
  ComponentProps<typeof SelectionScopePicker>,
  "onSelectionScopeChanged"
> {
  imodel: IModelConnection;
  imodelPath?: string;
}

export default function ViewportContentComponent(props: ViewportContentComponentProps) {
  const [selectedViewDefinitionId, setSelectedViewDefinitionId] = useState<Id64String | undefined>();
  const [viewport, setViewport] = useState<ScreenViewport | undefined>();
  const [prevIModel, setPrevIModel] = useState<IModelConnection | undefined>(props.imodel);
  if (prevIModel !== props.imodel) {
    setSelectedViewDefinitionId(undefined);
    setPrevIModel(props.imodel);
  }
  useEffect(() => {
    void MyAppFrontend.getViewDefinitions(props.imodel).then((definitions) => {
      if (definitions.length) {
        setSelectedViewDefinitionId(definitions[0].id);
      }
    });
  }, [props.imodel]);

  const onViewDefinitionChanged = useCallback((id?: Id64String) => {
    setSelectedViewDefinitionId(id);
  }, []);

  return (
    <div className="ViewportContentComponent" style={{ height: "100%" }}>
      {selectedViewDefinitionId ? (
        <ViewportComponent
          imodel={props.imodel}
          viewDefinitionId={selectedViewDefinitionId}
          viewportRef={setViewport}
        />
      ) : undefined}
      <ViewDefinitionSelector
        imodel={props.imodel}
        selectedViewDefinition={selectedViewDefinitionId}
        onViewDefinitionSelected={onViewDefinitionChanged}
      />
      <SelectionScopePicker onSelectionScopeChanged={props.onSelectionScopeChanged} />
      <LinkedIModelsPicker primaryIModelPath={props.imodelPath} viewport={viewport} />
      <button
        className="FitViewButton"
        disabled={!viewport}
        onClick={() => void IModelApp.tools.run("View.Fit", viewport, true)}
      >
        Fit view
      </button>
    </div>
  );
}
