/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof, anti-slop/require-safety-comment-for-type-assertion -- Existing SQLite D1 test adapter predates changed-file lint. */
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { routeApiRequest } from "../api/router";
import { applyMigrations } from "../test/schema";
import { derivePinHash, PIN_ITERATIONS, PIN_SESSION_MS, PinError, readPinRecord, removeDevicePin, resetProfilePin, setDevicePin, unlockDevice, verifyDevice } from "./pin";

function result<T>(results: T[], changes = 0): D1Result<T> {
  return { results, success: true, meta: { duration: 0, size_after: 0, rows_read: 0, rows_written: changes, last_row_id: 0, changed_db: changes > 0, changes } };
}

function d1(sqlite: DatabaseSync): D1Database {
  const adapter = Object.create(null) as D1Database;
  adapter.prepare = (query: string) => {
    let values: SQLInputValue[] = [];
    const statement = Object.create(null) as D1PreparedStatement;
    statement.bind = (...bound: unknown[]) => {
      values = bound.map((value) => typeof value === "string" || typeof value === "number" || typeof value === "bigint" || value === null ? value : (() => { throw new Error(`Unsupported binding: ${String(value)}`); })());
      return statement;
    };
    statement.first = async <T>() => (sqlite.prepare(query).get(...values) as T | undefined) ?? null;
    statement.all = async <T>() => result(sqlite.prepare(query).all(...values) as T[]);
    statement.run = async <T>() => result<T>([], Number(sqlite.prepare(query).run(...values).changes));
    return statement;
  };
  adapter.batch = async <T>(statements: D1PreparedStatement[]) => Promise.all(statements.map((statement) => statement.all<T>()));
  return adapter;
}

function setup() {
  const sqlite = new DatabaseSync(":memory:");
  applyMigrations(sqlite);
  return { sqlite, env: { DB: d1(sqlite) } as Env };
}

