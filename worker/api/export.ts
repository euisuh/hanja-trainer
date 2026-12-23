import { MAX_PROFILE_XP } from "../../shared/session";
import { S_MAX, S_MIN } from "ts-fsrs";
import { TRACKS } from "../../shared/types";
import { PinError } from "../auth/pin";

const schedule = "due stability difficulty elapsed_days scheduled_days learning_steps reps lapses state last_review correct_count total_count";
const character = { character_id: "character_key" };
const chunk = { chunk_id: "chunk_key" };
const template = { template_id: "template_key" };
const talkUnit = { unit_id: "unit_ord" };

type Section = {
  name: string;
  table: string;
  fields: string;
  keys?: Record<string, string>;
  merge?: [string, string];
  append?: boolean;
};

const sections: Section[] = [
  { name: "cards", table: "review_states", fields: "track " + schedule, keys: character, merge: ["character_id, track", "reps"] },
  { name: "reviews", table: "review_log", fields: "track rating answered_at correct skipped elapsed_ms scheduled_days_before scheduled_days_after mode session_id card_index", keys: character, append: true },
  { name: "sessions", table: "sessions", fields: "client_session_id mode started_at ended_at answered correct skipped best_combo xp", append: true },
  { name: "talkAttempts", table: "conv_attempts", fields: "client_attempt_id role grade answered_at latency_ms loop input hints replays", keys: { ...chunk, scene_id: "scene_ord" } },
  { name: "talkChunks", table: "conv_chunk_states", fields: "role " + schedule, keys: chunk, merge: ["chunk_id, role", "reps"] },
  { name: "talkTemplates", table: "conv_template_states", fields: schedule, keys: template, merge: ["template_id", "reps"] },
  { name: "talkCheckins", table: "conv_checkins", fields: "at note", keys: talkUnit, merge: ["unit_id", "at"] },
  { name: "placements", table: "placement_results", fields: "track level_ord level_badge accuracy detail taken_at", append: true },
  { name: "curriculumCompletions", table: "curriculum_unit_completion_members", fields: "completed_at", keys: { ...character, unit_id: "unit_ord" }, merge: ["unit_id, character_id", "completed_at"] },
];

const profileFields = "xp, enabled_tracks, daily_goal, onyomi_script, theme, sound_mode, appearance, onboarded_at, timezone";
export const MAX_IMPORT_BYTES = 16 * 1024 * 1024;

function portableKeys(section: Section): string[] {
  const keys = Object.values(section.keys ?? {});
  if (keys.includes("scene_ord")) keys.push("unit_ord");
  if (section.name === "curriculumCompletions") keys.push("track", "level");
  return keys;
}

function exportColumns(section: Section): string[] {
  return portableKeys(section).map((field) => {
    switch (field) {
      case "character_key": return "(SELECT key FROM characters WHERE id = src.character_id) AS character_key";
      case "chunk_key": return "(SELECT key FROM conv_chunks WHERE id = src.chunk_id) AS chunk_key";
      case "template_key": return "(SELECT key FROM conv_templates WHERE id = src.template_id) AS template_key";
      case "scene_ord": return "(SELECT ord FROM conv_scenes WHERE id = src.scene_id) AS scene_ord";
      case "unit_ord": return section.name === "talkAttempts"
        ? "(SELECT u.ord FROM conv_scenes s JOIN conv_units u ON u.id = s.unit_id WHERE s.id = src.scene_id) AS unit_ord"
        : `(SELECT ord FROM ${section.name === "talkCheckins" ? "conv_units" : "curriculum_units"} WHERE id = src.unit_id) AS unit_ord`;
      default: return `(SELECT ${field} FROM curriculum_units WHERE id = src.unit_id) AS ${field}`;
    }
  });
}

