/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

/*
 * Typing and showing numbers in fields. Numbers are typed the way users write them: with the decimal separator of their
 * locale, or a dot, and optionally with group separators of the locale, as long as groups have 3 digits, e.g. "1,234.5"
 * in English, or "1 234,5" in Lithuanian. Input that can be read in two ways, e.g. "2,5" in English, where "," separates
 * groups, is an error rather than a guess, and so is anything that JavaScript would read as a number but people don't
 * write, e.g. "0x10". Scientific notation, e.g. "5.5e-8", is fine, as engineering values can be tiny or huge.
 */

/** How a number is typed and shown. */
export interface NumberFormat {
  /** Set for whole numbers, with the limits of their type. */
  integer?: { min: number; max: number };
  /**
   * Set for quantities, which are shown with the given number of decimals and the unit, e.g. " m" in "12.50 m", like the
   * value formatter shows them (see `splitQuantity`). The unit is also after the field. Other numbers are shown in the
   * user's locale, like the presentation value formatter shows them.
   */
  quantity?: { fractionDigits: number; unitSuffix: string };
}

export type NumberError = "not-a-number" | "not-whole" | "out-of-range";

/** Limits of ECSchema `int`, and of `long` values that JavaScript numbers hold exactly. */
export const INTEGER_LIMITS = { min: -2147483648, max: 2147483647 };
export const LONG_LIMITS = { min: -Number.MAX_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER };

const SPACES = [" ", "\u00a0", "\u202f"];

function getLocaleSeparators() {
  const parts = new Intl.NumberFormat().formatToParts(12345.6);
  return {
    group: parts.find((part) => part.type === "group")?.value ?? ",",
    decimal: parts.find((part) => part.type === "decimal")?.value ?? ".",
  };
}

const LOCALE_SEPARATORS = getLocaleSeparators();

/** A dot is a decimal separator too, unless the locale separates groups with it. */
function getSeparators() {
  const { group, decimal } = LOCALE_SEPARATORS;
  const decimals = new Set([decimal, ...(group === "." ? [] : ["."])]);
  // Any kind of space separates groups when the locale uses one, as users type a regular one.
  const groups = new Set([...(SPACES.includes(group) ? SPACES : [group]), ...(decimals.has(",") ? [] : [","])]);
  return { groups: [...groups].join(""), decimals: [...decimals].join("") };
}

function createNumberPattern() {
  const { groups, decimals } = getSeparators();
  const escape = (chars: string) => chars.replace(/[\\\]^-]/g, "\\$&");
  const group = `[${escape(groups)}]`;
  const decimal = `[${escape(decimals)}]`;
  return new RegExp(
    `^([+\\-\u2212]?)(?:(\\d{1,3}(?:${group}\\d{3})+|\\d+)(?:${decimal}(\\d*))?|${decimal}(\\d+))(?:[eE]([+\\-]?\\d+))?$`,
  );
}

const NUMBER_PATTERN = createNumberPattern();

/**
 * Reads a typed number. Returns `undefined` for an empty field, or the reason the text isn't a valid number.
 */
export function parseNumber(text: string, format: NumberFormat): number | NumberError | undefined {
  let trimmed = text.trim();
  // The unit may be typed too, e.g. "12.5 m".
  const unit = format.quantity?.unitSuffix.trim();
  if (unit && trimmed.endsWith(unit)) {
    trimmed = trimmed.slice(0, -unit.length).trim();
  }
  if (!trimmed) {
    return undefined;
  }
  const match = NUMBER_PATTERN.exec(trimmed);
  if (!match) {
    return "not-a-number";
  }
  const [, sign, whole, fraction, onlyFraction, exponent] = match as Array<string | undefined>;
  const digits = (whole ?? "0").replace(/\D/g, "");
  const value = Number(
    `${sign && sign !== "+" ? "-" : ""}${digits}.${fraction ?? onlyFraction ?? ""}0${exponent ? `e${exponent}` : ""}`,
  );
  if (!Number.isFinite(value)) {
    return "out-of-range";
  }
  if (format.integer) {
    if (!Number.isInteger(value)) {
      return "not-whole";
    }
    if (value < format.integer.min || value > format.integer.max) {
      return "out-of-range";
    }
  }
  return value;
}

/** The text of a number in a field: no group separators, the locale's decimal separator, no floating point noise. */
export function toEditedNumber(value: number): string {
  return `${Number(value.toPrecision(12))}`.replace(".", LOCALE_SEPARATORS.decimal);
}

/** Shows a number like the value formatter shows numbers of its kind (see `NumberFormat.quantity`). */
export function formatNumber(value: number, format: NumberFormat): string {
  if (format.quantity) {
    const { fractionDigits, unitSuffix } = format.quantity;
    const text = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(value);
    return `${text}${unitSuffix}`;
  }
  return format.integer
    ? Math.round(value).toLocaleString()
    : value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * Splits a quantity, as the value formatter shows it, e.g. "1,234.50 m", into its number and how it's shown: with 2
 * decimals, and " m" after the number. Returns `undefined` for quantities that aren't a number, optionally followed by a
 * unit, e.g. feet and inches.
 */
export function splitQuantity(
  text: string,
): { value: number; quantity: NonNullable<NumberFormat["quantity"]> } | undefined {
  const match = /^(-?(?:\d{1,3}(?:,\d{3})+|\d+))(?:\.(\d+))?(\s*[^\d\s.,'"+-]\D*)?$/.exec(text.trim());
  if (!match) {
    return undefined;
  }
  const [, whole, fraction = "", unitSuffix = ""] = match;
  return {
    value: Number(`${whole.replace(/,/g, "")}.${fraction}0`),
    quantity: { fractionDigits: fraction.length, unitSuffix },
  };
}

/** An example of a number with a decimal part, as the user would type it, e.g. "1234.5", or "1234,5" in Lithuanian. */
export function getNumberExample(): string {
  return `1234${LOCALE_SEPARATORS.decimal}5`;
}
