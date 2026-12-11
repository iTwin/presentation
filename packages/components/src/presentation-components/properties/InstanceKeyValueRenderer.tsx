/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/
/**
 * @packageDocumentation
 * @module Properties
 */

import "./InstanceKeyValueRenderer.scss";

import { PropertyValueFormat } from "@itwin/appui-abstract";
import { TypeConverterManager, useAsyncValue } from "@itwin/components-react";
import { Guid } from "@itwin/core-bentley";
import { SvgCursorClick } from "@itwin/itwinui-icons-react";
import { Anchor } from "@itwin/itwinui-react";
import { useOptionalUnifiedSelectionContext } from "../common/UnifiedSelection.js";
import { translate } from "../common/Utils.js";
import { useUnifiedSelectionContext as useDeprecatedUnifiedSelectionContext } from "../unified-selection/UnifiedSelectionContext.js";

import type { Primitives, PrimitiveValue, PropertyRecord } from "@itwin/appui-abstract";
import type { IPropertyValueRenderer, PropertyValueRendererContext } from "@itwin/components-react";
import type { WithIModelKey } from "../common/Utils.js";

/**
 * Name of renderer that can be used in presentation rules to specify that a property should be rendered using [[InstanceKeyValueRenderer]].
 * When building property records it will be replaced with [[InstanceKeyValueRendererName]].
 * @internal
 */
export const InstanceKeyValueRendererNameInRules = "SelectableInstance";

/** @internal */
export const InstanceKeyValueRendererName = `SelectableInstance-${Guid.createValue()}`;

/**
 * Property value renderer for instance keys. If application provides a [[UnifiedSelectionContext]] and this value is
 * clicked, the current selection is replaced with the instance pointed by the key. The selection changes at the default
 * selection level as provided by the context.
 * @public
 */
export class InstanceKeyValueRenderer implements IPropertyValueRenderer {
  /** Allows applications to supply their own tooltip and leading icon for the navigation link. */
  public constructor(
    private readonly renderTooltip?: (
      link: React.ReactElement,
      label: string,
      instanceKey: Primitives.InstanceKey,
      context?: PropertyValueRendererContext,
    ) => React.ReactElement,
    private readonly renderIcon?: (instanceKey: Primitives.InstanceKey) => React.ReactNode,
  ) {}

  public canRender(record: PropertyRecord) {
    return (
      record.value.valueFormat === PropertyValueFormat.Primitive &&
      (record.value.value === undefined || isInstanceKey(record.value.value))
    );
  }

  public render(record: PropertyRecord, context?: PropertyValueRendererContext) {
    return (
      <InstanceKeyValueRendererImpl
        record={record}
        context={context}
        renderTooltip={this.renderTooltip}
        renderIcon={this.renderIcon}
      />
    );
  }
}

interface InstanceKeyValueRendererImplProps {
  record: WithIModelKey<PropertyRecord>;
  context?: PropertyValueRendererContext;
  renderTooltip?: (
    link: React.ReactElement,
    label: string,
    instanceKey: Primitives.InstanceKey,
    context?: PropertyValueRendererContext,
  ) => React.ReactElement;
  renderIcon?: (instanceKey: Primitives.InstanceKey) => React.ReactNode;
}

const InstanceKeyValueRendererImpl: React.FC<InstanceKeyValueRendererImplProps> = (props) => {
  const stringValue = useAsyncValue(convertRecordToString(props.record));
  const valueElement = stringValue ?? props.context?.defaultValue;

  // oxlint-disable-next-line @typescript-eslint/no-deprecated
  const deprecatedSelectionContext = useDeprecatedUnifiedSelectionContext();
  const selectionContext = useOptionalUnifiedSelectionContext();

  const instanceKey = (props.record.value as PrimitiveValue).value as Primitives.InstanceKey | undefined;
  /* v8 ignore else -- @preserve */
  if (instanceKey) {
    let handleClick: (() => void) | undefined;
    if (deprecatedSelectionContext) {
      handleClick = () => deprecatedSelectionContext.replaceSelection([instanceKey]);
    } else if (selectionContext && props.record.imodelKey?.length) {
      const imodelKey = props.record.imodelKey;
      handleClick = () =>
        selectionContext.storage.replaceSelection({
          imodelKey,
          source: "InstanceKeyValueRenderer",
          level: selectionContext.selectionLevel,
          selectables: [instanceKey],
        });
    }
    if (handleClick) {
      const link = (
        <Anchor
          as="button"
          type="button"
          className="presentation-instance-key-value"
          title={
            props.renderTooltip
              ? undefined
              : `${translate("instance-key-value-renderer.select-instance")}: ${stringValue ?? ""}`
          }
          onClick={(event) => {
            event.stopPropagation();
            handleClick();
          }}
        >
          {props.renderIcon ? (
            props.renderIcon(instanceKey)
          ) : (
            <SvgCursorClick className="presentation-instance-key-value-icon" aria-hidden />
          )}
          <span className="presentation-instance-key-value-label">{valueElement}</span>
        </Anchor>
      );
      return props.renderTooltip ? props.renderTooltip(link, stringValue ?? "", instanceKey, props.context) : link;
    }
  }

  return (
    <span style={props.context?.style} title={stringValue}>
      {valueElement}
    </span>
  );
};

function isInstanceKey(value: Primitives.Value): value is Primitives.InstanceKey {
  const { className, id } = value as Primitives.InstanceKey;
  return typeof className === "string" && typeof id === "string";
}

function convertRecordToString(record: PropertyRecord): string | Promise<string> {
  const primitive = record.value as PrimitiveValue;
  return (
    primitive.displayValue ??
    TypeConverterManager.getConverter(
      record.property.typename,
      record.property.converter?.name,
    ).convertPropertyToString(record.property, primitive.value)
  );
}
