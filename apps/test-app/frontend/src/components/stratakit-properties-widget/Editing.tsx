/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Checkbox, IconButton, InputAdornment, NativeSelect, Popper, TextField } from "@mui/material";
import { svgDismiss } from "@stratakit/icons/dismiss";
import { svgError } from "@stratakit/icons/error";
import { Icon } from "@stratakit/mui";
import { getInstanceKeyString } from "./InstanceLabels";
import { formatNumber, getNumberExample, parseNumber, toEditedNumber } from "./Numbers";
import { createArrayValue, getValueText, moveRow } from "./PropertiesViewModel";
import { getPinId } from "./PropertyList";
import { translate } from "./Translate";

import type { KeyboardEvent, ReactElement } from "react";
import type { DeepReadonly, InstanceKey } from "@itwin/presentation-shared";
import type { NumberFormat } from "./Numbers";
import type {
  PropertyCategoryModel,
  PropertyEditorModel,
  PropertyRowModel,
  PropertyValueModel,
} from "./PropertiesViewModel";

/**
 * A value being edited, in the form used by input controls. `null` is no value, either because the property has none,
 * or because the user cleared it. `undefined` is values that differ between elements, which are left as they are,
 * unless the user enters a value, or clears them.
 */
export type EditorValue = string | boolean | null | undefined | PointValue | InstanceValue;
type PointValue = { x: string; y: string; z: string };
/** A reference to another instance, with its label, so that it can be shown without loading it. */
type InstanceValue = { key: DeepReadonly<InstanceKey>; label: string };

/** A typed in value, which isn't committed yet: the user is still typing it, or it's invalid. */
interface Draft {
  value: EditorValue;
  /** Why the value can't be committed, as a message for the user. */
  error?: string;
}

/** Editors whose values are typed in, so they're committed on Enter, or when the user leaves the field. */
const TYPED_EDITORS: ReadonlySet<PropertyEditorModel["kind"]> = new Set(["text", "number", "date", "point"]);

/**
 * Editing values of the shown elements, where changes apply right away, like in the AppUI property grid: a typed in
 * value (text, a number, a date, a point) is committed when the user presses Enter, or leaves the field, and other
 * values (checkboxes, dropdowns) as soon as they're changed. Escape brings back the value from before typing. There's
 * nothing to save or discard. The test app opens read-only iModels, so committed values are kept in the panel only
 * (see `SavedChanges`).
 *
 * An invalid value isn't committed: it stays in its field, which tells the error, until it's fixed, or the user
 * presses Escape. Errors show once the user tries to commit the value, rather than while they type.
 *
 * Values are identified by pin IDs (see `getPinId`), so that copies of rows, e.g. pinned ones, share their values.
 * A change applies to all shown elements, unless it's made on a row of some of them (see `PropertyRowModel.elementKey`
 * and `elementKeys`), e.g. when elements are shown separately, or in a breakdown of differing values. A row of all
 * elements shows their value when they have the same one, or "Varies".
 */
export interface EditSession {
  /** The value in the row's field: its typed in value, if any, or its committed value. */
  getValue: (row: PropertyRowModel, editor: PropertyEditorModel) => EditorValue;
  /** The value of an emptied field: `undefined` leaves values that differ as they are, `null` clears the value. */
  getEmptyValue: (row: PropertyRowModel, editor: PropertyEditorModel) => null | undefined;
  /** Values committed in the panel (see `withSavedValues`). */
  savedValues: ReadonlyMap<string, EditorValue>;
  /** Changes the value in the row's field. Typed in values wait for `commit`, other values are committed right away. */
  setValue: (row: PropertyRowModel, editor: PropertyEditorModel, value: EditorValue) => void;
  /**
   * Commits the typed in value of the row, when the user presses Enter, or leaves the field. An invalid value isn't
   * committed: its error shows, and is announced, along with the label of the value.
   */
  commit: (row: PropertyRowModel, label: string) => void;
  /** Whether the row's field has a typed in value, which isn't committed. */
  hasDraft: (row: PropertyRowModel) => boolean;
  /** Drops the typed in value of the row, bringing back the committed one (Escape). */
  cancel: (row: PropertyRowModel) => void;
  /** Drops all typed in values, e.g. invalid ones, when editing stops. */
  cancelAll: () => void;
  /** Clears the row's value, right away. */
  clear: (row: PropertyRowModel, editor: PropertyEditorModel) => void;
  /**
   * IDs of the items of an array (see `PropertyRowModel.itemTemplate`), relative to the array, e.g. `"0"` for its first
   * item in the iModel, and `"new-1"` for an added one, or `undefined` if items aren't changed.
   */
  getItems: (row: PropertyRowModel) => string[] | undefined;
  /** Items of arrays committed in the panel (see `findSavedItems`). */
  savedItems: ReadonlyMap<string, string[]>;
  /** Adds an item to the end of an array, right away, and returns its ID, relative to the array. */
  addItem: (row: PropertyRowModel) => string;
  /** Removes an item from an array, right away, along with typed in values of the item. */
  removeItem: (row: PropertyRowModel, itemId: string) => void;
  /** Whether the row's value is invalid, and its error is shown. */
  isErrorShown: (row: PropertyRowModel) => boolean;
  /** Whether a row nested in the given one, e.g. a member of a struct, has an error shown. */
  hasNestedError: (row: PropertyRowModel) => boolean;
  /**
   * The last error shown, with the label of its value, for assistive technologies, which don't see the field once
   * focus has moved on. Its ID changes whenever it's shown, so that the same error is announced again.
   */
  announcement?: { id: number; text: string };
}

