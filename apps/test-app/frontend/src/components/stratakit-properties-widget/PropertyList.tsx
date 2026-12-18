/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Button,
  IconButton,
  Link,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Tooltip,
  Typography,
} from "@mui/material";
import { svgAdd } from "@stratakit/icons/add";
import { svgBISClass } from "@stratakit/icons/bis-class";
import { svgBISElement } from "@stratakit/icons/bis-element";
import { svgChevronDown } from "@stratakit/icons/chevron-down";
import { svgChevronRight } from "@stratakit/icons/chevron-right";
import { svgCopy } from "@stratakit/icons/copy";
import { svgDelete } from "@stratakit/icons/delete";
import { svgDismiss } from "@stratakit/icons/dismiss";
import { svgEdit } from "@stratakit/icons/edit";
import { svgError } from "@stratakit/icons/error";
import { svgIModel } from "@stratakit/icons/imodel";
import { svgLock } from "@stratakit/icons/lock";
import { svgMoreHorizontal } from "@stratakit/icons/more-horizontal";
import { svgStar, svgStarFilled } from "@stratakit/icons/star";
import { Icon } from "@stratakit/mui";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ClearValueButton, getFieldPlaceholder, getValueError, ValueEditor } from "./Editing";
import { getInstanceKeyString } from "./InstanceLabels";
import { NavigationGoToButton, NavigationLinkCell, UrlAwareTextValue } from "./NavigationPicker";
import { getValueText } from "./PropertiesViewModel";
import { translate } from "./Translate";

import type { CSSProperties, KeyboardEvent, MouseEvent, ReactElement, ReactNode, Ref, RefObject } from "react";
import type { DeepReadonly, InstanceKey } from "@itwin/presentation-shared";
import type { Virtualizer } from "@tanstack/react-virtual";
import type { EditSession } from "./Editing";
import type {
  PropertyCategoryModel,
  PropertyEditorModel,
  PropertyRowModel,
  PropertyValueModel,
} from "./PropertiesViewModel";

type Key = DeepReadonly<InstanceKey>;

/** Expansion state overrides, keyed by category or row ID. Missing entries use the default expansion state. */
export type ExpansionState = Record<string, boolean>;

export interface PropertyListProps {
  /** Accessible name of the list. */
  label: string;
  categories: PropertyCategoryModel[];
  filter: string;
  hideEmptyValues: boolean;
  expansion: ExpansionState;
  onExpansionChange: (id: string, expanded: boolean) => void;
  instanceLabels: Map<string, string>;
  /** Called to show properties of a referenced instance. */
  onShowProperties: (key: Key, roleLabel?: string) => void;
  /** Called to select a referenced instance. Adds a "Select" action to links when set. */
  onSelectInstance?: (key: Key) => void;
  /** IDs of pinned properties (see `getPinId`). Properties can be pinned only when `onTogglePin` is set. */
  pinnedIds?: ReadonlySet<string>;
  onTogglePin?: (pinId: string) => void;
  /**
   * Called to select instances having one of differing values of a property. Adds a "Select in view" action to rows
   * of such values.
   */
  onSelectInstances?: (keys: Key[]) => void;
  /** Shows only properties whose values differ between the instances, with their distinct values expanded. */
  onlyVarying?: boolean;
  /**
   * Renders rows and child categories of root categories without root category headers. When a predicate is given,
   * only headers of matching root categories are omitted.
   */
  omitRootCategoryHeaders?: boolean | ((category: PropertyCategoryModel) => boolean);
  /** Content rendered above the list, scrolling together with it. */
  header?: ReactNode;
  /** Shows labels of the first properties in collapsed categories, hinting what's inside without expanding them. */
  showCollapsedPreviews?: boolean;
  /**
   * Turns values that can be edited into input controls, in place, so that rows keep their positions when switching
   * between reading and editing. Values, and changes to them, come from the session. Other values get a lock.
   */
  editSession?: EditSession;
  /**
   * Called to start editing a value, while reading: on double-clicking it, pressing F2 on its row, or its "Edit value"
   * action. The value's field is focused once editing (see `PropertyListHandle.revealRow`).
   */
  onStartEditing?: (pinId: string) => void;
  handleRef?: Ref<PropertyListHandle>;
}

export interface PropertyListHandle {
  /** Scrolls to the row of a property, expanding its category and struct if needed, and focuses its field. */
  revealRow: (pinId: string) => void;
}

/** Returns the ID used for pinning the property of a row. */
export function getPinId(row: PropertyRowModel): string {
  return row.pinId ?? row.id;
}

/**
 * Renders categorized properties as a virtualized, keyboard-navigable tree grid: categories and nested values expand
 * and collapse, every property row has a label cell and a value cell.
 */
