import { expect, test } from "vitest";
import { cleanName, cleanNote, escapeHtml, scrub } from "../../src/domain/text.js";

test("names lose control characters and extra spaces", () => {
  expect(cleanName("  Ana\u0000\n\tMaria  ")).toBe("Ana Maria");
  expect(cleanName("\u202Eevil\u2069")).toBe("evil");
  expect(cleanName(" \u0007 ")).toBeNull();
  // Joined emoji and accents survive.
  expect(cleanName("Zoë 👩‍👩‍👧")).toBe("Zoë 👩‍👩‍👧");
});

test("names are at most 40 characters, counted as people count them", () => {
  expect(cleanName("a".repeat(40))).toBe("a".repeat(40));
  expect(cleanName("a".repeat(41))).toBeNull();
  expect(cleanName("😀".repeat(40))).toBe("😀".repeat(40));
});

test("notes keep their lines", () => {
  expect(cleanNote("one\u0000\r\ntwo\n")).toBe("one\ntwo");
  expect(cleanNote("  ")).toBeNull();
});

test("html is escaped", () => {
  expect(escapeHtml(`<b a="1">'&'</b>`)).toBe("&lt;b a=&quot;1&quot;&gt;&#39;&amp;&#39;&lt;/b&gt;");
});

test("errors are scrubbed before they are logged", () => {
  const token = "a".repeat(30) + ":" + "b".repeat(120);
  const scrubbed = scrub(
    `NOT_FOUND: documents/invites/AbC-123_x for ana@example.com +15551234567 device ${token}`,
  );
  expect(scrubbed).toBe("NOT_FOUND: documents/invites/[token] for [email] [phone] device [token]");
});
