import { normalizeReading } from "../../shared/dictionary-mcp.mjs";
import { dictionaryServer, httpVersions, type JsonValue } from "../../shared/dictionary-mcp.mjs";
/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof, anti-slop/require-safety-comment-for-type-assertion, anti-slop/no-unsafe-dictionary-type, anti-slop/no-conditional-empty-object-spread -- Existing request router predates changed-file lint; conversation route follows its established validation contract. */
import { TRACKS, type Track } from "../../shared/types";
import { DEVICE_HEADER, MAX_REVIEW_BATCH_SIZE, PROFILE_EXPECTATION_HEADER, SESSION_TOKEN_HEADER, SESSION_TRANSPORT_HEADER, type ApiErrorBody, type ClientConfigResponse, type SessionMode, type StartSessionRequest } from "../../shared/api";
import { ReviewTargetLocked, startSession } from "./cards";
import { getCharacterContent, getCurriculumContent, getUnitStudyContent } from "./content";
import { getDueReviews, parseDueRequest, parseReviewRequest, ReviewTargetNotFound, submitReview, submitReviewBatch } from "./reviews";
import { ConversationTargetNotFound, parseConversationAttempt, submitConversationAttemptBatch } from "./conversationAttempts";
import { createSession, getProfile, parseSessionRequest } from "./sessions";
import { parsePlacementAnswers, scoreAndSavePlacement } from "./placement";
import { getOnboardingState, getSettings, parseSettingsPatch, patchSettings } from "./settings";
import { exportLearningData, importLearningData, MAX_IMPORT_BYTES } from "./export";
import { getStats } from "./stats";
import { clearLegacyPinCookie, clearSessionCookie, createSessionToken, deviceCookie, deviceToken, GUEST_IDLE_MS, guestTtl, findPinRecord, listProfiles, PIN_COOKIE, verifyDevice, PinError, readOnlyProfile, pinDisabled, recoverAdminPin, removeDevicePin, resolveSession, selectProfile, sessionCookie, setDevicePin, unlockDevice, type SessionCredentials } from "../auth/pin";
import { completeUnitTest, parseUnitTestSubmission, UnitTestError } from "./unitTest";
import { createProfile, deleteProfile, ProfileError, renameProfile, resetPin } from "./profiles";
import { getConversationProgress, getConversationSession, getConversationUnit, getConversationUnits, getDueConversationChunks, parseConversationCheckin, saveConversationCheckin } from "./conversation";
import { getConversationStats } from "./conversationStats";
import { consumeDemoWrite, createDemoSession, touchGuest } from "./demo";
import { characterCompounds, charactersAtLevel, resolveCharacterKey, searchReadings } from "./dictionary";
import { getCharacter } from "../db/characters";
import { ScheduleConflict } from "../db/scheduleConflict";
import type { PublicProfile } from "../../shared/api";

// Set ALLOW_PROFILE_LIST="true" (wrangler `vars` or `--var`) to list every real
// profile to anonymous callers, as before demo mode. Default: hidden.
type ApiEnv = Env & { ALLOW_PROFILE_LIST?: string; REQUIRE_PIN?: string; PIN_LIMIT?: RateLimit; DISABLE_PIN_LIMIT?: string };
const REDACTED_ADMIN_NAME = "관리자";

// A browser sets exactly one of these on every request it makes. `curl`, the
// audio generator, and future native clients set neither, so they are allowed:
// this blocks browser-driven cross-site writes, not non-browser callers.
function crossSite(request: Request, url: URL): boolean {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null) return fetchSite === "cross-site";
  const origin = request.headers.get("origin");
  return origin !== null && origin !== url.origin;
}

// Capacitor WebView origins (iOS, Android). Requests from them are bearer-only:
// the cookie is ignored, the lone PIN-less profile is never auto-selected, and
// credentials come back in the body rather than Set-Cookie. A desktop page that
// happens to run on https://localhost therefore gains nothing curl lacks.
// Oldest API_COMPAT_VERSION an installed app may run; see shared/api.ts before raising.
const MIN_CLIENT_COMPAT_VERSION = 1;

const NATIVE_ORIGINS = new Set(["capacitor://localhost", "https://localhost"]);

function nativeOrigin(request: Request): string | null {
  const origin = request.headers.get("origin");
  return origin !== null && NATIVE_ORIGINS.has(origin) ? origin : null;
}

