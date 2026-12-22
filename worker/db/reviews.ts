import { Rating } from "ts-fsrs";
import type { Track } from "../../shared/types";
import type { Grade, ReviewLogEntry, ReviewState } from "../../shared/fsrs";

export type ReviewMode = "lesson" | "review" | "level-review" | "placement";

export interface StoredReviewState extends ReviewState {
  characterId: number;
  track: Track;
}

export interface StoredReviewLog extends ReviewLogEntry {
  characterId: number;
  track: Track;
  correct: boolean;
  skipped: boolean;
  elapsedMs: number;
  mode: ReviewMode;
  sessionId?: string;
  cardIndex?: number;
}

export interface CharacterReviewStats {
  states: StoredReviewState[];
  correct: number;
  total: number;
  accuracy: number;
  intervals: number[];
  intervalHistory: Map<Track, number[]>;
}

interface StateRow {
  character_id: number;
  track: Track;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  learning_steps: number;
  reps: number;
  lapses: number;
  state: ReviewState["state"];
  last_review: number | null;
  due: number;
  correct_count: number;
  total_count: number;
}

interface LogRow {
  scheduled_days_after: number;
  track?: Track;
}

const SELECT_STATE = `
  SELECT character_id, track, stability, difficulty, elapsed_days, scheduled_days,
    learning_steps, reps, lapses, state, last_review, due, correct_count, total_count
  FROM review_states
`;

const ratingValues: Record<Grade, Rating> = {
  again: Rating.Again,
  hard: Rating.Hard,
  good: Rating.Good,
  easy: Rating.Easy,
};

function hydrate(row: StateRow): StoredReviewState {
  return {
    characterId: row.character_id,
    track: row.track,
    stability: row.stability,
    difficulty: row.difficulty,
    elapsedDays: row.elapsed_days,
    scheduledDays: row.scheduled_days,
    learningSteps: row.learning_steps,
    reps: row.reps,
    lapses: row.lapses,
    state: row.state,
    lastReview: row.last_review === null ? null : new Date(row.last_review),
    due: new Date(row.due),
    correctCount: row.correct_count,
    totalCount: row.total_count,
  };
}

export async function getState(
  db: D1Database,
  profileId: number,
  characterId: number,
  track: Track,
): Promise<ReviewState | null> {
  const row = await db
    .prepare(`${SELECT_STATE} WHERE profile_id = ?1 AND character_id = ?2 AND track = ?3`)
    .bind(profileId, characterId, track)
    .first<StateRow>();
  return row ? hydrate(row) : null;
}

export async function upsertState(
  db: D1Database,
  profileId: number,
  characterId: number,
  track: Track,
  state: ReviewState,
): Promise<void> {
  await prepareUpsertState(db, profileId, characterId, track, state).run();
}

export function prepareUpsertState(db: D1Database, profileId: number, characterId: number, track: Track, state: ReviewState, expectedReps: number | null = null): D1PreparedStatement {
  return db.prepare(`
    INSERT INTO review_states (
      profile_id, character_id, track, stability, difficulty, elapsed_days, scheduled_days,
      learning_steps, reps, lapses, state, last_review, due, correct_count, total_count
    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
      CASE WHEN ?16 IS NULL OR ?16 = COALESCE((
        SELECT reps FROM review_states WHERE profile_id = ?1 AND character_id = ?2 AND track = ?3
      ), -1) THEN ?9 END,
      ?10, ?11, ?12, ?13, ?14, ?15)
    ON CONFLICT (profile_id, character_id, track) DO UPDATE SET
      stability = excluded.stability,
      difficulty = excluded.difficulty,
      elapsed_days = excluded.elapsed_days,
      scheduled_days = excluded.scheduled_days,
      learning_steps = excluded.learning_steps,
      reps = excluded.reps,
      lapses = excluded.lapses,
      state = excluded.state,
      last_review = excluded.last_review,
      due = excluded.due,
      correct_count = excluded.correct_count,
      total_count = excluded.total_count
  `).bind(
    profileId,
    characterId,
    track,
    state.stability,
    state.difficulty,
    state.elapsedDays,
    state.scheduledDays,
    state.learningSteps,
    state.reps,
    state.lapses,
    state.state,
    state.lastReview?.getTime() ?? null,
    state.due.getTime(),
    state.correctCount,
    state.totalCount,
    expectedReps,
  );
}

