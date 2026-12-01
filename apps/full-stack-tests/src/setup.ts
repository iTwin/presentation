/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { afterAll, afterEach, beforeAll } from "vitest";
import { cleanup, configure } from "@testing-library/react";

// polyfill ResizeObserver
global.ResizeObserver = class ResizeObserver {
  public observe() {}
  public unobserve() {}
  public disconnect() {}
};

// happy-dom lacks the HTML Sanitizer API, which StrataKit `Icon` requires to inline non-HTTP (e.g. `data:`) icon URLs
const sanitizerWindow = window as unknown as { Sanitizer?: unknown };
if (!sanitizerWindow.Sanitizer) {
  sanitizerWindow.Sanitizer = class Sanitizer {
    public allowElement() {}
  };
}
// happy-dom lacks `setHTML`; this lets StrataKit parse SVGs into the template.
const templatePrototype = HTMLTemplateElement.prototype as unknown as { setHTML?: (html: string) => void };
if (typeof templatePrototype.setHTML !== "function") {
  templatePrototype.setHTML = function (this: HTMLTemplateElement, html: string) {
    this.innerHTML = html;
  };
}

function getGlobalThis(): typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } {
  if (typeof globalThis !== "undefined") {
    return globalThis;
  }
  if (typeof self !== "undefined") {
    return self;
  }
  if (typeof window !== "undefined") {
    return window;
  }
  if (typeof global !== "undefined") {
    return global;
  }
  throw new Error("unable to locate global object");
}

beforeAll(() => {
  configure({ reactStrictMode: !process.env.DISABLE_STRICT_MODE });
  getGlobalThis().IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  cleanup();
});

afterAll(() => {
  delete getGlobalThis().IS_REACT_ACT_ENVIRONMENT;
});
