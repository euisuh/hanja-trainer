export const SCHEDULE_ATTEMPTS = 2;

export class ScheduleConflict extends Error {}

// The guarded UPSERTs use the reps NOT NULL constraint to roll back the entire D1 batch.
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Thrown D1 errors are an untyped I/O boundary.
export function isScheduleConflict(error: unknown): boolean {
  return error instanceof Error && /NOT NULL constraint failed: (review_states|conv_chunk_states|conv_template_states)\.reps\b/u.test(error.message);
}
