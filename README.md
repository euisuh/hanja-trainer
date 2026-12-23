# Hanja Trainer

[![CI](https://github.com/euisuh/hanja-trainer/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/euisuh/hanja-trainer/actions/workflows/ci.yml)

Practice Korean Hanja, Japanese Kanji and Mandarin Hanzi together with
spaced repetition and real example sentences.

**Try the [hosted app](https://hanja.uiseoya.com).** Guest practice and public
dictionary endpoints are part of the pending 0.2.0 release.

![Landing page on desktop next to the Talk shadowing panel on a phone](docs/screenshots/hero.webp)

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

## Public CJK data

The web build publishes a roughly 1 MB `/datasets/cjk-v1.json` snapshot with
characters, variants, readings, compounds, sentences, and structured license
metadata. Japanese readings use JSON `null` for a missing on or kun reading.
梨 retains its kun reading `なし`. Source terms include Unicode data terms, CC BY-SA 4.0 for KANJIDIC2
and Wiktionary, and CC BY 2.0 FR or CC0 for Tatoeba sentences. Follow the field
and row attribution in [data/SOURCES.md](data/SOURCES.md). Dictionary endpoints
allow approximately 120 cache misses per minute per client IP at each Cloudflare location.

```sh
curl http://localhost:8787/api/v1/characters/%E5%AD%B8
```

Use `/api/v1/search?reading=がく` to find canonical keys by reading. Results
come 50 per page; pass `nextAfter` as `after` for the next page.
Character and compounds lookups accept any track glyph (`学` resolves to 學,
reported as `canonicalKey`) and return 404 for unknown keys.
Korean search matches every listed Hanja sound (e.g. `적` for 籍). Japanese
search accepts either kana script and ignores reading markers. Use kana for
Japanese input. Mandarin search accepts tone
marks, tone numbers, or bare pinyin and matches across tones.
Use `/api/v1/characters?track=jp&level=N3` to list the first 100 entries for a
JLPT level, then pass `nextAfter` as `after` to fetch the next page. Use
`/api/v1/characters/學/compounds` to retrieve compounds with their source links.

The snapshot includes a versioned CJK graph in `graph`. Each
`glyphEdges` entry connects a canonical `characterKey` to a `glyph` used
in a specific `track` and identifies the repository seed file that supplies
that mapping. `sharedCompounds` groups compounds built from the same canonical
characters in two or more tracks, with each track's glyph, reading and level, so
you can compare cognates and spot false friends (the dictionary does not store
meanings for compounds). The character records, compound member keys and sentence
target keys provide the rest of the graph. Source terms remain listed in
`licenses` and `sources`. Use the archive from a release tag to match seed
paths to the corresponding revision.

`graph.soundRules` lists, for each Korean final consonant (`krCoda`), how often the
first Japanese on'yomi of the same character ends in each kana (`jpEndings`, with
`count` and `share`). It predicts a Japanese ending from a Korean reading by odds
alone. Top-level `generatedAt` is the commit time (or `SOURCE_DATE_EPOCH`), and
`contentHash` is a SHA-256 of the snapshot without `generatedAt`, so builds of one
commit compare equal. Deploys run the seed with `--prune`, which removes words and
unit members no longer in the seed JSON (members a learner completed are kept).

To propose a correction, open a pull request against the listed seed file
with a source link and explain which track and glyph the evidence supports.
See [the seed data format](data/README.md) for validation rules.

Each GitHub release includes a versioned `hanja-trainer-cjk-dataset-<version>.tgz`.
Install a downloaded archive with `npm install ./hanja-trainer-cjk-dataset-<version>.tgz`
and import the snapshot from `@hanja-trainer/cjk-dataset/cjk-v1.json`.
The archive includes source attribution and the release changelog.

The [OpenAPI definition](docs/openapi.yaml) is served at `/api/v1/openapi.yaml`.
Open `/embed/` on the same deployment to try three cards.
On a blog or dictionary page, load the module from a deployment that includes
this release and pass it a canonical character key. The public API and embed
module allow cross-origin requests. The hosted snippet will work after deployment.

```html
<script type="module" src="https://hanja.uiseoya.com/embed/hanja-card.js"></script>
<hanja-card key="學"></hanja-card>
```

### Dictionary MCP server

Set the Streamable HTTP server URL to `http://localhost:8787/mcp` for local
development. The hosted URL will be `https://hanja.uiseoya.com/mcp` after
deployment. The server provides reading lookup, attributed compounds, and
curriculum lists without a profile.

For offline stdio, install the downloaded dataset archive with npm and run
`npx --no-install hanja-dictionary-mcp`. The installed command reads the bundled
snapshot and handles all three tools locally. For a checkout, run `npm run build`
and set `HANJA_DATASET_PATH=dist/client/datasets/cjk-v1.json` before starting the
script. Set `HANJA_API_ORIGIN=http://localhost:8787` instead to query a local Worker.

```json
{
  "mcpServers": {
    "hanja-dictionary": {
      "command": "node",
      "args": ["/path/to/hanja-trainer/scripts/dictionary-mcp.mjs"],
      "env": { "HANJA_DATASET_PATH": "/path/to/cjk-v1.json" }
    }
  }
}
```

The server exposes `lookup_reading`, `compounds`, and `level_list` over stdio.
Results identify the snapshot or API URL. Compound entries retain their source URLs.
No account or local study history is required.

### Flashcards for Anki and Pleco

Generate the release files with `npm run export:flashcards`. In Anki, use
**File → Import** with the `cjk-v1-anki-*.txt` file for each track you want.
Each deck prompts with a track-qualified character and shows its reading and gloss.
If you imported an older unqualified deck, remove it before importing the new cards
to avoid keeping both versions.
In Pleco, import `cjk-v1-pleco.tsv` as a UTF-8 text flashcard file.
Keep `CJK-SOURCES.md` with the files when sharing them.
[Anki text import](https://docs.ankiweb.net/manual/importing/text-files) ·
[Pleco flashcard import](https://android.pleco.com/manual/240/flash.html)

On a character detail page, **글자·읽기 수정 제안** opens the source seed in
GitHub for a correction. See [the contribution guide](CONTRIBUTING.md#glyph-and-reading-corrections).

## Development

Try it locally in about a minute: no Cloudflare account, the placeholder D1 ID is fine for `wrangler dev`. Run the commands below. For remote hosting see [Deploy your own](docs/deploy.md).

```sh
npm ci
npx wrangler d1 migrations apply hanja --local
npm run seed:local
npm run dev
```

`npm run dev` builds the SPA, then starts `wrangler dev`. The SPA and API share
one origin; verify the Worker with `curl http://localhost:8787/api/health`.

### Profile privacy and progress

Profile names are visible to signed-in or trusted devices. Guest profiles expire
after seven days of inactivity or 30 days from creation. Export your learning
data from Settings before signing in or before the guest profile expires. On
Android and iOS, export opens the system share sheet. Once signed in to the
destination profile, import the JSON in Settings. Backups include character schedules and history, session
summaries, Talk progress, placement, curriculum completion, and preferences.
Imports accept both backup versions up to 16 MiB and keep higher-repetition
schedules. Give the destination the same curriculum content before restoring.
When a backup exceeds the 16 MiB restore limit, Settings shows a warning and
asks for a second click before sharing the file.

Offline answers pending on the device are available for separate download when a
guest reaches its write limit or the device cannot save the pending queue. See [operations](docs/operations.md#profile-list-privacy-and-guest-accounts).

### Install the web app

Use your browser’s install or Add to Home Screen option. After the first online
visit, the app shell can reload offline. Loading profiles, fetching new cards,
and syncing queued answers require a connection.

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

## Mobile (Capacitor)

`android/` and `ios/` wrap the same SPA; see `docs/mobile-roadmap.md`. The app
talks to the Worker specified by `VITE_API_ORIGIN`. Native sign-in needs a
Worker that includes bearer tokens and Capacitor CORS.

Requirements: Node 22+, Xcode for iOS, Android Studio with JDK 21 for Android.

```sh
export VITE_API_ORIGIN=https://hanja.uiseoya.com
npm run ios       # builds, syncs, opens Xcode
npm run android   # builds, syncs, opens Android Studio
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
can leave only the localStorage copy. Native sign-in tokens are stored separately in app-sandboxed Capacitor
Preferences. PIN sessions expire within two hours. Guest tokens expire after
seven days of inactivity or 30 days from profile creation, whichever comes first.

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
- [`docs/deploy.md`](docs/deploy.md) covers self-hosting and reading audio.
- [`docs/learning-evidence.md`](docs/learning-evidence.md) covers the research behind the study design.
- [`docs/talk-mode.md`](docs/talk-mode.md) documents Talk mode.