type Key = DeepReadonly<InstanceKey>;

/** Changes for one element are keyed by the pin ID and the element. A separator that IDs can't have. */
const ELEMENT_SEPARATOR = "\n";

function getElementChangeKey(pinId: string, elementId: string) {
  return `${pinId}${ELEMENT_SEPARATOR}${elementId}`;
}

function getChangePinId(changeKey: string) {
  return changeKey.split(ELEMENT_SEPARATOR)[0];
}

function isElementChangeOf(changeKey: string, pinId: string) {
  return changeKey.startsWith(`${pinId}${ELEMENT_SEPARATOR}`);
}

/** The value saved for an element, or for all elements, or `undefined` if no value is saved. */
export function findSavedValue(saved: ReadonlyMap<string, EditorValue>, pinId: string, elementId: string) {
  const elementChangeKey = getElementChangeKey(pinId, elementId);
  return saved.has(elementChangeKey)
    ? { value: saved.get(elementChangeKey) }
    : saved.has(pinId)
      ? { value: saved.get(pinId) }
      : undefined;
}

/**
 * Elements whose values a row shows, with their values as in the iModel: the row's element, the elements in the
 * breakdown of a differing value, or all shown elements.
 */
function getRowElements(row: PropertyRowModel, editor: PropertyEditorModel, elementKeys: Key[]) {
  if (row.elementKey) {
    return [{ key: row.elementKey, original: getInitialValue(row, editor) }];
  }
  const breakdown = (row.children ?? []).flatMap((child) =>
    child.instancesWithValue && child.editor
      ? [{ keys: child.instancesWithValue, row: child, editor: child.editor }]
      : [],
  );
  if (breakdown.length > 0) {
    return breakdown.flatMap((group) =>
      group.keys.map((key) => ({ key, original: getInitialValue(group.row, group.editor) })),
    );
  }
  return (row.elementKeys ?? elementKeys).map((key) => ({ key, original: getInitialValue(row, editor) }));
}

/** Elements that a row's changes are of, when it's a row of some of the shown elements, or `undefined` for all. */
function getRowOwners(row: PropertyRowModel): Key[] | undefined {
  return row.elementKey ? [row.elementKey] : row.elementKeys;
}

/**
 * Changes of a row's value, or items, are keyed by its pin ID, and an element, for each of the elements the row is of
 * (see `PropertyRowModel.elementKey` and `elementKeys`), or by its pin ID only, when it's a row of all shown elements.
 */
function getChangeKeys(row: PropertyRowModel): string[] {
  const pinId = getPinId(row);
  return getRowOwners(row)?.map((key) => getElementChangeKey(pinId, getInstanceKeyString(key))) ?? [pinId];
}

/**
 * Changed items of an array, from a map of items by change key: the items of the elements the array is of, when they
 * all have the same items, or of all elements.
 */
function findItems(map: ReadonlyMap<string, string[]>, row: PropertyRowModel): string[] | undefined {
  const pinId = getPinId(row);
  const lists = getChangeKeys(row).map((key) => map.get(key) ?? map.get(pinId));
  const [first] = lists;
  return lists.every((list) => list?.join("\n") === first?.join("\n")) ? first : undefined;
}

/**
 * Items of an array saved in the panel, or `undefined` if they aren't changed. Items are saved for each element, so a
 * row of all shown elements has the items they all have.
 */
export function findSavedItems(
  savedItems: ReadonlyMap<string, string[]>,
  row: PropertyRowModel,
  elementKeys: Key[],
): string[] | undefined {
  if (getRowOwners(row)) {
    return findItems(savedItems, row);
  }
  const pinId = getPinId(row);
  const lists = elementKeys.map((key) => savedItems.get(getElementChangeKey(pinId, getInstanceKeyString(key))));
  const [first] = lists;
  return lists.every((list) => list?.join("\n") === first?.join("\n")) ? first : undefined;
}

/** The value all elements have, or `undefined` if their values differ. */
function combineValues(values: EditorValue[]): EditorValue {
  return values.length > 0 && values.every((value) => isSameValue(value, values[0])) ? values[0] : undefined;
}

/**
 * Committed changes, by element, standing in for writing them to the iModel, which the test app can't do: they're
 * shown again when the elements are selected again. Kept by the widget, while edit sessions come and go with the
 * shown elements.
 */
export interface SavedChanges {
  values: ReadonlyMap<string, EditorValue>;
  items: ReadonlyMap<string, string[]>;
  save: (values: ReadonlyMap<string, EditorValue>, items: ReadonlyMap<string, string[]>) => void;
}

export function useSavedChanges(): SavedChanges {
  const [state, setState] = useState<{ values: Map<string, EditorValue>; items: Map<string, string[]> }>(() => ({
    values: new Map(),
    items: new Map(),
  }));
  return {
    ...state,
    save: (values, items) =>
      setState((prev) => ({ values: new Map([...prev.values, ...values]), items: new Map([...prev.items, ...items]) })),
  };
}

/**
 * IDs of added items are unique in the app, so that values of a removed item, or of an item added for other elements,
 * don't show in an item added later.
 */
let lastItemNumber = 0;

let lastAnnouncementId = 0;

