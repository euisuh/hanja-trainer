# Hanja Trainer

[![CI](https://github.com/euisuh/hanja-trainer/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/euisuh/hanja-trainer/actions/workflows/ci.yml)

![Landing page on desktop next to the Talk shadowing panel on a phone](docs/screenshots/hero.webp)

Spaced-repetition trainer for Chinese-origin characters, taught across three
tracks at once: Korean Hanja (한자능력검정), Japanese Kanji (JLPT/漢検) and
Chinese Hanzi (HSK/通用规范汉字表). The same character is shown with its shared
core meaning and its three readings, so the tracks reinforce each other. It is a
single-user, keyboard-first app (1-4 answer, Enter advance, Esc pause) that also
works on mobile. Example sentences come from real corpora and textbooks; none are
AI-generated.

**Try the [hosted app](https://hanja.uiseoya.com).** Guest practice and public
dictionary endpoints are part of the pending 0.2.0 release.

## How it works

Each character appears once with its shared meaning and its Korean, Japanese
and Chinese readings. Answers feed an FSRS schedule, so the review queue holds
only cards that are due. Talk mode then moves from characters to speech: you
work through situation scenes (ordering at a cafe, asking someone to repeat),
say each line from a Korean cue, and shadow it. Talk sentences are
Tatoeba-sourced; a small number of staff lines are authored for this app and
labeled "authored for this app" on the card. Speech feedback runs in the
browser. Recordings stay on the device. Automatic comparison requires local
recognition and an installed language pack. Self-grading is available when
automatic comparison is unavailable.

Talk shows when speaking attempts could not be saved. Use its sync panel to
retry pending attempts, export pending or rejected records, or clear rejected
records after saving a copy. Android and iOS open the system share sheet for
pending or rejected records.

Profile XP is capped at 1 trillion. Higher XP values in imported backups are
rejected, and session records continue to save once a profile reaches the cap.

## Screenshots

Captured from a local build through the guest flow with
`scripts/capture-readme-screenshots.mjs`. The app UI is in Korean. The study
history on the stats screen is seeded fixture data, not real usage.

<table>
  <tr>
    <td><img src="docs/screenshots/landing-desktop.webp" alt="Landing page with Try the demo and Sign in buttons and the character 學 shown in three tracks"></td>
    <td><img src="docs/screenshots/home-desktop.webp" alt="Home screen with the JLPT N5 unit path map and a due-review card"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/three-readings-desktop.webp" alt="Character detail for 日 with Korean, Japanese and Chinese readings side by side"></td>
    <td><img src="docs/screenshots/review-desktop.webp" alt="Review queue listing eight kanji cards due today"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/talk-contents-desktop.webp" alt="Talk contents list with Japanese phrases, readings and Tatoeba source credits"></td>
    <td><img src="docs/screenshots/talk-scene-desktop.webp" alt="Talk role-play scene showing the Korean cue and the Japanese line to say"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/talk-shadow-desktop.webp" alt="Shadowing panel comparing the recognized speech with the target line and showing a missing sound"></td>
    <td><img src="docs/screenshots/stats-desktop.webp" alt="Stats screen with a five-day streak, 18-week activity grid and JLPT mastery progress"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/signin-guest-desktop.webp" alt="Device lock screen with a PIN keypad and a button to browse as a guest"></td>
    <td></td>
  </tr>
</table>

Mobile (390 px wide):

<table>
  <tr>
    <td><img src="docs/screenshots/landing-mobile.webp" alt="Mobile landing page" width="180"></td>
    <td><img src="docs/screenshots/home-mobile.webp" alt="Mobile home screen with the unit path map" width="180"></td>
    <td><img src="docs/screenshots/three-readings-mobile.webp" alt="Mobile character detail with three readings stacked" width="180"></td>
    <td><img src="docs/screenshots/review-mobile.webp" alt="Mobile review queue" width="180"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/talk-contents-mobile.webp" alt="Mobile Talk contents list" width="180"></td>
    <td><img src="docs/screenshots/talk-scene-mobile.webp" alt="Mobile Talk scene with an authored staff line" width="180"></td>
    <td><img src="docs/screenshots/talk-shadow-mobile.webp" alt="Mobile shadowing panel with speech feedback" width="180"></td>
    <td><img src="docs/screenshots/stats-mobile.webp" alt="Mobile stats screen" width="180"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/signin-guest-mobile.webp" alt="Mobile device lock screen with a guest button" width="180"></td>
  </tr>
</table>

## Status and limits

- The app interface is in Korean. Curriculum readings cover all three tracks.
- About 160 authored Talk lines (listed in `data/conversation/audio-todo.json`)
  have no generated audio yet; the card falls back to the browser's
  `speechSynthesis` voice, which varies by device and can be absent.
- Speech feedback compares the recognizer's transcript with the target line. It
  is a text diff, not a pronunciation or pitch-accent score.
- Guest accounts are per-visitor sandboxes: a fresh profile per browser, kept
  7 days. Guests can export progress and restore it from a regular profile.
  Progress backups use compact JSON. Exports over the 16 MiB restore limit carry an HTTP warning.
- The mobile wrappers build in CI but are not published to any store.
- Open items are tracked in [GitHub issues](https://github.com/euisuh/hanja-trainer/issues).

## Tech stack

- Cloudflare Workers (API and static assets), D1 (SQLite) and R2 (cached audio)
- React + Vite single-page app, TypeScript throughout
- Capacitor wrappers for iOS and Android (`android/`, `ios/`)
- FSRS for review scheduling
- Vitest and Playwright for tests

## Architecture

The React SPA and Worker API share one origin. D1 holds content and learner
state; R2 serves generated audio. Capacitor wraps the same SPA, and an offline
write queue retries answers with their original timestamps. See
[architecture](docs/architecture.md) for diagrams, tables and request flow.

## Quick start

```sh
npm ci
npx wrangler d1 migrations apply hanja --local
npm run seed:local
npm run dev
```

For remote hosting see [Deploy your own](docs/deploy.md).

## Design decisions

- [FSRS scheduling](docs/decisions.md#fsrs-scheduling) keeps due state on the server.
- [One origin](docs/decisions.md#one-origin-for-spa-and-api) serves the SPA and API.
- [Corpus-first Talk content](docs/decisions.md#corpus-first-talk-content) caps authored lines.
- [Device-side speech feedback](docs/decisions.md#device-side-speech-feedback) keeps recordings out of D1.
- [Guest sandboxes](docs/decisions.md#per-visitor-guest-sandboxes) separate visitor progress.
- [One Quiet theme](docs/decisions.md#one-quiet-theme) shares design tokens across screens.
- [Offline writes](docs/decisions.md#offline-write-queue) preserve answer times during retries.

## Documentation

- [Documentation index](docs/README.md)
- [Components, schema and request flow](docs/architecture.md)
- [Design decisions](docs/decisions.md)
- [Local setup, checks, tests and e2e](docs/development.md)
- [Deploy your own](docs/deploy.md)
- [Migrations, diagnostics and PINs](docs/operations.md)
- [Profiles, progress backups and install](docs/using.md)
- [Public data, MCP server and flashcards](docs/public-data.md)
- [Capacitor setup and builds](docs/mobile.md)
- [Mobile roadmap](docs/mobile-roadmap.md)
- [Internal store distribution](docs/store-release.md)
- [Talk content and practice rules](docs/talk-mode.md)
- [Learning design evidence and limits](docs/learning-evidence.md)
- [Speaking practice scope](docs/speaking-practice-scope.md)

[Contributing](CONTRIBUTING.md) · [MIT license](LICENSE) · [Data sources](data/SOURCES.md) · [Notices](NOTICE)
