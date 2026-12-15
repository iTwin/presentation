/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import fs from "node:fs";
import path from "node:path";

export type SizeTier = "S" | "M" | "L" | "XL" | "Other";

export interface DatasetEntry {
  name: string;
  tier: SizeTier;
  iModelId: string;
  filePath: string;
  fileSizeBytes: number;
}

interface RawConfigEntry {
  path: string;
  iModelId: string;
}

function parseTier(name: string): SizeTier {
  const match = /^(XL|L|M|S)\s*-/.exec(name);
  return (match?.[1] as SizeTier | undefined) ?? "Other";
}

export function loadDatasets(props: { configPath: string; datasetsDir: string; filter?: RegExp }): DatasetEntry[] {
  const raw = JSON.parse(fs.readFileSync(props.configPath, "utf8")) as RawConfigEntry[];
  const entries: DatasetEntry[] = [];
  for (const item of raw) {
    const fileName = path.posix.basename(item.path.replaceAll("\\", "/"));
    const resolvedPath = path.join(props.datasetsDir, fileName);
    const name = fileName.replace(/\.bim$/i, "");
    if (props.filter && !props.filter.test(name)) {
      continue;
    }
    if (!fs.existsSync(resolvedPath)) {
      console.warn(`[warn] Skipping missing dataset: ${resolvedPath}`);
      continue;
    }
    const stat = fs.statSync(resolvedPath);
    entries.push({
      name,
      tier: parseTier(name),
      iModelId: item.iModelId,
      filePath: resolvedPath,
      fileSizeBytes: stat.size,
    });
  }
  entries.sort((lhs, rhs) => lhs.fileSizeBytes - rhs.fileSizeBytes);
  return entries;
}