export function useEditSession(props: {
  /** The shown elements, whose values rows of all elements show. */
  elementKeys: Key[];
  saved: SavedChanges;
}): EditSession {
  const { elementKeys } = props;
  const saved = props.saved.values;
  const savedItems = props.saved.items;
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(new Map());
  // Change keys (see `getChangeKeys`) of invalid values whose errors are shown.
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const [announcement, setAnnouncement] = useState<{ id: number; text: string }>();
  const hideErrors = (keys: string[]) =>
    setRevealed((prev) =>
      keys.some((key) => prev.has(key)) ? new Set([...prev].filter((key) => !keys.includes(key))) : prev,
    );
  const deleteDrafts = (shouldDelete: (key: string) => boolean) => {
    setDrafts((prev) =>
      [...prev.keys()].some(shouldDelete) ? new Map([...prev].filter(([key]) => !shouldDelete(key))) : prev,
    );
    setRevealed((prev) =>
      [...prev].some(shouldDelete) ? new Set([...prev].filter((key) => !shouldDelete(key))) : prev,
    );
  };

  /** Committed values and items of rows of all shown elements are kept for each of them. */
  const toElementEntries = <T,>(entries: Array<[string, T]>) => {
    const result = new Map<string, T>();
    for (const [key, value] of entries) {
      if (key.includes(ELEMENT_SEPARATOR)) {
        result.set(key, value);
      } else {
        elementKeys.forEach((element) => result.set(getElementChangeKey(key, getInstanceKeyString(element)), value));
      }
    }
    return result;
  };
  /** The committed value of an element: the value saved in the panel, or the value in the iModel. */
  const getElementValue = (pinId: string, element: Key, original: EditorValue) => {
    const savedValue = findSavedValue(saved, pinId, getInstanceKeyString(element));
    return savedValue ? savedValue.value : original;
  };
  const getCommittedValue = (row: PropertyRowModel, editor: PropertyEditorModel) =>
    combineValues(
      getRowElements(row, editor, elementKeys).map(({ key, original }) =>
        getElementValue(getPinId(row), key, original),
      ),
    );
  /** The committed value of a change key of a row: of its element, or of all elements the row is of. */
  const getCommittedKeyValue = (row: PropertyRowModel, editor: PropertyEditorModel, key: string) => {
    if (!key.includes(ELEMENT_SEPARATOR)) {
      return getCommittedValue(row, editor);
    }
    const element = getRowElements(row, editor, elementKeys).find(
      ({ key: elementKey }) => getElementChangeKey(getPinId(row), getInstanceKeyString(elementKey)) === key,
    );
    return element ? getElementValue(getPinId(row), element.key, element.original) : undefined;
  };
  /**
   * Commits a value of a row, for the change keys it differs in. A value of all elements replaces typed in values of
   * single elements, e.g. in its breakdown.
   */
  const commitValue = (row: PropertyRowModel, editor: PropertyEditorModel, value: EditorValue) => {
    const pinId = getPinId(row);
    const keys = getChangeKeys(row);
    deleteDrafts((key) => keys.includes(key) || (!getRowOwners(row) && isElementChangeOf(key, pinId)));
    // `undefined` leaves values that differ between elements as they are.
    const changedKeys =
      value === undefined ? [] : keys.filter((key) => !isSameValue(value, getCommittedKeyValue(row, editor, key)));
    if (changedKeys.length > 0) {
      props.saved.save(toElementEntries(changedKeys.map((key) => [key, value])), new Map());
    }
  };
  /** Commits a change of items of an array, for each of the elements the array is of. */
  const changeItems = (row: PropertyRowModel, change: (items: string[]) => string[]) => {
    const pinId = getPinId(row);
    const entries = getChangeKeys(row).map((key): [string, string[]] => [
      key,
      change((key === pinId ? findSavedItems(savedItems, row, elementKeys) : savedItems.get(key)) ?? getItemIds(row)),
    ]);
    props.saved.save(new Map(), toElementEntries(entries));
  };
  /** Whether a change key is of a value of the elements a row is of, or of all elements. */
  const isOwnChange = (row: PropertyRowModel, key: string) => {
    const owners = getRowOwners(row);
    return (
      !owners ||
      !key.includes(ELEMENT_SEPARATOR) ||
      owners.some((owner) => key.endsWith(`${ELEMENT_SEPARATOR}${getInstanceKeyString(owner)}`))
    );
  };
  const isShownError = (key: string) => revealed.has(key) && drafts.get(key)?.error !== undefined;

  return {
    getValue: (row, editor) => {
      const keys = getChangeKeys(row);
      if (!keys.some((key) => drafts.has(key))) {
        return getCommittedValue(row, editor);
      }
      return combineValues(
        keys.map((key) => (drafts.has(key) ? drafts.get(key)!.value : getCommittedKeyValue(row, editor, key))),
      );
    },
    getEmptyValue: (row, editor) =>
      !row.elementKey && getCommittedValue(row, editor) === undefined ? undefined : null,
    savedValues: saved,
    setValue: (row, editor, value) => {
      if (!TYPED_EDITORS.has(editor.kind)) {
        commitValue(row, editor, value);
        return;
      }
      const keys = getChangeKeys(row);
      const error = value === undefined ? undefined : getValueError(editor, value);
      // A fixed value's error goes away right away, while a new error waits until the user tries to commit it.
      const unchangedKeys = keys.filter(
        (key) => value === undefined || isSameValue(value, getCommittedKeyValue(row, editor, key)),
      );
      setDrafts((prev) => {
        const next = new Map(prev);
        for (const key of keys) {
          if (unchangedKeys.includes(key)) {
            next.delete(key);
          } else {
            next.set(key, { value, ...(error !== undefined ? { error } : undefined) });
          }
        }
        return next;
      });
      hideErrors(error === undefined ? keys : unchangedKeys);
    },
    commit: (row, label) => {
      const keys = getChangeKeys(row).filter((key) => drafts.has(key));
      if (keys.length === 0 || !row.editor) {
        return;
      }
      const invalidKeys = keys.filter((key) => drafts.get(key)!.error !== undefined);
      if (invalidKeys.length > 0) {
        setRevealed((prev) => new Set([...prev, ...invalidKeys]));
        setAnnouncement({ id: ++lastAnnouncementId, text: `${label}: ${drafts.get(invalidKeys[0])!.error}` });
        return;
      }
      commitValue(row, row.editor, drafts.get(keys[0])!.value);
    },
    hasDraft: (row) => getChangeKeys(row).some((key) => drafts.has(key)),
    cancel: (row) => {
      const keys = getChangeKeys(row);
      deleteDrafts((key) => keys.includes(key));
    },
    cancelAll: () => deleteDrafts(() => true),
    clear: (row, editor) => commitValue(row, editor, null),
    getItems: (row) => findSavedItems(savedItems, row, elementKeys),
    savedItems,
    addItem: (row) => {
      const itemId = `new-${++lastItemNumber}`;
      changeItems(row, (items) => [...items, itemId]);
      return itemId;
    },
    removeItem: (row, itemId) => {
      changeItems(row, (items) => items.filter((candidate) => candidate !== itemId));
      const prefix = `${getPinId(row)}/${itemId}`;
      deleteDrafts((key) => {
        const pinId = getChangePinId(key);
        return (pinId === prefix || pinId.startsWith(`${prefix}/`)) && isOwnChange(row, key);
      });
    },
    isErrorShown: (row) => getChangeKeys(row).some(isShownError),
    hasNestedError: (row) => {
      const prefix = `${getPinId(row)}/`;
      return [...revealed].some((key) => key.startsWith(prefix) && isOwnChange(row, key) && isShownError(key));
    },
    announcement,
  };
}

