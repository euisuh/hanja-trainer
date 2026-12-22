export async function exportLearningData(db: D1Database, profileId: number): Promise<Response> {
  const [profile, cards, reviews, sessions] = await db.batch([
    db.prepare("SELECT id, name, timezone, enabled_tracks, daily_goal, xp FROM profile WHERE id = ?1").bind(profileId),
    db.prepare(`
      SELECT c.key AS character_key, rs.track, rs.due, rs.stability, rs.difficulty, rs.elapsed_days,
        rs.scheduled_days, rs.learning_steps, rs.reps, rs.lapses, rs.state, rs.last_review,
        rs.correct_count, rs.total_count
      FROM review_states rs JOIN characters c ON c.id = rs.character_id
      WHERE rs.profile_id = ?1 ORDER BY c.key, rs.track
    `).bind(profileId),
    db.prepare(`
      SELECT c.key AS character_key, rl.track, rl.rating, rl.answered_at, rl.correct, rl.skipped,
        rl.elapsed_ms, rl.scheduled_days_before, rl.scheduled_days_after, rl.mode, rl.session_id, rl.card_index
      FROM review_log rl JOIN characters c ON c.id = rl.character_id
      WHERE rl.profile_id = ?1 ORDER BY rl.answered_at, rl.id
    `).bind(profileId),
    db.prepare(`
      SELECT client_session_id, mode, started_at, ended_at, answered, correct, skipped, best_combo, xp
      FROM sessions WHERE profile_id = ?1 ORDER BY ended_at, id
    `).bind(profileId),
  ]);
  return Response.json({
    schemaVersion: 1,
    profile: profile.results[0],
    cards: cards.results,
    reviews: reviews.results,
    sessions: sessions.results,
  }, { headers: { "cache-control": "private, no-store", "content-disposition": 'attachment; filename="hanja-progress.json"' } });
}
