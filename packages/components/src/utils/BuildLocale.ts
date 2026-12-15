/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { execSync } from "child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { LOCALIZATION_NAMESPACE, LOCALIZED_STRINGS } from "../presentation-components/common/LocalizedStrings.js";

const localeContent = JSON.stringify(LOCALIZED_STRINGS, null, 2);

const localesFolder = "public/locales";
const outputFolder = `./${localesFolder}/en`;
const filePath = `${outputFolder}/${LOCALIZATION_NAMESPACE}.json`;

const localeFileExists = existsSync(filePath);

// clear output directory so stale (previous version) locale files are removed
rmSync(outputFolder, { recursive: true, force: true });

// create output directory if it does not exist
mkdirSync(outputFolder, { recursive: true });

writeFileSync(filePath, `${localeContent}\n`, { encoding: "utf-8" });

// only look at the package's own locales - locale files of other packages and apps don't matter here
const gitStatus = execSync(`git status --porcelain -- ${localesFolder}`).toString();
const localesChanged = gitStatus.trim().length > 0;

// if locale file exists before running the script and has changes after the script is run, it means
// that LOCALIZED_STRINGS were modified and the version should be bumped
if (localeFileExists && localesChanged) {
  execSync(`git restore ${localesFolder}`);
  throw new Error(`Locale file has changes. Bump locale file version and commit the changes to the locale file.`);
}

if (process.env.CI && localesChanged) {
  throw new Error(`Locale file has changes. Run "npm run build:locale" to update locale file and commit the changes.`);
}
