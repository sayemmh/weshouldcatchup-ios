export const MAX_NAME_LENGTH = 40;

/** Shown when someone has not told us their name yet. */
export const UNNAMED = "A friend";
export const DELETED_NAME = "Deleted account";

/** Control characters, line separators, and marks that reorder the text around them. */
const UNSAFE = /[\p{Cc}\u2028\u2029\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu;

/** Tidies a name someone typed, or returns null if nothing usable is left or it is too long. */
export function cleanName(value: string): string | null {
  const cleaned = value.replace(UNSAFE, " ").replace(/\s+/g, " ").trim();
  return cleaned.length > 0 && [...cleaned].length <= MAX_NAME_LENGTH ? cleaned : null;
}

/** Tidies longer text but keeps its line breaks. */
export function cleanNote(value: string): string | null {
  const lines = value.split(/\r?\n/).map((line) => line.replace(UNSAFE, " ").trimEnd());
  return lines.join("\n").trim() || null;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Removes anything personal that a library may have put in an error message. */
export function scrub(value: string): string {
  return value
    .replace(/[^\s@"']+@[^\s@"']+\.[^\s@"']+/g, "[email]")
    .replace(/\+\d{7,15}/g, "[phone]")
    .replace(/(invites\/)[\w-]+/g, "$1[token]")
    .replace(/[\w:.-]{60,}/g, "[token]");
}
