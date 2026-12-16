/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import Button from "@mui/material/Button";
import Skeleton from "@mui/material/Skeleton";
import Typography from "@mui/material/Typography";
import { Icon } from "@stratakit/mui";

import svgError from "@stratakit/icons/error.svg";
import svgRetry from "@stratakit/icons/retry.svg";
import svgSearch from "@stratakit/icons/search.svg";
import svgSelection from "@stratakit/icons/selection.svg";
import svgWarning from "@stratakit/icons/warning.svg";

export function EmptySelectionState() {
  return (
    <div className="pi2-state-view" role="status">
      <Icon href={svgSelection} size="large" className="pi2-state-icon" />
      <Typography variant="subtitle-sm" render={<h2 />}>
        No element selected
      </Typography>
      <Typography variant="body-sm" color="textSecondary">
        Select an element in the model to view its properties.
      </Typography>
    </div>
  );
}

export function LoadingState() {
  return (
    <div className="pi2-root" aria-busy="true" aria-label="Loading properties">
      <div className="pi2-header">
        <Skeleton variant="text" width="44%" height={16} />
        <Skeleton variant="text" width="72%" height={24} />
        <Skeleton variant="text" width="58%" height={16} />
        <div className="pi2-search-row">
          <Skeleton variant="rounded" width="100%" height={32} />
        </div>
      </div>
      <div className="pi2-loading-body">
        {[0, 1, 2].map((group) => (
          <div key={group} style={{ display: "flex", flexDirection: "column", gap: "var(--stratakit-space-100)" }}>
            <Skeleton variant="text" width="36%" height={20} />
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="pi2-loading-row">
                <Skeleton variant="text" width="80%" height={16} />
                <Skeleton variant="text" width={row % 2 === 0 ? "68%" : "52%"} height={16} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

interface ErrorStateProps {
  readonly message: string;
  readonly detail: string;
  readonly onRetry: () => void;
}

export function ErrorState({ message, detail, onRetry }: ErrorStateProps) {
  return (
    <div className="pi2-state-view" role="alert">
      <Icon href={svgError} size="large" className="pi2-state-icon--error" />
      <Typography variant="subtitle-sm" render={<h2 />}>
        {message}
      </Typography>
      <Typography variant="body-sm" color="textSecondary">
        {detail}
      </Typography>
      <Button variant="outlined" size="small" startIcon={<Icon href={svgRetry} />} onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

interface OverLimitStateProps {
  readonly count: number;
  readonly limit: number;
  readonly onInspectSample: () => void;
}

export function OverLimitState({ count, limit, onInspectSample }: OverLimitStateProps) {
  return (
    <div className="pi2-state-view" role="status">
      <Icon href={svgWarning} size="large" className="pi2-state-icon--warning" />
      <Typography variant="subtitle-sm" render={<h2 />}>
        {count} elements selected
      </Typography>
      <Typography variant="body-sm" color="textSecondary">
        Properties can be compared for up to {limit} elements at once. Narrow the selection to inspect details.
      </Typography>
      <Button variant="outlined" size="small" onClick={onInspectSample}>
        Inspect first element
      </Button>
    </div>
  );
}

interface NoSearchMatchesProps {
  readonly query: string;
  readonly hideEmpty: boolean;
  readonly onReset: () => void;
}

export function NoSearchMatchesState({ query, hideEmpty, onReset }: NoSearchMatchesProps) {
  return (
    <div className="pi2-state-view" role="status">
      <Icon href={svgSearch} size="large" className="pi2-state-icon" />
      <Typography variant="subtitle-sm" render={<h2 />}>
        No matching properties
      </Typography>
      <Typography variant="body-sm" color="textSecondary">
        {query.trim()
          ? `No properties match "${query.trim()}"${hideEmpty ? " with empty values hidden" : ""}.`
          : "All properties on this selection are empty."}
      </Typography>
      <Button variant="outlined" size="small" onClick={onReset}>
        {query.trim() ? "Clear search" : "Show empty values"}
      </Button>
    </div>
  );
}