function withCors(response: Response, origin: string): Response {
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin);
  headers.set("access-control-expose-headers", `${SESSION_TOKEN_HEADER}, retry-after`);
  if (headers.has("x-hanja-backup-warning")) headers.append("access-control-expose-headers", "x-hanja-backup-warning");
  headers.append("vary", "origin");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function error(status: number, code: string, message: string, retryAfter?: number): Response {
  return Response.json(
    { error: { code, message }, ...(retryAfter === undefined ? {} : { retryAfter }) } satisfies ApiErrorBody & { retryAfter?: number },
    { status, headers: retryAfter === undefined ? undefined : { "retry-after": String(retryAfter) } },
  );
}

function withCookie(response: Response, cookie: string): Response {
  const headers = new Headers(response.headers);
  headers.append("set-cookie", cookie);
  // Garbage-collect the pre-multi-profile cookie name on every cookie-bearing
  // response so a browser that still holds one doesn't keep sending it forever.
  headers.append("set-cookie", clearLegacyPinCookie);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// Tokens reach JavaScript only when the client explicitly asks for bearer
// transport while presenting a credential, or already authenticated with a
// bearer token. A cookie session is never converted into a readable token.
function issueSession(request: Request, body: Record<string, unknown>, token: string, device: string | null = null, maxAgeMs?: number): Response {
  if (request.headers.get(SESSION_TRANSPORT_HEADER) === "bearer" || nativeOrigin(request)) {
    // Native clients keep the device token in app storage and send it back as x-hanja-device.
    return Response.json({ ...body, sessionToken: token, ...(device ? { deviceToken: device } : {}) }, { headers: { "cache-control": "no-store" } });
  }
  const response = withCookie(Response.json(body), sessionCookie(token, maxAgeMs));
  if (device) response.headers.append("set-cookie", deviceCookie(device));
  return response;
}

// Real profile names are shown only to a caller who already holds a real
// session, a device cookie from an earlier PIN unlock, or when the lone profile
// has no PIN (and is therefore public anyway). Everyone else -- including demo
// visitors -- sees just a nameless admin entry, enough for the owner to unlock
// on a new device; that unlock then sets the device cookie.
async function trustedCaller(env: ApiEnv, credentials: SessionCredentials, now: number): Promise<boolean> {
  if (env.ALLOW_PROFILE_LIST === "true") return true;
  const session = await resolveSession(env.DB, credentials, now, env.REQUIRE_PIN === "true");
  if (session && !session.is_demo) return true;
  return await verifyDevice(env.DB, credentials, now);
}

async function visibleProfiles(env: ApiEnv, credentials: SessionCredentials, now: number): Promise<PublicProfile[]> {
  const profiles = await listProfiles(env.DB);
  if (env.REQUIRE_PIN !== "true" && profiles.length === 1 && !profiles[0].hasPin) return profiles;
  if (await trustedCaller(env, credentials, now)) return profiles;
  return profiles.filter((profile) => profile.isAdmin).map((profile) => ({ ...profile, name: REDACTED_ADMIN_NAME }));
}

function renewSession(response: Response, credentials: SessionCredentials, token: string, maxAgeMs?: number): Response {
  if (credentials.authorization === null) return withCookie(response, sessionCookie(token, maxAgeMs));
  const headers = new Headers(response.headers);
  headers.set(SESSION_TOKEN_HEADER, token);
  headers.set("cache-control", "no-store");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function parseTrack(value: string | null): Track | null {
  return value !== null && TRACKS.includes(value as Track) ? value as Track : null;
}

function startRequest(value: unknown): StartSessionRequest & { limit: number } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  if (body.mode !== "lesson" && body.mode !== "review" && body.mode !== "level-review" && body.mode !== "placement") return null;
  if (!Array.isArray(body.tracks) || body.tracks.length === 0 || !body.tracks.every((track) => typeof track === "string" && TRACKS.includes(track as Track))) return null;
  if (body.limit !== undefined && (!Number.isInteger(body.limit) || (body.limit as number) < 1 || (body.limit as number) > 50)) return null;
  if (body.unitId !== undefined && (!Number.isInteger(body.unitId) || (body.unitId as number) < 1)) return null;
  if (body.levelOrd !== undefined && (!Number.isInteger(body.levelOrd) || (body.levelOrd as number) < 1)) return null;
  if (body.unitId !== undefined && body.levelOrd !== undefined) return null;
  if (body.testOut !== undefined && body.testOut !== true) return null;
  const mode = body.mode as SessionMode;
  const tracks = [...new Set(body.tracks as Track[])];
  if (mode === "level-review" && (tracks.length !== 1 || (body.levelOrd === undefined) === (body.unitId === undefined))) return null;
  if (body.testOut === true && (mode !== "lesson" || tracks.length !== 1 || body.unitId === undefined || body.levelOrd !== undefined)) return null;
  return {
    mode,
    tracks,
    limit: (body.limit as number | undefined) ?? (mode === "placement" ? 15 : 8),
    ...(body.unitId === undefined ? {} : { unitId: body.unitId as number }),
    ...(body.levelOrd === undefined ? {} : { levelOrd: body.levelOrd as number }),
    ...(body.testOut === true ? { testOut: true as const } : {}),
  };
}

async function dispatchApiRequest(request: Request, env: Env, profileId: number, now: number, isDemo: boolean): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  if (request.method === "GET" && pathname === "/api/health") return Response.json({ ok: true });

    if (request.method === "GET" && pathname === "/api/curriculum") {
      const track = parseTrack(url.searchParams.get("track"));
      if (!track) return error(400, "invalid_track", "track must be kr, jp, or cn");
      return Response.json(await getCurriculumContent(env.DB, profileId, track));
    }

    if (request.method === "GET" && pathname === "/api/conv/units") return Response.json(await getConversationUnits(env.DB));
    if (request.method === "GET" && pathname === "/api/conv/progress") return Response.json(await getConversationProgress(env.DB, profileId));
    if (request.method === "GET" && pathname === "/api/conv/session") {
      const unitId = Number(url.searchParams.get("unitId"));
      if (!Number.isSafeInteger(unitId) || unitId < 1) return error(400, "invalid_unit", "unit id is invalid");
      const session = await getConversationSession(env.DB, profileId, unitId);
      return session ? Response.json(session) : error(404, "unit_not_found", "conversation unit was not found");
    }

    const conversationUnitMatch = request.method === "GET" ? pathname.match(/^\/api\/conv\/units\/(\d+)$/) : null;
    if (conversationUnitMatch) {
      const unitId = Number(conversationUnitMatch[1]);
      if (!Number.isSafeInteger(unitId) || unitId < 1) return error(400, "invalid_unit", "unit id is invalid");
      const detail = await getConversationUnit(env.DB, unitId);
      return detail ? Response.json(detail) : error(404, "unit_not_found", "conversation unit was not found");
    }

    if (request.method === "GET" && pathname === "/api/conv/due") return Response.json(await getDueConversationChunks(env.DB, profileId));
    if (request.method === "GET" && pathname === "/api/conv/stats") return Response.json(await getConversationStats(env.DB, profileId));

    const unitStudyMatch = request.method === "GET" ? pathname.match(/^\/api\/curriculum\/units\/(\d+)$/) : null;
    if (unitStudyMatch) {
      const unitId = Number(unitStudyMatch[1]);
      if (!Number.isSafeInteger(unitId) || unitId < 1) return error(400, "invalid_unit", "unit id is invalid");
      const detail = await getUnitStudyContent(env.DB, unitId);
      return detail ? Response.json(detail) : error(404, "unit_not_found", "curriculum unit was not found");
    }

    if (request.method === "GET" && pathname.startsWith("/api/characters/")) {
      const rawKey = pathname.slice("/api/characters/".length);
      if (!rawKey || rawKey.includes("/")) return error(400, "invalid_character_key", "character key is required");
      let key: string;
      try {
        key = decodeURIComponent(rawKey);
      } catch {
        return error(400, "invalid_character_key", "character key must be URL encoded");
      }
      const detail = await getCharacterContent(env.DB, profileId, key);
      return detail ? Response.json(detail) : error(404, "character_not_found", "character was not found");
    }

    if (request.method === "POST" && pathname === "/api/session/start") {
      const value = await readJson(request);
      const input = startRequest(value);
      if (!input) return error(400, "invalid_session_request", "mode, tracks, or limit is invalid");
      return Response.json(await startSession(env.DB, profileId, input));
    }

    const unitTestMatch = request.method === "POST" ? pathname.match(/^\/api\/curriculum\/units\/(\d+)\/test-out$/) : null;
    if (unitTestMatch) {
      const unitId = Number(unitTestMatch[1]);
      if (!Number.isSafeInteger(unitId) || unitId < 1) return error(400, "invalid_unit_test", "unit id is invalid");
      const value = await readJson(request);
      const submission = parseUnitTestSubmission(value);
      if (!submission) return error(400, "invalid_unit_test", "unit test submission is invalid");
      return Response.json(await completeUnitTest(env.DB, profileId, unitId, submission.sessionId, submission.answers));
    }

    if (request.method === "POST" && (pathname === "/api/reviews" || pathname === "/api/reviews/batch")) {
      const value = await readJson(request);
      if (pathname.endsWith("/batch")) {
        if (!Array.isArray(value) || value.length < 1 || value.length > MAX_REVIEW_BATCH_SIZE) return error(400, "invalid_review_batch", `body must be an array of 1 to ${MAX_REVIEW_BATCH_SIZE} reviews`);
        const inputs = value.map((item) => parseReviewRequest(item));
        if (inputs.some((input) => input === null)) return error(400, "invalid_review", "review fields are invalid");
        return Response.json({ results: await submitReviewBatch(env.DB, profileId, inputs as NonNullable<(typeof inputs)[number]>[]) });
      }
      const input = parseReviewRequest(value);
      if (!input) return error(400, "invalid_review", "review fields are invalid");
      return Response.json(await submitReview(env.DB, profileId, input));
    }

    if (request.method === "POST" && pathname === "/api/conv/attempts") {
      const value = await readJson(request);
      if (!Array.isArray(value) || value.length < 1 || value.length > MAX_REVIEW_BATCH_SIZE) return error(400, "invalid_conversation_attempt_batch", `body must be an array of 1 to ${MAX_REVIEW_BATCH_SIZE} attempts`);
      const inputs = value.map((item) => parseConversationAttempt(item));
      if (inputs.some((input) => input === null)) return error(400, "invalid_conversation_attempt", "conversation attempt fields are invalid");
      return Response.json({ results: await submitConversationAttemptBatch(env.DB, profileId, inputs as NonNullable<(typeof inputs)[number]>[]) });
    }

    if (request.method === "POST" && pathname === "/api/conv/checkins") {
      const value = await readJson(request);
      const input = parseConversationCheckin(value);
      if (!input) return error(400, "invalid_conversation_checkin", "unit id or note is invalid");
      const checkin = await saveConversationCheckin(env.DB, profileId, input);
      return checkin ? Response.json(checkin) : error(404, "unit_not_found", "conversation unit was not found");
    }

    if (request.method === "GET" && pathname === "/api/reviews/due") {
      const input = parseDueRequest(url.searchParams);
      if (!input) return error(400, "invalid_due_request", "tracks or limit is invalid");
      return Response.json(await getDueReviews(env.DB, profileId, input.tracks, input.limit));
    }

    if (request.method === "POST" && pathname === "/api/sessions") {
      const value = await readJson(request);
      const input = parseSessionRequest(value, now, !isDemo);
      if (!input) return error(400, "invalid_session_summary", "session fields are invalid");
      return Response.json(await createSession(env.DB, profileId, input));
    }

    if (request.method === "GET" && pathname === "/api/export") return exportLearningData(env.DB, profileId);
    if (request.method === "POST" && pathname === "/api/import") return await importLearningData(env.DB, profileId, await readJson(request, MAX_IMPORT_BYTES));

    if (request.method === "GET" && pathname === "/api/profile") return Response.json(await getProfile(env.DB, profileId));

    if (request.method === "POST" && pathname === "/api/placement/score") {
      const value = await readJson(request);
      const answers = parsePlacementAnswers(value);
      if (!answers) return error(400, "invalid_placement", "placement answers are invalid");
      return Response.json(await scoreAndSavePlacement(env.DB, profileId, answers));
    }

    if (request.method === "GET" && pathname === "/api/settings") return Response.json(await getSettings(env.DB, profileId));

    if (request.method === "PATCH" && pathname === "/api/settings") {
      const value = await readJson(request);
      const patch = parseSettingsPatch(value);
      if (!patch) return error(400, "invalid_settings", "settings fields are invalid");
      return Response.json(await patchSettings(env.DB, profileId, patch));
    }

    if (request.method === "GET" && pathname === "/api/stats") return Response.json(await getStats(env.DB, profileId));
    if (request.method === "GET" && pathname === "/api/onboarding-state") return Response.json(await getOnboardingState(env.DB, profileId));

    if (request.method === "POST" && pathname === "/api/profiles") {
      const value = await readJson(request);
      return Response.json(await createProfile(env.DB, profileId, value), { status: 201 });
    }

    const resetPinMatch = pathname.match(/^\/api\/profiles\/(\d+)\/pin$/);
    if (resetPinMatch && request.method === "POST") {
      await resetPin(env.DB, profileId, Number(resetPinMatch[1]), await readJson(request));
      return Response.json({ reset: true });
    }

    const managedProfileMatch = pathname.match(/^\/api\/profiles\/(\d+)$/);
    if (managedProfileMatch && (request.method === "PATCH" || request.method === "DELETE")) {
      const targetId = Number(managedProfileMatch[1]);
      if (!Number.isSafeInteger(targetId) || targetId < 1) return error(400, "invalid_profile", "profile id is invalid");
      if (request.method === "DELETE") {
        await deleteProfile(env.DB, profileId, targetId);
        return Response.json({ deleted: true });
      }
      const value = await readJson(request);
      return Response.json(await renameProfile(env.DB, profileId, targetId, value));
    }

  return error(404, "not_found", "API route was not found");
}

