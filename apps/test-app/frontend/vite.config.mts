/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { defineConfig } from "vite";
import { viteStaticCopy } from "vite-plugin-static-copy";
import babel from "@rolldown/plugin-babel";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    babel({
      presets: [reactCompilerPreset({ target: "18" })],
    }),
    viteStaticCopy({
      targets: [
        {
          // copy assets from `@itwin` dependencies
          src: "./node_modules/@itwin/*/lib/public",
          dest: ".",
          rename: { stripBase: 5 },
        },
      ],
    }),
  ],
  server: {
    port: 3000,
    strictPort: true,
  },
  resolve: {
    alias: [
      {
        // Resolve SASS tilde imports.
        find: /^~(.*)$/,
        replacement: "$1",
      },
    ],
  },
  build: {
    // StrataKit icons are referenced through `<use href="...#icon">`, which doesn't work with inlined data URLs, so SVG
    // files are emitted as files (as the `@stratakit/icons` README prescribes).
    assetsInlineLimit: (filePath) => {
      if (filePath.endsWith(".svg")) {
        return false;
      }
      return undefined;
    },
  },
});