export async function appendLog(db: D1Database, profileId: number, log: StoredReviewLog): Promise<void> {
  await prepareAppendLog(db, profileId, log).run();
}

export function prepareAppendLog(db: D1Database, profileId: number, log: StoredReviewLog): D1PreparedStatement {
  return db.prepare(`
    INSERT INTO review_log (
      profile_id, character_id, track, rating, answered_at, correct, elapsed_ms,
      scheduled_days_before, scheduled_days_after, mode, session_id, card_index, skipped
    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
  `).bind(
    profileId,
    log.characterId,
    log.track,
    ratingValues[log.rating],
    log.answeredAt.getTime(),
    Number(log.correct),
    log.elapsedMs,
    log.scheduledDaysBefore,
    log.scheduledDaysAfter,
    log.mode,
    log.sessionId ?? null,
    log.cardIndex ?? null,
    Number(log.skipped),
  );
}

export async function getDueQueue(
  db: D1Database,
  profileId: number,
  tracks: Track[],
  limit: number,
  now: Date,
): Promise<StoredReviewState[]> {
  if (tracks.length === 0 || limit <= 0) return [];

  const placeholders = tracks.map((_, index) => `?${index + 2}`).join(", ");
  const result = await db.prepare(`
    ${SELECT_STATE}
    WHERE profile_id = ?1 AND track IN (${placeholders}) AND due <= ?${tracks.length + 2}
    ORDER BY due ASC
    LIMIT ?${tracks.length + 3}
  `).bind(profileId, ...tracks, now.getTime(), Math.floor(limit)).all<StateRow>();
  return result.results.map(hydrate);
}

export async function getStatsForCharacter(
  db: D1Database,
  profileId: number,
  characterId: number,
): Promise<CharacterReviewStats> {
  const [statesResult, logsResult] = await db.batch([
    db.prepare(`${SELECT_STATE} WHERE profile_id = ?1 AND character_id = ?2 ORDER BY track`).bind(profileId, characterId),
    db.prepare(`
      SELECT track, scheduled_days_after
      FROM review_log
      WHERE profile_id = ?1 AND character_id = ?2
      ORDER BY answered_at, id
    `).bind(profileId, characterId),
  ]);
  // SAFETY: SELECT_STATE is the projection used by the state hydration queries.
  const states = (statesResult.results as StateRow[]).map(hydrate);
  // SAFETY: The second query selects the track and scheduled days columns of LogRow.
  const logs = logsResult.results as LogRow[];
  const intervalHistory = new Map<Track, number[]>();
  for (const row of logs) {
    if (row.track) intervalHistory.set(row.track, [...(intervalHistory.get(row.track) ?? []), row.scheduled_days_after]);
  }
  const correct = states.reduce((sum, state) => sum + state.correctCount, 0);
  const total = states.reduce((sum, state) => sum + state.totalCount, 0);
  return {
    states,
    correct,
    total,
    accuracy: total === 0 ? 0 : correct / total,
    intervals: logs.map((row) => row.scheduled_days_after),
    intervalHistory,
  };
}

export async function listStatesForTracks(db: D1Database, profileId: number, tracks: Track[]): Promise<StoredReviewState[]> {
  if (tracks.length === 0) return [];
  const placeholders = tracks.map((_, index) => `?${index + 2}`).join(", ");
  const result = await db.prepare(`${SELECT_STATE} WHERE profile_id = ?1 AND track IN (${placeholders}) ORDER BY due`).bind(profileId, ...tracks).all<StateRow>();
  return result.results.map(hydrate);
}
