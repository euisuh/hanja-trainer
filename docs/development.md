# Development

[Documentation index](README.md)

## Local setup

Use Node 22 (the CI version) and npm. Run commands from the repository root.

```sh
npm ci
npx wrangler d1 migrations apply hanja --local
npm run seed:local
npm run dev
```

`npm run dev` builds the SPA, then starts `wrangler dev`. The SPA and API share
one origin; verify the Worker with `curl http://localhost:8787/api/health`.

Profile visibility and guest limits are described in [operations](operations.md#profile-list-privacy-and-guest-accounts).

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

## Tests

`npm test` runs the Node script tests and Vitest suites. `npm run e2e` runs
Playwright against local D1; it resets local learner data as described above.
Run `node scripts/check-docs-links.mjs` for documentation links.

## Screenshot fixtures

The stats screens use made-up study history for the local guest profile, inserted into local D1 by the script as a fixture.

To regenerate: start the local dev server with an admin PIN set (the landing page
only shows then), run `node scripts/capture-readme-screenshots.mjs`; usage is in
the script header. Local D1 only; the microphone and speech recognition are
stubbed so the shadowing panel can be captured headlessly.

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

Code is MIT ([LICENSE](../LICENSE)). Data keeps its source licenses: see [NOTICE](../NOTICE) and
[data/SOURCES.md](../data/SOURCES.md).

