import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const NOW = 1_000;
const key = "hanja-trainer:device-tokens";
const tok = (id: number, expiry: number) => `${id}.${expiry}.sig`;
let mod: typeof import("./deviceToken");

beforeEach(async () => {
  vi.resetModules();
  const values = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
  });
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  mod = await import("./deviceToken");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("deviceToken", () => {
  it("rejects bad ids and expired tokens", async () => {
    mod.rememberDeviceToken("abc.5000.sig", NOW);
    mod.rememberDeviceToken(tok(1, 500), NOW);
    expect(mod.deviceHeader()).toBeNull();
    mod.rememberDeviceToken(tok(2, 5000), NOW);
    expect(mod.deviceHeader()).toBe(tok(2, 5000));
    await expect.poll(() => Preferences.get({ key })).toEqual({ value: JSON.stringify({ 2: tok(2, 5000) }) });
  });

  it("loads saved tokens, drops expired, and lets newer tokens win", async () => {
    await Preferences.set({ key, value: JSON.stringify({ 1: tok(1, 5000), 2: tok(2, 500), 3: tok(3, 6000) }) });
    const loading = mod.loadDeviceTokens(NOW);
    mod.rememberDeviceToken("3.9000.new", NOW);
    await loading;
    expect(mod.deviceHeader()?.split(",").sort()).toEqual([tok(1, 5000), "3.9000.new"].sort());
    await expect.poll(() => Preferences.get({ key })).toEqual({ value: JSON.stringify({ 3: "3.9000.new" }) });
  });

  it("ignores malformed stored JSON", async () => {
    await Preferences.set({ key, value: "{not json" });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await mod.loadDeviceTokens(NOW);
    expect(mod.deviceHeader()).toBeNull();
  });
});