function request(path: string, method = "GET", body?: unknown, cookie?: string, expectedProfileId = 1) {
  const headers = new Headers();
  if (body !== undefined) headers.set("content-type", "application/json");
  if (cookie) headers.set("cookie", cookie);
  headers.set("x-hanja-profile-id", String(expectedProfileId));
  return new Request(`https://test${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

function cookie(response: Response): string {
  return response.headers.get("set-cookie")!.split(";", 1)[0];
}

describe("device PIN", () => {
  const databases: DatabaseSync[] = [];
  afterEach(() => { for (const database of databases.splice(0)) database.close(); });

  it("stores a Workers-compatible PBKDF2 hash and gates every non-unlock API route", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    expect(await (await routeApiRequest(request("/api/pin/state"), fixture.env)).json()).toEqual({ enabled: false, locked: false, lockedUntil: null });
    expect((await routeApiRequest(request("/api/health"), fixture.env)).status).toBe(200);

    const response = await routeApiRequest(request("/api/pin", "POST", { pin: "1234" }), fixture.env);
    expect(response.status).toBe(200);
    const recoveryCode = (await response.json() as { recoveryCode: string }).recoveryCode;
    expect(recoveryCode).toMatch(/^[A-HJ-NP-Z2-9]{10}$/u);
    const stored = await readPinRecord(fixture.env.DB, 1);
    expect(stored.pin_hash).not.toContain("1234");
    expect(stored.recovery_hash).not.toContain(recoveryCode);
    expect(stored.pin_iterations).toBe(PIN_ITERATIONS);
    expect(stored.recovery_iterations).toBe(PIN_ITERATIONS);
    expect(PIN_ITERATIONS).toBeLessThanOrEqual(100_000);
    expect(atob(stored.pin_salt!)).toHaveLength(16);
    expect(atob(stored.recovery_salt!)).toHaveLength(16);
    expect(atob(stored.pin_secret!)).toHaveLength(32);

    for (const protectedRequest of [request("/api/stats"), request("/api/session/start", "POST", { mode: "lesson", tracks: ["kr"] })]) {
      const blocked = await routeApiRequest(protectedRequest, fixture.env);
      expect(blocked.status).toBe(401);
      expect(await blocked.json()).toMatchObject({ error: { code: "profile_required" } });
    }
    expect((await routeApiRequest(request("/api/pin", "POST", { pin: "5678", currentPin: "1234" }), fixture.env)).status).toBe(401);
  });

  it("uses a session-only sliding cookie and invalidates it on change or removal", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const start = 1_800_000_000_000;
    await routeApiRequest(request("/api/pin", "POST", { pin: "1234" }), fixture.env, start);
    const unlocked = await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "1234" }), fixture.env, start);
    const originalCookie = cookie(unlocked);
    // Every cookie-bearing response also clears the legacy pre-multi-profile
    // cookie name (a second Set-Cookie header) -- inspect the session cookie's
    // own header, not the combined value, so this only asserts its attributes.
    const setCookie = unlocked.headers.getSetCookie().find((entry) => entry.startsWith("hanja_session="))!;
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Strict");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).not.toMatch(/Max-Age|Expires/iu);
    expect(originalCookie.split("=")[1].split(".")).toHaveLength(3);

    const active = await routeApiRequest(request("/api/health", "GET", undefined, originalCookie), fixture.env, start + PIN_SESSION_MS / 2);
    const refreshedCookie = cookie(active);
    expect(refreshedCookie).not.toBe(originalCookie);
    expect((await routeApiRequest(request("/api/health", "GET", undefined, originalCookie), fixture.env, start + PIN_SESSION_MS + 1)).status).toBe(401);
    expect((await routeApiRequest(request("/api/health", "GET", undefined, refreshedCookie), fixture.env, start + PIN_SESSION_MS + 1)).status).toBe(200);

    const before = (await readPinRecord(fixture.env.DB, 1)).pin_secret;
    expect((await routeApiRequest(request("/api/pin", "POST", { pin: "5678", currentPin: "9999" }, refreshedCookie), fixture.env, start + PIN_SESSION_MS)).status).toBe(401);
    expect((await readPinRecord(fixture.env.DB, 1)).pin_secret).toBe(before);
    expect((await routeApiRequest(request("/api/pin", "POST", { pin: "5678", currentPin: "1234" }, refreshedCookie), fixture.env, start + PIN_SESSION_MS)).status).toBe(200);
    expect((await readPinRecord(fixture.env.DB, 1)).pin_secret).not.toBe(before);
    expect((await routeApiRequest(request("/api/health", "GET", undefined, refreshedCookie), fixture.env, start + PIN_SESSION_MS)).status).toBe(401);

    const changed = await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "5678" }), fixture.env, start + PIN_SESSION_MS);
    const changedCookie = cookie(changed);
    const beforeFailedRemoval = await readPinRecord(fixture.env.DB, 1);
    expect((await routeApiRequest(request("/api/pin", "DELETE", { currentPin: "9999" }, changedCookie), fixture.env)).status).toBe(401);
    expect(await readPinRecord(fixture.env.DB, 1)).toEqual({
      ...beforeFailedRemoval,
      pin_failures: beforeFailedRemoval.pin_failures + 1,
    });
    expect((await routeApiRequest(request("/api/pin", "DELETE", { currentPin: "5678" }, changedCookie), fixture.env)).status).toBe(200);
    const removed = await readPinRecord(fixture.env.DB, 1);
    expect(removed).toMatchObject({ pin_hash: null, pin_salt: null, pin_iterations: null, pin_failures: 0, pin_locked_until: null });
    expect(removed.pin_secret).not.toBe(beforeFailedRemoval.pin_secret);
    expect((await routeApiRequest(request("/api/health", "GET", undefined, changedCookie), fixture.env)).status).toBe(200);
    await routeApiRequest(request("/api/pin", "POST", { pin: "9012" }), fixture.env);
    expect((await routeApiRequest(request("/api/health", "GET", undefined, changedCookie), fixture.env)).status).toBe(401);
  });

  it("ends authenticated and anonymous sessions idempotently", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    await routeApiRequest(request("/api/pin", "POST", { pin: "1234" }), fixture.env);
    const activeCookie = cookie(await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "1234" }), fixture.env));

    for (const currentCookie of [activeCookie, undefined]) {
      const ended = await routeApiRequest(request("/api/session/end", "POST", undefined, currentCookie), fixture.env);
      expect(ended.status).toBe(200);
      expect(await ended.json()).toEqual({ ended: true });
      expect(ended.headers.get("set-cookie")).toContain("hanja_session=; Max-Age=0");
    }
  });

  it("shares failed PIN attempts across unlock, change and removal", async () => {
    const { env, sqlite } = setup(); databases.push(sqlite);
    const now = Date.now();
    await setDevicePin(env.DB, 1, "1234", undefined, now);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(unlockDevice(env.DB, 1, "0000", now, undefined, true)).rejects.toMatchObject({ code: "invalid_pin" });
    }
    await expect(setDevicePin(env.DB, 1, "5678", "0000", now)).rejects.toMatchObject({ code: "invalid_current_pin" });
    await expect(removeDevicePin(env.DB, 1, "0000", now)).rejects.toMatchObject({ code: "pin_locked", retryAfter: 60 });
    await expect(setDevicePin(env.DB, 1, "5678", "1234", now)).rejects.toMatchObject({ code: "pin_locked" });
    await expect(removeDevicePin(env.DB, 1, "1234", now + 60_000)).resolves.toBeUndefined();
  });

  it("rejects a stale initial PIN set after a concurrent PIN set wins", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    let release!: () => void;
    let started!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const deriving = new Promise<void>((resolve) => { started = resolve; });
    const stale = setDevicePin(fixture.env.DB, 1, "5678", undefined, Date.now(), async (pin, salt, iterations) => {
      const hash = await derivePinHash(pin, salt, iterations);
      started();
      await held;
      return hash;
    });
    const rejected = expect(stale).rejects.toMatchObject({ status: 409, code: "pin_conflict" });
    await deriving;

    await setDevicePin(fixture.env.DB, 1, "9012", undefined);
    release();
    await rejected;
    await expect(unlockDevice(fixture.env.DB, 1, "9012", Date.now())).resolves.toMatchObject({ token: expect.stringMatching(/^1\.\d+\.[\w-]+$/u) });
  });

  it("rejects a stale PIN removal after a concurrent PIN change wins", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    await setDevicePin(fixture.env.DB, 1, "1234", undefined);
    let release!: () => void;
    let started!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const deriving = new Promise<void>((resolve) => { started = resolve; });
    const stale = removeDevicePin(fixture.env.DB, 1, "1234", Date.now(), async (pin, salt, iterations) => {
      const hash = await derivePinHash(pin, salt, iterations);
      started();
      await held;
      return hash;
    });
    const rejected = expect(stale).rejects.toMatchObject({ status: 409, code: "pin_conflict" });
    await deriving;

    await setDevicePin(fixture.env.DB, 1, "5678", "1234");
    release();
    await rejected;
    await expect(unlockDevice(fixture.env.DB, 1, "5678", Date.now())).resolves.toMatchObject({ token: expect.stringMatching(/^1\.\d+\.[\w-]+$/u) });
  });

  it("lists only public fields and requires a signed selection when profiles multiply", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const initial = await (await routeApiRequest(request("/api/profiles"), fixture.env)).json();
    expect(initial).toEqual({ profiles: [{ id: 1, name: "나", hasPin: false, isAdmin: true }] });
    expect((await routeApiRequest(request("/api/health"), fixture.env)).status).toBe(200);

    const profileId = Number(fixture.sqlite.prepare("INSERT INTO profile (name) VALUES ('둘')").run().lastInsertRowid);
    // Anonymous callers no longer see real names once profiles multiply.
    expect(await (await routeApiRequest(request("/api/profiles"), fixture.env)).json()).toEqual({ profiles: [
      { id: 1, name: "관리자", hasPin: false, isAdmin: true },
    ] });
    expect(await (await routeApiRequest(request("/api/profiles"), { ...fixture.env, ALLOW_PROFILE_LIST: "true" } as Env)).json()).toEqual({ profiles: [
      { id: 1, name: "나", hasPin: false, isAdmin: true },
      { id: profileId, name: "둘", hasPin: false, isAdmin: false },
    ] });
    expect((await routeApiRequest(request("/api/health"), fixture.env)).status).toBe(401);

    // A stranger cannot select the hidden PIN-less profile by guessing its id.
    const guessed = await routeApiRequest(request("/api/profiles/select", "POST", { profileId }), fixture.env);
    expect(guessed.status).toBe(403);
    expect(guessed.headers.get("set-cookie")).toBeNull();
    const selected = await routeApiRequest(request("/api/profiles/select", "POST", { profileId }), { ...fixture.env, ALLOW_PROFILE_LIST: "true" } as Env);
    expect(selected.status).toBe(200);
    const selectedCookie = cookie(selected);
    expect((await routeApiRequest(request("/api/health", "GET", undefined, selectedCookie, profileId), fixture.env)).status).toBe(200);
    await setDevicePin(fixture.env.DB, 1, "1234", undefined);
    const parts = selectedCookie.split("=")[1].split(".");
    expect((await routeApiRequest(request("/api/health", "GET", undefined, `hanja_session=1.${parts[1]}.${parts[2]}`), fixture.env)).status).toBe(401);
    expect((await routeApiRequest(request("/api/health", "GET", undefined, `hanja_pin=${parts[1]}.${parts[2]}`), fixture.env)).status).toBe(401);

    await setDevicePin(fixture.env.DB, profileId, "4321", undefined);
    const bypass = await routeApiRequest(request("/api/profiles/select", "POST", { profileId }), fixture.env);
    expect(bypass.status).toBe(401);
    expect(bypass.headers.get("set-cookie")).toBeNull();
  });

  it("isolates lockouts and refuses a PIN-less admin once profiles multiply", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const now = 2_200_000_000_000;
    const adminSelection = cookie(await routeApiRequest(request("/api/profiles/select", "POST", { profileId: 1 }), fixture.env, now));
    const profileId = Number(fixture.sqlite.prepare("INSERT INTO profile (name) VALUES ('둘')").run().lastInsertRowid);
    expect((await routeApiRequest(request("/api/health", "GET", undefined, adminSelection), fixture.env, now)).status).toBe(401);
    const strangerSelection = await routeApiRequest(request("/api/profiles/select", "POST", { profileId: 1 }), fixture.env, now);
    expect(strangerSelection.status).toBe(403);
    const unsafeSelection = await routeApiRequest(request("/api/profiles/select", "POST", { profileId: 1 }), { ...fixture.env, ALLOW_PROFILE_LIST: "true" } as Env, now);
    expect(unsafeSelection.status).toBe(409);
    expect(await unsafeSelection.json()).toMatchObject({ error: { code: "admin_pin_required" } });

    await setDevicePin(fixture.env.DB, 1, "1234", undefined, now);
    await setDevicePin(fixture.env.DB, profileId, "4321", undefined, now);
    for (let failure = 0; failure < 5; failure += 1) {
      await expect(unlockDevice(fixture.env.DB, profileId, "9999", now)).rejects.toMatchObject({ status: failure === 4 ? 429 : 401 });
    }
    expect(await readPinRecord(fixture.env.DB, 1)).toMatchObject({ untrusted_pin_failures: 0, untrusted_locked_until: null });
    expect(await readPinRecord(fixture.env.DB, profileId)).toMatchObject({ untrusted_pin_failures: 5, untrusted_locked_until: now + 60_000, pin_failures: 0, pin_locked_until: null });

    const adminCookie = cookie(await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "1234" }), fixture.env, now));
    const removal = await routeApiRequest(request("/api/pin", "DELETE", { currentPin: "1234" }, adminCookie), fixture.env, now);
    expect(removal.status).toBe(409);
    expect(await removal.json()).toMatchObject({ error: { code: "admin_pin_required" } });
    expect((await readPinRecord(fixture.env.DB, 1)).pin_hash).not.toBeNull();
  });

  it("recovers the admin with multiple profiles and invalidates the stored code", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const now = 2_300_000_000_000;
    const setResponse = await routeApiRequest(request("/api/pin", "POST", { pin: "1234" }), fixture.env, now);
    const recoveryCode = (await setResponse.json() as { recoveryCode: string }).recoveryCode;
    const profileId = Number(fixture.sqlite.prepare("INSERT INTO profile (name) VALUES ('둘')").run().lastInsertRowid);

    const wrongPin = await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "9999" }), fixture.env, now);
    const wrongCode = await routeApiRequest(request("/api/pin/recover", "POST", { profileId: 1, code: "AAAAAAAAAA", pin: "4321" }), fixture.env, now);
    expect(wrongCode.status).toBe(wrongPin.status);
    expect(await wrongCode.json()).toEqual(await wrongPin.json());
    expect(await readPinRecord(fixture.env.DB, 1)).toMatchObject({ untrusted_pin_failures: 1, untrusted_locked_until: null, pin_failures: 0, recovery_failures: 1, recovery_locked_until: null });

    const before = await readPinRecord(fixture.env.DB, 1);
    const missing = await routeApiRequest(request("/api/pin/recover", "POST", { profileId: 1, code: recoveryCode }), fixture.env, now);
    expect(missing.status).toBe(400);
    expect(await readPinRecord(fixture.env.DB, 1)).toEqual(before);
    const recovered = await routeApiRequest(request("/api/pin/recover", "POST", { profileId: 1, code: recoveryCode, pin: "4321" }), fixture.env, now);
    expect(recovered.status).toBe(200);
    // A fresh recovery code is issued in the same update, so the hard limit never lapses.
    const reissued = (await recovered.json() as { recovered: true; recoveryCode: string });
    expect(reissued).toMatchObject({ recovered: true, recoveryCode: expect.stringMatching(/^[A-HJ-NP-Z2-9]{10}$/u) });
    expect(reissued.recoveryCode).not.toBe(recoveryCode);
    const recoveredCookie = cookie(recovered);
    const deviceCookie = recovered.headers.getSetCookie().find((value) => value.startsWith("hanja_device="))!.split(";", 1)[0];
    const stored = await readPinRecord(fixture.env.DB, 1);
    expect(stored).toMatchObject({
      pin_hash: expect.any(String),
      pin_salt: expect.any(String),
      pin_iterations: PIN_ITERATIONS,
      recovery_hash: expect.any(String),
      recovery_salt: expect.any(String),
      recovery_iterations: PIN_ITERATIONS,
      pin_failures: 0,
      pin_locked_until: null,
    });
    expect(stored.recovery_hash).not.toBe(before.recovery_hash);
    expect(stored.pin_secret).not.toBe(before.pin_secret);
    expect((await routeApiRequest(request("/api/health", "GET", undefined, recoveredCookie), fixture.env, now)).status).toBe(200);
    expect((await routeApiRequest(request("/api/session/end", "POST", undefined, recoveredCookie), fixture.env, now)).status).toBe(200);
    expect((await routeApiRequest(request("/api/profiles/select", "POST", { profileId }), fixture.env, now)).status).toBe(403);
    expect((await routeApiRequest(request("/api/profiles/select", "POST", { profileId: 1 }, deviceCookie), fixture.env, now)).status).toBe(401);
    const learner = await routeApiRequest(request("/api/profiles/select", "POST", { profileId }, deviceCookie), fixture.env, now);
    expect(learner.status).toBe(200);
    const learnerCookie = cookie(learner);
    expect((await routeApiRequest(request("/api/profiles/select", "POST", { profileId: 1 }, learnerCookie), fixture.env, now)).status).toBe(401);
    expect((await routeApiRequest(request(`/api/profiles/${profileId}`, "DELETE", undefined, recoveredCookie), fixture.env, now)).status).toBe(200);
    expect((await routeApiRequest(request("/api/health", "GET"), fixture.env, now)).status).toBe(401);
    expect((await routeApiRequest(request("/api/profiles/select", "POST", { profileId: 1 }), fixture.env, now)).status).toBe(401);

    const reused = await routeApiRequest(request("/api/pin/recover", "POST", { profileId: 1, code: recoveryCode, pin: "4321" }), fixture.env, now);
    expect(reused.status).toBe(401);
    expect(await reused.json()).toMatchObject({ error: { code: "invalid_pin" } });
    const fresh = await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "4321" }), fixture.env, now);
    expect(fresh.status).toBe(200);
    expect(await fresh.json()).not.toHaveProperty("recoveryCode");
    expect((await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "1234" }), fixture.env, now)).status).toBe(401);
    expect((await routeApiRequest(request("/api/pin", "POST", { pin: "5678", currentPin: "4321" }, recoveredCookie), fixture.env, now)).status).toBe(200);
    expect((await routeApiRequest(request("/api/health", "GET"), fixture.env, now)).status).toBe(401);
    expect((await routeApiRequest(request("/api/health", "GET", undefined, recoveredCookie), fixture.env, now)).status).toBe(401);

  });

  it("keeps PIN and recovery lockouts independent", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const now = 2_400_000_000_000;
    const setResponse = await routeApiRequest(request("/api/pin", "POST", { pin: "1234" }), fixture.env, now);
    const recoveryCode = (await setResponse.json() as { recoveryCode: string }).recoveryCode;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "9999" }), fixture.env, now);
    }
    expect(await readPinRecord(fixture.env.DB, 1)).toMatchObject({ untrusted_pin_failures: 5, untrusted_locked_until: now + 60_000, pin_failures: 0, recovery_failures: 0 });
    const pinLocked = await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "1234" }), fixture.env, now + 1);
    expect(pinLocked.status).toBe(429);

    // Recovery still works while the PIN is locked.
    const recovered = await routeApiRequest(request("/api/pin/recover", "POST", { profileId: 1, code: recoveryCode, pin: "4321" }), fixture.env, now + 1);
    expect(recovered.status).toBe(200);
    expect(await readPinRecord(fixture.env.DB, 1)).toMatchObject({ pin_failures: 0, pin_locked_until: null, untrusted_pin_failures: 0, untrusted_locked_until: null, recovery_failures: 0 });
  });

  it("backs off wrong recovery codes on their own counter", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const now = 2_450_000_000_000;
    const setResponse = await routeApiRequest(request("/api/pin", "POST", { pin: "1234" }), fixture.env, now);
    const recoveryCode = (await setResponse.json() as { recoveryCode: string }).recoveryCode;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await routeApiRequest(request("/api/pin/recover", "POST", { profileId: 1, code: "AAAAAAAAAA", pin: "4321" }), fixture.env, now);
    }
    expect(await readPinRecord(fixture.env.DB, 1)).toMatchObject({ pin_failures: 0, recovery_failures: 5, recovery_locked_until: now + 60_000 });
    const blocked = await routeApiRequest(request("/api/pin/recover", "POST", { profileId: 1, code: recoveryCode, pin: "4321" }), fixture.env, now + 1);
    expect(blocked.status).toBe(429);
    // The PIN is unaffected by recovery failures.
    expect((await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "1234" }), fixture.env, now + 1)).status).toBe(200);
    expect((await routeApiRequest(request("/api/pin/recover", "POST", { profileId: 1, code: recoveryCode, pin: "4321" }), fixture.env, now + 60_000)).status).toBe(200);
  });

  it("disables PIN unlock after repeated failures until the recovery code is used", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const setResponse = await routeApiRequest(request("/api/pin", "POST", { pin: "1234" }), fixture.env, 2_500_000_000_000);
    const recoveryCode = (await setResponse.json() as { recoveryCode: string }).recoveryCode;
    const wrong = async () => new Uint8Array(32);
    let now = 2_500_000_000_000;
    for (let failure = 1; failure <= 11; failure += 1) {
      await expect(unlockDevice(fixture.env.DB, 1, "9999", now, wrong)).rejects.toBeInstanceOf(PinError);
      now = (await readPinRecord(fixture.env.DB, 1)).untrusted_locked_until ?? now;
    }
    expect(await readPinRecord(fixture.env.DB, 1)).toMatchObject({ untrusted_pin_failures: 11, pin_failures: 0 });
    await expect(unlockDevice(fixture.env.DB, 1, "1234", now + 3_600_000)).rejects.toMatchObject({ status: 403, code: "pin_disabled" });
    expect(await (await routeApiRequest(request("/api/pin/state"), fixture.env, now + 3_600_000)).json()).toMatchObject({ enabled: true, disabled: true });

    const recovered = await routeApiRequest(request("/api/pin/recover", "POST", { profileId: 1, code: recoveryCode, pin: "4321" }), fixture.env, now + 3_600_000);
    expect(recovered.status).toBe(200);
    await expect(unlockDevice(fixture.env.DB, 1, "4321", now + 3_600_000)).resolves.toHaveProperty("token");
  });

  it("disables PIN unlock for non-admin profiles too, and lets the admin reset it", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const now = 2_700_000_000_000;
    const adminSet = await routeApiRequest(request("/api/pin", "POST", { pin: "1234" }), fixture.env, now);
    const admin = cookie(await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "1234" }), fixture.env, now));
    expect(adminSet.status).toBe(200);
    const created = await routeApiRequest(request("/api/profiles", "POST", { name: "아이", pin: "2468" }, admin), fixture.env, now);
    const childId = (await created.json() as { id: number }).id;
    const childDevice = (await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: childId, pin: "2468" }), fixture.env, now))
      .headers.getSetCookie().find((value) => value.startsWith("hanja_device="))!.split(";", 1)[0];
    const wrong = async () => new Uint8Array(32);
    let at = now;
    for (let failure = 1; failure <= 11; failure += 1) {
      await expect(unlockDevice(fixture.env.DB, childId, "0000", at, wrong)).rejects.toBeInstanceOf(PinError);
      at = (await readPinRecord(fixture.env.DB, childId)).untrusted_locked_until ?? at;
    }
    at += 3_600_000;
    await expect(unlockDevice(fixture.env.DB, childId, "2468", at)).rejects.toMatchObject({ status: 403, code: "pin_disabled" });
    const state = (cookieHeader?: string) => routeApiRequest(request("/api/pin/state", "GET", undefined, cookieHeader, childId), fixture.env, at);
    expect(await (await state(childDevice)).json()).not.toHaveProperty("disabled");
    // A device cookie for the same profile keeps the PIN usable; the cookie of another profile does not.
    const trusted = await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: childId, pin: "2468" }, childDevice), fixture.env, at);
    expect(trusted.status).toBe(200);
    fixture.sqlite.prepare("UPDATE profile SET untrusted_pin_failures = 11, untrusted_locked_until = NULL WHERE id = ?").run(childId);
    const adminUnlock = await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "1234" }), fixture.env, at);
    const adminDevice = adminUnlock.headers.getSetCookie().find((value) => value.startsWith("hanja_device="))!.split(";", 1)[0];
    const adminNow = cookie(adminUnlock);
    const other = await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: childId, pin: "2468" }, adminDevice), fixture.env, at);
    expect(other.status).toBe(403);
    expect(await (await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: childId, pin: "2468" }), fixture.env, at)).json()).toMatchObject({ error: { code: "pin_disabled" } });

    const denied = await routeApiRequest(request(`/api/profiles/${childId}/pin`, "POST", { pin: "1357" }, childDevice, childId), fixture.env, at);
    expect(denied.status).not.toBe(200);
    expect((await routeApiRequest(request(`/api/profiles/${childId}/pin`, "POST", { pin: "12" }, adminNow), fixture.env, at)).status).toBe(400);
    expect((await routeApiRequest(request("/api/profiles/1/pin", "POST", { pin: "1357" }, adminNow), fixture.env, at)).status).toBe(409);
    const reset = await routeApiRequest(request(`/api/profiles/${childId}/pin`, "POST", { pin: "1357" }, adminNow), fixture.env, at);
    expect(reset.status).toBe(200);
    expect(await readPinRecord(fixture.env.DB, childId)).toMatchObject({ pin_failures: 0, pin_locked_until: null, untrusted_pin_failures: 0, untrusted_locked_until: null });
    await expect(unlockDevice(fixture.env.DB, childId, "1357", at)).resolves.toHaveProperty("token");
  });

  it("keeps the untrusted hard limit through trusted unlocks and never lets anonymous failures lock a trusted device", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const now = 2_800_000_000_000;
    await routeApiRequest(request("/api/pin", "POST", { pin: "1234" }), fixture.env, now);
    const device = (await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "1234" }), fixture.env, now))
      .headers.getSetCookie().find((value) => value.startsWith("hanja_device="))!.split(";", 1)[0];
    const wrong = async () => new Uint8Array(32);
    let at = now;
    for (let failure = 1; failure <= 11; failure += 1) {
      await expect(unlockDevice(fixture.env.DB, 1, "9999", at, wrong)).rejects.toBeInstanceOf(PinError);
      at = (await readPinRecord(fixture.env.DB, 1)).untrusted_locked_until ?? at;
    }
    // Anonymous guesses 5-10 backed off the untrusted track only: the owner's device still unlocks at once.
    expect(await readPinRecord(fixture.env.DB, 1)).toMatchObject({ untrusted_pin_failures: 11, pin_failures: 0, pin_locked_until: null });
    const owner = await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "1234" }, device), fixture.env, now + 1);
    expect(owner.status).toBe(200);
    // The owner's success does not refill the anonymous guess budget.
    expect(await readPinRecord(fixture.env.DB, 1)).toMatchObject({ untrusted_pin_failures: 11 });
    await expect(unlockDevice(fixture.env.DB, 1, "1234", at + 3_600_000)).rejects.toMatchObject({ status: 403, code: "pin_disabled" });
    // A trusted wrong PIN counts on the trusted track only.
    await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "9999" }, device), fixture.env, now + 2);
    expect(await readPinRecord(fixture.env.DB, 1)).toMatchObject({ untrusted_pin_failures: 11, pin_failures: 1 });
  });

  it("lets a native client prove trust with the device token and keeps it usable after the hard limit", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const now = 2_900_000_000_000;
    await routeApiRequest(request("/api/pin", "POST", { pin: "1234" }), fixture.env, now);
    const native = (body: unknown, device?: string) => {
      const headers = new Headers({ "content-type": "application/json", origin: "capacitor://localhost", "x-hanja-profile-id": "1" });
      if (device) headers.set("x-hanja-device", device);
      return new Request("https://test/api/pin/unlock", { method: "POST", headers, body: JSON.stringify(body) });
    };
    const first = await routeApiRequest(native({ profileId: 1, pin: "1234" }), fixture.env, now);
    const { deviceToken, sessionToken } = await first.json() as { deviceToken?: string; sessionToken?: string };
    expect(deviceToken).toMatch(/^1\.\d+\.[\w-]+$/u);
    expect(sessionToken).toBeDefined();
    expect(deviceToken).not.toBe(sessionToken);

    const wrong = async () => new Uint8Array(32);
    let at = now;
    for (let failure = 1; failure <= 11; failure += 1) {
      await expect(unlockDevice(fixture.env.DB, 1, "9999", at, wrong)).rejects.toBeInstanceOf(PinError);
      at = (await readPinRecord(fixture.env.DB, 1)).untrusted_locked_until ?? at;
    }
    expect((await routeApiRequest(native({ profileId: 1, pin: "1234" }), fixture.env, at + 3_600_000)).status).toBe(403);
    expect((await routeApiRequest(native({ profileId: 1, pin: "1234" }, "1.9999999999999.forged"), fixture.env, at + 3_600_000)).status).toBe(403);
    expect((await routeApiRequest(native({ profileId: 1, pin: "1234" }, sessionToken), fixture.env, at + 3_600_000)).status).toBe(403);
    expect((await routeApiRequest(native({ profileId: 1, pin: "1234" }, deviceToken), fixture.env, at + 3_600_000)).status).toBe(200);
  });

  it("finds the target profile's device token even behind more than 8 other tokens", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const now = 2_900_000_000_000;
    await routeApiRequest(request("/api/pin", "POST", { pin: "1234" }), fixture.env, now);
    const { deviceToken } = await (await routeApiRequest(
      new Request("https://test/api/pin/unlock", { method: "POST", headers: { "content-type": "application/json", origin: "capacitor://localhost", "x-hanja-profile-id": "1" }, body: JSON.stringify({ profileId: 1, pin: "1234" }) }),
      fixture.env, now)).json() as { deviceToken: string };
    const stale = Array.from({ length: 9 }, (_, i) => `${i + 100}.9999999999999.stale`);
    const device = [...stale, deviceToken].join(",");
    expect(await verifyDevice(fixture.env.DB, { cookie: null, authorization: null, device }, now, 1)).toBe(true);
    expect(await verifyDevice(fixture.env.DB, { cookie: null, authorization: null, device: stale.join(",") }, now, 1)).toBe(false);
  });

  it("reports 404 when the admin PIN reset target no longer exists", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    await expect(resetProfilePin(fixture.env.DB, 999, "1234", 1)).rejects.toMatchObject({ status: 404 });
  });

  it("shows lock state on /api/pin/state only to callers holding a session or device cookie", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const now = 2_600_000_000_000;
    const setResponse = await routeApiRequest(request("/api/pin", "POST", { pin: "1234" }), fixture.env, now);
    expect(setResponse.status).toBe(200);
    const unlocked = await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "1234" }), fixture.env, now);
    const deviceCookie = unlocked.headers.getSetCookie().find((value) => value.startsWith("hanja_device="))!.split(";", 1)[0];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "9999" }), fixture.env, now);
    }
    const anonymous = await routeApiRequest(request("/api/pin/state"), fixture.env, now + 1);
    expect(await anonymous.json()).toEqual({ enabled: true, locked: false, lockedUntil: null });
    // Anonymous failures never lock the owner's device.
    const device = await routeApiRequest(request("/api/pin/state", "GET", undefined, deviceCookie), fixture.env, now + 1);
    expect(await device.json()).toEqual({ enabled: true, locked: false, lockedUntil: null });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "9999" }, deviceCookie), fixture.env, now);
    }
    const locked = await routeApiRequest(request("/api/pin/state", "GET", undefined, deviceCookie), fixture.env, now + 1);
    expect(await locked.json()).toEqual({ enabled: true, locked: true, lockedUntil: now + 60_000 });
    expect(await (await routeApiRequest(request("/api/pin/state"), fixture.env, now + 1)).json()).toEqual({ enabled: true, locked: false, lockedUntil: null });
  });

  it("backfills a recovery code on the next successful legacy admin unlock", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    await setDevicePin(fixture.env.DB, 1, "1234", undefined);
    fixture.sqlite.exec("UPDATE profile SET recovery_hash = NULL, recovery_salt = NULL, recovery_iterations = NULL WHERE id = 1");

    const unlocked = await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "1234" }), fixture.env);
    const body = await unlocked.json() as { unlocked: true; recoveryCode?: string };
    expect(body.recoveryCode).toMatch(/^[A-HJ-NP-Z2-9]{10}$/u);
    const stored = await readPinRecord(fixture.env.DB, 1);
    expect(stored.recovery_hash).not.toContain(body.recoveryCode!);
    expect(stored.recovery_iterations).toBe(PIN_ITERATIONS);

    const next = await routeApiRequest(request("/api/pin/unlock", "POST", { profileId: 1, pin: "1234" }), fixture.env);
    expect(await next.json()).toEqual({ unlocked: true });
  });

  it("locks after five failures, doubles to the cap, skips KDF while locked, then resets", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    await setDevicePin(fixture.env.DB, 1, "1234", undefined);
    let now = 2_000_000_000_000;
    let derives = 0;
    const wrong = async () => { derives += 1; return new Uint8Array(32); };

    for (let failure = 1; failure <= 4; failure += 1) {
      await expect(unlockDevice(fixture.env.DB, 1, "9999", now, wrong, true)).rejects.toMatchObject({ status: 401 });
    }
    await expect(unlockDevice(fixture.env.DB, 1, "9999", now, wrong, true)).rejects.toMatchObject({ status: 429, retryAfter: 60 });
    const beforeLockedAttempt = derives;
    await expect(unlockDevice(fixture.env.DB, 1, "9999", now + 1, wrong, true)).rejects.toMatchObject({ status: 429, retryAfter: 60 });
    expect(derives).toBe(beforeLockedAttempt);

    for (const delay of [120, 240, 480, 900, 900]) {
      now = (await readPinRecord(fixture.env.DB, 1)).pin_locked_until!;
      await expect(unlockDevice(fixture.env.DB, 1, "9999", now, wrong, true)).rejects.toMatchObject({ status: 429, retryAfter: delay });
    }
    now = (await readPinRecord(fixture.env.DB, 1)).pin_locked_until!;
    await unlockDevice(fixture.env.DB, 1, "1234", now, undefined, true);
    expect(await readPinRecord(fixture.env.DB, 1)).toMatchObject({ pin_failures: 0, pin_locked_until: null });
  });

  it("rejects a stale correct result after parallel failures lock the device", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    await setDevicePin(fixture.env.DB, 1, "1234", undefined);
    const now = 2_100_000_000_000;
    let releaseCorrect!: () => void;
    let correctStarted!: () => void;
    const held = new Promise<void>((resolve) => { releaseCorrect = resolve; });
    const started = new Promise<void>((resolve) => { correctStarted = resolve; });
    const correctAttempt = unlockDevice(fixture.env.DB, 1, "1234", now, async (pin, salt, iterations) => {
      correctStarted();
      await held;
      return derivePinHash(pin, salt, iterations);
    }, true);
    await started;

    const wrong = async () => new Uint8Array(32);
    const failures = await Promise.allSettled(Array.from({ length: 5 }, () => unlockDevice(fixture.env.DB, 1, "9999", now, wrong, true)));
    expect(failures.filter((result) => result.status === "rejected" && result.reason instanceof PinError && result.reason.status === 401)).toHaveLength(4);
    expect(failures.filter((result) => result.status === "rejected" && result.reason instanceof PinError && result.reason.status === 429)).toHaveLength(1);
    expect(await readPinRecord(fixture.env.DB, 1)).toMatchObject({ pin_failures: 5, pin_locked_until: now + 60_000 });

    releaseCorrect();
    await expect(correctAttempt).rejects.toMatchObject({ status: 429, retryAfter: 60 });
    expect(await readPinRecord(fixture.env.DB, 1)).toMatchObject({ pin_failures: 5, pin_locked_until: now + 60_000 });
  });
});