export async function exportLearningData(db: D1Database, profileId: number): Promise<Response> {
  // D1 runs the batch in one transaction, so concurrent sync cannot split the snapshot.
  const [profile, ...snapshot] = await db.batch([
    db.prepare(`SELECT ${profileFields} FROM profile WHERE id = ?1`).bind(profileId),
    ...sections.map((section) => {
      const columns = [...section.fields.split(" "), ...exportColumns(section)];
      return db.prepare(`SELECT ${columns.join(", ")} FROM ${section.table} src
        WHERE profile_id = ?1 ORDER BY rowid`).bind(profileId);
    }),
  ]);
  const backup = {
    schemaVersion: 2,
    profile: profile.results[0] ?? null,
    ...Object.fromEntries(sections.map((section, index) => [section.name, snapshot[index].results])),
  };
  const json = new TextEncoder().encode(JSON.stringify(backup));
  const headers = new Headers({
    "content-type": "application/json",
    "cache-control": "private, no-store",
    "content-disposition": 'attachment; filename="hanja-progress.json"',
  });
  if (json.byteLength > MAX_IMPORT_BYTES) headers.set("x-hanja-backup-warning", "restore-limit-exceeded");
  return new Response(json, { headers });
}

const textFields = new Set("track role mode session_id client_session_id client_attempt_id loop input note detail level level_badge character_key chunk_key template_key".split(" "));
const optionalFields = new Set("session_id client_session_id card_index last_review latency_ms scene_ord".split(" "));
const timestampFields = new Set("due last_review answered_at started_at ended_at at taken_at completed_at".split(" "));
const MAX_TIMESTAMP = 253_402_300_799_999;
const MAX_INTERVAL = 36_500;
const intervalFields = new Set("elapsed_days scheduled_days scheduled_days_before scheduled_days_after".split(" "));
const realFields = new Set(["stability", "difficulty", "accuracy"]);

const MAX_IMPORT_STATEMENTS = 900;

function tooLarge(): never {
  throw new PinError(413, "import_too_large", "Backup needs too many database statements for one import");
}

function invalidImport(): never {
  throw new PinError(400, "invalid_import", "Invalid backup or required curriculum content is missing");
}

type BackupValue = null | boolean | number | string | BackupValue[] | BackupObject;
type BackupObject = { [key: string]: BackupValue };

function record(value: BackupValue | undefined): BackupObject {
  if (!value || Object.prototype.toString.call(value) !== "[object Object]") invalidImport();
  // SAFETY: Parsed JSON objects only, checked above.
  return value as BackupObject;
}

function readField(field: string, row: BackupObject, section: Section) {
  const value = row[field];
  if (value === null && (optionalFields.has(field) || section.name === "talkAttempts" && field === "unit_ord")) return value;
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validate primitive values before binding them.
  if (textFields.has(field) && typeof value === "string" && value.length <= 1024) return value;
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validate numeric JSON values before binding them.
  if (!textFields.has(field) && typeof value === "number" && value >= 0
    && (Number.isSafeInteger(value) || realFields.has(field) && Number.isFinite(value))
    && (!timestampFields.has(field) || value <= MAX_TIMESTAMP)
    && (!intervalFields.has(field) || value <= MAX_INTERVAL)
    && (field !== "xp" || value <= 1_000_000) && (field !== "state" || value <= 3)) return value;
  return invalidImport();
}

function importKey(column: string, field: string, section: Section): string {
  const json = (key: string) => `json_extract(value, '$.${key}')`;
  const key = json(field);
  if (column === "character_id") return `(SELECT id FROM characters WHERE key = ${key})`;
  if (column === "chunk_id") return `(SELECT id FROM conv_chunks WHERE track = 'jp' AND key = ${key})`;
  if (column === "template_id") return `(SELECT id FROM conv_templates WHERE key = ${key})`;
  if (column === "scene_id") return `(SELECT s.id FROM conv_scenes s JOIN conv_units u ON u.id = s.unit_id WHERE s.ord = ${key} AND u.ord = ${json("unit_ord")})`;
  if (section.name === "talkCheckins") return `(SELECT id FROM conv_units WHERE ord = ${key})`;
  return `(SELECT id FROM curriculum_units WHERE ord = ${key} AND track = ${json("track")} AND level = ${json("level")})`;
}

