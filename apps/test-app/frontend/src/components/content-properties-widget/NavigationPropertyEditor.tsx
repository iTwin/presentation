/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useEffect, useRef, useState } from "react";
import { createEditorSpec } from "@itwin/components-react";
import { IModelApp } from "@itwin/core-frontend";
import { Input } from "@itwin/itwinui-react";
import {
  createDefaultValueFormatter,
  formatConcatenatedValue,
  normalizeFullClassName,
  parseInstanceLabel,
} from "@itwin/presentation-shared";
import {
  CircularProgress,
  ClickAwayListener,
  IconButton,
  MenuItem,
  MenuList,
  Paper,
  Popper,
  Tooltip,
  Typography,
} from "@mui/material";
import { Icon } from "@stratakit/mui";
import { BisCoreInstanceIcon, getInstanceClassLabel, InstanceTooltipContent } from "./BisCoreIcons";
import { matchPropertyLinks } from "./ElementLinkValueRenderer";
import { NAVIGATION_SELECTION_LEVEL } from "./SelectionHeader";

import type { KeyboardEvent, MouseEvent } from "react";
import type {
  EditorProps,
  EditorSpec,
  InstanceKeyValue,
  TextValue,
  Value,
  ValueMetadata,
} from "@itwin/components-react";
import type {
  ECSchemaProvider,
  ECSqlBinding,
  ECSqlQueryExecutor,
  IInstanceLabelSelectClauseFactory,
  InstanceKey,
} from "@itwin/presentation-shared";
import type { SelectionStorage } from "@itwin/unified-selection";

const TARGET_PAGE_SIZE = 25;
const SEARCH_DEBOUNCE_MS = 150;
const labelFormatter = createDefaultValueFormatter();
const chevronDownSvg = new URL("@stratakit/icons/chevron-down.svg", import.meta.url).href;
const dismissSvg = new URL("@stratakit/icons/dismiss.svg", import.meta.url).href;
const navigateSvg = new URL("@stratakit/icons/arrow-right.svg", import.meta.url).href;
const externalLinkSvg = new URL("@stratakit/icons/window-popout.svg", import.meta.url).href;
const searchSvg = new URL("@stratakit/icons/search.svg", import.meta.url).href;

interface NavigationTargetOption extends InstanceKeyValue {
  classLabel?: string;
}

interface InstanceKeyMetadata extends ValueMetadata {
  type: "instanceKey";
  extendedData?: { targetClassName?: string; required?: boolean };
}

function isInstanceKeyMetadata(metadata: ValueMetadata): metadata is InstanceKeyMetadata {
  return metadata.type === "instanceKey";
}

function isInstanceKeyValue(value: Value): value is InstanceKeyValue {
  return (
    typeof value === "object" &&
    "key" in value &&
    typeof value.key === "object" &&
    "id" in value.key &&
    "className" in value.key
  );
}

interface UriMetadata extends ValueMetadata {
  type: "string";
  extendedData?: { isUri?: boolean };
}

/** Creates a string editor spec for URI-typed properties, adding a full-height open-link button. */
export function createUrlTextEditorSpec(): EditorSpec {
  return createEditorSpec({
    isMetadataSupported: (metadata): metadata is UriMetadata =>
      metadata.type === "string" && !metadata.preferredEditor && (metadata as UriMetadata).extendedData?.isUri === true,
    isValueSupported: (value): value is TextValue =>
      typeof value === "object" && "value" in value && typeof value.value === "string",
    Editor: UrlAwareTextEditor,
  });
}

