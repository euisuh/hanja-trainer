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

Live demo: https://hanja.uiseoya.com (Continue as guest; no signup, progress kept 7 days in your browser)

## How it works

Each character appears once with its shared meaning and its Korean, Japanese
and Chinese readings. Answers feed an FSRS schedule, so the review queue holds
only cards that are due. Talk mode then moves from characters to speech: you
work through situation scenes (ordering at a cafe, asking someone to repeat),
say each line from a Korean cue, and shadow it. Talk sentences are
Tatoeba-sourced; a small number of staff lines are authored for this app and
labeled "authored for this app" on the card. Speech feedback runs in the
browser (recording and recognition stay on the device) and stores nothing; it
compares what was heard with the line and does not score pronunciation.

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

The stats screens use made-up study history for the local guest profile, inserted into local D1 by the script as a fixture.

To regenerate: start the local dev server with an admin PIN set (the landing page
only shows then), run `node scripts/capture-readme-screenshots.mjs`; usage is in
the script header. Local D1 only; the microphone and speech recognition are
stubbed so the shadowing panel can be captured headlessly.

## Status and limits

- About 160 authored Talk lines (listed in `data/conversation/audio-todo.json`)
  have no generated audio yet; the card falls back to the browser's
  `speechSynthesis` voice, which varies by device and can be absent.
- Speech feedback compares the recognizer's transcript with the target line. It
  is a text diff, not a pronunciation or pitch-accent score.
- Guest accounts are per-visitor sandboxes: a fresh profile per browser, kept
  7 days, never shared or merged.
