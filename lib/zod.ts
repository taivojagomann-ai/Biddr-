/**
 * The one place the app imports zod from.
 *
 * Zod 4 words its built-in messages differently from zod 3 ("Required" became
 * "Invalid input: expected string, received undefined"). Some of those default
 * messages reach the user (a field that has no message of its own), so this file
 * installs a message map that keeps the zod 3 wording. Messages written in the
 * schemas themselves are untouched: they win over this map.
 *
 * Import `z` from "@/lib/zod", never straight from "zod" (the lint rule and the
 * unit check in e2e/specs/54 make sure of it).
 */
import { z } from "zod";

function receivedType(input: unknown): string {
  if (input === undefined) return "undefined";
  if (input === null) return "null";
  if (typeof input === "number") return Number.isNaN(input) ? "nan" : "number";
  if (typeof input === "bigint") return "bigint";
  if (Array.isArray(input)) return "array";
  if (input instanceof Date) return "date";
  if (input instanceof Map) return "map";
  if (input instanceof Set) return "set";
  if (input instanceof Promise) return "promise";
  return typeof input; // string, boolean, object, function, symbol
}

const EXPECTED: Record<string, string> = { int: "integer", safeint: "integer", float: "float", nan: "nan" };

function joinValues(values: readonly unknown[]): string {
  return values.map((v) => (typeof v === "string" ? `'${v}'` : String(v))).join(" | ");
}

function quantity(origin: string, kind: "min" | "max", n: unknown, inclusive: boolean, exact: boolean): string | undefined {
  const word = exact ? "exactly" : kind === "min" ? (inclusive ? "at least" : "over") : inclusive ? "at most" : "under";
  if (origin === "string") return `String must contain ${word} ${String(n)} character(s)`;
  if (origin === "array") return `Array must contain ${word} ${String(n)} element(s)`;
  if (origin === "set") return `Set must contain ${word} ${String(n)} element(s)`;
  if (origin === "number" || origin === "int" || origin === "bigint") {
    const rel = exact ? "equal to" : kind === "min" ? (inclusive ? "greater than or equal to" : "greater than") : inclusive ? "less than or equal to" : "less than";
    return `Number must be ${rel} ${String(n)}`;
  }
  return undefined;
}

const FORMATS: Record<string, string> = {
  email: "Invalid email",
  url: "Invalid url",
  uuid: "Invalid uuid",
  guid: "Invalid uuid",
  regex: "Invalid",
  datetime: "Invalid datetime",
};

/** zod 3's default messages, for the cases the app can hit. Anything else falls back to zod 4's own text. */
export function legacyMessage(iss: {
  code: string;
  input?: unknown;
  [key: string]: unknown;
}): string | undefined {
  switch (iss.code) {
    case "invalid_type": {
      if (iss.input === undefined) return "Required";
      const expected = String(iss.expected);
      // zod 3 called a number with decimals a "float".
      if ((expected === "int" || expected === "safeint") && typeof iss.input === "number" && Number.isFinite(iss.input)) {
        return "Expected integer, received float";
      }
      return `Expected ${EXPECTED[expected] ?? expected}, received ${receivedType(iss.input)}`;
    }
    case "too_small":
      return quantity(String(iss.origin), "min", iss.minimum, Boolean(iss.inclusive), Boolean(iss.exact));
    case "too_big":
      return quantity(String(iss.origin), "max", iss.maximum, Boolean(iss.inclusive), Boolean(iss.exact));
    case "invalid_value": {
      const values = (iss.values as readonly unknown[]) ?? [];
      if (values.length === 1) return `Invalid literal value, expected ${JSON.stringify(values[0])}`;
      // zod 3: an enum given something that is not a string is a type error, not an "invalid enum value".
      if (iss.input === undefined) return "Required";
      if (typeof iss.input !== "string") return `Expected ${joinValues(values)}, received ${receivedType(iss.input)}`;
      return `Invalid enum value. Expected ${joinValues(values)}, received '${iss.input}'`;
    }
    case "invalid_format":
      return FORMATS[String(iss.format)];
    case "invalid_union":
      if (iss.note === "No matching discriminator") {
        return `Invalid discriminator value. Expected ${joinValues((iss.options as readonly unknown[]) ?? [])}`;
      }
      return "Invalid input";
    case "not_multiple_of":
      return `Number must be a multiple of ${String(iss.divisor)}`;
    case "unrecognized_keys":
      return `Unrecognized key(s) in object: ${((iss.keys as string[]) ?? []).map((k) => `'${k}'`).join(", ")}`;
    default:
      return undefined;
  }
}

z.config({ customError: (iss) => legacyMessage(iss as never) });

/**
 * zod 3's `.uuid()`: any 8-4-4-4-12 hex id. Zod 4's `.uuid()` also demands an RFC version and variant,
 * which would reject ids zod 3 accepted. A wrong type still reports "Required" / "Expected string, ...".
 */
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const uuidString = (message: string = "Invalid uuid") => z.string().regex(UUID_SHAPE, message);

export { z };