function importRows(db: D1Database, profileId: number, section: Section, rows: BackupValue[]): D1PreparedStatement[] {
  const fields = section.fields.split(" ");
  const keys = Object.entries(section.keys ?? {});
  const columns = [...fields, ...keys.map(([column]) => column)];
  const portable = [...fields, ...portableKeys(section)];
  const values = [
    ...fields.map((field) => {
      if (section.name === "talkAttempts" && field === "role") {
        // A missing scene must abort the transaction even if the attempt ID already exists.
        return `CASE WHEN json_extract(value, '$.scene_ord') IS NULL
          OR ${importKey("scene_id", "scene_ord", section)} IS NOT NULL THEN json_extract(value, '$.role') END`;
      }
      return `json_extract(value, '$.${field}')`;
    }),
    ...keys.map(([column, field]) => importKey(column, field, section)),
  ];
  const keyedReview = section.name === "reviews" ? "incoming.session_id IS NOT NULL AND incoming.card_index IS NOT NULL OR " : "";
  const deduplicate = section.append
    ? `AND (${keyedReview}(SELECT COUNT(*) FROM ${section.table} existing WHERE existing.profile_id = ?1 AND
       ${columns.map((column) => `existing.${column} IS incoming.${column}`).join(" AND ")}) < occurrence)`
    : "";
  const merge = section.merge
    ? `ON CONFLICT(profile_id, ${section.merge[0]}) DO UPDATE SET
       ${fields.map((field) => `${field} = excluded.${field}`).join(", ")}
       WHERE excluded.${section.merge[1]} > ${section.table}.${section.merge[1]}`
    : "ON CONFLICT DO NOTHING";
  const projection = values.map((value, index) => `${value} AS ${columns[index]}`);
  if (section.append) projection.push("json_extract(value, '$.occurrence') AS occurrence");
  const sql = `WITH incoming AS (SELECT ${projection.join(", ")} FROM json_each(?2))
    INSERT INTO ${section.table} (profile_id, ${columns.join(", ")})
    SELECT ?1, ${columns.join(", ")} FROM incoming WHERE 1 = 1 ${deduplicate} ${merge}`;
  const encoder = new TextEncoder();
  const statements: D1PreparedStatement[] = [];
  let batch: string[] = [];
  let bytes = 2;
  const occurrences = new Map<string, number>();
  const flush = () => {
    const json = `[${batch.join(",")}]`;
    statements.push(db.prepare(sql).bind(profileId, json));
    if (section.name === "reviews") {
      // Older backups carry the event and interval, but lack the original response.
      statements.push(db.prepare(`INSERT INTO review_submissions (profile_id, session_id, card_index, response_json)
        SELECT ?1, log.session_id, log.card_index, json_object(
          'due', strftime('%Y-%m-%dT%H:%M:%fZ', MIN(?3, log.answered_at + log.scheduled_days_after * 86400000) / 1000.0, 'unixepoch'),
          'scheduledDays', log.scheduled_days_after, 'stability', 0, 'difficulty', 0,
          'dueLabel', CASE WHEN log.scheduled_days_after = 0 THEN '곧' ELSE log.scheduled_days_after || '일 후' END
        )
        FROM json_each(?2) incoming
        CROSS JOIN review_log log ON log.profile_id = ?1
          AND log.session_id = json_extract(incoming.value, '$.session_id')
          AND log.card_index = json_extract(incoming.value, '$.card_index')
          AND log.character_id = (SELECT id FROM characters WHERE key = json_extract(incoming.value, '$.character_key'))
        WHERE log.session_id IS NOT NULL AND log.card_index IS NOT NULL
        ORDER BY log.id
        ON CONFLICT(profile_id, session_id, card_index) DO NOTHING`).bind(profileId, json, MAX_TIMESTAMP - 999));
    }
    batch = [];
    bytes = 2;
  };
  for (const raw of rows) {
    const row = record(raw);
    const validated = Object.fromEntries(portable.map((field) => [field, readField(field, row, section)]));
    if (section.merge?.[1] === "reps") {
      const { state, stability, difficulty } = validated;
      if (!(state === 0 && stability === 0 && difficulty === 0)
        && !(Number(stability) >= S_MIN && Number(stability) <= S_MAX && Number(difficulty) >= 1 && Number(difficulty) <= 10)) invalidImport();
    }
    if (section.name === "sessions" && (
      Number(validated.correct) + Number(validated.skipped) > Number(validated.answered)
      || Number(validated.best_combo) > Number(validated.answered) || Number(validated.answered) > 10_000
      || Number(validated.ended_at) < Number(validated.started_at)
    )) invalidImport();
    if (section.name === "talkAttempts" && (validated.scene_ord === null) !== (validated.unit_ord === null)) invalidImport();
    const identity = JSON.stringify(validated);
    if (section.append) {
      // Legacy rows have no client ID. Preserve repeated identical events on restore.
      const occurrence = (occurrences.get(identity) ?? 0) + 1;
      occurrences.set(identity, occurrence);
      validated.occurrence = occurrence;
    }
    const json = section.append ? JSON.stringify(validated) : identity;
    const size = encoder.encode(json).byteLength + 1;
    if (bytes + size > 90_000) flush();
    batch.push(json);
    bytes += size;
  }
  if (batch.length > 0) flush();
  return statements;
}

