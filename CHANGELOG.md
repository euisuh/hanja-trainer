# Changelog

Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.2.0]

### Added

- Guest practice profiles, Talk units 17–19, and on-device Japanese shadowing.
- Installable web app with an offline shell and portable progress backups.
- Public CJK dictionary API, downloadable dataset with structured source licenses,
  an embeddable trilingual character card, and Anki and Pleco flashcard files.

### Fixed

- Isolated offline queue capacity and administrator PIN recovery by profile.
- Validated Japanese speech packs before recognition and corrected native CI bundles.
- Restored study and Talk progress from compact JSON backups while validating
  scheduling data and deduplicating queued answers after restore.
- Restricted backup imports to regular profiles and required signed Android
  release builds.

## [0.1.0] - 2026-11-08

- Initial release of the Korean, Japanese, and Mandarin character trainer.
