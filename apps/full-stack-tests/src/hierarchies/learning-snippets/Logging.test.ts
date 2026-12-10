/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it, vi } from "vitest";
// __PUBLISH_EXTRACT_START__ Presentation.Hierarchies.Logging.Imports
import { Logger } from "@itwin/core-bentley";
import { createLogger } from "@itwin/presentation-core-interop";
import { setLogger } from "@itwin/presentation-hierarchies";
// __PUBLISH_EXTRACT_END__
import { getLogger } from "@itwin/presentation-hierarchies";
// __PUBLISH_EXTRACT_START__ Presentation.Hierarchies.Logging.CreatingCustomLogger
import type { ILogger, LogLevel } from "@itwin/presentation-shared";

export const LOGGER: ILogger = {
  isEnabled: (_category: string, level: LogLevel) => {
    return level === "error";
  },
  logError: (category: string, message: string) => console.log(createLogMessage("error", category, message)),
  logWarning: (category: string, message: string) => console.log(createLogMessage("warning", category, message)),
  logInfo: (category: string, message: string) => console.log(createLogMessage("info", category, message)),
  logTrace: (category: string, message: string) => console.log(createLogMessage("trace", category, message)),
};

function createLogMessage(severity: LogLevel, category: string, message: string) {
  const now = new Date();
  const timeStr = now.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
  });
  return `[${timeStr}] ${severity.toUpperCase().padEnd(7)} | ${category} | ${message}`;
}
// __PUBLISH_EXTRACT_END__

describe("Hierarchies", () => {
  describe("Learning snippets", () => {
    describe("Logging", () => {
      it("creates a custom logger", async () => {
        const spy = vi.spyOn(console, "log").mockImplementation(() => {});
        setLogger(LOGGER);

        expect(getLogger().isEnabled("test category", "info")).toBe(false);
        getLogger().logError("test category", "test message");
        expect(spy).toHaveBeenCalledExactlyOnceWith(
          expect.stringMatching(/ ERROR {3}\| test category \| test message$/),
        );
      });

      it("forwards logs to itwinjs-core `Logger`", async () => {
        // __PUBLISH_EXTRACT_START__ Presentation.Hierarchies.Logging.ForwardingLogsToCoreBentleyLogger
        // create a logger that forwards all logs to Logger from @itwin/core-bentley
        const logger = createLogger(Logger);
        // set the logger for use by @itwin/presentation-hierarchies
        setLogger(logger);
        // __PUBLISH_EXTRACT_END__

        const spy = vi.spyOn(Logger, "logTrace");
        getLogger().logTrace("test category", "test message");
        expect(spy).toHaveBeenCalledExactlyOnceWith("test category", "test message");
      });
    });
  });
});