/**
 * An input control for a value: a text field, a number field with its unit, a checkbox, a dropdown, a date field, or
 * fields for point coordinates. Typed in values are committed on Enter, or when focus leaves the field (see
 * `EditSession.commit`).
 *
 * An invalid value's field has a red outline and an error icon, and its message pops up below the field while it's
 * focused or hovered, like the input field messages of the AppUI property grid. It floats over the rows below, so
 * nothing moves when an error shows, or goes away.
 */
export function ValueEditor(props: {
  id: string;
  label: string;
  editor: PropertyEditorModel;
  value: EditorValue;
  /** Shown when the field is empty: "No value", or "Varies (3)" for values that differ between elements. */
  placeholder?: string;
  /** The value of an emptied field: `null` clears the value, `undefined` leaves differing values as they are. */
  emptyValue: null | undefined;
  /** The error to show, once the user tried to commit an invalid value. */
  error?: string;
  onChange: (value: EditorValue) => void;
  /** Called to commit a typed in value: on Enter, or when focus leaves the field, or all fields of a point. */
  onCommit: () => void;
}) {
  const { id, label, editor, value, placeholder, emptyValue, error, onChange, onCommit } = props;
  const changeText = (text: string) => onChange(text === "" ? emptyValue : text);
  const commitOnEnter = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      onCommit();
    }
  };
  // The icon tells about the error without relying on color, while the message is hidden.
  const errorIcon = <Icon href={svgError} className="StrataKitPropertyEditor-error" />;
  switch (editor.kind) {
    case "text":
      return (
        <TextField
          id={id}
          size="small"
          fullWidth
          value={typeof value === "string" ? value : ""}
          placeholder={placeholder}
          onChange={(e) => changeText(e.target.value)}
          onBlur={onCommit}
          onKeyDown={commitOnEnter}
        />
      );
    case "number": {
      // The unit is after the field, so that it's clear what to type.
      const unit = editor.format.quantity?.unitSuffix.trim();
      return (
        <ErrorPopover error={error}>
          <TextField
            id={id}
            size="small"
            fullWidth
            value={typeof value === "string" ? value : ""}
            placeholder={placeholder}
            error={!!error}
            onChange={(e) => changeText(e.target.value)}
            onBlur={onCommit}
            onKeyDown={commitOnEnter}
            slotProps={{
              htmlInput: { inputMode: editor.format.integer ? "numeric" : "decimal", "aria-description": error },
              input: {
                endAdornment:
                  unit || error ? (
                    <InputAdornment position="end" className="StrataKitPropertyEditor-adornment">
                      {error ? errorIcon : null}
                      {unit}
                    </InputAdornment>
                  ) : undefined,
              },
            }}
          />
        </ErrorPopover>
      );
    }
    case "boolean":
      return (
        <span className="StrataKitPropertyEditor-boolean">
          <Checkbox
            id={id}
            checked={value === true}
            // A mixed state tells that values differ between elements.
            indeterminate={value === undefined && !!placeholder}
            title={value === undefined && placeholder ? placeholder : undefined}
            onChange={(e) => onChange(e.target.checked)}
          />
          {/* An unchecked box reads as "false", so a missing value is said out loud. */}
          {value === null ? (
            <span className="StrataKitPropertyList-value StrataKitPropertyList-muted">{translate("no-value")}</span>
          ) : null}
        </span>
      );
    case "enum":
      return (
        <NativeSelect
          inputProps={{ id }}
          size="small"
          fullWidth
          value={value === undefined ? VARIES_OPTION : value === null ? NO_VALUE_OPTION : `${value as string}`}
          onChange={(e) => onChange(e.target.value === NO_VALUE_OPTION ? null : e.target.value)}
        >
          {value === undefined ? (
            <option value={VARIES_OPTION} disabled>
              {placeholder ?? ""}
            </option>
          ) : null}
          <option value={NO_VALUE_OPTION}>{translate("no-value")}</option>
          {editor.options.map((option) => (
            <option key={option.value} value={`${option.value}`}>
              {option.label}
            </option>
          ))}
        </NativeSelect>
      );
    case "instance":
      return (
        <InstanceEditor id={id} editor={editor} value={value} placeholder={placeholder} onChange={props.onChange} />
      );
    case "date":
      return (
        <DateEditor
          id={id}
          value={typeof value === "string" ? value : ""}
          withTime={editor.withTime}
          placeholder={placeholder}
          onChange={changeText}
          onCommit={onCommit}
        />
      );
    case "point": {
      const point = isPointValue(value) ? value : { x: "", y: "", z: "" };
      const coordinates = editor.is3d ? (["x", "y", "z"] as const) : (["x", "y"] as const);
      return (
        <ErrorPopover error={error}>
          <div
            className="StrataKitPropertyEditor-point"
            role="group"
            aria-label={label}
            // Leaving one coordinate for another isn't leaving the point.
            onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && onCommit()}
            onKeyDown={commitOnEnter}
          >
            <div className="StrataKitPropertyEditor-coordinates">
              {coordinates.map((coordinate, index) => {
                const invalid = !!error && getCoordinateError(point, coordinates, coordinate) !== undefined;
                return (
                  <TextField
                    key={coordinate}
                    id={index === 0 ? id : `${id}-${coordinate}`}
                    size="small"
                    value={point[coordinate]}
                    placeholder={
                      value === undefined && placeholder ? translate("varies-short") : coordinate.toUpperCase()
                    }
                    error={invalid}
                    onChange={(e) => {
                      const newPoint = { ...point, [coordinate]: e.target.value };
                      // A point without any coordinates is no point.
                      onChange(coordinates.every((key) => newPoint[key] === "") ? emptyValue : newPoint);
                    }}
                    slotProps={{
                      htmlInput: {
                        inputMode: "decimal",
                        "aria-label": translate(`point-${coordinate}`),
                        "aria-description": invalid ? error : undefined,
                      },
                      input: {
                        endAdornment: invalid ? <InputAdornment position="end">{errorIcon}</InputAdornment> : undefined,
                      },
                    }}
                  />
                );
              })}
            </div>
          </div>
        </ErrorPopover>
      );
    }
  }
}

