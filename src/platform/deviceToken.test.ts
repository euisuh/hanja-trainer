import { beforeEach, describe, expect, it, vi } from "vitest";

const preferences = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true } }));
vi.mock("@capacitor/preferences", () => ({ Preferences: preferences }));

const NOW = 1_000;
const tok = (id: number, expiry: number) => `${id}.${expiry}.sig`;
let mod: typeof import("./deviceToken");

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  preferences.set.mockResolvedValue(undefined);
  mod = await import("./deviceToken");
});

describe("deviceToken", () => {
  it("rejects bad ids and expired tokens", () => {
    mod.rememberDeviceToken("abc.5000.sig", NOW);
    mod.rememberDeviceToken(tok(1, 500), NOW);
    expect(mod.deviceHeader()).toBeNull();
    mod.rememberDeviceToken(tok(2, 5000), NOW);
    expect(mod.deviceHeader()).toBe(tok(2, 5000));
  });

  it("loads saved tokens, drops expired, and lets newer tokens win", async () => {
    preferences.get.mockResolvedValue({ value: JSON.stringify({ 1: tok(1, 5000), 2: tok(2, 500), 3: tok(3, 6000) }) });
    mod.rememberDeviceToken("3.9000.new", NOW);
    await mod.loadDeviceTokens(NOW);
    expect(mod.deviceHeader()?.split(",").sort()).toEqual([tok(1, 5000), "3.9000.new"].sort());
  });

  it("ignores malformed stored JSON", async () => {
    preferences.get.mockResolvedValue({ value: "{not json" });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await mod.loadDeviceTokens(NOW);
    expect(mod.deviceHeader()).toBeNull();
  });
});