async function readJson(request: Request, limit = 65_536): Promise<JsonValue> {
  const oversized = () => new PinError(413, "body_too_large", "Request body exceeds the byte limit");
  if (Number(request.headers.get("content-length")) > limit) throw oversized();
  const reader = request.body?.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > limit) {
          void reader.cancel().catch(() => undefined);
          throw oversized();
        }
        text += decoder.decode(value, { stream: true });
      }
    }
    return JSON.parse(text + decoder.decode());
  } catch (caught) {
    if (caught instanceof PinError) throw caught;
    throw new PinError(400, "invalid_json", "request body must be valid JSON");
  } finally {
    reader?.releaseLock();
  }
}

async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  const value = await readJson(request, 4_096);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new PinError(400, "invalid_json", "request body must be a JSON object");
  return value as Record<string, unknown>;
}

function profileId(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw new PinError(400, "invalid_profile", "profileId must be a positive integer");
  return value as number;
}

export async function routeApiRequest(request: Request, env: Env, now = Date.now(), ctx?: Pick<ExecutionContext, "waitUntil">): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/mcp") return handleMcp(request, url, env, now, ctx);
  const origin = nativeOrigin(request);
  if (!origin) return handleApiRequest(request, env, now, false, ctx);
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": origin,
        "access-control-allow-methods": "GET, HEAD, POST, PATCH, DELETE",
        "access-control-allow-headers": `authorization, content-type, ${PROFILE_EXPECTATION_HEADER}, ${SESSION_TRANSPORT_HEADER}, ${DEVICE_HEADER}`,
        "access-control-max-age": "600",
        vary: "origin",
      },
    });
  }
  return withCors(await handleApiRequest(request, env, now, true, ctx), origin);
}

