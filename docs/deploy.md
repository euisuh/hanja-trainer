# Deploy

```sh
npx wrangler whoami
npx wrangler d1 migrations apply DB --remote --config wrangler.production.jsonc
npm run seed:remote -- --config=wrangler.production.jsonc
npm run deploy:prod
node scripts/smoke-prod.mjs
```

Run remote migrations and the seed before deploying Worker code that depends
on them. Only apply reviewed, merged migrations. Before deploying dependent
Worker code, verify the expected remote schema with read-only checks such as
`PRAGMA table_info(table_name)` or a query of `sqlite_schema`. Then verify the
root SPA, one deep link, public character API, OpenAPI file, character embed,
dataset and guest setup with the smoke script. It creates one temporary guest.
Pass a staging origin as the first argument to check a staged deploy.
`hanja.uiseoya.com` is deliberately public so it works on remote devices
without a Cloudflare login. Cloudflare Access is off, and the app does not
implement Internet account authentication. Use read-only checks from a shell
with no existing app session:

```sh
curl -s -o /dev/null -w "%{http_code}\n" https://hanja.uiseoya.com/          # 200
curl -s -o /dev/null -w "%{http_code}\n" https://hanja.uiseoya.com/api/profiles # 200
curl -s -o /dev/null -w "%{http_code}\n" https://hanja.uiseoya.com/api/health   # 401 until a profile is selected
```

### Cached reading audio

The committed curriculum produces 3,866 unique character clips: 1,000 Korean,
2,211 Japanese, and 655 Chinese. `npm run audio:generate` also generates 503
unique example-sentence clips for the speaking screen (236 Japanese, 267
Chinese, keyed by Tatoeba sentence id) — Korean has no speaking screen and
is skipped.

First-time setup must deploy the audio route before generation. The generator
uses `HEAD /api/audio/...` to skip clips already stored in R2; the old API
router does not expose that route.

1. Enable R2 in the Cloudflare dashboard.
2. Create the bound bucket: `npx wrangler r2 bucket create hanja-audio`.
3. Deploy the Worker and empty audio route with the production deploy command above.
4. Configure Google ADC with a quota project, or set
   `GOOGLE_CLOUD_ACCESS_TOKEN` and `GOOGLE_CLOUD_PROJECT`.
5. Only if an operator later enables Access for the audio path, set
   `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` from a service token
   authorized for `hanja.uiseoya.com/api/audio/*`. Never bypass all `/api/*`.
6. Generate and upload missing clips: `npm run audio:generate`.

Future runs of `npm run audio:generate` issue `HEAD` checks through the audio
route, which runs before profile-session middleware, and synthesize only missing
character keys. `--force` skips those checks; use it only when every selected
clip must be regenerated.


## Deploy your own

From a fork, install dependencies and create resources in your Cloudflare account.

```sh
npm ci
npx wrangler login
npx wrangler d1 create hanja
npx wrangler r2 bucket create hanja-audio
```

In `wrangler.jsonc`, replace the placeholder D1 ID with the new database ID.
Match the database and bucket names to the resources you created. Keep the
binding names `DB` and `AUDIO`. Before deploying for the first time, require sign-in for **all traffic** using
[Cloudflare Access for Workers](https://developers.cloudflare.com/workers/configuration/cloudflare-access/).
Use an allow policy limited to the operator. The default config leaves
`workers.dev` and preview URLs disabled. After the policy covers the Worker,
enable `workers_dev` in your self-host config or attach an Access-protected custom
domain. A fresh database starts with a PIN-less administrator. Leave
`REQUIRE_PIN` unset during this Access-protected setup.

```sh
npx wrangler d1 migrations apply DB --remote
npm run seed:remote
npm run deploy
```

Sign in through Access, open Settings, set the administrator PIN, and save
the recovery code. Check that the PIN unlocks the owner in a fresh session.
If the site is intended for the public, remove the Access policy only after
setting the PIN and enabling `REQUIRE_PIN` in the public Worker config.
The production config enables this guard and rate-limits credential endpoints
per IP. Set the owner PIN through the Access-protected deployment before
enabling the guard. If enabled too early, put the entire Worker behind Access
and redeploy the setup config to set the PIN. CI and `npm run deploy:prod`
check the production D1 administrator PIN before deployment. CI checks
before applying migrations. The production smoke test checks that an anonymous
`GET /api/profile` returns HTTP 401.

For a native
build, set `VITE_API_ORIGIN` to that URL before running `npm run build:mobile`.

For existing local D1 data created before the config split, retain its original
database ID in your local config. Wrangler keys local state by D1 ID.

## Tagged releases

Date the matching changelog entry on the reviewed main commit and tag it with
the version in both package manifests. The tag must point to a commit on main.
The release workflow verifies ancestry before CI and validates the matching
release notes before production deployment. It then applies migrations,
deploys the Worker, and smoke-tests production before publication. Configure
the `production` GitHub environment with `CLOUDFLARE_ACCOUNT_ID` as a variable
and `CLOUDFLARE_API_TOKEN` as a secret with Worker deployment and D1 migration
permissions. Restrict the environment to reviewed release tags. Seed required
curriculum data before tagging when it changes.

The release includes versioned dataset and flashcard downloads with source
attribution. To include an APK, set the repository variable `ANDROID_SIGNING`
to `true` and configure signing in the `android-release`
GitHub environment using the
`ANDROID_RELEASE_KEYSTORE_BASE64`, `ANDROID_RELEASE_STORE_PASSWORD`,
`ANDROID_RELEASE_KEY_ALIAS`, and `ANDROID_RELEASE_KEY_PASSWORD` secrets.
Restrict that environment to release tags and require a reviewer. CI builds
the unsigned APK, then the signing job runs after checks pass and uses Android
SDK tools directly. Keep the release signing key for future updates.
[GitHub environment protections](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) ·
[Android APK signing tool](https://developer.android.com/tools/apksigner)

The debug APK from v0.1.0 must be uninstalled
before installing an APK signed with the release key. Export progress before
uninstalling if you need a backup.
[Android app signing](https://developer.android.com/studio/publish/app-signing)
