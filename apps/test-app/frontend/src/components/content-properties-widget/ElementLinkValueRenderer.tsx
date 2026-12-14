/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { Fragment } from "react";
import { PropertyValueFormat } from "@itwin/appui-abstract";
import { matchLinks } from "@itwin/components-react";
import { Link, Tooltip } from "@mui/material";
import { svgWindowPopout } from "@stratakit/icons/window-popout";
import { Icon } from "@stratakit/mui";

import type { CSSProperties, ReactNode } from "react";
import type { IPropertyValueRenderer } from "@itwin/components-react";

export const ELEMENT_LINK_RENDERER = "element-link";
export const TEXT_LINKS_RENDERER = "content-properties-text-links";

const linkProtocols = ["http:", "https:", "mailto:", "pw:"];

export function matchPropertyLinks(text: string) {
  return matchLinks(text).filter(({ schema }) => linkProtocols.includes(schema));
}

export const textLinksValueRenderer: IPropertyValueRenderer = {
  canRender: ({ value }) => value.valueFormat === PropertyValueFormat.Primitive && typeof value.value === "string",
  render: ({ value }, context) => {
    if (value.valueFormat !== PropertyValueFormat.Primitive || typeof value.value !== "string") {
      return null;
    }
    const text = value.value;
    const renderText = context?.textHighlighter ?? ((part: string) => part);
    let offset = 0;
    const parts = matchPropertyLinks(text).map(({ index, lastIndex, schema, url }) => {
      const before = renderText(text.slice(offset, index));
      const href = schema === "pw:" ? url.replace(/^pw:(\/\/|\\\\)/, "pw:") : url;
      offset = lastIndex;
      return (
        <Fragment key={index}>
          {before}
          <UrlAnchor href={href}>{renderText(text.slice(index, lastIndex))}</UrlAnchor>
        </Fragment>
      );
    });
    return (
      <span style={context?.style}>
        {parts}
        {renderText(text.slice(offset))}
      </span>
    );
  },
};

export const elementLinkValueRenderer: IPropertyValueRenderer = {
  canRender: ({ value }) => value.valueFormat === PropertyValueFormat.Primitive,
  render: ({ value }, context) => {
    if (value.valueFormat !== PropertyValueFormat.Primitive || typeof value.value !== "string") {
      return null;
    }
    const path = value.value;
    const label = value.displayValue || path;
    const url = URL.canParse(path) ? new URL(path) : undefined;
    if (url && linkProtocols.includes(url.protocol)) {
      return (
        <UrlAnchor href={path} style={context?.style}>
          {label}
        </UrlAnchor>
      );
    }
    return <span title={path}>{label}</span>;
  },
};

function UrlAnchor({ href, children, style }: { href: string; children: ReactNode; style?: CSSProperties }) {
  return (
    <Tooltip describeChild title={href}>
      <Link
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="ContentPropertiesWidget-url-link"
        style={style}
        onClick={(event) => event.stopPropagation()}
      >
        <Icon className="ContentPropertiesWidget-url-link-icon" href={svgWindowPopout} />
        <span className="ContentPropertiesWidget-url-link-label">{children}</span>
      </Link>
    </Tooltip>
  );
}