async function dictionaryRateLimit(request: Request, env: ApiEnv): Promise<Response | null> {
  const key = request.headers.get("cf-connecting-ip") ?? request.url;
  if ((await env.DICTIONARY_LIMIT.limit({ key })).success) return null;
  return Response.json({ error: "rate_limited" }, { status: 429, headers: {
    "access-control-allow-origin": "*", "cache-control": "no-store", "retry-after": "60",
  } });
}

async function handleMcp(request: Request, url: URL, env: ApiEnv, now: number, ctx?: Pick<ExecutionContext, "waitUntil">): Promise<Response> {
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== url.origin) return new Response(null, { status: 403 });
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
  const version = request.headers.get("mcp-protocol-version");
  if (version !== null && !httpVersions.includes(version)) return new Response(null, { status: 400 });
  const limited = await dictionaryRateLimit(request, env);
  if (limited) return limited;
  let message: JsonValue;
  try {
    message = await readJson(request, 16_384);
  } catch (caught) {
    if (caught instanceof PinError && caught.status === 413) return new Response(null, { status: 413 });
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }
  const handle = dictionaryServer(url.origin, (target, init) =>
    handleApiRequest(new Request(target, init), env, now, false, ctx, true), httpVersions);
  const result = await handle(message);
  return result === undefined ? new Response(null, { status: 202 }) : Response.json(result);
}