export async function importLearningData(db: D1Database, profileId: number, value: BackupValue) {
  const backup = record(value);
  const version = backup.schemaVersion;
  if (version !== 1 && version !== 2) invalidImport();
  const statements = (version === 1 ? sections.slice(0, 3) : sections).flatMap((section) => {
    const rows = backup[section.name];
    if (!Array.isArray(rows)) return invalidImport();
    return importRows(db, profileId, section, rows);
  });
  const profile = record(backup.profile);
  const xp = profile.xp;
  const goal = profile.daily_goal;
  const timezone = profile.timezone;
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validate exported settings before binding them.
  if (typeof xp !== "number" || !Number.isSafeInteger(xp) || xp < 0 || xp > MAX_PROFILE_XP || typeof timezone !== "string" || timezone.length > 100) invalidImport();
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); } catch { invalidImport(); }
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validate exported settings before binding them.
  if (typeof profile.enabled_tracks !== "string") invalidImport();
  let tracks: unknown;
  try { tracks = JSON.parse(profile.enabled_tracks); } catch { invalidImport(); }
  if (!Array.isArray(tracks) || tracks.length < 1 || tracks.length > TRACKS.length
    || new Set(tracks).size !== tracks.length || !tracks.every((track) => TRACKS.includes(track))) invalidImport();
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validate exported settings before binding them.
  if (typeof goal !== "number" || goal < 10 || goal > 120 || goal % 10 !== 0) invalidImport();
  statements.push(db.prepare(`UPDATE profile SET xp = MAX(xp, ?2), enabled_tracks = ?3, daily_goal = ?4, timezone = ?5 WHERE id = ?1`)
    .bind(profileId, xp, JSON.stringify(tracks), goal, timezone));
  if (version === 2) {
    const { onyomi_script, theme, sound_mode, appearance, onboarded_at } = profile;
    if ((onyomi_script !== "hiragana" && onyomi_script !== "katakana") || (theme !== "default" && theme !== "quiet-technical")
      || (sound_mode !== "on" && sound_mode !== "off") || (appearance !== "classic" && appearance !== "notebook")
      || (onboarded_at !== null && (!Number.isSafeInteger(onboarded_at) || Number(onboarded_at) < 0 || Number(onboarded_at) > MAX_TIMESTAMP))) invalidImport();
    statements.push(db.prepare(`UPDATE profile SET onyomi_script = ?2, theme = ?3, sound_mode = ?4, appearance = ?5,
      onboarded_at = COALESCE(MAX(onboarded_at, ?6), onboarded_at, ?6) WHERE id = ?1`)
      .bind(profileId, onyomi_script, theme, sound_mode, appearance, onboarded_at));
  }
  // Workers Paid allows 1000 queries per call; Free allows 50 and cannot restore large backups.
  if (statements.length > MAX_IMPORT_STATEMENTS) tooLarge();
  try { await db.batch(statements); }
  catch (caught) {
    if (caught instanceof Error && /constraint failed/iu.test(caught.message)) invalidImport();
    if (caught instanceof Error && /too many (api|sql|quer)/iu.test(caught.message)) tooLarge();
    throw caught;
  }
  return Response.json({ imported: true });
}
