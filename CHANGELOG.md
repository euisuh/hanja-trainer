# Changelog

Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.2.0]

### Added

- Guest practice profiles, Talk units 17–19, and on-device Japanese shadowing.
- Installable web app with an offline shell and portable progress backups.
- Public CJK dictionary API, downloadable dataset with structured source licenses,
  an embeddable trilingual character card, and Anki and Pleco flashcard files.
- Public curriculum-level queries, a live embed demo, a read-only dictionary MCP server with stdio and Streamable HTTP,
  and versioned npm-installable dataset archives.

### Fixed

- Isolated offline queue capacity and administrator PIN recovery by profile.
- Validated Japanese speech packs before recognition and corrected native CI bundles.
- Restored study and Talk progress from compact JSON backups while validating
  scheduling data and deduplicating queued answers after restore.
- Warned before sharing backups above the 16 MiB restore limit and rejected
  unresolved Talk scenes and inconsistent session totals during restore.
- Indexed normalized Korean, Japanese and Mandarin readings, covered alternate
  Korean sounds and full Japanese okurigana, and rate-limited public dictionary cache misses.
- Applied the same lockout to PIN unlock, change and removal.
- Kept ownerless offline records out of profile exports and warned when pending
  answers could only be held in memory.
- Required a replacement PIN during recovery and replayed queued answers in timestamp order.
- Qualified Anki fronts by track and excluded Capacitor preferences from Android backups.
- Automated production deploys and smoke checks before publishing releases.
  Signed APK publication is optional.

## [0.1.0] - 2026-11-08

- Initial release of the Korean, Japanese, and Mandarin character trainer.