function UrlAwareTextEditor({ metadata, value, onChange, size, disabled, id }: EditorProps<UriMetadata, TextValue>) {
  const displayValue = value ? value.value : metadata.isMerged ? "***" : "";
  const firstLink = displayValue ? matchPropertyLinks(displayValue)[0] : undefined;
  const href = firstLink
    ? firstLink.schema === "pw:"
      ? firstLink.url.replace(/^pw:(\/\/|\\\\)/, "pw:")
      : firstLink.url
    : undefined;

  return (
    <div className="ContentPropertiesWidget-text-editor">
      <Input
        id={id}
        className="ContentPropertiesWidget-text-input"
        value={displayValue}
        onChange={(event) => onChange({ value: event.target.value })}
        onFocus={(event) => event.target.select()}
        size={size}
        disabled={disabled}
      />
      {href ? (
        <Tooltip title={href}>
          <IconButton
            size="small"
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="ContentPropertiesWidget-nav-go"
            aria-label={`Open link: ${href}`}
            onClick={(event) => event.stopPropagation()}
          >
            <Icon href={externalLinkSvg} />
          </IconButton>
        </Tooltip>
      ) : (
        <IconButton size="small" disabled className="ContentPropertiesWidget-nav-go" aria-label="Open link">
          <Icon href={externalLinkSvg} />
        </IconButton>
      )}
    </div>
  );
}

/** Creates a new-editor-system spec for editing navigation (`instanceKey`) properties directly via ECSQL. */
export function createNavigationEditorSpec(props: {
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor & { imodelKey: string };
  labelFactory: IInstanceLabelSelectClauseFactory;
  selectionStorage: SelectionStorage;
}): EditorSpec {
  const { imodelAccess, labelFactory, selectionStorage } = props;
  const Editor = (editorProps: EditorProps<InstanceKeyMetadata, InstanceKeyValue>) => (
    <NavigationPropertyPicker
      {...editorProps}
      imodelAccess={imodelAccess}
      labelFactory={labelFactory}
      selectionStorage={selectionStorage}
    />
  );
  return createEditorSpec({ isMetadataSupported: isInstanceKeyMetadata, isValueSupported: isInstanceKeyValue, Editor });
}

