/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useEffect, useId, useRef, useState } from "react";
import { createEditorSpec } from "@itwin/components-react";
import { IModelApp } from "@itwin/core-frontend";
import {
  createDefaultValueFormatter,
  formatConcatenatedValue,
  normalizeFullClassName,
  parseInstanceLabel,
} from "@itwin/presentation-shared";
import {
  Button,
  CircularProgress,
  ClickAwayListener,
  IconButton,
  InputAdornment,
  MenuItem,
  MenuList,
  Paper,
  Popper,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { svgArrowRight } from "@stratakit/icons/arrow-right";
import { svgChevronDown } from "@stratakit/icons/chevron-down";
import { svgDismiss } from "@stratakit/icons/dismiss";
import { svgSearch } from "@stratakit/icons/search";
import { svgWindowPopout } from "@stratakit/icons/window-popout";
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
// Survives FlatPropertyRenderer's editorKey remount on commit so Enter selection restores focus to the trigger.
let pendingFocusEditorId: string | undefined;

interface NavigationTargetOption extends InstanceKeyValue {
  classLabel?: string;
}

interface InstanceKeyMetadata extends ValueMetadata {
  type: "instanceKey";
  extendedData?: { label?: string; targetClassName?: string; required?: boolean };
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
  extendedData?: { isUri?: boolean; label?: string };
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
      <TextField
        className="ContentPropertiesWidget-text-input"
        fullWidth
        value={displayValue}
        onChange={(event) => onChange({ value: event.target.value })}
        onFocus={(event) => event.target.select()}
        size={size === "small" ? "small" : "medium"}
        disabled={disabled}
        slotProps={{ htmlInput: { id, "aria-label": metadata.extendedData?.label ?? "URL" } }}
      />
      {href ? (
        <IconButton
          variant="outlined"
          size="small"
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="ContentPropertiesWidget-nav-go"
          label={`Open link (${href})`}
          onClick={(event) => event.stopPropagation()}
        >
          <Icon href={svgWindowPopout} />
        </IconButton>
      ) : (
        <IconButton
          variant="outlined"
          size="small"
          disabled
          className="ContentPropertiesWidget-nav-go"
          label="Open link"
        >
          <Icon href={svgWindowPopout} />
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
  const listboxId = useId();
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const popperPaperRef = useRef<HTMLDivElement>(null);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const clearSearchButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [anchorEl, setAnchorEl] = useState<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [retryToken, setRetryToken] = useState(0);
  const queryKey =
    open && targetClassName && !isDisabled ? `${targetClassName}\0${debouncedSearch}\0${retryToken}` : undefined;
  const [loaded, setLoaded] = useState<{
    key: string;
    options: NavigationTargetOption[];
    hasMore: boolean;
    error?: unknown;
  }>();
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
      (error: unknown) => {
        if (requestIdRef.current === requestId) {
          setLoaded({ key: queryKey, options: [], hasMore: false, error });
          setHighlightedIndex(0);
        }
      },
    );
    return undefined;
  }, [queryKey, targetClassName, debouncedSearch, imodelAccess, labelFactory]);

  const isLoading = !!queryKey && loaded?.key !== queryKey;
  const loadedOptions = queryKey && loaded?.key === queryKey ? loaded.options : [];
  const loadError = queryKey && loaded?.key === queryKey ? loaded.error : undefined;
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

  const closePicker = (restoreFocus = false) => {
    if (restoreFocus && id) {
      pendingFocusEditorId = id;
    }
    setOpen(false);
  };

  useEffect(() => {
    if (!open && id && pendingFocusEditorId === id) {
      triggerRef.current?.focus();
      const timer = setTimeout(() => {
        if (pendingFocusEditorId === id) {
          pendingFocusEditorId = undefined;
        }
      }, 150);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [open, id]);

  const selectOption = (next: NavigationTargetOption | undefined, restoreFocus = false) => {
    if (restoreFocus && id) {
      pendingFocusEditorId = id;
    }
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
      selectOption(undefined, true);
    }
  };

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) {
      return;
    }
    if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      openPicker();
    } else if (event.key === "Escape") {
      event.stopPropagation();
      closePicker();
    }
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      closePicker(true);
      return;
    }
    if (!(event.target instanceof HTMLInputElement)) {
      return;
    }
    if (event.key === "Tab" && !event.shiftKey && loadError !== undefined && retryButtonRef.current) {
      event.preventDefault();
      retryButtonRef.current.focus();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlightedIndex((i) => Math.min(i + 1, Math.max(loadedOptions.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlightedIndex((i) => Math.max(i - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (loadedOptions[highlightedIndex]) {
        selectOption(loadedOptions[highlightedIndex], true);
      }
    }
  };

  const anchorWidth = anchorEl?.getBoundingClientRect().width ?? 0;
  const activeOptionId =
    open && !isLoading && loadedOptions[highlightedIndex] ? `${listboxId}-opt-${highlightedIndex}` : undefined;
  const closedAriaLabel = metadata.extendedData?.label
    ? value
      ? `${metadata.extendedData.label}: ${value.label}`
      : metadata.extendedData.label
    : (value?.label ?? "Select target");

  useEffect(() => {
    if (open && activeOptionId) {
      document.getElementById(activeOptionId)?.scrollIntoView({ block: "nearest" });
    }
  }, [open, activeOptionId]);

  const handleFocusOut = (relatedTarget: EventTarget | null) => {
    if (!open || !relatedTarget) {
      return;
    }
    const targetNode = relatedTarget as Node;
    if (!editorContainerRef.current?.contains(targetNode) && !popperPaperRef.current?.contains(targetNode)) {
      closePicker();
    }
  };

  return (
    <ClickAwayListener onClickAway={() => open && closePicker()}>
      <div
        ref={editorContainerRef}
        className="ContentPropertiesWidget-navigation-editor"
        onClick={(event) => event.stopPropagation()}
        onBlur={(event) => handleFocusOut(event.relatedTarget)}
        onKeyDown={(event) => {
          if (open && event.key === "Escape") {
            event.stopPropagation();
            closePicker(true);
            return;
          }
          // NavigationPropertyPicker commits explicitly; prevent CommittingEditor from remounting it on Enter/Tab.
          if (event.key === "Enter" || event.key === "Tab") {
            event.stopPropagation();
          }
        }}
      >
        {open ? (
          <div
            ref={setAnchorEl}
            className="ContentPropertiesWidget-nav-search-field"
            data-populated={!!value || undefined}
            onKeyDown={handleSearchKeyDown}
          >
            <TextField
              size="small"
              fullWidth
              autoFocus
              inputRef={searchInputRef}
              placeholder={targetClassLabel ? `Search ${targetClassLabel}...` : "Search..."}
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              slotProps={{
                htmlInput: {
                  id,
                  role: "combobox",
                  "aria-expanded": true,
                  "aria-haspopup": "listbox",
                  "aria-autocomplete": "list",
                  "aria-controls": listboxId,
                  "aria-activedescendant": activeOptionId,
                  "aria-label": targetClassLabel ? `Search ${targetClassLabel}` : "Search",
                },
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <Icon href={svgSearch} />
                    </InputAdornment>
                  ),
                  endAdornment: (
                    <InputAdornment position="end">
                      {searchText ? (
                        <IconButton
                          ref={clearSearchButtonRef}
                          size="small"
                          className="ContentPropertiesWidget-nav-action"
                          label="Clear search"
                          onKeyDown={(event) => {
                            if (
                              event.key === "Tab" &&
                              event.shiftKey &&
                              loadError !== undefined &&
                              retryButtonRef.current
                            ) {
                              event.preventDefault();
                              retryButtonRef.current.focus();
                            }
                          }}
                          onClick={(event) => {
                            event.stopPropagation();
                            setSearchText("");
                            searchInputRef.current?.focus();
                          }}
                        >
                          <Icon href={svgDismiss} />
                        </IconButton>
                      ) : null}
                      <IconButton
                        ref={closeButtonRef}
                        size="small"
                        className="ContentPropertiesWidget-nav-action ContentPropertiesWidget-nav-chevron-open"
                        label="Close"
                        onKeyDown={(event) => {
                          if (
                            event.key === "Tab" &&
                            event.shiftKey &&
                            !searchText &&
                            loadError !== undefined &&
                            retryButtonRef.current
                          ) {
                            event.preventDefault();
                            retryButtonRef.current.focus();
                          }
                        }}
                        onClick={(event) => {
                          event.stopPropagation();
                          closePicker(true);
                        }}
                      >
                        <Icon href={svgChevronDown} />
                      </IconButton>
                    </InputAdornment>
                  ),
                },
              }}
            />
          </div>
        ) : (
          <div
            ref={setAnchorEl}
            data-disabled={isDisabled || undefined}
            data-empty={!value || undefined}
            className="ContentPropertiesWidget-nav-picker"
            onClick={openPicker}
          >
            <div
              ref={triggerRef}
              id={id}
              role="combobox"
              tabIndex={isDisabled ? -1 : 0}
              aria-label={closedAriaLabel}
              aria-expanded={false}
              aria-haspopup="listbox"
              aria-disabled={isDisabled || undefined}
              className="ContentPropertiesWidget-nav-picker-trigger"
              onKeyDown={handleTriggerKeyDown}
            >
              {value ? (
                <span className="ContentPropertiesWidget-nav-picker-value">
                  <BisCoreInstanceIcon instanceKey={value.key} />
                  <span className="ContentPropertiesWidget-navigation-value-text">
                    <Typography
                      variant="body-sm"
                      noWrap
                      className="ContentPropertiesWidget-nav-label"
                      render={<span />}
                    >
                      {value.label}
                    </Typography>
                    <Typography
                      variant="caption-md"
                      color="textSecondary"
                      noWrap
                      className="ContentPropertiesWidget-navigation-class"
                      render={<span />}
                    >
                      {currentClassLabel ?? "\u00a0"}
                    </Typography>
                  </span>
                </span>
              ) : (
                <span className="ContentPropertiesWidget-nav-placeholder">{isDisabled ? "\u00a0" : "Select..."}</span>
              )}
            </div>
            <span className="ContentPropertiesWidget-nav-picker-actions">
              {value && !isDisabled && !isRequired ? (
                <IconButton
                  size="small"
                  className="ContentPropertiesWidget-nav-action"
                  label="Clear"
                  onClick={handleClear}
                >
                  <Icon href={svgDismiss} />
                </IconButton>
              ) : null}
              {!isDisabled ? (
                <span className="ContentPropertiesWidget-nav-chevron" aria-hidden="true">
                  <Icon href={svgChevronDown} />
                </span>
              ) : null}
            </span>
          </div>
        )}
        {value ? (
          <Tooltip
            describeChild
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
              variant="outlined"
              size="small"
              className="ContentPropertiesWidget-nav-go"
              aria-label={`Go to ${value.label}`}
              onClick={handleNavigate}
            >
              <Icon href={svgArrowRight} />
            </IconButton>
          </Tooltip>
        ) : (
          <IconButton
            variant="outlined"
            size="small"
            disabled
            className="ContentPropertiesWidget-nav-go"
            label="Go to target"
          >
            <Icon href={svgArrowRight} />
          </IconButton>
        )}
        <Popper
          open={open && !!anchorEl}
          anchorEl={anchorEl}
          placement="bottom-start"
          className="ContentPropertiesWidget-nav-popper"
          sx={{ zIndex: "modal" }}
          style={anchorWidth > 0 ? { minWidth: Math.max(anchorWidth, 260) } : undefined}
        >
          <Paper
            ref={popperPaperRef}
            className="ContentPropertiesWidget-nav-popover"
            elevation={8}
            onBlur={(event) => handleFocusOut(event.relatedTarget)}
          >
            <div className="ContentPropertiesWidget-nav-list-container">
              {isLoading ? (
                <div role="status" className="ContentPropertiesWidget-nav-status">
                  <CircularProgress size={16} aria-label="Loading..." />
                  <Typography variant="caption-md" color="textSecondary">
                    Loading...
                  </Typography>
                </div>
              ) : loadError !== undefined ? (
                <div className="ContentPropertiesWidget-nav-status">
                  <Typography role="alert" variant="caption-md" color="error">
                    {loadError instanceof Error ? loadError.message : "Failed to load targets"}
                  </Typography>
                  <Button
                    ref={retryButtonRef}
                    size="small"
                    onMouseDown={(event) => event.preventDefault()}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.stopPropagation();
                        closePicker(true);
                      } else if (event.key === "Tab") {
                        event.preventDefault();
                        if (event.shiftKey) {
                          searchInputRef.current?.focus();
                        } else {
                          (clearSearchButtonRef.current ?? closeButtonRef.current)?.focus();
                        }
                      }
                    }}
                    onClick={() => {
                      setRetryToken((t) => t + 1);
                      searchInputRef.current?.focus();
                    }}
                  >
                    Retry
                  </Button>
                </div>
              ) : loadedOptions.length === 0 ? (
                <div role="status" className="ContentPropertiesWidget-nav-status">
                  <Typography variant="caption-md" color="textSecondary">
                    No matching targets
                  </Typography>
                </div>
              ) : null}
              <MenuList
                id={listboxId}
                role="listbox"
                variant="menu"
                aria-label={targetClassLabel ? `${targetClassLabel} options` : "Target options"}
                className="ContentPropertiesWidget-nav-menu-list"
                hidden={isLoading || loadError !== undefined || loadedOptions.length === 0}
              >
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
                      id={`${listboxId}-opt-${index}`}
                      role="option"
                      tabIndex={-1}
                      selected={isSelected}
                      aria-selected={isSelected}
                      data-highlighted={isHighlighted || undefined}
                      className="ContentPropertiesWidget-nav-option"
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setHighlightedIndex(index)}
                      onClick={() => selectOption(option)}
                    >
                      <BisCoreInstanceIcon instanceKey={option.key} />
                      <div className="ContentPropertiesWidget-nav-option-text">
                        <Typography variant="body-sm" noWrap>
                          {option.label}
                        </Typography>
                        {showClassLabel ? (
                          <Typography variant="caption-md" color={isSelected ? undefined : "textSecondary"} noWrap>
                            {option.classLabel}
                          </Typography>
                        ) : null}
                      </div>
                    </MenuItem>
                  );
                })}
              </MenuList>
            </div>
            {!isLoading && hasMore ? (
              <Typography variant="caption-md" color="textSecondary" className="ContentPropertiesWidget-nav-more">
                Showing first {TARGET_PAGE_SIZE} — type to filter
              </Typography>
            ) : null}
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