const NO_VALUE_OPTION = "/no-value/";
const VARIES_OPTION = "/varies/";
const LOADING_OPTION = "/loading/";

/**
 * The message of an invalid value, popping up below its field while the field is focused or hovered, like the input
 * field messages of the AppUI property grid, and value state messages in SAP's design system. It floats over the rows
 * below, rather than moving them. It isn't shown once focus moves on, e.g. to the field below, which it would cover,
 * so the field's outline and icon tell about the error, and the message is announced (see `EditSession.announcement`).
 * The pop-up stays while the pointer moves onto it, so it can be read (WCAG 1.4.13), and it goes away on Escape, which
 * drops the invalid value.
 *
 * It's a `Popper` rather than a tooltip: StrataKit tooltips are labels shown on hover and focus of their own, and the
 * message is part of the field. The anchor is always there, even without an error, so that the field isn't recreated,
 * and doesn't lose focus, when its error shows or goes away.
 */
function ErrorPopover(props: { error?: string; children: ReactElement }) {
  const { error, children } = props;
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hover = (isHovered: boolean) => {
    clearTimeout(leaveTimer.current);
    if (isHovered) {
      setHovered(true);
    } else {
      // Moving the pointer from the field onto the pop-up leaves the field first.
      leaveTimer.current = setTimeout(() => setHovered(false), POPOVER_LEAVE_DELAY);
    }
  };
  useEffect(() => () => clearTimeout(leaveTimer.current), []);
  return (
    <div
      ref={setAnchor}
      className="StrataKitPropertyEditor-errorAnchor"
      onFocus={() => setFocused(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setFocused(false)}
      onMouseEnter={() => hover(true)}
      onMouseLeave={() => hover(false)}
    >
      {children}
      <Popper
        open={!!error && !!anchor && (focused || hovered)}
        anchorEl={anchor}
        placement="bottom-start"
        className="StrataKitPropertyEditor-errorPopover"
        // The field has the message as its description already.
        aria-hidden
        modifiers={[{ name: "offset", options: { offset: [0, 4] } }]}
        onMouseEnter={() => hover(true)}
        onMouseLeave={() => hover(false)}
      >
        <Icon href={svgError} className="StrataKitPropertyEditor-error" />
        <span>{error}</span>
      </Popper>
    </div>
  );
}

const POPOVER_LEAVE_DELAY = 100;

/**
 * Loads instances that a reference can point to, e.g. categories for the category of an element (see
 * `useInstanceOptionsLoader`).
 */
export const InstanceOptionsContext = createContext<
  ((className: string) => Promise<Array<{ key: DeepReadonly<InstanceKey>; label: string }>>) | undefined
>(undefined);

/**
 * A dropdown of instances that a reference can point to, loaded when the field is shown. The current instance is an
 * option even before they're loaded, or if it's not one of them.
 */
function InstanceEditor(props: {
  id: string;
  editor: Extract<PropertyEditorModel, { kind: "instance" }>;
  value: EditorValue;
  placeholder?: string;
  onChange: (value: EditorValue) => void;
}) {
  const { id, editor, value, placeholder, onChange } = props;
  const loadOptions = useContext(InstanceOptionsContext);
  const [options, setOptions] = useState<InstanceValue[]>();
  useEffect(() => {
    let cancelled = false;
    loadOptions?.(editor.targetClassName).then(
      (loaded) => !cancelled && setOptions(loaded),
      () => !cancelled && setOptions([]),
    );
    return () => {
      cancelled = true;
    };
  }, [loadOptions, editor.targetClassName]);
  const current = isInstanceValue(value) ? value : undefined;
  const currentKey = current ? getInstanceKeyString(current.key) : undefined;
  const allOptions = [
    ...(current && !options?.some((option) => getInstanceKeyString(option.key) === currentKey) ? [current] : []),
    ...(options ?? []),
  ];
  return (
    <NativeSelect
      inputProps={{ id }}
      size="small"
      fullWidth
      value={value === undefined ? VARIES_OPTION : (currentKey ?? NO_VALUE_OPTION)}
      onChange={(e) =>
        onChange(allOptions.find((option) => getInstanceKeyString(option.key) === e.target.value) ?? null)
      }
    >
      {value === undefined ? (
        <option value={VARIES_OPTION} disabled>
          {placeholder ?? ""}
        </option>
      ) : null}
      <option value={NO_VALUE_OPTION}>{translate("no-value")}</option>
      {allOptions.map((option) => (
        <option key={getInstanceKeyString(option.key)} value={getInstanceKeyString(option.key)}>
          {option.label}
        </option>
      ))}
      {options ? null : (
        <option value={LOADING_OPTION} disabled>
          {translate("loading")}
        </option>
      )}
    </NativeSelect>
  );
}

/**
 * Date inputs can't show placeholders, so an empty date with a placeholder (e.g. "Varies (3)") is a text field until
 * it's focused.
 */
function DateEditor(props: {
  id: string;
  value: string;
  withTime: boolean;
  placeholder?: string;
  onChange: (value: string) => void;
  onCommit: () => void;
}) {
  const { id, value, withTime, placeholder, onChange, onCommit } = props;
  const [focused, setFocused] = useState(false);
  return (
    <TextField
      id={id}
      size="small"
      type={!value && placeholder && !focused ? "text" : withTime ? "datetime-local" : "date"}
      fullWidth
      value={value}
      placeholder={placeholder}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        onCommit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onCommit();
        }
      }}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/**
 * The button after a field, which clears the value right away: it shows on hover and focus, and keeps its space while
 * hidden, or when there's no value to clear, so the field doesn't change its width. There's no button for undoing a
 * change, as changes apply right away; Escape brings back the value from before typing.
 */
