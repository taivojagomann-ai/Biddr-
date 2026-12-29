// Area 54: zod 4 migration (DECISIONS.md point 58). Pure functions, no browser.
// Everything the person can read stays word for word what zod 3 said: the built-in messages (installed by
// lib/zod.ts), the messages written in the schemas, which ids are accepted, and which checks run after a failure.
import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { z, uuidString } from "../../lib/zod";
import { priceSchema, validateStep, STEP } from "../../lib/sell";
import { ownershipSchema } from "../../lib/listing-details";
import { businessSchema } from "../../lib/business";
import { auctionIdSchema } from "../../lib/admin-schemas";

const messages = (schema: z.ZodType, input: unknown) => {
  const r = schema.safeParse(input);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join(".")}|${i.message}`);
};

test.describe("built-in messages keep their zod 3 wording", () => {
  test("types, missing values and enums", () => {
    const s = z.object({ a: z.string(), n: z.number(), e: z.enum(["x", "y"]), l: z.literal(true), arr: z.array(z.string()), b: z.boolean() });
    expect(messages(s, {})).toEqual([
      "a|Required", "n|Required", "e|Required", "l|Invalid literal value, expected true", "arr|Required", "b|Required",
    ]);
    expect(messages(s, { a: 5, n: "x", e: 1, l: false, arr: "no", b: null })).toEqual([
      "a|Expected string, received number", "n|Expected number, received string", "e|Expected 'x' | 'y', received number",
      "l|Invalid literal value, expected true", "arr|Expected array, received string", "b|Expected boolean, received null",
    ]);
    expect(messages(z.enum(["x", "y"]), "z")).toEqual(["|Invalid enum value. Expected 'x' | 'y', received 'z'"]);
    expect(messages(z.number(), Number.NaN)).toEqual(["|Expected number, received nan"]);
  });

  test("lengths, numbers, formats", () => {
    expect(messages(z.string().min(3), "ab")).toEqual(["|String must contain at least 3 character(s)"]);
    expect(messages(z.string().max(3), "abcd")).toEqual(["|String must contain at most 3 character(s)"]);
    expect(messages(z.array(z.string()).min(2), ["a"])).toEqual(["|Array must contain at least 2 element(s)"]);
    expect(messages(z.array(z.string()).max(1), ["a", "b"])).toEqual(["|Array must contain at most 1 element(s)"]);
    expect(messages(z.number().min(1), 0)).toEqual(["|Number must be greater than or equal to 1"]);
    expect(messages(z.number().max(5), 6)).toEqual(["|Number must be less than or equal to 5"]);
    expect(messages(z.number().int(), 1.5)).toEqual(["|Expected integer, received float"]);
    expect(messages(z.string().email(), "nope")).toEqual(["|Invalid email"]);
    expect(messages(z.string().url(), "nope")).toEqual(["|Invalid url"]);
    expect(messages(z.string().datetime(), "nope")).toEqual(["|Invalid datetime"]);
    expect(messages(z.string().regex(/^a$/), "b")).toEqual(["|Invalid"]);
    expect(messages(z.union([z.literal("a"), z.literal("b")]), "c")).toEqual(["|Invalid input"]);
    const d = z.discriminatedUnion("k", [z.object({ k: z.literal("a") }), z.object({ k: z.literal("b") })]);
    expect(messages(d, { k: "c" })).toEqual(["k|Invalid discriminator value. Expected 'a' | 'b'"]);
  });

  test("a message written in the schema wins over the built-in one", () => {
    expect(messages(z.string({ error: "Mine." }), 5)).toEqual(["|Mine."]);
    expect(messages(z.string().min(3, "Too short."), "a")).toEqual(["|Too short."]);
    expect(messages(z.enum(["x"], { error: () => "Pick one." }), "q")).toEqual(["|Pick one."]);
  });
});

test.describe("ids", () => {
  test("any 8-4-4-4-12 hex id is accepted, as zod 3 did", () => {
    for (const ok of ["123e4567-e89b-42d3-a456-426614174000", "11111111-1111-1111-1111-111111111111", "00000000-0000-0000-0000-000000000001", "FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF"]) {
      expect(uuidString().safeParse(ok).success, ok).toBe(true);
    }
    for (const bad of ["", "abc", "123e4567e89b42d3a456426614174000", "123e4567-e89b-42d3-a456-42661417400", "g23e4567-e89b-42d3-a456-426614174000"]) {
      expect(uuidString().safeParse(bad).success, bad).toBe(false);
    }
  });

  test("the messages: own text for a bad id, Required for a missing one", () => {
    expect(messages(auctionIdSchema, { auctionId: "nope" })).toEqual(["auctionId|This link is broken. Reload the page."]);
    expect(messages(auctionIdSchema, {})).toEqual(["auctionId|Required"]);
    expect(messages(uuidString(), "nope")).toEqual(["|Invalid uuid"]);
  });
});

test.describe("checks that follow a failed field", () => {
  test("price step: a reserve that is not a number gets one message, not a second about the starting bid", () => {
    const base = { startingBid: "5000", dealerInspection: "no", reportDealerName: "", reportDealerCity: "", reportDealerCountry: "", reportDate: "", reportMileage: "", reportFiles: [] };
    expect(messages(priceSchema, { ...base, reserve: "abc" })).toEqual(["reserve|Enter a whole number, or leave this empty for no reserve."]);
    expect(messages(priceSchema, { ...base, reserve: "-5" })).toEqual(["reserve|Enter a whole number, or leave this empty for no reserve."]);
    expect(messages(priceSchema, { ...base, reserve: "4000" })).toEqual([
      "reserve|The reserve can't be lower than the starting bid. Raise it, or leave it empty for no reserve.",
    ]);
    expect(priceSchema.safeParse({ ...base, reserve: "" }).success).toBe(true);
  });

  test("car details: an owner count that is not a number gets one message, not the dealer messages too", () => {
    const base = { bodyStyle: "coupe", interiorColor: "Black", sellerType: "dealer", dealerName: "", dealerRegistryCode: "", registrationCountry: "EE", isRegistered: "yes" };
    expect(messages(ownershipSchema, { ...base, ownerCount: "two" })).toEqual(["ownerCount|Enter the number of owners as a whole number."]);
    expect(messages(ownershipSchema, { ...base, ownerCount: "2" })).toEqual([
      "dealerName|Enter the company name.", "dealerRegistryCode|Enter the company registry code.",
    ]);
  });

  test("the sell steps and the business profile say what they said before", () => {
    const empty = validateStep(STEP.price, {} as never);
    expect(Object.values(empty).length).toBeGreaterThan(0);
    for (const m of Object.values(empty)) expect(String(m)).not.toMatch(/Invalid input: expected/);
    const biz = messages(businessSchema, { company_name: "", registry_code: "", country: "", address: "", email: "x", phone: "1", eu_law: "" });
    expect(biz).toEqual(expect.arrayContaining([
      "company_name|Enter the company name.", "registry_code|Enter the registry code.",
      "country|Choose the country the company is registered in.", "address|Enter the business address.",
      "email|Enter a valid business email.", "phone|Enter the number with its country code, like +372 5123 4567.",
      "eu_law|Confirm that the business complies with EU law.",
    ]));
  });
});

test.describe("one way in", () => {
  test("no file imports zod directly: lib/zod.ts installs the messages, so every schema must come through it", () => {
    const root = path.resolve(__dirname, "../..");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (["node_modules", ".next", ".git", "tests", "e2e"].includes(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx|mjs)$/.test(entry.name) && full !== path.join(root, "lib/zod.ts")) {
          if (/from\s+["']zod["']|require\(["']zod["']\)/.test(fs.readFileSync(full, "utf8"))) offenders.push(path.relative(root, full));
        }
      }
    };
    for (const d of ["app", "lib", "components", "hooks", "scripts"]) if (fs.existsSync(path.join(root, d))) walk(path.join(root, d));
    expect(offenders).toEqual([]);
  });
});