function NavigationPropertyPicker(
  props: EditorProps<InstanceKeyMetadata, InstanceKeyValue> & {
    imodelAccess: ECSchemaProvider & ECSqlQueryExecutor & { imodelKey: string };
    labelFactory: IInstanceLabelSelectClauseFactory;
    selectionStorage: SelectionStorage;
  },
) {
  const { metadata, value, onChange, commit, disabled, id, imodelAccess, labelFactory, selectionStorage } = props;
  const targetClassName = metadata.extendedData?.targetClassName;
  const isRequired = metadata.extendedData?.required === true;
  const isDisabled = disabled || !targetClassName;
  const [anchorEl, setAnchorEl] = useState<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const queryKey = open && targetClassName && !isDisabled ? `${targetClassName}\0${debouncedSearch}` : undefined;
  const [loaded, setLoaded] = useState<{ key: string; options: NavigationTargetOption[]; hasMore: boolean }>();
  const [resolvedClass, setResolvedClass] = useState<{ className: string; label: string }>();
  const [resolvedTargetClass, setResolvedTargetClass] = useState<{ className: string; label: string }>();
  const requestIdRef = useRef(0);

  const currentClassName = value?.key.className;
  useEffect(() => {
    if (!currentClassName) {
      return undefined;
    }
    let cancelled = false;
    void getInstanceClassLabel(imodelAccess, currentClassName).then((label) => {
      if (!cancelled) {
        setResolvedClass({ className: currentClassName, label });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [imodelAccess, currentClassName]);

  useEffect(() => {
    if (!open || !targetClassName) {
      return undefined;
    }
    let cancelled = false;
    void getInstanceClassLabel(imodelAccess, targetClassName).then((label) => {
      if (!cancelled) {
        setResolvedTargetClass({ className: targetClassName, label });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [imodelAccess, open, targetClassName]);

  const currentClassLabel =
    currentClassName && resolvedClass?.className === currentClassName ? resolvedClass.label : undefined;
  const targetClassLabel =
    targetClassName && resolvedTargetClass?.className === targetClassName ? resolvedTargetClass.label : undefined;

  useEffect(() => {
    const trimmed = searchText.trim();
    const timer = setTimeout(() => setDebouncedSearch(trimmed), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchText]);

  useEffect(() => {
    if (!queryKey || !targetClassName) {
      return undefined;
    }
    const requestId = ++requestIdRef.current;
    void queryNavigationTargets({ imodelAccess, labelFactory, targetClassName, search: debouncedSearch }).then(
      (result) => {
        if (requestIdRef.current === requestId) {
          setLoaded({ key: queryKey, options: result.items, hasMore: result.hasMore });
          setHighlightedIndex(0);
        }
      },
      () => {
        if (requestIdRef.current === requestId) {
          setLoaded({ key: queryKey, options: [], hasMore: false });
          setHighlightedIndex(0);
        }
      },
    );
    return undefined;
  }, [queryKey, targetClassName, debouncedSearch, imodelAccess, labelFactory]);

  const isLoading = !!queryKey && loaded?.key !== queryKey;
  const loadedOptions = queryKey && loaded?.key === queryKey ? loaded.options : [];
  const hasMore = queryKey && loaded?.key === queryKey ? loaded.hasMore : false;
  const currentKey = value ? optionKey(value) : undefined;

  const openPicker = () => {
    if (isDisabled) {
      return;
    }
    setSearchText("");
    setDebouncedSearch("");
    setHighlightedIndex(0);
    setOpen(true);
  };

  const closePicker = () => {
    setOpen(false);
  };

  const selectOption = (next: NavigationTargetOption | undefined) => {
    onChange(next ? { key: next.key, label: next.label } : undefined);
    setOpen(false);
    commit?.();
  };

  const handleNavigate = (event: MouseEvent) => {
    event.stopPropagation();
    if (!value?.key) {
      return;
    }
    selectionStorage.replaceSelection({
      imodelKey: imodelAccess.imodelKey,
      source: "InstanceKeyValueRenderer",
      level: NAVIGATION_SELECTION_LEVEL,
      selectables: [{ id: value.key.id, className: normalizeFullClassName(value.key.className) } as InstanceKey],
    });
  };

  const handleClear = (event: MouseEvent) => {
    event.stopPropagation();
    if (!isRequired) {
      selectOption(undefined);
    }
  };

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) {
      return;
    }
    if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
      event.preventDefault();
      openPicker();
    } else if (event.key === "Escape") {
      event.stopPropagation();
      closePicker();
    }
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlightedIndex((i) => Math.min(i + 1, Math.max(loadedOptions.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlightedIndex((i) => Math.max(i - 1, 0));
    } else if (event.key === "Enter" && loadedOptions[highlightedIndex]) {
      event.preventDefault();
      selectOption(loadedOptions[highlightedIndex]);
    } else if (event.key === "Escape") {
      event.stopPropagation();
      closePicker();
    }
  };

  const anchorWidth = anchorEl?.getBoundingClientRect().width ?? 0;

  return (
    <ClickAwayListener onClickAway={() => open && closePicker()}>
      <div className="ContentPropertiesWidget-navigation-editor" onClick={(event) => event.stopPropagation()}>
        <div
          ref={setAnchorEl}
          id={id}
          role="combobox"
          tabIndex={isDisabled || open ? -1 : 0}
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-disabled={isDisabled || undefined}
          data-disabled={isDisabled || undefined}
          data-open={open || undefined}
          data-empty={!value || undefined}
          className="ContentPropertiesWidget-nav-picker"
          onClick={() => {
            if (!open) {
              openPicker();
            }
          }}
          onKeyDown={handleTriggerKeyDown}
        >
          {open ? (
            <span className="ContentPropertiesWidget-nav-inline-search" onKeyDown={handleSearchKeyDown}>
              <Icon className="ContentPropertiesWidget-nav-search-icon" href={searchSvg} />
              <input
                type="text"
                className="ContentPropertiesWidget-nav-search-input"
                autoFocus
                placeholder={targetClassLabel ? `Search ${targetClassLabel}...` : "Search..."}
                aria-label={targetClassLabel ? `Search ${targetClassLabel}` : "Search"}
                value={searchText}
                onChange={(event) => setSearchText(event.target.value)}
              />
            </span>
          ) : value ? (
            <span className="ContentPropertiesWidget-nav-picker-value">
              <BisCoreInstanceIcon instanceKey={value.key} />
              <span className="ContentPropertiesWidget-navigation-value-text">
                <span className="ContentPropertiesWidget-nav-label">{value.label}</span>
                <span className="ContentPropertiesWidget-navigation-class">{currentClassLabel ?? "\u00a0"}</span>
              </span>
            </span>
          ) : (
            <span className="ContentPropertiesWidget-nav-placeholder">{isDisabled ? "\u00a0" : "Select..."}</span>
          )}
          <span className="ContentPropertiesWidget-nav-picker-actions">
            {open && searchText ? (
              <IconButton
                size="small"
                className="ContentPropertiesWidget-nav-action"
                aria-label="Clear search"
                onClick={(event) => {
                  event.stopPropagation();
                  setSearchText("");
                }}
              >
                <Icon href={dismissSvg} />
              </IconButton>
            ) : !open && value && !isDisabled && !isRequired ? (
              <Tooltip title="Clear">
                <IconButton
                  size="small"
                  className="ContentPropertiesWidget-nav-action"
                  aria-label="Clear"
                  onClick={handleClear}
                >
                  <Icon href={dismissSvg} />
                </IconButton>
              </Tooltip>
            ) : null}
            {!isDisabled ? (
              <span
                className="ContentPropertiesWidget-nav-chevron"
                aria-hidden="true"
                onClick={(event) => {
                  if (open) {
                    event.stopPropagation();
                    closePicker();
                  }
                }}
              >
                <Icon href={chevronDownSvg} />
              </span>
            ) : null}
          </span>
        </div>
        {value ? (
          <Tooltip
            title={
              <InstanceTooltipContent
                icon={<BisCoreInstanceIcon instanceKey={value.key} />}
                label={value.label}
                classLabel={currentClassLabel}
                hint={IModelApp.localization.getLocalizedString("Sample:property-grid.click-to-navigate", {
                  defaultValue: "Click to navigate",
                })}
              />
            }
          >
            <IconButton
              size="small"
              className="ContentPropertiesWidget-nav-go"
              aria-label={`Go to ${value.label}`}
              onClick={handleNavigate}
            >
              <Icon href={navigateSvg} />
            </IconButton>
          </Tooltip>
        ) : (
          <IconButton size="small" disabled className="ContentPropertiesWidget-nav-go" aria-label="Go to target">
            <Icon href={navigateSvg} />
          </IconButton>
        )}
        <Popper
          open={open && !!anchorEl}
          anchorEl={anchorEl}
          placement="bottom-start"
          className="ContentPropertiesWidget-nav-popper"
          style={anchorWidth > 0 ? { minWidth: Math.max(anchorWidth, 260) } : undefined}
        >
          <Paper className="ContentPropertiesWidget-nav-popover" elevation={4}>
            <div className="ContentPropertiesWidget-nav-list-container" role="listbox">
              {isLoading ? (
                <div className="ContentPropertiesWidget-nav-status">
                  <CircularProgress size={16} />
                  <Typography variant="caption-md" color="text.secondary">
                    Loading...
                  </Typography>
                </div>
              ) : loadedOptions.length === 0 ? (
                <div className="ContentPropertiesWidget-nav-status">
                  <Typography variant="caption-md" color="text.secondary">
                    No matching targets
                  </Typography>
                </div>
              ) : (
                <MenuList className="ContentPropertiesWidget-nav-menu-list">
                  {loadedOptions.map((option, index) => {
                    const key = optionKey(option);
                    const isSelected = key === currentKey;
                    const isHighlighted = index === highlightedIndex;
                    const showClassLabel =
                      !!option.classLabel &&
                      option.classLabel !== targetClassLabel &&
                      (!targetClassName ||
                        normalizeFullClassName(option.key.className) !== normalizeFullClassName(targetClassName));
                    return (
                      <MenuItem
                        key={key}
                        role="option"
                        selected={isSelected}
                        data-highlighted={isHighlighted || undefined}
                        className="ContentPropertiesWidget-nav-option"
                        onMouseEnter={() => setHighlightedIndex(index)}
                        onClick={() => selectOption(option)}
                      >
                        <BisCoreInstanceIcon instanceKey={option.key} />
                        <div className="ContentPropertiesWidget-nav-option-text">
                          <Typography variant="body-sm" noWrap>
                            {option.label}
                          </Typography>
                          {showClassLabel ? (
                            <span className="ContentPropertiesWidget-nav-option-class">{option.classLabel}</span>
                          ) : null}
                        </div>
                      </MenuItem>
                    );
                  })}
                </MenuList>
              )}
              {!isLoading && hasMore ? (
                <Typography variant="caption-md" color="text.secondary" className="ContentPropertiesWidget-nav-more">
                  Showing first {TARGET_PAGE_SIZE} — type to filter
                </Typography>
              ) : null}
            </div>
          </Paper>
        </Popper>
      </div>
    </ClickAwayListener>
  );
}

function optionKey(option: InstanceKeyValue): string {
  return `${normalizeFullClassName(option.key.className)}:${option.key.id}`;
}

async function queryNavigationTargets(props: {
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor;
  labelFactory: IInstanceLabelSelectClauseFactory;
  targetClassName: string;
  search: string;
}): Promise<{ items: NavigationTargetOption[]; hasMore: boolean }> {
  const { imodelAccess, labelFactory, targetClassName, search } = props;
  const labelClause = await labelFactory.createSelectClause({
    classAlias: "t",
    className: normalizeFullClassName(targetClassName),
  });
  const bindings: ECSqlBinding[] = [];
  let ecsql: string;
  if (search) {
    const escaped = search.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
    bindings.push({ type: "string", value: `%${escaped}%` }, { type: "int", value: TARGET_PAGE_SIZE + 1 });
    ecsql = `SELECT [id], [cls], [lbl] FROM (
      SELECT [t].[ECInstanceId] AS [id], ec_classname([t].[ECClassId], 's.c') AS [cls], (${labelClause}) AS [lbl]
      FROM ${targetClassName} [t]
    ) WHERE [lbl] LIKE ? ESCAPE '\\' ORDER BY [lbl], [id] LIMIT ?`;
  } else {
    bindings.push({ type: "int", value: TARGET_PAGE_SIZE + 1 });
    ecsql = `SELECT [t].[ECInstanceId] AS [id], ec_classname([t].[ECClassId], 's.c') AS [cls], (${labelClause}) AS [lbl]
      FROM ${targetClassName} [t] ORDER BY [t].[ECInstanceId] LIMIT ?`;
  }
  const reader = imodelAccess.createQueryReader({ ecsql, bindings }, { rowFormat: "Indexes" });
  const raw: Array<{ id: string; className: string; label: string }> = [];
  for await (const row of reader) {
    raw.push({
      id: row[0] as string,
      className: normalizeFullClassName(row[1] as string),
      label: await formatConcatenatedValue({
        value: parseInstanceLabel(row[2] as string | undefined),
        valueFormatter: labelFormatter,
      }),
    });
  }
  const hasMore = raw.length > TARGET_PAGE_SIZE;
  const sliced = raw.slice(0, TARGET_PAGE_SIZE);
  const items = await Promise.all(
    sliced.map(async (entry) => ({
      key: { id: entry.id, className: entry.className },
      label: entry.label,
      classLabel: await getInstanceClassLabel(imodelAccess, entry.className),
    })),
  );
  return { items, hasMore };
}
