import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { readConfig } from "../../src/config.js";
import { startTicker } from "../../src/ticker.js";

describe("configuration", () => {
  const complete = {
    AGORA_APP_ID: "app",
    AGORA_APP_CERTIFICATE: "cert",
    PHONE_HASH_KEY: "k".repeat(32),
  };

  test("names everything that is missing", () => {
    expect(() => readConfig({ AGORA_APP_ID: "app", PHONE_HASH_KEY: " " })).toThrow(
      "Missing environment variables: AGORA_APP_CERTIFICATE, PHONE_HASH_KEY",
    );
    expect(() => readConfig({ ...complete, PHONE_HASH_KEY: "short" })).toThrow("32 characters");
  });

  test("allows anonymous sign-in only for the exact word true", () => {
    expect(readConfig(complete).allowAnonymousAuth).toBe(false);
    expect(readConfig({ ...complete, ALLOW_ANONYMOUS_AUTH: "1" }).allowAnonymousAuth).toBe(false);
    expect(readConfig({ ...complete, ALLOW_ANONYMOUS_AUTH: "true" }).allowAnonymousAuth).toBe(true);
  });

  test("turns the test friend on only with both its settings", () => {
    const TEST_FRIEND_URL = "https://voice.example/";
    expect(readConfig(complete).testFriend).toBeNull();
    expect(readConfig({ ...complete, TEST_FRIEND_URL }).testFriend).toBeNull();
    expect(readConfig({ ...complete, TEST_FRIEND_URL, TEST_FRIEND_LINK: "abc" }).testFriend).toEqual({
      url: "https://voice.example",
      linkToken: "abc",
    });
  });
});

describe("the ticker", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  test("never overlaps itself", async () => {
    let finish = () => {};
    const tick = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const ticker = startTicker(tick, 3000, { error: vi.fn() });
    await vi.advanceTimersByTimeAsync(12_000);
    expect(tick).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(3000);
    expect(tick).toHaveBeenCalledTimes(2);
    finish();
    await ticker.stop();
  });

  test("survives a failing tick", async () => {
    const error = vi.fn();
    const tick = vi.fn(() => Promise.reject(new Error("Firestore is down")));
    const ticker = startTicker(tick, 3000, { error });
    await vi.advanceTimersByTimeAsync(6000);
    expect(tick).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledTimes(2);
    await ticker.stop();
  });

  test("leaves a stuck tick behind after a minute", async () => {
    const error = vi.fn();
    const tick = vi.fn(() => new Promise<void>(() => {}));
    const ticker = startTicker(tick, 3000, { error });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6000);
    expect(tick).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledTimes(1);
    void ticker.stop();
  });

  test("stopping waits for the tick that is running", async () => {
    let finish = () => {};
    const ticker = startTicker(() => new Promise<void>((resolve) => (finish = resolve)), 3000, {
      error: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(3000);
    let stopped = false;
    const stopping = ticker.stop().then(() => (stopped = true));
    await vi.advanceTimersByTimeAsync(10);
    expect(stopped).toBe(false);
    finish();
    await stopping;
    expect(stopped).toBe(true);
  });
});
