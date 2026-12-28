/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof, anti-slop/require-safety-comment-for-type-assertion -- Session summaries cross the HTTP and browser storage trust boundaries here. */
import type { CreateSessionRequest } from "./api";

export const MAX_PROFILE_XP = 1_000_000_000_000;

export const MIN_SESSION_TIMESTAMP = Date.UTC(2020, 0, 1);
export const MAX_SESSION_CLOCK_SKEW_MS = 5 * 60_000;

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function parseSessionRequest(value: unknown, now = Date.now(), clampClock = false): CreateSessionRequest | null {
  const body = record(value);
  if (!body || (body.mode !== "lesson" && body.mode !== "review" && body.mode !== "level-review" && body.mode !== "placement")) return null;
  if (body.sessionId !== undefined && (typeof body.sessionId !== "string" || body.sessionId.length < 1 || body.sessionId.length > 128)) return null;
  if (typeof body.startedAt !== "string" || typeof body.endedAt !== "string") return null;
  const started = Date.parse(body.startedAt);
  const ended = Date.parse(body.endedAt);
  if (!Number.isFinite(started) || !Number.isFinite(ended) || started < MIN_SESSION_TIMESTAMP || ended < started || (!clampClock && ended > now + MAX_SESSION_CLOCK_SKEW_MS)) return null;
  for (const field of ["answered", "correct", "skipped", "bestCombo", "xp"] as const) {
    if (!Number.isInteger(body[field]) || (body[field] as number) < 0) return null;
  }
  if ((body.answered as number) > 10_000 || (body.correct as number) + (body.skipped as number) > (body.answered as number) || (body.bestCombo as number) > (body.answered as number) || (body.xp as number) > 1_000_000) return null;
  const parsed = body as CreateSessionRequest;
  return clampClock && ended > now ? {
    ...parsed, startedAt: new Date(Math.min(started, now)).toISOString(), endedAt: new Date(now).toISOString(),
  } : parsed;
}