export function ClearValueButton(props: {
  row: PropertyRowModel;
  editor: PropertyEditorModel;
  session: EditSession;
  className: string;
  slot?: number;
}) {
  const { row, editor, session, className, slot } = props;
  return (
    <IconButton
      size="small"
      className={className}
      data-slot={slot}
      data-hidden={session.getValue(row, editor) === null || undefined}
      // Tab goes from field to field, and the row's menu (Shift+F10) has this action too.
      tabIndex={-1}
      label={translate(row.value.kind === "varies" ? "clear-values" : "clear-value")}
      onClick={() => session.clear(row, editor)}
    >
      <Icon href={svgDismiss} />
    </IconButton>
  );
}

/** Placeholder of a field: "No value", or "Varies (3)" for values that differ between elements. */
export function getFieldPlaceholder(row: PropertyRowModel, value: EditorValue) {
  if (value === null) {
    return translate("no-value");
  }
  if (value === undefined) {
    // Values may also differ after editing them for single elements.
    return row.value.kind === "varies"
      ? translate("varies", { number: `${row.value.values.length}` })
      : translate("varies-short");
  }
  return undefined;
}

export function getInitialValue(row: PropertyRowModel, editor: PropertyEditorModel): EditorValue {
  if (row.value.kind === "varies") {
    return undefined;
  }
  if (row.value.kind === "empty") {
    return null;
  }
  switch (editor.kind) {
    case "enum":
      return editor.value === undefined ? null : `${editor.value}`;
    case "point":
      return editor.value
        ? {
            x: toEditedNumber(editor.value.x),
            y: toEditedNumber(editor.value.y),
            z: editor.value.z === undefined ? "" : toEditedNumber(editor.value.z),
          }
        : null;
    case "instance":
      return editor.value ?? null;
    case "boolean":
      return editor.value ?? null;
    default:
      return editor.value;
  }
}

/**
 * Replaces values of rows with values saved in the panel, so that read-only rows show them like values loaded from
 * the iModel, e.g. filled in values aren't hidden as empty. Values of rows of all elements are worked out again from
 * values of each element, so that values that differed may become the same, and the other way around.
 */
