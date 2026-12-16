/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import * as React from "react";
import IconButton from "@mui/material/IconButton";
import { Icon } from "@stratakit/mui";
import { inspectorIcons } from "./icons";

interface CopyButtonProps {
  value: string;
  label: string;
  onCopied?: (message: string) => void;
  className?: string;
}

export function CopyButton({ value, label, onCopied, className }: CopyButtonProps): React.ReactElement | null {
  const [copied, setCopied] = React.useState(false);
  const timerRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  if (!value) {
    return null;
  }

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    void navigator.clipboard.writeText(value).catch(() => undefined);
    setCopied(true);
    onCopied?.(`Copied ${label}`);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <IconButton
      label={copied ? `Copied ${label}` : `Copy ${label}`}
      className={`pi3-copy-btn${copied ? " pi3-copy-btn--copied" : ""}${className ? ` ${className}` : ""}`}
      onClick={handleCopy}
    >
      <Icon href={copied ? inspectorIcons.checkmark : inspectorIcons.copy} />
    </IconButton>
  );
}
