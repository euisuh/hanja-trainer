# Deploy

## Deploy

```sh
npx wrangler whoami
npx wrangler d1 migrations apply hanja --remote
npm run seed:remote
npm run deploy
curl -i https://hanja.uiseoya.com/api/health
curl -i https://hanja.uiseoya.com/detail/%E4%B8%80
```

Run remote migrations and the seed before deploying Worker code that depends
on them. Only apply reviewed, merged migrations. Before deploying dependent
Worker code, verify the expected remote schema with read-only checks such as
`PRAGMA table_info(table_name)` or a query of `sqlite_schema`. Then verify the
root SPA, one deep link, and `/api/health` after deploy.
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
3. Deploy the Worker and empty audio route: `npm run deploy`.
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