async function cacheDictionaryResponse(url: string, request: Request, env: ApiEnv, alreadyLimited: boolean, ctx: Pick<ExecutionContext, "waitUntil"> | undefined, load: () => Promise<Response>) {
  // SAFETY: Workers adds the default edge cache to CacheStorage. Node tests omit it.
  const edge = (globalThis.caches as (CacheStorage & { default?: Cache }) | undefined)?.default;
  const key = new Request(url);
  const cached = await edge?.match(key);
  if (cached) return cached;
  const limited = alreadyLimited ? null : await dictionaryRateLimit(request, env);
  if (limited) return limited;
  const response = await load();
  if (edge && response.ok) {
    const write = edge.put(key, response.clone());
    if (ctx) ctx.waitUntil(write);
    else await write;
  }
  return response;
}

async function handleApiRequest(request: Request, env: ApiEnv, now: number, native: boolean, ctx?: Pick<ExecutionContext, "waitUntil">, alreadyLimited = false): Promise<Response> {
  try {
    const url = new URL(request.url);
    if (!native && request.method !== "GET" && request.method !== "HEAD" && crossSite(request, url)) {
      return error(403, "cross_site_request", "cross-site requests are not allowed");
    }
    const { pathname } = url;
    const headers = { "access-control-allow-origin": "*", "cache-control": "public, max-age=300" };
    const errorHeaders = { "access-control-allow-origin": "*", "cache-control": "no-store" };
    const isRead = request.method === "GET" || request.method === "HEAD";
    if (isRead && pathname === "/api/v1/search") {
      const raw = url.searchParams.get("reading")?.trim() ?? "";
      const reading = normalizeReading(raw);
      if (!reading || raw.length > 80 || reading.length > 80 || reading.includes("・")) {
        return Response.json({ error: "invalid_reading" }, { status: 400, headers: errorHeaders });
      }
      const after = url.searchParams.get("after") ?? "";
      if (after.length > 16) return Response.json({ error: "invalid_reading" }, { status: 400, headers: errorHeaders });
      const query = new URLSearchParams({ reading, after });
      return cacheDictionaryResponse(`${url.origin}${pathname}?${query}`, request, env, alreadyLimited, ctx,
        async () => Response.json(await searchReadings(env.DB, reading, after), { headers }));
    }
    if (isRead && pathname === "/api/v1/characters") {
      const track = parseTrack(url.searchParams.get("track"));
      const level = url.searchParams.get("level")?.trim() ?? "";
      const after = url.searchParams.get("after") ?? "";
      if (!track || !level || level.length > 24 || after.length > 16) {
        return Response.json({ error: "invalid_character_filter" }, { status: 400, headers: errorHeaders });
      }
      const query = new URLSearchParams({ track, level, after });
      return cacheDictionaryResponse(`${url.origin}${pathname}?${query}`, request, env, alreadyLimited, ctx,
        async () => Response.json(await charactersAtLevel(env.DB, track, level, after), { headers }));
    }
    if (isRead && pathname.startsWith("/api/v1/characters/")) {
      const compounds = pathname.endsWith("/compounds");
      const suffix = compounds ? "/compounds".length : 0;
      let key: string;
      try {
        key = decodeURIComponent(pathname.slice("/api/v1/characters/".length, pathname.length - suffix));
      } catch {
        return Response.json({ error: "invalid_character_key" }, { status: 400, headers: errorHeaders });
      }
      if (!key || key.includes("/")) return Response.json({ error: "invalid_character_key" }, { status: 400, headers: errorHeaders });
      key = key.normalize("NFC");
      // Rebuild the cache key so every percent-encoding of one key shares an entry.
      const cacheKey = `${url.origin}/api/v1/characters/${encodeURIComponent(key)}${compounds ? "/compounds" : ""}`;
      return cacheDictionaryResponse(cacheKey, request, env, alreadyLimited, ctx, async () => {
        const canonical = await resolveCharacterKey(env.DB, key);
        if (!canonical) return Response.json({ error: "character_not_found" }, { status: 404, headers: errorHeaders });
        if (compounds) return Response.json({ compounds: await characterCompounds(env.DB, canonical) }, { headers });
        const character = await getCharacter(env.DB, canonical);
        if (!character) return Response.json({ error: "character_not_found" }, { status: 404, headers: errorHeaders });
        return Response.json({
          key: character.key,
          canonicalKey: character.key,
          variants: character.variants,
          meaningEn: character.meaningEn,
          meaningKo: character.meaningKo,
          strokeCount: character.strokeCount,
          tracks: character.tracks,
          sentences: character.sentences,
        }, { headers });
      });
    }
    const credentials: SessionCredentials = native
      ? { cookie: null, authorization: request.headers.get("authorization") ?? "", device: request.headers.get(DEVICE_HEADER) }
      : { cookie: request.headers.get("cookie"), authorization: request.headers.get("authorization"), device: request.headers.get(DEVICE_HEADER) };
    if (request.method === "GET" && pathname === "/api/client-config") {
      return Response.json({ minCompatVersion: MIN_CLIENT_COMPAT_VERSION } satisfies ClientConfigResponse);
    }
    if (request.method === "GET" && pathname === "/api/profiles") {
      return Response.json({ profiles: await visibleProfiles(env, credentials, now) });
    }
    if (request.method === "GET" && pathname === "/api/pin/state") {
      // Anonymous callers with several profiles see only the nameless admin entry
      // (visibleProfiles), so they get that entry's lock state.
      const adminRecord = async () => {
        const admin = await env.DB.prepare("SELECT id FROM profile WHERE is_admin = 1").first<{ id: number }>();
        return admin ? findPinRecord(env.DB, admin.id) : null;
      };
      const session = await resolveSession(env.DB, credentials, now, env.REQUIRE_PIN === "true");
      const record = session ?? await readOnlyProfile(env.DB) ?? await adminRecord();
      if (!record) return error(401, "profile_required", "Select a profile");
      // Lock timing is shown only to callers who already proved they know this device (a session or device cookie);
      // anonymous visitors learn it from a 429 when they try.
      const known = session !== null || await verifyDevice(env.DB, credentials, now, record.id);
      const locked = known && Boolean(record.pin_locked_until && record.pin_locked_until > now);
      return Response.json({ enabled: Boolean(record.pin_hash), locked, lockedUntil: locked ? record.pin_locked_until : null, ...(pinDisabled(record, known) ? { disabled: true } : {}) });
    }
    if (request.method === "POST" && (pathname === "/api/pin/unlock" || pathname === "/api/pin/recover") && env.PIN_LIMIT && env.DISABLE_PIN_LIMIT !== "true") {
      const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
      if (!(await env.PIN_LIMIT.limit({ key: `${pathname}:${ip}` })).success) {
        return error(429, "rate_limited", "Too many credential requests", 60);
      }
    }
    if (request.method === "POST" && pathname === "/api/pin/unlock") {
      const body = await jsonBody(request);
      const id = profileId(body.profileId);
      const trusted = await verifyDevice(env.DB, credentials, now, id);
      const result = await unlockDevice(env.DB, id, body.pin, now, undefined, trusted);
      return issueSession(request, { unlocked: true, ...(result.recoveryCode ? { recoveryCode: result.recoveryCode } : {}) }, result.token, await deviceToken(env.DB, id, now));
    }
    if (request.method === "POST" && pathname === "/api/pin/recover") {
      const body = await jsonBody(request);
      const id = profileId(body.profileId);
      const { token, recoveryCode } = await recoverAdminPin(env.DB, id, body.code, body.pin, now);
      return issueSession(request, { recovered: true, recoveryCode }, token, await deviceToken(env.DB, id, now));
    }
    if (request.method === "POST" && pathname === "/api/profiles/select") {
      const body = await jsonBody(request);
      const id = profileId(body.profileId);
      // A PIN-less profile hidden from this caller's list cannot be selected by
      // guessing its id; PIN profiles still answer pin_required from selectProfile.
      const target = await findPinRecord(env.DB, id);
      if (env.REQUIRE_PIN === "true" && target?.is_admin && !target.pin_hash) {
        return error(401, "pin_required", "Administrator PIN is required");
      }
      const only = await readOnlyProfile(env.DB);
      if (target && !target.pin_hash && !target.is_demo && (env.REQUIRE_PIN === "true" || only?.id !== id) && !await trustedCaller(env, credentials, now)) {
        return error(403, "device_not_trusted", "Unlock with the admin PIN on this device first");
      }
      return issueSession(request, { selected: true }, await selectProfile(env.DB, id, now));
    }
    if (request.method === "POST" && pathname === "/api/demo/session") {
      const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
      // A returning guest on the same browser resumes the same profile and progress.
      const current = await resolveSession(env.DB, credentials, now, env.REQUIRE_PIN === "true");
      if (current?.is_demo && current.pin_secret && await touchGuest(env.DB, current.id, now)) {
        const ttl = guestTtl(current, now);
        return issueSession(request, { demo: true }, await createSessionToken(current.id, current.pin_secret, now, ttl), null, ttl);
      }
      return issueSession(request, { demo: true }, await createDemoSession(env.DB, ip, now), null, GUEST_IDLE_MS);
    }
    if (request.method === "POST" && pathname === "/api/session/end") {
      return native ? Response.json({ ended: true }) : withCookie(Response.json({ ended: true }), clearSessionCookie);
    }

    const record = await resolveSession(env.DB, credentials, now, env.REQUIRE_PIN === "true");
    if (!record) {
      const required = error(401, "profile_required", "Select a profile");
      // Drop a rejected cookie (e.g. an expired demo) so the browser starts clean.
      return credentials.cookie?.includes(`${PIN_COOKIE}=`) ? withCookie(required, clearSessionCookie) : required;
    }
    const rawExpectedProfileId = request.headers.get(PROFILE_EXPECTATION_HEADER);
    const expectedProfileId = rawExpectedProfileId !== null && /^[1-9]\d*$/u.test(rawExpectedProfileId) ? Number(rawExpectedProfileId) : null;
    if (rawExpectedProfileId !== null && (!Number.isSafeInteger(expectedProfileId) || expectedProfileId !== record.id)
      || rawExpectedProfileId === null && request.method !== "GET" && request.method !== "HEAD") {
      return error(409, "profile_changed", "The active profile changed");
    }

    if (record.is_demo) {
      // Block bulk restores before charging the guest write quota.
      if (pathname === "/api/import" || pathname === "/api/pin" || (pathname.startsWith("/api/profiles") && request.method !== "GET")) {
        return error(403, "demo_forbidden", "Not available in the demo");
      }
      if (!await touchGuest(env.DB, record.id, now)) {
        return withCookie(error(401, "profile_required", "Select a profile"), clearSessionCookie);
      }
      if (request.method !== "GET" && request.method !== "HEAD") await consumeDemoWrite(env.DB, record.id);
    }

    if (request.method === "POST" && pathname === "/api/pin") {
      const body = await jsonBody(request);
      const recoveryCode = await setDevicePin(env.DB, record.id, body.pin, body.currentPin, now);
      return withCookie(Response.json({ enabled: true, ...(recoveryCode ? { recoveryCode } : {}) }), clearSessionCookie);
    }
    if (request.method === "DELETE" && pathname === "/api/pin") {
      if (env.REQUIRE_PIN === "true" && record.is_admin) {
        return error(409, "admin_pin_required", "Administrator PIN cannot be removed");
      }
      const body = await jsonBody(request);
      await removeDevicePin(env.DB, record.id, body.currentPin, now);
      return withCookie(Response.json({ enabled: false }), clearSessionCookie);
    }

    const response = await dispatchApiRequest(request, env, record.id, now, Boolean(record.is_demo));
    const ttl = record.is_demo ? guestTtl(record, now) : undefined;
    return record.pin_secret ? renewSession(response, credentials, await createSessionToken(record.id, record.pin_secret, now, ttl), ttl) : response;
  } catch (caught) {
    if (caught instanceof PinError) return error(caught.status, caught.code, caught.message, caught.retryAfter);
    if (caught instanceof ProfileError) return error(caught.status, caught.code, caught.message);
    if (caught instanceof UnitTestError) return error(caught.status, caught.code, caught.message);
    if (caught instanceof ReviewTargetLocked) return error(409, "review_target_locked", "This review target is not available yet");
    if (caught instanceof ReviewTargetNotFound) return error(404, "character_not_found", "character track was not found");
    if (caught instanceof ConversationTargetNotFound) return error(404, "conversation_target_not_found", "conversation chunk or scene was not found");
    if (caught instanceof ScheduleConflict) return error(503, "schedule_conflict", "Please retry this submission");
    console.error(caught);
    return error(500, "internal_error", "request could not be completed");
  }
}