export function withSavedValues(props: {
  categories: PropertyCategoryModel[];
  savedValues: ReadonlyMap<string, EditorValue>;
  elementKeys: Key[];
}): PropertyCategoryModel[] {
  const { categories, savedValues, elementKeys } = props;
  if (savedValues.size === 0) {
    return categories;
  }
  const mapRows = (rows: PropertyRowModel[]): PropertyRowModel[] =>
    rows.map((row) => {
      const pinId = getPinId(row);
      const hasSavedValues =
        savedValues.has(pinId) || [...savedValues.keys()].some((key) => isElementChangeOf(key, pinId));
      if (!row.editor || !hasSavedValues) {
        return row.children ? { ...row, children: mapRows(row.children) } : row;
      }
      return withSavedRowValue({ row, editor: row.editor, savedValues, elementKeys });
    });
  return categories.map((category) => ({
    ...category,
    rows: mapRows(category.rows),
    childCategories: withSavedValues({ ...props, categories: category.childCategories }),
  }));
}

function withSavedRowValue(props: {
  row: PropertyRowModel;
  editor: PropertyEditorModel;
  savedValues: ReadonlyMap<string, EditorValue>;
  elementKeys: Key[];
}): PropertyRowModel {
  const { row, editor, savedValues, elementKeys } = props;
  const pinId = getPinId(row);
  // Each element's value as shown, with the editor of its value in the iModel, if it isn't saved.
  const breakdown = (row.children ?? []).flatMap((child) =>
    child.instancesWithValue && child.editor
      ? [{ keys: child.instancesWithValue, row: child, editor: child.editor }]
      : [],
  );
  const elements = (
    row.elementKey
      ? [{ key: row.elementKey, value: row.value, editor }]
      : breakdown.length > 0
        ? breakdown.flatMap((group) => group.keys.map((key) => ({ key, value: group.row.value, editor: group.editor })))
        : (row.elementKeys ?? elementKeys).map((key) => ({ key, value: row.value, editor }))
  ).map((element) => {
    const savedValue = findSavedValue(savedValues, pinId, getInstanceKeyString(element.key));
    const value = savedValue ? toDisplayValue(editor, savedValue.value) : undefined;
    return value ? { ...element, value, saved: true } : { ...element, saved: false };
  });
  const groups = new Map<
    string,
    { value: PropertyValueModel; keys: Key[]; editor: PropertyEditorModel; saved: boolean }
  >();
  for (const element of elements) {
    const text = getValueText(element.value);
    const group = groups.get(text);
    if (!group) {
      groups.set(text, { value: element.value, keys: [element.key], editor: element.editor, saved: element.saved });
    } else {
      group.keys.push(element.key);
      // The editor of a value that isn't saved has the value in the iModel, which is needed to tell changes apart.
      if (group.saved && !element.saved) {
        Object.assign(group, { editor: element.editor, saved: false });
      }
    }
  }
  const sortedGroups = [...groups].sort(([, lhs], [, rhs]) => rhs.keys.length - lhs.keys.length);
  if (sortedGroups.length === 1) {
    const [, group] = sortedGroups[0];
    return { ...row, value: group.value, editor: group.editor, children: undefined };
  }
  return {
    ...row,
    value: { kind: "varies", values: sortedGroups.map(([text]) => text) },
    children: sortedGroups.map(([, group], index) => ({
      id: `${row.id}/values/${index}`,
      label: "",
      value: group.value,
      instancesWithValue: group.keys,
      editor: group.editor,
    })),
  };
}

/** Saved values are shown by read-only rows like values loaded from the iModel. */
function toDisplayValue(editor: PropertyEditorModel, value: EditorValue): PropertyValueModel | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return { kind: "empty" };
  }
  if (isInstanceValue(value)) {
    return { kind: "link", text: value.label, key: value.key };
  }
  if (isPointValue(value)) {
    // Shown like the value formatter shows points.
    const coordinates = editor.kind === "point" && !editor.is3d ? [value.x, value.y] : [value.x, value.y, value.z];
    const formatted = coordinates.map((coordinate) => {
      const number = parseNumber(coordinate, {});
      return typeof number === "number" ? formatNumber(number, {}) : coordinate;
    });
    return { kind: "text", text: `(${formatted.join(", ")})` };
  }
  if (editor.kind === "number" && typeof value === "string") {
    // Shown like numbers loaded from the iModel, e.g. "1,234.50", rather than as typed.
    const number = parseNumber(value, editor.format);
    return { kind: "text", text: typeof number === "number" ? formatNumber(number, editor.format) : value };
  }
  if (editor.kind === "date" && typeof value === "string") {
    return { kind: "text", text: formatDateInputValue(value, editor.withTime) };
  }
  if (editor.kind === "enum") {
    const option = editor.options.find((candidate) => `${candidate.value}` === `${value}`);
    return { kind: "text", text: option?.label ?? `${value}` };
  }
  return { kind: "text", text: `${value}` };
}

/** Shows the value of a date input like the value formatter shows dates. */
function formatDateInputValue(value: string, withTime: boolean) {
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  // Date inputs are in local time, while `new Date("YYYY-MM-DD")` is in UTC.
  const date = withTime ? new Date(value) : new Date(year, month - 1, day);
  if (isNaN(date.getTime())) {
    return value;
  }
  return withTime ? date.toLocaleString() : date.toLocaleDateString();
}

