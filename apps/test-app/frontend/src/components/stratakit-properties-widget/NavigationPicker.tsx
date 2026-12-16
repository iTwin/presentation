/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { createContext, Fragment, useContext, useEffect, useId, useRef, useState } from "react";
import {
  createDefaultValueFormatter,
  createIModelInstanceLabelSelectClauseFactory,
  ECSql,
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
  Link,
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
import {
  BisCoreInstanceIcon,
  getInstanceClassLabel,
  InstanceTooltipContent,
} from "../content-properties-widget/BisCoreIcons";
import { matchPropertyLinks } from "../content-properties-widget/ElementLinkValueRenderer";
import { translate } from "./Translate";

import type { KeyboardEvent, MouseEvent } from "react";
import type {
  DeepReadonly,
  ECSchemaProvider,
  ECSqlBinding,
  ECSqlQueryExecutor,
  IInstanceLabelSelectClauseFactory,
  InstanceKey,
} from "@itwin/presentation-shared";
import type { EditorValue } from "./Editing";
import type { PropertyEditorModel } from "./PropertiesViewModel";

const TARGET_PAGE_SIZE = 25;
const SEARCH_DEBOUNCE_MS = 150;
const labelFormatter = createDefaultValueFormatter();

type NavigationIModelAccess = ECSchemaProvider & ECSqlQueryExecutor & { imodelKey: string };

export interface NavigationEditorContextValue {
  imodelAccess: NavigationIModelAccess;
  onShowProperties: (key: DeepReadonly<InstanceKey>, roleLabel?: string) => void;
}

/** Provides iModel access and property-navigation callback to navigation link renderers and pickers. */
export const NavigationEditorContext = createContext<NavigationEditorContextValue | undefined>(undefined);

interface NavigationTargetOption {
  key: InstanceKey;
  label: string;
  classLabel?: string;
}

const labelFactoryCache = new WeakMap<ECSchemaProvider & ECSqlQueryExecutor, IInstanceLabelSelectClauseFactory>();
const classLabelSyncCache = new WeakMap<Pick<ECSchemaProvider, "getSchema">, Map<string, string>>();

function getLabelFactory(imodelAccess: ECSchemaProvider & ECSqlQueryExecutor): IInstanceLabelSelectClauseFactory {
  let factory = labelFactoryCache.get(imodelAccess);
  if (!factory) {
    factory = createIModelInstanceLabelSelectClauseFactory({ imodelAccess });
    labelFactoryCache.set(imodelAccess, factory);
  }
  return factory;
}

function getCachedClassLabel(schemaProvider: Pick<ECSchemaProvider, "getSchema">, className: string) {
  return classLabelSyncCache.get(schemaProvider)?.get(normalizeFullClassName(className));
}

function setCachedClassLabel(schemaProvider: Pick<ECSchemaProvider, "getSchema">, className: string, label: string) {
  let map = classLabelSyncCache.get(schemaProvider);
  if (!map) {
    map = new Map();
    classLabelSyncCache.set(schemaProvider, map);
  }
  map.set(normalizeFullClassName(className), label);
}

function useResolvedClassLabel(
  schemaProvider: Pick<ECSchemaProvider, "getSchema"> | undefined,
  className: string | undefined,
): string | undefined {
  const cached = schemaProvider && className ? getCachedClassLabel(schemaProvider, className) : undefined;
  const [resolved, setResolved] = useState<{ className: string; label: string }>();

  useEffect(() => {
    if (!schemaProvider || !className || cached) {
      return undefined;
    }
    let cancelled = false;
    void getInstanceClassLabel(schemaProvider, className).then(
      (label) => {
        setCachedClassLabel(schemaProvider, className, label);
        if (!cancelled) {
          setResolved({ className, label });
        }
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [schemaProvider, className, cached]);

  if (!className) {
    return undefined;
  }
  return cached ?? (resolved?.className === className ? resolved.label : undefined);
}

function HighlightedText(props: { text: string; filter: string }) {
  const { text, filter } = props;
  if (!filter) {
    return <>{text}</>;
  }
  const index = text.toLocaleLowerCase().indexOf(filter.toLocaleLowerCase());
  if (index === -1) {
    return <>{text}</>;
  }
  return (
    <>
      {text.slice(0, index)}
      <mark className="StrataKitPropertyList-match">{text.slice(index, index + filter.length)}</mark>
      {text.slice(index + filter.length)}
    </>
  );
}

function normalizeLinkHref(schema: string, url: string): string {
  return schema === "pw:" ? url.replace(/^pw:(\/\/|\\\\)/, "pw:") : url;
}

/** Renders a read-only navigation link with BisCore icon, target class subtitle, and structured tooltip. */
export function NavigationLinkCell(props: {
  instanceKey: DeepReadonly<InstanceKey>;
  text: string;
  filter: string;
  onClick: () => void;
}) {
  const { instanceKey, text, filter, onClick } = props;
  const context = useContext(NavigationEditorContext);
  const classLabel = useResolvedClassLabel(context?.imodelAccess, instanceKey.className);

  return (
    <Tooltip
      describeChild
      title={
        <InstanceTooltipContent
          icon={<BisCoreInstanceIcon instanceKey={instanceKey} />}
          label={text}
          classLabel={classLabel}
          hint="Click to view properties"
        />
      }
    >
      <button
        type="button"
        tabIndex={-1}
        className="StrataKitNavLink"
        onClick={(event: MouseEvent) => {
          event.stopPropagation();
          onClick();
        }}
      >
        <BisCoreInstanceIcon instanceKey={instanceKey} />
        <span className="StrataKitNavLink-text">
          <span className="StrataKitPropertyList-link StrataKitNavLink-label">
            <HighlightedText text={text} filter={filter} />
          </span>
          {classLabel ? (
            <Typography
              variant="caption-md"
              color="textSecondary"
              noWrap
              className="StrataKitNavLink-class"
              render={<span />}
            >
              {classLabel}
            </Typography>
          ) : null}
        </span>
      </button>
    </Tooltip>
  );
}

/** Renders a read-only string value, turning embedded HTTP(S)/mailto/pw links into clickable external links. */
export function UrlAwareTextValue(props: { text: string; filter: string }) {
  const { text, filter } = props;
  const matches = matchPropertyLinks(text);
  if (matches.length === 0) {
    return (
      <span className="StrataKitPropertyList-value" title={text}>
        <HighlightedText text={text} filter={filter} />
      </span>
    );
  }
  const parts = matches.map(({ index, lastIndex, schema, url }, matchIndex) => {
    const prevEnd = matchIndex === 0 ? 0 : matches[matchIndex - 1].lastIndex;
    const before = text.slice(prevEnd, index);
    const linkText = text.slice(index, lastIndex);
    const href = normalizeLinkHref(schema, url);
    return (
      <Fragment key={index}>
        {before ? <HighlightedText text={before} filter={filter} /> : null}
        <Tooltip describeChild title={href}>
          <Link
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="StrataKitUrlLink"
            onClick={(event: MouseEvent) => event.stopPropagation()}
          >
            <Icon className="StrataKitUrlLink-icon" href={svgWindowPopout} />
            <span className="StrataKitUrlLink-label">
              <HighlightedText text={linkText} filter={filter} />
            </span>
          </Link>
        </Tooltip>
      </Fragment>
    );
  });
  const tail = text.slice(matches[matches.length - 1].lastIndex);
  return (
    <span className="StrataKitPropertyList-value StrataKitUrlText">
      {parts}
      {tail ? <HighlightedText text={tail} filter={filter} /> : null}
    </span>
  );
}

/** Renders a URI text input paired with an "Open link" button enabled whenever the text contains a valid URL. */
export function UrlAwareTextEditor(props: {
  id: string;
  label: string;
  value: string;
  placeholder?: string;
  error?: string;
  onChange: (text: string) => void;
  onCommit: () => void;
  onKeyDown?: (event: KeyboardEvent) => void;
}) {
  const { id, label, value, placeholder, error, onChange, onCommit, onKeyDown } = props;
  const firstLink = value ? matchPropertyLinks(value)[0] : undefined;
  const href = firstLink ? normalizeLinkHref(firstLink.schema, firstLink.url) : undefined;

  return (
    <div className="StrataKitUrlEditor">
      <TextField
        id={id}
        className="StrataKitUrlEditor-input"
        size="small"
        fullWidth
        value={value}
        placeholder={placeholder}
        error={!!error}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onCommit}
        onKeyDown={onKeyDown}
        slotProps={{ htmlInput: { "aria-label": label, "aria-description": error } }}
      />
      {href ? (
        <IconButton
          variant="outlined"
          size="small"
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="StrataKitUrlEditor-go"
          label={`Open link (${href})`}
          onClick={(event: MouseEvent) => event.stopPropagation()}
        >
          <Icon href={svgWindowPopout} />
        </IconButton>
      ) : (
        <IconButton variant="outlined" size="small" disabled className="StrataKitUrlEditor-go" label="Open link">
          <Icon href={svgWindowPopout} />
        </IconButton>
      )}
    </div>
  );
}

function isInstanceEditorValue(value: EditorValue): value is { key: DeepReadonly<InstanceKey>; label: string } {
  return typeof value === "object" && value !== null && "key" in value;
}

function optionKey(key: DeepReadonly<InstanceKey>): string {
  return `${normalizeFullClassName(key.className)}:${key.id}`;
}

/** Row action button for navigating to the currently selected instance of a navigation property editor. */
export function NavigationGoToButton(props: { value: EditorValue; label: string; className?: string; slot?: number }) {
  const { value, label, className, slot } = props;
  const context = useContext(NavigationEditorContext);
  const current = isInstanceEditorValue(value) ? value : undefined;
  const currentClassLabel = useResolvedClassLabel(context?.imodelAccess, current?.key.className);

  if (!current) {
    return (
      <IconButton
        size="small"
        disabled
        tabIndex={-1}
        className={className}
        data-slot={slot}
        data-visible
        label="Go to target"
      >
        <Icon href={svgArrowRight} />
      </IconButton>
    );
  }

  return (
    <Tooltip
      describeChild
      title={
        <InstanceTooltipContent
          icon={<BisCoreInstanceIcon instanceKey={current.key} />}
          label={current.label}
          classLabel={currentClassLabel}
          hint="Click to view properties"
        />
      }
    >
      <IconButton
        size="small"
        tabIndex={-1}
        className={className}
        data-slot={slot}
        data-visible
        aria-label={`Go to ${current.label}`}
        onClick={(event: MouseEvent) => {
          event.stopPropagation();
          context?.onShowProperties(current.key, label);
        }}
      >
        <Icon href={svgArrowRight} />
      </IconButton>
    </Tooltip>
  );
}

/**
 * Searchable, paginated navigation target picker.
 */
export function NavigationTargetPicker(props: {
  id: string;
  label: string;
  editor: Extract<PropertyEditorModel, { kind: "instance" }>;
  value: EditorValue;
  placeholder?: string;
  onChange: (value: EditorValue) => void;
  disabled?: boolean;
}) {
  const { id, label, editor, value, placeholder, onChange, disabled } = props;
  const context = useContext(NavigationEditorContext);
  const imodelAccess = context?.imodelAccess;
  const targetClassName = editor.targetClassName;
  const isRequired = editor.required === true;
  const isDisabled = disabled || editor.readOnly === true || !targetClassName || !imodelAccess;
  const current = isInstanceEditorValue(value) ? value : undefined;

  const listboxId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const popperPaperRef = useRef<HTMLDivElement>(null);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const clearSearchButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const shouldRestoreFocusRef = useRef(false);
  const requestIdRef = useRef(0);

  const [anchorEl, setAnchorEl] = useState<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [retryToken, setRetryToken] = useState(0);
  const [loaded, setLoaded] = useState<{
    key: string;
    options: NavigationTargetOption[];
    hasMore: boolean;
    error?: unknown;
  }>();

  const currentClassLabel = useResolvedClassLabel(imodelAccess, current?.key.className);
  const targetClassLabel = useResolvedClassLabel(open ? imodelAccess : undefined, targetClassName);

  const queryKey =
    open && targetClassName && imodelAccess && !isDisabled
      ? `${targetClassName}\0${debouncedSearch}\0${retryToken}`
      : undefined;

  useEffect(() => {
    const trimmed = searchText.trim();
    const timer = setTimeout(() => setDebouncedSearch(trimmed), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchText]);

  useEffect(() => {
    if (!queryKey || !targetClassName || !imodelAccess) {
      return undefined;
    }
    const requestId = ++requestIdRef.current;
    const labelFactory = getLabelFactory(imodelAccess);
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
  }, [queryKey, targetClassName, debouncedSearch, imodelAccess]);

  useEffect(() => {
    if (!open && shouldRestoreFocusRef.current) {
      shouldRestoreFocusRef.current = false;
      triggerRef.current?.focus();
    }
  }, [open]);

  const isLoading = !!queryKey && loaded?.key !== queryKey;
  const loadedOptions = queryKey && loaded?.key === queryKey ? loaded.options : [];
  const loadError = queryKey && loaded?.key === queryKey ? loaded.error : undefined;
  const hasMore = queryKey && loaded?.key === queryKey ? loaded.hasMore : false;
  const currentKey = current ? optionKey(current.key) : undefined;
  const showNoValueOption = !isRequired && !debouncedSearch && !isLoading && loadError === undefined;
  const optionOffset = showNoValueOption ? 1 : 0;
  const totalOptions = optionOffset + loadedOptions.length;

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
    if (restoreFocus) {
      shouldRestoreFocusRef.current = true;
    }
    setOpen(false);
  };

  const selectOption = (next: NavigationTargetOption | null, restoreFocus = false) => {
    if (restoreFocus) {
      shouldRestoreFocusRef.current = true;
    }
    onChange(next ? { key: next.key, label: next.label } : null);
    setOpen(false);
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
      setHighlightedIndex((i) => Math.min(i + 1, Math.max(totalOptions - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlightedIndex((i) => Math.max(i - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (showNoValueOption && highlightedIndex === 0) {
        selectOption(null, true);
      } else {
        const optionIndex = highlightedIndex - optionOffset;
        if (optionIndex >= 0 && optionIndex < loadedOptions.length) {
          selectOption(loadedOptions[optionIndex], true);
        }
      }
    }
  };

  const anchorWidth = anchorEl?.getBoundingClientRect().width ?? 0;
  const activeOptionId =
    open && !isLoading && loadError === undefined && totalOptions > 0
      ? `${listboxId}-opt-${highlightedIndex}`
      : undefined;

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
    if (!containerRef.current?.contains(targetNode) && !popperPaperRef.current?.contains(targetNode)) {
      closePicker();
    }
  };

  const closedAriaLabel = current ? `${label}: ${current.label}` : label;
  const emptyText = placeholder ?? translate("no-value");

  return (
    <ClickAwayListener onClickAway={() => open && closePicker()}>
      <div
        ref={containerRef}
        className="StrataKitNavPicker"
        onClick={(event) => event.stopPropagation()}
        onBlur={(event) => handleFocusOut(event.relatedTarget)}
        onKeyDown={(event) => {
          if (open && event.key === "Escape") {
            event.stopPropagation();
            closePicker(true);
          }
        }}
      >
        {open ? (
          <div
            ref={setAnchorEl}
            className="StrataKitNavPicker-searchField"
            data-populated={!!current || undefined}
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
                          className="StrataKitNavPicker-action"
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
                        className="StrataKitNavPicker-action StrataKitNavPicker-chevronOpen"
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
            data-empty={!current || undefined}
            className="StrataKitNavPicker-box"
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
              className="StrataKitNavPicker-trigger"
              onKeyDown={handleTriggerKeyDown}
            >
              {current ? (
                <span className="StrataKitNavPicker-value">
                  <BisCoreInstanceIcon instanceKey={current.key} />
                  <span className="StrataKitNavPicker-valueText">
                    <Typography variant="body-sm" noWrap className="StrataKitNavPicker-label" render={<span />}>
                      {current.label}
                    </Typography>
                    {currentClassLabel ? (
                      <Typography
                        variant="caption-md"
                        color="textSecondary"
                        noWrap
                        className="StrataKitNavPicker-class"
                        render={<span />}
                      >
                        {currentClassLabel}
                      </Typography>
                    ) : null}
                  </span>
                </span>
              ) : (
                <span className="StrataKitNavPicker-placeholder">{emptyText}</span>
              )}
            </div>
            {!isDisabled ? (
              <span className="StrataKitNavPicker-chevron" aria-hidden="true">
                <Icon href={svgChevronDown} />
              </span>
            ) : null}
          </div>
        )}
        <Popper
          open={open && !!anchorEl}
          anchorEl={anchorEl}
          placement="bottom-start"
          className="StrataKitNavPicker-popper"
          sx={{ zIndex: "modal" }}
          style={anchorWidth > 0 ? { minWidth: Math.max(anchorWidth, 260) } : undefined}
        >
          <Paper
            ref={popperPaperRef}
            className="StrataKitNavPicker-popover"
            elevation={8}
            onBlur={(event) => handleFocusOut(event.relatedTarget)}
          >
            <div className="StrataKitNavPicker-listContainer">
              {isLoading ? (
                <div role="status" className="StrataKitNavPicker-status">
                  <CircularProgress size={16} aria-label={translate("loading")} />
                  <Typography variant="caption-md" color="textSecondary">
                    {translate("loading")}
                  </Typography>
                </div>
              ) : loadError !== undefined ? (
                <div className="StrataKitNavPicker-status">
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
              ) : totalOptions === 0 ? (
                <div role="status" className="StrataKitNavPicker-status">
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
                className="StrataKitNavPicker-menuList"
                hidden={isLoading || loadError !== undefined || totalOptions === 0}
              >
                {showNoValueOption ? (
                  <MenuItem
                    key="__no-value__"
                    id={`${listboxId}-opt-0`}
                    role="option"
                    tabIndex={-1}
                    selected={value === null}
                    aria-selected={value === null}
                    data-highlighted={highlightedIndex === 0 || undefined}
                    className="StrataKitNavPicker-option StrataKitNavPicker-noValueOption"
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setHighlightedIndex(0)}
                    onClick={() => selectOption(null)}
                  >
                    <Typography variant="body-sm" color="textSecondary" noWrap>
                      {translate("no-value")}
                    </Typography>
                  </MenuItem>
                ) : null}
                {loadedOptions.map((option, index) => {
                  const optionIndex = index + optionOffset;
                  const key = optionKey(option.key);
                  const isSelected = key === currentKey;
                  const isHighlighted = optionIndex === highlightedIndex;
                  const showClassLabel =
                    !!option.classLabel &&
                    option.classLabel !== targetClassLabel &&
                    (!targetClassName ||
                      normalizeFullClassName(option.key.className) !== normalizeFullClassName(targetClassName));
                  return (
                    <MenuItem
                      key={key}
                      id={`${listboxId}-opt-${optionIndex}`}
                      role="option"
                      tabIndex={-1}
                      selected={isSelected}
                      aria-selected={isSelected}
                      data-highlighted={isHighlighted || undefined}
                      className="StrataKitNavPicker-option"
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setHighlightedIndex(optionIndex)}
                      onClick={() => selectOption(option)}
                    >
                      <BisCoreInstanceIcon instanceKey={option.key} />
                      <div className="StrataKitNavPicker-optionText">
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
              <Typography variant="caption-md" color="textSecondary" className="StrataKitNavPicker-more">
                Showing first {TARGET_PAGE_SIZE} — type to filter
              </Typography>
            ) : null}
          </Paper>
        </Popper>
      </div>
    </ClickAwayListener>
  );
}

async function queryNavigationTargets(props: {
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor;
  labelFactory: IInstanceLabelSelectClauseFactory;
  targetClassName: string;
  search: string;
}): Promise<{ items: NavigationTargetOption[]; hasMore: boolean }> {
  const { imodelAccess, labelFactory, targetClassName, search } = props;
  const normalizedTarget = normalizeFullClassName(targetClassName);
  const labelClause = await labelFactory.createSelectClause({ classAlias: "t", className: normalizedTarget });
  const classSelector = ECSql.createClassSelector(normalizedTarget);
  const bindings: ECSqlBinding[] = [];
  let ecsql: string;
  if (search) {
    const escaped = search.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
    bindings.push({ type: "string", value: `%${escaped}%` }, { type: "int", value: TARGET_PAGE_SIZE + 1 });
    ecsql = `SELECT [id], [cls], [lbl] FROM (
      SELECT [t].[ECInstanceId] AS [id], ec_classname([t].[ECClassId], 's.c') AS [cls], (${labelClause}) AS [lbl]
      FROM ${classSelector} [t]
    ) WHERE [lbl] LIKE ? ESCAPE '\\' ORDER BY [lbl], [id] LIMIT ?`;
  } else {
    bindings.push({ type: "int", value: TARGET_PAGE_SIZE + 1 });
    ecsql = `SELECT [t].[ECInstanceId] AS [id], ec_classname([t].[ECClassId], 's.c') AS [cls], (${labelClause}) AS [lbl]
      FROM ${classSelector} [t] ORDER BY [t].[ECInstanceId] LIMIT ?`;
  }
  const reader = imodelAccess.createQueryReader({ ecsql, bindings }, { rowFormat: "Indexes" });
  const raw: Array<{ id: string; className: InstanceKey["className"]; label: string }> = [];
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
    sliced.map(async (entry) => {
      const classLabel = await getInstanceClassLabel(imodelAccess, entry.className);
      setCachedClassLabel(imodelAccess, entry.className, classLabel);
      return { key: { id: entry.id, className: entry.className }, label: entry.label, classLabel };
    }),
  );
  return { items, hasMore };
}