- The mobile wrappers build in CI but are not published to any store.
- Open items are tracked in [GitHub issues](https://github.com/euisuh/hanja-trainer/issues).

## Tech stack

- Cloudflare Workers (API and static assets), D1 (SQLite) and R2 (cached audio)
- React + Vite single-page app, TypeScript throughout
- Capacitor wrappers for iOS and Android (`android/`, `ios/`)
- FSRS for review scheduling
- Vitest and Playwright for tests

## Architecture

- `src/` is the SPA; `worker/` is the Worker API; `shared/` holds types used by both.
- The SPA and API share one origin. `npm run dev` builds the SPA, then runs `wrangler dev`.
- Learner state (reviews, FSRS cards, session summaries) lives in D1; `migrations/` is append-only.
- Character, curriculum and sentence datasets are checked in under `data/` and loaded by an idempotent seed script.
- Reading audio is generated offline and cached in R2.
- Queued offline reviews keep the answer timestamp so delayed sync schedules from the original event.
- The native apps load the same SPA and call the deployed Worker with bearer tokens.
- Product spec: `design-prompt.md`; wireframe reference: `design/`.

## Licenses and data sources

Code is MIT (`LICENSE`). Data keeps its source licenses: see `NOTICE` and
`data/SOURCES.md`.

## Development

```sh
npm install
npx wrangler d1 migrations apply hanja --local
npm run seed:local
npm run dev
```

`npm run dev` builds the SPA, then starts `wrangler dev`. The SPA and API share
one origin; verify the Worker with `curl http://localhost:8787/api/health`.

### Profile list privacy and guest accounts

`GET /api/profiles` returns real profile names only to a caller that holds a
real session, carries the `hanja_device` cookie (set by a successful PIN unlock
or recovery in that browser, 400 days, rotated with the PIN), or when the only
profile has no PIN. Everyone else, guests included, gets one nameless
admin entry (`관리자`) so the owner can still unlock on a new device; family
members on a new device appear after the admin unlocks there once. Native
clients get no device cookie, so after their token expires they also see only
the admin entry. The same trust (real session, device cookie, or the flag
below) is required to select a PIN-less non-admin profile, so a hidden profile
cannot be entered by guessing its id (`403 device_not_trusted`).

The lone PIN-less profile still signs in automatically without a device
cookie. That setup is public by design (see "Optional profile PIN"): nothing
else exists to protect, and gating it would lock a PIN-less owner out with no
way to earn the cookie. Set an admin PIN before exposing the site. A rejected
session cookie never falls back to it unless the cookie was for that same
profile, so an expired guest cookie gets `401` and is cleared.

To list every profile anonymously, as before, start the Worker
with `--var ALLOW_PROFILE_LIST:true` (e2e does) or set it in `vars`; it defaults
to off.

Visitors can continue as a guest: "Continue as guest" on the landing page, the
"게스트" tile in the profile picker, or "게스트로 둘러보기" on the unlock screen.
Each calls `POST /api/demo/session`. Every guest gets a private profile named
`게스트` (`is_demo = 1`, no PIN, onboarded, Japanese track only). Guests never
share an account, never see each other, and never see real profiles.

- A guest session lasts 7 days after the last activity, and never more than
  30 days after creation. Every guest request atomically checks and moves the
  server-owned `demo_active_at` (migration 0034, written only from the Worker
  clock, never from client data or `updated_at`) and renews the cookie to
  expire at the same moment. An expired guest is rejected and then deleted,
  with its data, by the next guest create.
- Calling the endpoint again from a browser that still holds a valid guest
  session resumes that same profile and its progress; otherwise it creates a
  new one.
- Limits: 5 creates per client IP per hour (hashed `CF-Connecting-IP`), 200
  live guest profiles, 2,000 writes per guest profile.
- Guests cannot change a PIN, manage profiles, or be selected by id. Guest rows
  do not count toward the five-profile limit. Settings shows guests a notice
  that progress stays on this browser for 7 days, with a link to sign in, which
  ends the guest session.

## Mobile (Capacitor)

`android/` and `ios/` wrap the same SPA; see `docs/mobile-roadmap.md`. The app
talks to the deployed Worker at `https://hanja.uiseoya.com`, so native sign-in
needs a Worker that includes bearer tokens and Capacitor CORS.

Requirements: Node 22+, Xcode for iOS, Android Studio with JDK 21 for Android.

```sh
npm run ios       # builds with VITE_API_ORIGIN, syncs, opens Xcode
npm run android   # builds with VITE_API_ORIGIN, syncs, opens Android Studio
```

`npm run build:mobile` only builds and runs `cap sync`. Rerun it after every web
change; the native projects copy `dist/client` and do not watch it. Inspect the
WebView with Safari → Develop (iOS) or `chrome://inspect` (Android). Compile
check without signing:

```sh
xcodebuild -project ios/App/App.xcodeproj -scheme App -sdk iphonesimulator \
  -configuration Debug -packageAuthorizationProvider netrc CODE_SIGNING_ALLOWED=NO build
cd android && ./gradlew assembleDebug
```

From a non-interactive shell (agents, CI), keep `-packageAuthorizationProvider netrc`:
the default keychain lookup for github.com can wait forever on an invisible prompt
while Swift Package Manager downloads the Capacitor binary frameworks.

Native builds mirror pending and rejected reviews/session summaries to
Capacitor Preferences and restore missing localStorage entries before loading
the app. Existing local values win, and entries from older builds are backed
up at startup. Web builds keep localStorage only. The mirror is asynchronous:
an abrupt process kill before a write finishes, or a native storage failure,
can leave only the localStorage copy. This does not provide offline card
downloads or persist the sign-in token (tracked separately in #288).

## Checks and build

```sh
npm run typecheck
npm run lint
npm run lint:colors
npm test
npx playwright install chromium
npm run e2e
npm run build
npx wrangler deploy --dry-run
```

The Playwright suite resets the local profile and learning history, reseeds the
local D1 database, and drives all happy paths with keyboard events. Responsive
screenshots are written under `test-results/`.

## Operations and deploy

Runbooks live in `docs/`:

- [`docs/operations.md`](docs/operations.md): D1 migrations, query diagnostics, offline review times, optional profile PIN.
- [`docs/deploy.md`](docs/deploy.md): deploy steps and cached reading audio.