function isPointValue(value: EditorValue): value is PointValue {
  return typeof value === "object" && value !== null && "x" in value;
}

function isInstanceValue(value: EditorValue): value is InstanceValue {
  return typeof value === "object" && value !== null && "key" in value;
}

/** ID of the row that adds an item to an array, relative to the array. */
const ADD_ITEM_ID = "+";

/** IDs of the shown items of an array, relative to the array, e.g. `"0"` for its first item in the iModel. */
export function getItemIds(row: PropertyRowModel): string[] {
  return (row.children ?? []).flatMap((child) => (child.addsItemTo ? [] : [child.id.slice(row.id.length + 1)]));
}

/**
 * Shows changed items of arrays (see `EditSession.getItems`): items in the changed order, with added items created
 * from the array's item template, and relabeled by their position. While editing, structs without values show their
 * members, to fill in, items of arrays can be removed, and arrays end with a row that adds an item.
 */
export function withEditableStructures(props: {
  categories: PropertyCategoryModel[];
  getItems: (row: PropertyRowModel) => string[] | undefined;
  editing: boolean;
}): PropertyCategoryModel[] {
  const { getItems, editing } = props;
  const mapRow = (row: PropertyRowModel): PropertyRowModel => {
    const { itemTemplate } = row;
    if (itemTemplate) {
      const itemIds = getItems(row);
      const shownItems = new Map((row.children ?? []).map((child) => [child.id, child]));
      const items = (
        itemIds
          ? itemIds.map((itemId) => shownItems.get(`${row.id}/${itemId}`) ?? createItem(row, itemTemplate, itemId))
          : (row.children ?? [])
      ).map((item, index) => mapRow({ ...item, label: `[${index + 1}]` }));
      const array: PropertyRowModel = {
        ...row,
        value: itemIds ? createArrayValue(items) : row.value,
        children: items.length > 0 ? items : undefined,
      };
      if (!editing) {
        return array;
      }
      const addRow: PropertyRowModel = {
        id: `${row.id}/${ADD_ITEM_ID}`,
        pinId: `${getPinId(row)}/${ADD_ITEM_ID}`,
        label: "",
        value: { kind: "empty" },
        addsItemTo: array,
        ...(row.elementKey ? { elementKey: row.elementKey } : undefined),
        ...(row.elementKeys ? { elementKeys: row.elementKeys } : undefined),
      };
      return {
        ...array,
        children: [
          ...items.map((item) => ({ ...item, arrayItem: { array, itemId: item.id.slice(row.id.length + 1) } })),
          addRow,
        ],
      };
    }
    if (editing && row.emptyMembers && !row.children) {
      return { ...row, children: row.emptyMembers.map(mapRow) };
    }
    return row.children ? { ...row, children: row.children.map(mapRow) } : row;
  };
  const mapCategories = (categories: PropertyCategoryModel[]): PropertyCategoryModel[] =>
    categories.map((category) => ({
      ...category,
      rows: category.rows.map(mapRow),
      childCategories: mapCategories(category.childCategories),
    }));
  return mapCategories(props.categories);
}

/** An added item of an array, without a value. Added structs show their members, to fill in. */
function createItem(array: PropertyRowModel, template: PropertyRowModel, itemId: string): PropertyRowModel {
  const item = moveRow(template, {
    fromId: template.id,
    toId: `${array.id}/${itemId}`,
    fromPinId: getPinId(template),
    toPinId: `${getPinId(array)}/${itemId}`,
    elementKey: array.elementKey,
  });
  return item.emptyMembers ? { ...item, children: item.emptyMembers } : item;
}

function isSameValue(lhs: EditorValue, rhs: EditorValue) {
  return JSON.stringify(lhs) === JSON.stringify(rhs);
}

/** Why a value can't be committed, as a message for the user, or `undefined` if it can. */
export function getValueError(editor: PropertyEditorModel, value: EditorValue): string | undefined {
  if (editor.kind === "number" && typeof value === "string") {
    return getNumberError(value, editor.format);
  }
  if (editor.kind === "point" && isPointValue(value)) {
    const coordinates = editor.is3d ? (["x", "y", "z"] as const) : (["x", "y"] as const);
    return coordinates.map((coordinate) => getCoordinateError(value, coordinates, coordinate)).find((e) => !!e);
  }
  return undefined;
}

/** A point needs all of its coordinates, unless it's cleared. */
function getCoordinateError(
  point: PointValue,
  coordinates: ReadonlyArray<keyof PointValue>,
  coordinate: keyof PointValue,
): string | undefined {
  if (point[coordinate].trim() === "") {
    return coordinates.some((key) => point[key].trim() !== "")
      ? translate("missing-coordinate", { coordinate: coordinate.toUpperCase() })
      : undefined;
  }
  return getNumberError(point[coordinate], {});
}

function getNumberError(text: string, format: NumberFormat): string | undefined {
  const result = parseNumber(text, format);
  switch (result) {
    case "not-a-number":
      return format.integer
        ? translate("invalid-integer")
        : translate("invalid-number", { example: getNumberExample() });
    case "not-whole":
      return translate("invalid-integer");
    case "out-of-range":
      return format.integer
        ? translate("integer-out-of-range", {
            min: format.integer.min.toLocaleString(),
            max: format.integer.max.toLocaleString(),
          })
        : translate("number-out-of-range");
    default:
      return undefined;
  }
}