export function PropertyList(props: PropertyListProps) {
  const { label, categories, filter, hideEmptyValues, expansion, onExpansionChange, instanceLabels } = props;
  const { onShowProperties, onSelectInstance, pinnedIds, onTogglePin } = props;
  const { omitRootCategoryHeaders, header, showCollapsedPreviews, onlyVarying } = props;
  const { editSession, handleRef, onStartEditing } = props;
  const isEditing = !!editSession;
  const fieldIdPrefix = useId();
  const copyText = useCallback((text: string) => void navigator.clipboard.writeText(text), []);

  const flatItems = useMemo(() => {
    const visibleCategories = filterCategories({
      categories,
      filter,
      hideEmptyValues,
      instanceLabels,
      onlyVarying,
      keepEditableEmpty: isEditing,
    });
    return flattenCategories({
      categories: visibleCategories,
      expansion,
      // Matches, and differing values with the instances having them, are shown without expanding anything.
      forceExpand: filter.length > 0 || !!onlyVarying,
      omitRootCategoryHeaders:
        typeof omitRootCategoryHeaders === "function" ? omitRootCategoryHeaders : () => !!omitRootCategoryHeaders,
    });
  }, [categories, filter, hideEmptyValues, instanceLabels, onlyVarying, isEditing, expansion, omitRootCategoryHeaders]);
  const hierarchy = useMemo(() => getListHierarchy(flatItems), [flatItems]);

  const scrollRef = useRef<HTMLDivElement>(null);
  // Rows are positioned below the header, which scrolls together with them.
  const [headerElement, setHeaderElement] = useState<HTMLDivElement | null>(null);
  const [headerHeight, setHeaderHeight] = useState(0);
  useEffect(() => {
    if (!headerElement) {
      return undefined;
    }
    const observer = new ResizeObserver(() => setHeaderHeight(headerElement.offsetHeight));
    observer.observe(headerElement);
    return () => observer.disconnect();
  }, [headerElement]);
  const scrollMargin = header ? headerHeight : 0;
  // oxlint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: flatItems.length,
    getScrollElement: () => scrollRef.current,
    getItemKey: useCallback((index: number) => flatItems[index].id, [flatItems]),
    estimateSize: () => ROW_SIZE,
    overscan: 10,
    scrollMargin,
  });

  // Errors show below fields once the user leaves them for another field, which mustn't move then: rows above the
  // focused row grow upwards, like rows above the viewport do.
  useLayoutEffect(() => {
    virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
      const active = document.activeElement;
      const focusedRow = active && scrollRef.current?.contains(active) ? active.closest("[data-index]") : null;
      const focusedRowIndex = focusedRow ? Number(focusedRow.getAttribute("data-index")) : NaN;
      return item.end <= (instance.scrollOffset ?? 0) || item.index < focusedRowIndex;
    };
  }, [virtualizer]);

  const [focusedIndex, setFocusedIndex] = useState(0);
  const activeIndex = Math.min(focusedIndex, Math.max(flatItems.length - 1, 0));
  // The row to focus may not be rendered until the virtualizer scrolls to it, so keep trying after every render.
  const pendingFocus = useRef<"row" | "field">(undefined);
  useEffect(() => {
    if (!pendingFocus.current) {
      return;
    }
    const row = scrollRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`);
    if (row) {
      const field =
        pendingFocus.current === "field"
          ? row.querySelector<HTMLElement>('input, select, textarea, [role="combobox"][tabindex="0"]')
          : null;
      pendingFocus.current = undefined;
      // Callers scroll the row into view, taking sticky headers into account, possibly smoothly.
      (field ?? row).focus({ preventScroll: true });
    }
  });
  const moveFocus = (index: number, focusTarget: "row" | "field" = "row") => {
    const target = Math.max(0, Math.min(index, flatItems.length - 1));
    pendingFocus.current = focusTarget;
    setFocusedIndex(target);
    const scrollElement = scrollRef.current;
    const measurement = virtualizer.measurementsCache.at(target);
    // Headers of the categories the row is in stick to the top, so it has to be below them.
    const headersHeight = getCategoryHeadersHeight({ index: target, items: flatItems, hierarchy, virtualizer });
    if (target === 0) {
      // Scroll to the very top, so that the header is visible too.
      scrollElement?.scrollTo({ top: 0 });
    } else if (scrollElement && measurement && measurement.start < scrollElement.scrollTop + headersHeight) {
      scrollElement.scrollTop = measurement.start - headersHeight;
    } else {
      virtualizer.scrollToIndex(target);
    }
  };

  // Clicking the chevron of a header stuck to the top collapses its section, and clicking anywhere else scrolls to the
  // start of the section, like sticky scroll in VS Code trees. Either way, the header stays where it was, under the
  // pointer: collapsing brings the next category right after it, and scrolling brings the start of its category.
  const onStickyHeaderClick = (index: number, top: number, part: "header" | "expander") => {
    const start = virtualizer.measurementsCache.at(index)?.start;
    const collapse = part === "expander";
    if (scrollRef.current && start !== undefined) {
      scrollRef.current.scrollTo({ top: start - top, behavior: collapse ? "auto" : getScrollBehavior() });
    }
    if (collapse) {
      onExpansionChange(flatItems[index].expansionId, false);
    }
    pendingFocus.current = "row";
    setFocusedIndex(index);
  };

  // Rows of properties in collapsed categories or structs aren't in the list, so those are expanded first.
  const pendingReveal = useRef<string>(undefined);
  const revealRow = (pinId: string, expand = true) => {
    const index = flatItems.findIndex((item) => item.type === "row" && getPinId(item.row) === pinId);
    if (index !== -1) {
      pendingFocus.current = "field";
      setFocusedIndex(index);
      // A row in view stays where it is, e.g. one that was double-clicked. Others go to the middle of the list, clear of
      // sticky headers, and of a footer that may grow.
      const measurement = virtualizer.measurementsCache.at(index);
      const scrollElement = scrollRef.current;
      const headersHeight = getCategoryHeadersHeight({ index, items: flatItems, hierarchy, virtualizer });
      const isInView =
        !!measurement &&
        !!scrollElement &&
        measurement.start >= scrollElement.scrollTop + headersHeight &&
        measurement.end <= scrollElement.scrollTop + scrollElement.clientHeight;
      if (!isInView) {
        virtualizer.scrollToIndex(index, { align: "center" });
      }
      // A rendered field is focused right away, as there may be no render to focus it after.
      const field = scrollElement
        ?.querySelector(`[data-index="${index}"]`)
        ?.querySelector<HTMLElement>('input, select, textarea, [role="combobox"][tabindex="0"]');
      if (field) {
        pendingFocus.current = undefined;
        field.focus({ preventScroll: true });
      }
    } else if (expand) {
      findExpansionPath(categories, pinId)?.forEach((id) => onExpansionChange(id, true));
      pendingReveal.current = pinId;
    }
  };
  useImperativeHandle(handleRef, () => ({ revealRow }));
  // An added item is filled in right away: its field is focused, or the field of its first member, for structs.
  const onAddItem = (array: PropertyRowModel) => {
    if (!editSession || !array.itemTemplate) {
      return;
    }
    const itemId = editSession.addItem(array);
    const template = array.itemTemplate;
    const firstMember = template.emptyMembers?.[0];
    if (firstMember) {
      onExpansionChange(`${array.id}/${itemId}`, true);
    }
    const itemPinId = `${getPinId(array)}/${itemId}`;
    pendingReveal.current = firstMember
      ? `${itemPinId}${getPinId(firstMember).slice(getPinId(template).length)}`
      : itemPinId;
  };
  useEffect(() => {
    const pinId = pendingReveal.current;
    if (pinId !== undefined) {
      pendingReveal.current = undefined;
      revealRow(pinId, false);
    }
  });

  // Switching between reading and editing adds and removes rows of empty values, which mustn't move the rows in view,
  // so the first fully visible row stays where it was. In case that row goes away, the next few rows are candidates
  // too. Values cross-fade, while rows stay still.
  const scrollAnchors = useRef<Array<{ id: string; offset: number }>>([]);
  const captureScrollAnchor = () => {
    const scrollElement = scrollRef.current;
    const first = scrollElement ? virtualizer.getVirtualItemForOffset(scrollElement.scrollTop) : undefined;
    const anchors: Array<{ id: string; offset: number }> = [];
    for (let index = first?.index ?? flatItems.length; index < flatItems.length && anchors.length < 5; ++index) {
      const measurement = virtualizer.measurementsCache.at(index);
      if (!scrollElement || !measurement) {
        break;
      }
      if (measurement.start >= scrollElement.scrollTop) {
        anchors.push({ id: flatItems[index].id, offset: scrollElement.scrollTop - measurement.start });
      }
    }
    scrollAnchors.current = anchors;
  };
  const wasEditing = useRef(isEditing);
  useLayoutEffect(() => {
    const scrollElement = scrollRef.current;
    if (wasEditing.current !== isEditing && scrollElement) {
      wasEditing.current = isEditing;
      for (const anchor of scrollAnchors.current) {
        const index = flatItems.findIndex((item) => item.id === anchor.id);
        const start = index !== -1 ? virtualizer.measurementsCache.at(index)?.start : undefined;
        if (start !== undefined) {
          scrollElement.scrollTop = start + anchor.offset;
          break;
        }
      }
      fadeInValues(scrollElement);
    }
    captureScrollAnchor();
  });
  useEffect(() => {
    const scrollElement = scrollRef.current;
    scrollElement?.addEventListener("scroll", captureScrollAnchor, { passive: true });
    return () => scrollElement?.removeEventListener("scroll", captureScrollAnchor);
  });

  const getEditActions = (row: PropertyRowModel): RowAction[] => {
    if (!editSession) {
      return [];
    }
    const actions: RowAction[] = [];
    const { editor, arrayItem } = row;
    if (
      editor &&
      !isReadOnlyEditor(editor) &&
      !(editor.kind === "instance" && editor.required) &&
      (!row.instancesWithValue || row.elementKey) &&
      editSession.getValue(row, editor) !== null
    ) {
      actions.push({
        id: "clear",
        label: translate(row.value.kind === "varies" ? "clear-values" : "clear-value"),
        icon: svgDismiss,
        onClick: () => editSession.clear(row, editor),
      });
    }
    if (arrayItem) {
      actions.push({
        id: "remove-item",
        label: translate("remove-item"),
        icon: svgDelete,
        onClick: () => editSession.removeItem(arrayItem.array, arrayItem.itemId),
      });
    }
    return actions;
  };

  const getRowActions = (row: PropertyRowModel): RowActions => {
    const favoriteActions = row.instancesWithValue ? [] : getPinActions({ row, pinnedIds, onTogglePin });
    const all = getRowMenuActions({
      row,
      instanceLabels,
      favoriteActions,
      onShowProperties,
      onSelectInstance,
      onCopy: copyText,
      onEdit:
        row.editor && !isReadOnlyEditor(row.editor) && onStartEditing && !isEditing
          ? () => onStartEditing(getPinId(row))
          : undefined,
    });
    return {
      // While editing, the actions of the buttons after fields come first, so they're there for keyboard users too, who
      // go from field to field with Tab, and open the menu with Shift+F10.
      all: [...getEditActions(row), ...all],
      primary: favoriteActions.at(0),
      copy: all.find((action) => action.id === COPY_VALUE_ACTION_ID && !action.disabled),
    };
  };

  // The same menu lists all actions of a row when opened with right click, and actions that aren't inline when opened
  // with the "More actions" button.
  const [rowMenu, setRowMenu] = useState<{
    item: FlatRowItem;
    anchor: HTMLElement;
    position?: { x: number; y: number };
    overflowOnly: boolean;
  }>();
  const openContextMenuForRow = (item: FlatRowItem, rowElement: HTMLElement) => {
    const rect = rowElement.getBoundingClientRect();
    setRowMenu({
      item,
      anchor: rowElement,
      position: { x: rect.left + rect.width / 2, y: rect.bottom },
      overflowOnly: false,
    });
  };
  const onRowContextMenu = useCallback((e: MouseEvent<HTMLElement>, item: FlatRowItem) => {
    e.preventDefault();
    setRowMenu({ item, anchor: e.currentTarget, position: { x: e.clientX, y: e.clientY }, overflowOnly: false });
  }, []);
  const onOpenRowMenu = useCallback(
    (anchor: HTMLElement, item: FlatRowItem) => setRowMenu({ item, anchor, overflowOnly: true }),
    [],
  );
  const rowMenuActions = rowMenu
    ? (() => {
        const { all, primary, copy } = getRowActions(rowMenu.item.row);
        // While editing, the first slot is for clearing values, so pinning is in the menu.
        const { row: menuRow } = rowMenu.item;
        const inlinePrimary = isEditing && (!menuRow.instancesWithValue || menuRow.elementKey) ? undefined : primary;
        // Items of arrays have a button for removing them in place of the copy button.
        const inlineCopy = isEditing && menuRow.arrayItem ? undefined : copy;
        return rowMenu.overflowOnly
          ? all.filter((action) => action !== inlinePrimary && action !== inlineCopy && !EDIT_ACTION_IDS.has(action.id))
          : all;
      })()
    : [];

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Fields handle their own keys, e.g. arrows and Home move the caret, or change the selected option, except for the
    // keys opening the menu of their row.
    if ((e.target as HTMLElement).closest('input, select, textarea, [role="combobox"]')) {
      const fieldRow = (e.target as HTMLElement).closest<HTMLElement>("[data-index]");
      const fieldItem = fieldRow ? flatItems[Number(fieldRow.getAttribute("data-index"))] : undefined;
      if (fieldRow && fieldItem?.type === "row" && (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) {
        openContextMenuForRow(fieldItem, fieldRow);
        e.preventDefault();
      }
      return;
    }
    const item = flatItems[activeIndex] as FlatItem | undefined;
    const rowElement = (e.target as HTMLElement).closest<HTMLElement>("[data-index]");
    if (!item || !rowElement || rowElement.getAttribute("data-index") !== `${activeIndex}`) {
      return;
    }
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      if (item.type === "row") {
        openContextMenuForRow(item, rowElement);
        e.preventDefault();
      }
      return;
    }
    switch (e.key) {
      case "F2":
        if (item.type === "row" && item.row.editor && !isReadOnlyEditor(item.row.editor) && !isEditing) {
          onStartEditing?.(getPinId(item.row));
        }
        break;
      case "ArrowDown":
        moveFocus(activeIndex + 1);
        break;
      case "ArrowUp":
        moveFocus(activeIndex - 1);
        break;
      case "Home":
        moveFocus(0);
        break;
      case "End":
        moveFocus(flatItems.length - 1);
        break;
      case "ArrowRight":
        if (item.expanded === false) {
          onExpansionChange(item.expansionId, true);
        } else if (item.expanded === true) {
          moveFocus(activeIndex + 1);
        }
        break;
      case "ArrowLeft":
        if (item.expanded === true) {
          onExpansionChange(item.expansionId, false);
        } else {
          moveFocus(findParentIndex(flatItems, activeIndex));
        }
        break;
      case "Enter":
        if (item.type === "category" || item.row.children) {
          onExpansionChange(item.expansionId, !item.expanded);
        } else if (item.row.value.kind === "link") {
          onShowProperties(item.row.value.key, getRowLabel(item.row, instanceLabels));
        } else if (item.row.value.kind === "instances") {
          // A single related instance opens directly, others are picked from the context menu.
          if (item.row.value.keys.length === 1) {
            onShowProperties(item.row.value.keys[0], getRowLabel(item.row, instanceLabels));
          } else {
            openContextMenuForRow(item, rowElement);
          }
        }
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  // Keep a row in the tab order, even when the focused row is scrolled out of the rendered range.
  const virtualItems = virtualizer.getVirtualItems();
  const tabbableIndex = virtualItems.some((virtualItem) => virtualItem.index === activeIndex)
    ? activeIndex
    : (virtualItems[0]?.index ?? activeIndex);

  const headerContainer = header ? (
    <div ref={setHeaderElement} className="StrataKitPropertyList-header">
      {header}
    </div>
  ) : null;

  if (flatItems.length === 0) {
    const message = (
      <div className="StrataKitPropertiesWidget-message">
        <Typography variant="body-sm" color="textSecondary">
          {filter ? translate("no-matches", { filter }) : translate(onlyVarying ? "no-differences" : "no-properties")}
        </Typography>
      </div>
    );
    return headerContainer ? (
      <div className="StrataKitPropertyList-scroll">
        {headerContainer}
        {message}
      </div>
    ) : (
      message
    );
  }

  const renderStickyRow = (stickyItem: StickyItem, zIndex: number, last: boolean) => {
    const item = flatItems[stickyItem.index];
    return (
      <VirtualRow
        key={item.id}
        index={stickyItem.index}
        start={stickyItem.top}
        sticky={{
          size: stickyItem.size,
          zIndex,
          last,
          onClick: (part) => onStickyHeaderClick(stickyItem.index, stickyItem.top, part),
        }}
        item={item}
        showCollapsedPreview={false}
        tabbable={false}
        filter={filter}
        instanceLabels={instanceLabels}
        onExpansionChange={onExpansionChange}
        onShowProperties={onShowProperties}
        onContextMenu={onRowContextMenu}
        onOpenMenu={onOpenRowMenu}
      />
    );
  };

  return (
    <div ref={scrollRef} className="StrataKitPropertyList-scroll" data-editing={isEditing || undefined}>
      {headerContainer}
      <StickyHeaders
        scrollRef={scrollRef}
        virtualizer={virtualizer}
        items={flatItems}
        hierarchy={hierarchy}
        renderRow={renderStickyRow}
      />
      <div
        role="treegrid"
        aria-label={label}
        aria-rowcount={flatItems.length}
        className="StrataKitPropertyList"
        style={{ height: virtualizer.getTotalSize() }}
        onKeyDown={onKeyDown}
        onFocus={(e) => {
          const index = Number((e.target as HTMLElement).closest("[data-index]")?.getAttribute("data-index"));
          if (!isNaN(index) && index !== activeIndex) {
            setFocusedIndex(index);
          }
        }}
      >
        {virtualItems.map((virtualItem) => {
          const item = flatItems[virtualItem.index];
          return (
            <VirtualRow
              key={virtualItem.key}
              ref={virtualizer.measureElement}
              index={virtualItem.index}
              start={virtualItem.start - scrollMargin}
              item={item}
              showCollapsedPreview={!!showCollapsedPreviews}
              tabbable={virtualItem.index === tabbableIndex}
              filter={filter}
              instanceLabels={instanceLabels}
              actions={item.type === "row" ? getRowActions(item.row) : undefined}
              editSession={editSession}
              fieldIdPrefix={fieldIdPrefix}
              onExpansionChange={onExpansionChange}
              onShowProperties={onShowProperties}
              onContextMenu={onRowContextMenu}
              onOpenMenu={onOpenRowMenu}
              onAddItem={onAddItem}
              onStartEditing={onStartEditing}
            />
          );
        })}
      </div>
      <Menu
        open={!!rowMenu}
        onClose={() => setRowMenu(undefined)}
        anchorReference={rowMenu?.position ? "anchorPosition" : "anchorEl"}
        anchorEl={rowMenu?.anchor}
        anchorPosition={rowMenu?.position ? { top: rowMenu.position.y, left: rowMenu.position.x } : undefined}
        // The "More actions" button is at the end of the row, so the menu opens towards the start.
        anchorOrigin={{ vertical: "bottom", horizontal: rowMenu?.position ? "left" : "right" }}
        transformOrigin={{ vertical: "top", horizontal: rowMenu?.position ? "left" : "right" }}
        slotProps={{ list: { dense: true } }}
      >
        {rowMenuActions.map((action) => (
          <MenuItem
            key={action.id}
            disabled={action.disabled}
            selected={action.active}
            onClick={() => {
              const anchor = rowMenu?.anchor;
              setRowMenu(undefined);
              if (anchor) {
                action.onClick(anchor);
              }
            }}
          >
            <ListItemIcon>{action.icon ? <Icon href={action.icon} /> : null}</ListItemIcon>
            <ListItemText>{action.label}</ListItemText>
          </MenuItem>
        ))}
      </Menu>
    </div>
  );
}

/**
 * An action of a property row, e.g. pinning the property, or copying its value. Up to two actions of a row are
 * shown inline, in a column reserved at the end of the row, so they don't move with the value's length, and the rest
 * are in the row's "More actions" menu.
 */
interface RowAction {
  id: string;
  label: string;
  icon?: string;
  /** Whether the action is in effect, e.g. the property is pinned. Inline actions in effect are always visible. */
  active?: boolean;
  disabled?: boolean;
  onClick: (anchor: HTMLElement) => void;
}

/** IDs of built-in actions, that are shown inline when available. */
/** Height of a row: a value or a field, with half of the gap between rows above and below it (see the CSS). */
const ROW_SIZE = 36;

function getScrollBehavior(): ScrollBehavior {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}

const COPY_VALUE_ACTION_ID = "copy-value";

/** All actions of a row, in the order they're listed in the row's menu. */
function getRowMenuActions(props: {
  row: PropertyRowModel;
  instanceLabels: Map<string, string>;
  favoriteActions: RowAction[];
  onShowProperties: (key: Key, roleLabel?: string) => void;
  onSelectInstance?: (key: Key) => void;
  onCopy: (text: string) => void;
  onEdit?: () => void;
}): RowAction[] {
  const { row, instanceLabels, favoriteActions, onShowProperties, onSelectInstance, onCopy, onEdit } = props;
  const valueText = getRowValueText(row, instanceLabels);
  const { instancesWithValue } = row;
  const actions: RowAction[] = [
    ...(instancesWithValue?.length === 1
      ? [
          {
            id: "show-instance",
            label: translate("show-properties-of", { label: getRowLabel(row, instanceLabels) }),
            onClick: () => onShowProperties(instancesWithValue[0]),
          },
        ]
      : []),
    ...favoriteActions,
    ...(onEdit ? [{ id: "edit", label: translate("edit-value"), icon: svgEdit, onClick: onEdit }] : []),
    {
      id: COPY_VALUE_ACTION_ID,
      label: translate("copy-value"),
      icon: svgCopy,
      disabled: !valueText,
      onClick: () => onCopy(valueText),
    },
    {
      id: "copy-property",
      label: translate("copy-property"),
      onClick: () => onCopy(`${getRowLabel(row, instanceLabels)}: ${valueText}`),
    },
  ];
  if (row.value.kind === "instances") {
    const roleLabel = getRowLabel(row, instanceLabels);
    for (const instanceKey of row.value.keys) {
      const instanceLabel = instanceLabels.get(getInstanceKeyString(instanceKey)) || instanceKey.id;
      actions.push({
        id: `show:${getInstanceKeyString(instanceKey)}`,
        label: translate("show-properties-of", { label: instanceLabel }),
        onClick: () => onShowProperties(instanceKey, roleLabel),
      });
    }
  }
  const key = row.value.kind === "link" ? row.value.key : row.instanceKey;
  if (key) {
    const roleLabel = row.value.kind === "link" ? getRowLabel(row, instanceLabels) : undefined;
    actions.push({
      id: "show-properties",
      label: translate("show-properties"),
      onClick: () => onShowProperties(key, roleLabel),
    });
    if (onSelectInstance) {
      actions.push({ id: "select", label: translate("select-instance"), onClick: () => onSelectInstance(key) });
    }
  }
  return actions;
}

/**
 * Actions of a row: all of them, as listed in the row's menu, and the two shown inline, each in its own slot, so that
 * actions don't move between rows. The first slot is for selecting instances having a differing value, or pinning the
 * property, the second one is for copying the value.
 */
interface RowActions {
  all: RowAction[];
  primary?: RowAction;
  copy?: RowAction;
}

/** Pinning the property of a row to the top, for every element having it, which is how properties are marked as favorites. */
function getPinActions(props: {
  row: PropertyRowModel;
  pinnedIds?: ReadonlySet<string>;
  onTogglePin?: (pinId: string) => void;
}): RowAction[] {
  const { row, pinnedIds, onTogglePin } = props;
  if (!onTogglePin) {
    return [];
  }
  const pinId = getPinId(row);
  const isPinned = !!pinnedIds?.has(pinId);
  return [
    {
      id: "pin",
      label: translate(isPinned ? "unpin" : "pin"),
      icon: isPinned ? svgStarFilled : svgStar,
      active: isPinned,
      onClick: () => onTogglePin(pinId),
    },
  ];
}

interface FlatItemBase {
  id: string;
  /** ID of the category or row whose expansion state the item represents. */
  expansionId: string;
  level: number;
  posInSet: number;
  setSize: number;
  /** `undefined` for items that can't be expanded. */
  expanded?: boolean;
}
interface FlatCategoryItem extends FlatItemBase {
  type: "category";
  category: PropertyCategoryModel;
  expanded: boolean;
  /** Number of properties in the category and its descendants. */
  propertiesCount: number;
  /**
   * What the header stands for: an element, when elements are shown separately, a group of properties, or a group
   * within a group. They look different, so that nested headers don't read as a pile of equal sections.
   */
  headerKind: "element" | "class" | "imodel" | "group" | "subgroup";
  /** Set for a class inside an iModel, which is a heading within the iModel's band, rather than a band of its own. */
  insideBand?: boolean;
}
interface FlatRowItem extends FlatItemBase {
  type: "row";
  row: PropertyRowModel;
  /** Number of rows the row is nested in, e.g. 1 for struct members, as opposed to `level` that counts categories too. */
  depth: number;
  /** True on a top-level (`depth === 0`) expanded parent row (varies, struct, or array) with visible child rows. */
  isGroupStart?: boolean;
  /** True on the final visible descendant row of a top-level expanded group. */
  isGroupEnd?: boolean;
}
type FlatItem = FlatCategoryItem | FlatRowItem;

function findParentIndex(items: FlatItem[], index: number) {
  const level = items[index].level;
  for (let i = index - 1; i >= 0; --i) {
    if (items[i].level < level) {
      return i;
    }
  }
  return index;
}

/** Parent-child relationships of flat items, which tell what the headers of every item are. */
interface ListHierarchy {
  /** Index of the parent of every item, or -1 for root items. */
  parents: number[];
  /** Index of the last descendant of every item, or the item's own index when it has no children. */
  lastDescendants: number[];
}

function getListHierarchy(items: FlatItem[]): ListHierarchy {
  const parents = items.map(() => -1);
  const lastDescendants = items.map((_, index) => index);
  const ancestors: number[] = [];
  items.forEach((item, index) => {
    while (ancestors.length > 0 && items[ancestors[ancestors.length - 1]].level >= item.level) {
      lastDescendants[ancestors[ancestors.length - 1]] = index - 1;
      ancestors.pop();
    }
    parents[index] = ancestors.length > 0 ? ancestors[ancestors.length - 1] : -1;
    ancestors.push(index);
  });
  ancestors.forEach((index) => (lastDescendants[index] = items.length - 1));
  return { parents, lastDescendants };
}

type ListVirtualizer = Virtualizer<HTMLDivElement, Element>;

function getCategoryHeadersHeight(props: {
  index: number;
  items: FlatItem[];
  hierarchy: ListHierarchy;
  virtualizer: ListVirtualizer;
}) {
  const { index, items, hierarchy, virtualizer } = props;
  let height = 0;
  for (let parent = hierarchy.parents[index]; parent !== -1; parent = hierarchy.parents[parent]) {
    if (items[parent].type === "category") {
      height += virtualizer.measurementsCache.at(parent)?.size ?? 0;
    }
  }
  return height;
}

interface StickyItem {
  index: number;
  /** Position from the top of the list viewport. */
  top: number;
  size: number;
}

/** Sticky headers may cover at most this part of the list viewport, so that there's always room for properties. */
const MAX_STICKY_HEADERS_RATIO = 0.5;

/**
 * Finds headers of the expanded categories that the rows at the top of the viewport are in, so they can be stacked at
 * the top. Every header stays in view while any of its rows is, and the next one pushes it out when the category
 * ends, so it's not possible to scroll past a header without leaving its category. Properties, including structs and
 * arrays, scroll past like any other rows.
 */
function getStickyItems(props: {
  items: FlatItem[];
  hierarchy: ListHierarchy;
  virtualizer: ListVirtualizer;
  scrollTop: number;
  viewportHeight: number;
}): StickyItem[] {
  const { items, hierarchy, virtualizer, scrollTop, viewportHeight } = props;
  const result: StickyItem[] = [];
  let parent = -1;
  let stackBottom = 0;
  for (;;) {
    // The item at the bottom of the stack is in the next header's group, unless the group of the last header ended.
    const boundary = scrollTop + stackBottom;
    let candidate = virtualizer.getVirtualItemForOffset(boundary)?.index ?? -1;
    while (candidate !== -1 && hierarchy.parents[candidate] !== parent) {
      candidate = hierarchy.parents[candidate];
    }
    const candidateItem = candidate === -1 ? undefined : items[candidate];
    if (
      candidateItem?.type !== "category" ||
      !candidateItem.expanded ||
      hierarchy.lastDescendants[candidate] === candidate
    ) {
      break;
    }
    const header = virtualizer.measurementsCache.at(candidate);
    const groupEnd = virtualizer.measurementsCache.at(hierarchy.lastDescendants[candidate]);
    if (
      !header ||
      !groupEnd ||
      header.start >= boundary ||
      stackBottom + header.size > viewportHeight * MAX_STICKY_HEADERS_RATIO
    ) {
      break;
    }
    const top = Math.min(stackBottom, groupEnd.end - scrollTop - header.size);
    result.push({ index: candidate, top, size: header.size });
    stackBottom = top + header.size;
    parent = candidate;
  }
  return result;
}

/**
 * Copies of headers of the categories that rows at the top are in, stuck to the top of the list. They work like the
 * headers themselves, e.g. collapse their categories, but are hidden from assistive technologies, which get the headers.
 * Rows aren't rendered by the virtualizer when they're out of view, so CSS `position: sticky` can't be used.
 */
function StickyHeaders(props: {
  scrollRef: RefObject<HTMLDivElement | null>;
  virtualizer: ListVirtualizer;
  items: FlatItem[];
  hierarchy: ListHierarchy;
  renderRow: (item: StickyItem, zIndex: number, last: boolean) => ReactElement;
}) {
  const { scrollRef, virtualizer, items, hierarchy, renderRow } = props;
  // The virtualizer re-renders only when the rendered range changes, but headers move with every scrolled pixel.
  const [viewport, setViewport] = useState({ scrollTop: 0, height: 0 });
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) {
      return undefined;
    }
    const update = () =>
      setViewport((prev) =>
        prev.scrollTop === element.scrollTop && prev.height === element.clientHeight
          ? prev
          : { scrollTop: element.scrollTop, height: element.clientHeight },
      );
    update();
    element.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => {
      element.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [scrollRef]);

  const stickyItems = getStickyItems({
    items,
    hierarchy,
    virtualizer,
    scrollTop: viewport.scrollTop,
    viewportHeight: viewport.height,
  });
  if (stickyItems.length === 0) {
    return null;
  }
  return (
    <div className="StrataKitPropertyList-stickyHeaders" aria-hidden>
      {stickyItems.map((stickyItem, position) =>
        // Outer headers are on top, so that an inner header slides under them when it's pushed out.
        renderRow(stickyItem, stickyItems.length - position, position === stickyItems.length - 1),
      )}
    </div>
  );
}

/** IDs of categories and structs to expand to show the row of a property, or `undefined` if there's no such row. */
function findExpansionPath(
  categories: PropertyCategoryModel[],
  pinId: string,
  path: string[] = [],
): string[] | undefined {
  for (const category of categories) {
    const categoryPath = [...path, category.id];
    const found =
      findRowPath(category.rows, pinId, categoryPath) ??
      findExpansionPath(category.childCategories, pinId, categoryPath);
    if (found) {
      return found;
    }
  }
  return undefined;
}

function findRowPath(rows: PropertyRowModel[], pinId: string, path: string[]): string[] | undefined {
  for (const row of rows) {
    if (getPinId(row) === pinId) {
      return path;
    }
    const found = row.children ? findRowPath(row.children, pinId, [...path, row.id]) : undefined;
    if (found) {
      return found;
    }
  }
  return undefined;
}

/** Fades in values and fields of rendered rows, when switching between reading and editing. */
function fadeInValues(scrollElement: HTMLElement) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return;
  }
  for (const element of scrollElement.querySelectorAll(
    ".StrataKitPropertyList .StrataKitPropertyList-valueCell > :not(.StrataKitPropertyList-rowActions)",
  )) {
    element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
  }
}

/** Turns category and row hierarchy into a flat list of visible items. */
function flattenCategories(props: {
  categories: PropertyCategoryModel[];
  expansion: ExpansionState;
  forceExpand: boolean;
  omitRootCategoryHeaders: (category: PropertyCategoryModel) => boolean;
}): FlatItem[] {
  const { categories, expansion, forceExpand, omitRootCategoryHeaders } = props;
  const result: FlatItem[] = [];
  const addRows = (rows: PropertyRowModel[], level: number, setSize: number, offset = 0, depth = 0) => {
    rows.forEach((row, index) => {
      const expanded = row.children ? (expansion[row.id] ?? forceExpand) : undefined;
      const hasExpandedChildren = Boolean(expanded && row.children && row.children.length > 0);
      result.push({
        type: "row",
        id: `row:${row.id}`,
        expansionId: row.id,
        level,
        posInSet: offset + index + 1,
        setSize,
        row,
        expanded,
        depth,
        ...(depth === 0 && hasExpandedChildren ? { isGroupStart: true } : undefined),
      });
      if (hasExpandedChildren && row.children) {
        addRows(row.children, level + 1, row.children.length, 0, depth + 1);
        if (depth === 0) {
          const lastItem = result[result.length - 1];
          if (lastItem.type === "row") {
            lastItem.isGroupEnd = true;
          }
        }
      }
    });
  };
  // Rows and child categories of a category are siblings, so child categories continue rows' positions. Groups are
  // counted from the element they're in, if any.
  const addCategories = (
    list: PropertyCategoryModel[],
    level: number,
    offset: number,
    setSize: number,
    groupDepth: number,
    insideBand = false,
  ) => {
    list.forEach((category, index) => {
      const expanded = expansion[category.id] ?? (forceExpand || category.defaultExpanded);
      result.push({
        type: "category",
        id: `category:${category.id}`,
        expansionId: category.id,
        level,
        posInSet: offset + index + 1,
        setSize,
        category,
        expanded,
        propertiesCount: countProperties(category),
        headerKind: category.elementKey
          ? "element"
          : category.imodelGroup
            ? "imodel"
            : category.classGroup
              ? "class"
              : groupDepth === 0
                ? "group"
                : "subgroup",
        insideBand: insideBand && !!category.classGroup,
      });
      if (expanded) {
        const childCount = category.rows.length + category.childCategories.length;
        addRows(category.rows, level + 1, childCount);
        addCategories(
          category.childCategories,
          level + 1,
          category.rows.length,
          childCount,
          isBandCategory(category) ? 0 : groupDepth + 1,
          insideBand || !!category.imodelGroup,
        );
      }
    });
  };
  // Rows and child categories of root categories without headers become root level items.
  const rootSize = categories.reduce(
    (size, category) =>
      size + (omitRootCategoryHeaders(category) ? category.rows.length + category.childCategories.length : 1),
    0,
  );
  let rootOffset = 0;
  for (const category of categories) {
    if (omitRootCategoryHeaders(category)) {
      addRows(category.rows, 1, rootSize, rootOffset);
      addCategories(category.childCategories, 1, rootOffset + category.rows.length, rootSize, 0);
      rootOffset += category.rows.length + category.childCategories.length;
    } else {
      addCategories([category], 1, rootOffset, rootSize, 0);
      rootOffset += 1;
    }
  }
  return result;
}

/** Counts properties in a category and its descendant categories. */
export function countProperties(category: PropertyCategoryModel): number {
  return category.childCategories.reduce((count, child) => count + countProperties(child), category.rows.length);
}

/**
 * Removes empty values, values that don't match the filter, and with `onlyVarying`, values that don't differ between
 * instances, along with categories left without properties.
 */
export function filterCategories(props: {
  categories: PropertyCategoryModel[];
  filter: string;
  hideEmptyValues: boolean;
  instanceLabels: Map<string, string>;
  onlyVarying?: boolean;
  /** Keeps empty values that can be edited, as they're what users fill in, even when empty values are hidden. */
  keepEditableEmpty?: boolean;
}): PropertyCategoryModel[] {
  const { categories, hideEmptyValues, instanceLabels, onlyVarying, keepEditableEmpty } = props;
  const filter = props.filter.toLocaleLowerCase();
  const matches = (text: string) => text.toLocaleLowerCase().includes(filter);

  const filterRows = (rows: PropertyRowModel[], forceInclude: boolean): PropertyRowModel[] =>
    rows.flatMap((row): PropertyRowModel[] => {
      // Rows of differing values tell which instances have no value, so they're kept even when empty.
      if (row.instancesWithValue) {
        return !filter || forceInclude || matches(getRowValueText(row, instanceLabels)) ? [row] : [];
      }
      if (onlyVarying && !isVaryingRow(row)) {
        return [];
      }
      // While editing, rows that add items to arrays are kept too.
      if (
        hideEmptyValues &&
        row.value.kind === "empty" &&
        !row.children &&
        !(keepEditableEmpty && ((row.editor && !isReadOnlyEditor(row.editor)) || row.addsItemTo))
      ) {
        return [];
      }
      const rowMatches =
        forceInclude ||
        !filter ||
        matches(getRowLabel(row, instanceLabels)) ||
        matches(getRowValueText(row, instanceLabels));
      const children = row.children ? filterRows(row.children, rowMatches) : undefined;
      if (rowMatches || (children && children.length > 0)) {
        return [{ ...row, children }];
      }
      return [];
    });

  const filterCategoryList = (list: PropertyCategoryModel[], forceInclude: boolean): PropertyCategoryModel[] =>
    list.flatMap((category): PropertyCategoryModel[] => {
      const categoryMatches = forceInclude || (!!filter && matches(category.label));
      const rows = filterRows(category.rows, categoryMatches);
      const childCategories = filterCategoryList(category.childCategories, categoryMatches);
      return rows.length > 0 || childCategories.length > 0 ? [{ ...category, rows, childCategories }] : [];
    });

  return filterCategoryList(categories, false);
}

/** Tells whether values of the property differ between instances, or values of any of its struct members do. */
export function isVaryingRow(row: PropertyRowModel): boolean {
  return row.value.kind === "varies" || !!row.children?.some(isVaryingRow);
}

/** Counts properties whose values differ between instances, in categories and their descendant categories. */
export function countVaryingProperties(categories: PropertyCategoryModel[]): number {
  return categories.reduce(
    (count, category) =>
      count + category.rows.filter(isVaryingRow).length + countVaryingProperties(category.childCategories),
    0,
  );
}

const MAX_INSTANCE_LABELS_SHOWN = 3;

function getRowLabel(row: PropertyRowModel, instanceLabels: Map<string, string>) {
  // Rows of differing values are labeled with the instances having the value.
  if (row.instancesWithValue) {
    return row.instancesWithValue.length > MAX_INSTANCE_LABELS_SHOWN
      ? translate("elements-count", { number: `${row.instancesWithValue.length}` })
      : getInstanceLabels(row.instancesWithValue, instanceLabels);
  }
  return (row.instanceKey && instanceLabels.get(getInstanceKeyString(row.instanceKey))) || row.label;
}

function getInstanceLabels(keys: Key[], instanceLabels: Map<string, string>) {
  return keys.map((key) => instanceLabels.get(getInstanceKeyString(key)) || key.id).join(", ");
}

function getRowValueText(row: PropertyRowModel, instanceLabels: Map<string, string>) {
  if (row.value.kind === "instances") {
    return row.value.keys.map((key) => instanceLabels.get(getInstanceKeyString(key)) ?? key.id).join(", ");
  }
  return getValueText(row.value);
}

interface VirtualRowProps {
  index: number;
  start: number;
  item: FlatItem;
  /** Set for copies of headers stuck to the top of the list (see `StickyHeaders`). */
  sticky?: {
    size: number;
    zIndex: number;
    last: boolean;
    /** Called with the part that was clicked: the chevron collapses the section, the rest scrolls to its start. */
    onClick: (part: "header" | "expander") => void;
  };
  showCollapsedPreview: boolean;
  tabbable: boolean;
  filter: string;
  instanceLabels: Map<string, string>;
  /** Actions of property rows. */
  actions?: RowActions;
  /** Set while editing (see `PropertyListProps.editSession`). */
  editSession?: EditSession;
  fieldIdPrefix?: string;
  onExpansionChange: (id: string, expanded: boolean) => void;
  onShowProperties: (key: Key, roleLabel?: string) => void;
  onContextMenu: (e: MouseEvent<HTMLElement>, item: FlatRowItem) => void;
  /** Opens the menu with actions that aren't shown inline. */
  onOpenMenu: (anchor: HTMLElement, item: FlatRowItem) => void;
  /** Adds an item to an array, while editing. */
  onAddItem?: (array: PropertyRowModel) => void;
  /** Starts editing a value, while reading (see `PropertyListProps.onStartEditing`). */
  onStartEditing?: (pinId: string) => void;
}

const VirtualRow = memo(
  forwardRef<HTMLDivElement, VirtualRowProps>(function VirtualRow(props, ref) {
    const { index, start, item, sticky, showCollapsedPreview, tabbable, filter, instanceLabels, actions } = props;
    const { editSession, fieldIdPrefix } = props;
    const { onExpansionChange, onShowProperties, onContextMenu, onOpenMenu, onAddItem, onStartEditing } = props;
    const style = useMemo<CSSProperties>(
      () =>
        ({
          transform: `translateY(${start}px)`,
          "--level": item.level,
          "--depth": item.type === "row" ? item.depth : 0,
          ...(sticky ? { blockSize: sticky.size, zIndex: sticky.zIndex } : undefined),
        }) as CSSProperties,
      [start, item, sticky],
    );
    const commonProps = sticky
      ? // The expansion state is for styling only, as sticky copies are hidden from assistive technologies.
        {
          ref,
          style,
          tabIndex: -1,
          "data-sticky": sticky.last ? "last" : "",
          title: translate("scroll-to-section-start"),
          "aria-expanded": item.expanded,
        }
      : {
          ref,
          role: "row",
          "data-index": index,
          tabIndex: tabbable ? 0 : -1,
          style,
          "aria-rowindex": index + 1,
          "aria-level": item.level,
          "aria-posinset": item.posInSet,
          "aria-setsize": item.setSize,
          "aria-expanded": item.expanded,
        };

    if (item.type === "category") {
      // Bands of elements, classes and iModels, rather than groups of properties.
      const isBand = isBandCategory(item.category);
      const { classGroup, imodelGroup, imodel, summary } = item.category;
      // A collapsed group tells that it hides invalid values.
      const categoryError = !!editSession && !item.expanded && !sticky && hasCategoryError(item.category, editSession);
      return (
        <div
          {...commonProps}
          className="StrataKitPropertyList-row StrataKitPropertyList-category"
          data-kind={item.headerKind}
          data-inside-band={item.insideBand || undefined}
          // Unlike `data-index`, sticky copies have it too, so they're styled like their header.
          data-first={index === 0 || undefined}
          onClick={(e) =>
            sticky
              ? sticky.onClick((e.target as Element).closest(".StrataKitPropertyList-expander") ? "expander" : "header")
              : onExpansionChange(item.expansionId, !item.expanded)
          }
        >
          <div role="gridcell" aria-colspan={2} className="StrataKitPropertyList-categoryCell">
            <Icon
              // Like StrataKit accordions, sections have a chevron pointing down, which turns up when expanded.
              href={svgChevronDown}
              className="StrataKitPropertyList-expander"
            />
            {isBand ? (
              <Icon
                href={imodelGroup ? svgIModel : classGroup ? svgBISClass : svgBISElement}
                className="StrataKitPropertyList-elementIcon"
              />
            ) : null}
            <span className="StrataKitPropertyList-categoryLabel" title={item.category.description}>
              <Highlighted text={item.category.label} filter={filter} />
            </span>
            {/* Classes and iModels tell how many of the elements are of them, rather than how many properties they have. */}
            {summary ? (
              <span className="StrataKitPropertyList-bandCount">{summary}</span>
            ) : (
              <span className="StrataKitPropertyList-count">{item.propertiesCount}</span>
            )}
            {categoryError ? <NestedErrorIcon /> : null}
            {imodel ? (
              <span className="StrataKitPropertyList-imodel" title={imodel.title}>
                <Icon href={svgIModel} />
                <span className="StrataKitPropertyList-imodelName">{imodel.text}</span>
              </span>
            ) : null}
            {/* Labels of an element's first properties don't tell elements apart, so elements have just the count. */}
            {showCollapsedPreview && !item.expanded && !isBand ? (
              <span className="StrataKitPropertyList-preview">{getCategoryPreview(item.category)}</span>
            ) : null}
          </div>
        </div>
      );
    }

    const { row } = item;
    const groupAttrs = {
      "data-group-start": item.isGroupStart ? true : undefined,
      "data-group-child": item.depth > 0 ? true : undefined,
      "data-group-parent": item.expanded && row.children && row.children.length > 0 ? true : undefined,
      "data-group-end": item.isGroupEnd ? true : undefined,
    };
    if (row.addsItemTo) {
      const array = row.addsItemTo;
      return (
        <div {...commonProps} {...groupAttrs} className="StrataKitPropertyList-row StrataKitPropertyList-property">
          {/* Starts where labels of the items start, as it adds an item, rather than a value. */}
          <div
            role="gridcell"
            aria-colspan={2}
            className="StrataKitPropertyList-labelCell StrataKitPropertyList-addItem"
          >
            <Button size="small" variant="text" startIcon={<Icon href={svgAdd} />} onClick={() => onAddItem?.(array)}>
              {translate("add-item", { label: array.label })}
            </Button>
          </div>
        </div>
      );
    }
    const rowLabel = getRowLabel(row, instanceLabels);
    const { instancesWithValue } = row;
    const toggleExpanded = () => onExpansionChange(item.expansionId, !item.expanded);
    // Values in a breakdown of differing values can be edited when they're of a single element.
    const editor = editSession && (!instancesWithValue || row.elementKey) ? row.editor : undefined;
    const fieldId = editor ? `${fieldIdPrefix}-${row.id}`.replace(/[^\w-]/g, "_") : undefined;
    const editValue = editor ? editSession?.getValue(row, editor) : undefined;
    const { arrayItem } = row;
    const error = editor && editSession?.isErrorShown(row) ? getValueError(editor, editValue) : undefined;
    // A collapsed struct or array tells that it hides invalid values.
    const hiddenError = !!editSession && !!row.children && !item.expanded && editSession.hasNestedError(row);
    // While editing, values that can't be edited have a lock, except for structs and arrays, which have editable members.
    const locked = !!editSession && !editor && !instancesWithValue && !row.children;
    const label = <Highlighted text={rowLabel} filter={filter} />;
    return (
      <div
        {...commonProps}
        {...groupAttrs}
        className="StrataKitPropertyList-row StrataKitPropertyList-property"
        data-differing-value={instancesWithValue ? true : undefined}
        data-error={error ? true : undefined}
        onDoubleClick={(e) => {
          // Double-clicking a value starts editing it, unless it's read-only, a link, or a button.
          if (
            !editSession &&
            row.editor &&
            !isReadOnlyEditor(row.editor) &&
            onStartEditing &&
            !(e.target as Element).closest("a, button")
          ) {
            onStartEditing(getPinId(row));
          }
        }}
        onClick={(e) => {
          // Clicking anywhere on a struct or an array expands or collapses it, except on links, buttons and fields.
          if (row.children && !(e.target as Element).closest('a, button, input, select, textarea, [role="combobox"]')) {
            toggleExpanded();
          }
        }}
        onContextMenu={(e) => onContextMenu(e, item)}
        onKeyDown={(e) => {
          // Escape brings back the value from before typing, like it clears the search field.
          if (e.key === "Escape" && editSession?.hasDraft(row)) {
            e.stopPropagation();
            editSession.cancel(row);
          }
        }}
      >
        <div
          role="gridcell"
          className="StrataKitPropertyList-labelCell"
          title={instancesWithValue ? getInstanceLabels(instancesWithValue, instanceLabels) : rowLabel}
        >
          {instancesWithValue ? <Icon href={svgBISElement} className="StrataKitPropertyList-differingIcon" /> : null}
          {fieldId ? (
            <label className="StrataKitPropertyList-label" htmlFor={fieldId}>
              {label}
            </label>
          ) : (
            <span className="StrataKitPropertyList-label">{label}</span>
          )}
        </div>
        <div role="gridcell" className="StrataKitPropertyList-valueCell">
          {editor && editSession && fieldId ? (
            <>
              <ValueEditor
                id={fieldId}
                label={rowLabel}
                editor={editor}
                value={editValue}
                placeholder={getFieldPlaceholder(row, editValue)}
                emptyValue={editSession.getEmptyValue(row, editor)}
                error={error}
                onChange={(newValue) => editSession.setValue(row, editor, newValue)}
                onCommit={() => editSession.commit(row, rowLabel)}
              />
              {row.children ? (
                <IconButton
                  size="small"
                  tabIndex={-1}
                  className="StrataKitPropertyList-valueExpander"
                  label={translate(item.expanded ? "collapse" : "expand")}
                  aria-expanded={Boolean(item.expanded)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleExpanded();
                  }}
                >
                  <Icon href={item.expanded ? svgChevronDown : svgChevronRight} />
                </IconButton>
              ) : null}
            </>
          ) : instancesWithValue && row.value.kind === "empty" ? (
            <span className="StrataKitPropertyList-value StrataKitPropertyList-muted">{translate("empty-value")}</span>
          ) : (
            <>
              <PropertyValue
                value={row.value}
                filter={filter}
                instanceLabels={instanceLabels}
                onShowProperties={onShowProperties}
                instanceKey={row.instanceKey}
                rowLabel={rowLabel}
                expanded={item.expanded}
                onToggleExpanded={row.children ? toggleExpanded : undefined}
              />
              {row.children && row.value.kind !== "varies" ? (
                <IconButton
                  size="small"
                  tabIndex={-1}
                  className="StrataKitPropertyList-valueExpander"
                  label={translate(item.expanded ? "collapse" : "expand")}
                  aria-expanded={Boolean(item.expanded)}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleExpanded();
                  }}
                >
                  <Icon href={item.expanded ? svgChevronDown : svgChevronRight} />
                </IconButton>
              ) : null}
            </>
          )}
          {hiddenError ? <NestedErrorIcon /> : null}
          <span className="StrataKitPropertyList-rowActions">
            {editor && editSession ? (
              isReadOnlyEditor(editor) || (editor.kind === "instance" && editor.required) ? null : (
                <ClearValueButton
                  row={row}
                  editor={editor}
                  session={editSession}
                  className="StrataKitPropertyList-rowAction"
                  slot={1}
                />
              )
            ) : locked ? (
              <span
                className="StrataKitPropertyList-rowAction StrataKitPropertyList-lock"
                data-slot={1}
                data-visible
                title={translate("read-only")}
              >
                <Icon href={svgLock} />
              </span>
            ) : actions?.primary && !editSession ? (
              <RowActionButton action={actions.primary} slot={1} />
            ) : null}
            {editor?.kind === "instance" && editSession ? (
              <NavigationGoToButton
                value={editSession.getValue(row, editor)}
                label={rowLabel}
                className="StrataKitPropertyList-rowAction"
                slot={2}
              />
            ) : arrayItem && editSession ? (
              <IconButton
                size="small"
                className="StrataKitPropertyList-rowAction"
                data-slot={2}
                tabIndex={-1}
                label={translate("remove-item")}
                onClick={() => editSession.removeItem(arrayItem.array, arrayItem.itemId)}
              >
                <Icon href={svgDelete} />
              </IconButton>
            ) : actions?.copy ? (
              <RowActionButton action={actions.copy} slot={2} />
            ) : null}
            <IconButton
              className="StrataKitPropertyList-rowAction"
              data-slot={3}
              size="small"
              tabIndex={-1}
              label={translate("more-actions")}
              aria-haspopup="menu"
              onClick={(e) => onOpenMenu(e.currentTarget, item)}
            >
              <Icon href={svgMoreHorizontal} />
            </IconButton>
          </span>
        </div>
      </div>
    );
  }),
);

/** Tells whether an editor is read-only (e.g. a navigation row shown with a disabled picker and enabled "Go to"). */
function isReadOnlyEditor(editor: PropertyEditorModel | undefined): boolean {
  return editor?.kind === "instance" && editor.readOnly === true;
}

/** Categories of elements, classes and iModels, rather than groups of properties. */
function isBandCategory(category: PropertyCategoryModel) {
  return !!category.elementKey || !!category.classGroup || !!category.imodelGroup;
}

/** IDs of actions of the buttons after fields, while editing (see `getEditActions`). */
const EDIT_ACTION_IDS = new Set(["clear", "remove-item"]);

/** Tells that a collapsed struct, array, or group has invalid values in it. */
function NestedErrorIcon() {
  return (
    <span
      className="StrataKitPropertyEditor-error StrataKitPropertyList-nestedError"
      role="img"
      aria-label={translate("has-invalid-values")}
      title={translate("has-invalid-values")}
    >
      <Icon href={svgError} />
    </span>
  );
}

/** Whether rows of a category, or of its child categories, have errors shown. */
function hasCategoryError(category: PropertyCategoryModel, session: EditSession): boolean {
  return (
    category.rows.some((row) => session.isErrorShown(row) || session.hasNestedError(row)) ||
    category.childCategories.some((child) => hasCategoryError(child, session))
  );
}

function RowActionButton(props: { action: RowAction; slot: number }) {
  const { action, slot } = props;
  return (
    <IconButton
      className="StrataKitPropertyList-rowAction"
      data-slot={slot}
      // Actions in effect, e.g. pins, are always visible.
      data-visible={action.active || undefined}
      data-active={action.active || undefined}
      size="small"
      tabIndex={-1}
      label={action.label}
      aria-pressed={action.active}
      disabled={action.disabled}
      onClick={(e) => action.onClick(e.currentTarget)}
    >
      <Icon href={action.icon ?? svgMoreHorizontal} />
    </IconButton>
  );
}

/** Renders a property value: text, a link to a referenced instance, links to related instances, or "Varies". */
export function PropertyValue(props: {
  value: PropertyValueModel;
  filter: string;
  instanceLabels: Map<string, string>;
  instanceKey?: Key;
  rowLabel?: string;
  onShowProperties: (key: Key, roleLabel?: string) => void;
  /** Whether child rows of a struct or array value are shown, in which case its preview is redundant. */
  expanded?: boolean;
  /** Expands or collapses child rows, e.g. distinct values of differing values. */
  onToggleExpanded?: () => void;
}) {
  const { value, filter, instanceLabels, instanceKey, rowLabel, onShowProperties, expanded, onToggleExpanded } = props;
  switch (value.kind) {
    case "empty":
      // A blank value cell could be mistaken for a missing value, or a value that didn't load.
      return <span className="StrataKitPropertyList-value StrataKitPropertyList-muted">{translate("no-value")}</span>;
    case "text":
      return <UrlAwareTextValue text={value.text} filter={filter} />;
    case "link":
      return (
        <NavigationLinkCell
          instanceKey={value.key}
          text={value.text}
          filter={filter}
          onClick={() => onShowProperties(value.key, rowLabel)}
        />
      );
    case "varies":
      return <VaryingValue values={value.values} expanded={expanded} onClick={onToggleExpanded} />;
    case "nested":
      if (instanceKey) {
        return (
          <InstanceLink text={translate("show-properties")} filter="" onClick={() => onShowProperties(instanceKey)} />
        );
      }
      return <NestedValue value={value} filter={filter} expanded={!!expanded} />;
    case "instances":
      return (
        <span className="StrataKitPropertyList-value StrataKitPropertyList-links">
          {value.keys.map((key, index) => (
            <span key={getInstanceKeyString(key)}>
              {index > 0 ? ", " : null}
              <InstanceLink
                text={instanceLabels.get(getInstanceKeyString(key)) || key.id}
                filter={filter}
                onClick={() => onShowProperties(key, rowLabel)}
              />
            </span>
          ))}
        </span>
      );
  }
}

/** A struct or array value: the number of array items, and a preview of members or items, when collapsed. */
function NestedValue(props: {
  value: Extract<PropertyValueModel, { kind: "nested" }>;
  filter: string;
  expanded: boolean;
}) {
  const { value, filter, expanded } = props;
  if (value.varyingMembers) {
    // What differs matters more than values that don't, which can be seen by expanding the struct.
    const variesText = expanded
      ? translate("varying-members-count", { number: `${value.varyingMembers.length}` })
      : translate("varying-members", { members: value.varyingMembers.join(", ") });
    return (
      <span className="StrataKitPropertyList-value StrataKitPropertyList-varies" title={variesText}>
        <Highlighted text={variesText} filter={filter} />
      </span>
    );
  }
  const preview = expanded ? "" : value.preview;
  const text =
    value.count === undefined
      ? preview
      : value.count === 1
        ? preview
          ? translate("one-item-with-preview", { preview })
          : translate("one-item")
        : preview
          ? translate("items-with-preview", { number: `${value.count}`, preview })
          : translate("items-count", { number: `${value.count}` });
  if (!text) {
    return null;
  }
  return (
    <span className="StrataKitPropertyList-value StrataKitPropertyList-muted" title={text}>
      <Highlighted text={text} filter={filter} />
    </span>
  );
}

const PREVIEW_LABELS_COUNT = 3;

/** Labels of the first few properties and child categories of a category, e.g. "Designer, Lower Limit, …". */
export function getCategoryPreview(category: PropertyCategoryModel): string {
  const labels = [...category.rows.map((row) => row.label), ...category.childCategories.map((child) => child.label)];
  return labels.length > PREVIEW_LABELS_COUNT
    ? `${labels.slice(0, PREVIEW_LABELS_COUNT).join(", ")}, …`
    : labels.join(", ");
}

function InstanceLink(props: { text: string; filter: string; onClick: () => void }) {
  return (
    <Link
      render={<button type="button" tabIndex={-1} />}
      className="StrataKitPropertyList-link"
      title={props.text}
      onClick={(e: MouseEvent) => {
        e.stopPropagation();
        props.onClick();
      }}
    >
      <Highlighted text={props.text} filter={props.filter} />
    </Link>
  );
}

const MAX_VARYING_VALUES_SHOWN = 10;

/**
 * "Varies", with distinct values in a tooltip. When rows of the distinct values can be shown, clicking it expands
 * them, so that it's easy to tell which instances have which value.
 */
function VaryingValue(props: { values: string[]; expanded?: boolean; onClick?: () => void }) {
  const { expanded, onClick } = props;
  const values = props.values.map((value) => value || translate("empty-value"));
  const shown = values.slice(0, MAX_VARYING_VALUES_SHOWN);
  const description = translate("varies-description", { values: shown.join(", ") });
  return (
    <Tooltip
      title={
        <>
          {shown.map((value, index) => (
            <div key={index}>{value}</div>
          ))}
          {values.length > shown.length ? (
            <div>{translate("more-values", { number: `${values.length - shown.length}` })}</div>
          ) : null}
        </>
      }
    >
      {onClick ? (
        <Link
          render={<button type="button" tabIndex={-1} aria-expanded={!!expanded} />}
          className="StrataKitPropertyList-link StrataKitPropertyList-varies StrataKitPropertyList-variesButton"
          aria-label={description}
          onClick={(e: MouseEvent) => {
            e.stopPropagation();
            onClick();
          }}
        >
          <span>{translate("varies", { number: `${values.length}` })}</span>
          <Icon href={expanded ? svgChevronDown : svgChevronRight} className="StrataKitPropertyList-expander" />
        </Link>
      ) : (
        <span className="StrataKitPropertyList-value StrataKitPropertyList-varies" aria-label={description}>
          {translate("varies", { number: `${values.length}` })}
        </span>
      )}
    </Tooltip>
  );
}

/** Text with the first match of the filter highlighted. */
export function Highlighted(props: { text: string; filter: string }) {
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
