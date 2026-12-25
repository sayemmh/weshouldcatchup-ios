import { describe, expect, test } from "vitest";
import {
  isQuiet,
  isTimezone,
  localTime,
  nextLocalMidnight,
  nextTimeClockReads,
  quietEndsAt,
} from "../../src/domain/localTime.js";

const NY = "America/New_York";
const at = (iso: string) => Date.parse(iso);
const iso = (ms: number) => new Date(ms).toISOString();
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

describe("localTime", () => {
  test("reads the clock where the person is", () => {
    // Friday evening in New York is Saturday morning in Tokyo.
    const moment = at("2026-12-26T01:30:00Z");
    expect(localTime(moment, NY)).toEqual({ day: "2026-12-25", weekday: 5, minute: 20 * 60 + 30 });
    expect(localTime(moment, "Asia/Tokyo")).toEqual({
      day: "2026-12-26",
      weekday: 6,
      minute: 10 * 60 + 30,
    });
  });

  test("midnight is minute 0 of the new day", () => {
    expect(localTime(at("2026-12-25T00:00:00Z"), "UTC")).toEqual({
      day: "2026-12-25",
      weekday: 5,
      minute: 0,
    });
  });

  test("knows real timezones from made-up ones", () => {
    expect(isTimezone("Europe/London")).toBe(true);
    for (const value of ["Mars/Olympus", "", null, 5]) expect(isTimezone(value)).toBe(false);
  });
});

describe("isQuiet", () => {
  test("a range within one day includes its start and excludes its end", () => {
    const work = [{ startMinute: 9 * 60, endMinute: 17 * 60, days: [5] }];
    expect(isQuiet(at("2026-12-25T08:59:59Z"), "UTC", work)).toBe(false);
    expect(isQuiet(at("2026-12-25T09:00:00Z"), "UTC", work)).toBe(true);
    expect(isQuiet(at("2026-12-25T16:59:59Z"), "UTC", work)).toBe(true);
    expect(isQuiet(at("2026-12-25T17:00:00Z"), "UTC", work)).toBe(false);
    expect(isQuiet(at("2026-12-24T12:00:00Z"), "UTC", work)).toBe(false); // Thursday
  });

  test("a range across midnight belongs to the day it starts", () => {
    const fridayNight = [{ startMinute: 22 * 60, endMinute: 7 * 60, days: [5] }];
    expect(isQuiet(at("2026-12-25T03:00:00Z"), "UTC", fridayNight)).toBe(false); // Friday 3am
    expect(isQuiet(at("2026-12-25T23:00:00Z"), "UTC", fridayNight)).toBe(true);
    expect(isQuiet(at("2026-12-26T06:59:00Z"), "UTC", fridayNight)).toBe(true); // Saturday 6:59
    expect(isQuiet(at("2026-12-26T07:00:00Z"), "UTC", fridayNight)).toBe(false);
    expect(isQuiet(at("2026-12-26T23:00:00Z"), "UTC", fridayNight)).toBe(false); // Saturday
  });

  test("Saturday night runs into Sunday morning", () => {
    const saturdayNight = [{ startMinute: 23 * 60, endMinute: 60, days: [6] }];
    expect(isQuiet(at("2026-12-27T00:30:00Z"), "UTC", saturdayNight)).toBe(true);
  });

  test("equal start and end means the whole day", () => {
    const sunday = [{ startMinute: 0, endMinute: 0, days: [0] }];
    expect(isQuiet(at("2026-12-26T23:59:00Z"), "UTC", sunday)).toBe(false);
    expect(isQuiet(at("2026-12-27T00:00:00Z"), "UTC", sunday)).toBe(true);
    expect(isQuiet(at("2026-12-27T23:59:00Z"), "UTC", sunday)).toBe(true);
    expect(isQuiet(at("2026-12-28T00:00:00Z"), "UTC", sunday)).toBe(false);
  });

  test("follows the wall clock when the clocks change", () => {
    const early = [{ startMinute: 60, endMinute: 2 * 60, days: EVERY_DAY }];
    // On 1 November 2026, New York has 1:30am twice.
    expect(isQuiet(at("2026-11-01T05:30:00Z"), NY, early)).toBe(true);
    expect(isQuiet(at("2026-11-01T06:30:00Z"), NY, early)).toBe(true);
    expect(isQuiet(at("2026-11-01T07:00:00Z"), NY, early)).toBe(false);
  });
});

describe("the next time the clock reads something", () => {
  test("later today, or tomorrow if it has passed", () => {
    expect(iso(nextTimeClockReads(18 * 60, at("2026-12-25T17:00:30Z"), "UTC"))).toBe(
      "2026-12-25T18:00:00.000Z",
    );
    expect(iso(nextTimeClockReads(9 * 60, at("2026-12-25T17:00:30Z"), "UTC"))).toBe(
      "2026-12-26T09:00:00.000Z",
    );
  });

  test("the next midnight is a day away at midnight", () => {
    expect(iso(nextLocalMidnight(at("2026-12-25T00:00:00Z"), "UTC"))).toBe("2026-12-26T00:00:00.000Z");
  });

  test("is right across both clock changes", () => {
    // Clocks go forward on 8 March 2026, so that day has 23 hours, and back on 1 November.
    expect(iso(nextLocalMidnight(at("2026-03-08T05:30:00Z"), NY))).toBe("2026-03-09T04:00:00.000Z");
    expect(iso(nextLocalMidnight(at("2026-11-01T04:30:00Z"), NY))).toBe("2026-11-02T05:00:00.000Z");
    expect(iso(nextTimeClockReads(8 * 60, at("2026-03-08T03:00:00Z"), NY))).toBe(
      "2026-03-08T12:00:00.000Z",
    );
  });

  test("a skipped time comes at most an hour late", () => {
    // 2:30am does not exist on 8 March 2026. The clock jumps from 2:00 to 3:00 at 07:00 UTC.
    const result = nextTimeClockReads(2 * 60 + 30, at("2026-03-08T04:00:00Z"), NY);
    expect(result).toBeGreaterThanOrEqual(at("2026-03-08T07:00:00Z"));
    expect(result).toBeLessThanOrEqual(at("2026-03-08T08:00:00Z"));
  });

  test("where midnight itself is skipped, the day starts at the jump", () => {
    // Cairo went from 23:59 on 23 April 2026 straight to 01:00.
    const midnight = nextLocalMidnight(at("2026-04-23T18:00:00Z"), "Africa/Cairo");
    expect(localTime(midnight, "Africa/Cairo").day).toBe("2026-04-24");
    expect(localTime(midnight - 1000, "Africa/Cairo").day).toBe("2026-04-23");
  });
});

describe("quietEndsAt", () => {
  const night = { startMinute: 22 * 60, endMinute: 7 * 60, days: EVERY_DAY };

  test("follows ranges that run into each other", () => {
    const morning = { startMinute: 6 * 60, endMinute: 9 * 60, days: EVERY_DAY };
    expect(iso(quietEndsAt(at("2026-12-25T23:00:00Z"), "UTC", [night, morning]))).toBe(
      "2026-12-26T09:00:00.000Z",
    );
  });

  test("is now when it is not quiet", () => {
    const noon = at("2026-12-25T12:00:00Z");
    expect(quietEndsAt(noon, "UTC", [night])).toBe(noon);
  });

  test("always gives up at some point when it is quiet forever", () => {
    const always = [{ startMinute: 0, endMinute: 0, days: EVERY_DAY }];
    expect(quietEndsAt(at("2026-12-25T12:00:00Z"), "UTC", always)).toBeGreaterThan(
      at("2027-01-01T00:00:00Z"),
    );
  });
});
