# Operations

## D1 migrations

```sh
npx wrangler d1 migrations apply hanja --local
npm run seed:local
```

The seed is idempotent and loads all checked-in character, curriculum, and
sentence datasets.

Migration files are append-only once they reach a shared environment. Never
edit, delete, or rename one; add the next numbered migration for every fix.
For structural changes, test both a fresh database and an upgrade from the
previous schema with representative learner rows.

CI compares pull requests with `main`, so it cannot detect a migration applied
remotely before it was merged. Do not apply production migrations before
merge. If an emergency requires it, record the exact filename and contents,
and put any correction in another new file even while the pull request is open.

For `0024_idempotent_session_summaries.sql`, merge first, then apply the
migration before deploying the dependent Worker. Its XP trigger ignores legacy
rows whose `client_session_id` is NULL, so the previous Worker's unkeyed credit
path remains compatible during rollout. Only keyed summary requests are safe
to replay.

## D1 query diagnostics

When Cloudflare D1 analytics reports an expensive query, identify the exact SQL
and bindings, then inspect that statement with `EXPLAIN QUERY PLAN` in a local,
throwaway database. The curriculum lookup's `cum` step should use the
character-first covering index `idx_curriculum_unit_members_character`.
Compare `meta.rows_read` and `meta.rows_written` from real D1 responses before
and after the change under equivalent inputs. Test adapters return constant-zero
metadata, and local SQLite plans show structure rather than billed production
rows; neither is a production cost measurement.

## Offline review times

Queued reviews retain the instant the learner answered, so delayed sync keeps
the original history day and schedules from that event. A late event older than
the current FSRS state is applied to that current state without moving
`last_review` backward; history still records the original answer time rather
than rebuilding later events. Legacy queued reviews without an answer time use
receipt time. The server rejects timestamps over five minutes in the future and
clamps smaller clock skew to receipt time.


## Optional profile PIN

Each learner profile can use a four-digit PIN on unattended or shared screens.
The signed session identifies the selected learner and keeps profile data
separate. Without a PIN, anyone who can open the public hostname can select that
profile and view or change its learning data. A four-digit PIN has only 10,000
possibilities and is not strong Internet account security or protection for
copied D1 contents, so Worker-side throttling applies independently to each profile.
Activity extends a two-hour session window, while closing the browser clears
the session.

PIN guesses are counted on separate tracks, so nobody's failures refill or
trigger another's backoff. A caller is *trusted* when it presents a device
credential for that profile (the `hanja_device` cookie, or the
`x-hanja-device` header for native clients) or an existing session.

- Trusted failures use `pin_failures` / `pin_locked_until`: exponential backoff
  up to 15 minutes, never disabled.
- Everyone else uses `untrusted_pin_failures` / `untrusted_locked_until`: the
  same backoff, and after 11 failures PIN unlock is disabled for untrusted
  callers (403 `pin_disabled`). A trusted unlock does not refill this counter;
  setting or changing the PIN, an admin reset and a recovery clear it. A
  successful untrusted unlock also clears it, since that needs the PIN.
- Recovery-code attempts use their own `recovery_*` counter.

So anonymous guesses can neither lock the owner's devices nor be reset by the
owner's own unlocks. The admin then uses the one-time recovery code, and
`/api/pin/recover` returns the next recovery code immediately. Other profiles
have no recovery code: the admin resets a child's PIN in Settings ("PIN 재설정"
next to the profile) or with `POST /api/profiles/:id/pin`
(`{"pin":"1234"}`), which also ends that profile's sessions and device
credentials. The unlock screen tells a disabled non-admin profile to ask the
admin instead of offering a recovery code. `GET /api/pin/state` reports
`disabled: true` when the PIN is disabled for the caller.

Native clients receive a signed `deviceToken` (valid about 400 days, separate
from the session token) in the unlock and recover responses, keep one per
profile in app storage, and send them comma-separated in `x-hanja-device`. That
makes the app a trusted device, so anonymous web guesses cannot disable its
PIN unlock.

Native clients cannot use the `SameSite=Strict` cookie. They send
`x-hanja-session-transport: bearer` to `POST /api/profiles/select`,
`/api/pin/unlock`, or `/api/pin/recover` and receive the same signed token as
`sessionToken` in the JSON body, then authenticate with
`Authorization: Bearer <token>`. Bearer-authenticated responses return the
renewed token in `x-hanja-session`. Any `Authorization` header is treated as a
bearer attempt: an invalid token is rejected and never falls back to the cookie
or to the lone PIN-less profile. A cookie session is never exchanged for a
readable token, and changing a PIN rotates the secret that signs both.

The Capacitor origins `capacitor://localhost` and `https://localhost` are the
only cross-origin callers the API allows (no credentials mode). Requests from
them are bearer-only: cookies are ignored, the lone PIN-less profile is never
auto-selected, and sign-in always returns `sessionToken` in the body. Every
other origin gets no CORS headers, and cross-site browser writes stay rejected.
Audio needs no CORS because the app plays it through media elements.

The admin profile has a one-time recovery code. It is shown once, when the admin
first sets a PIN or, for an admin PIN set before recovery codes existed, after
the next successful unlock. On the admin unlock screen, "PIN을 잊으셨나요?"
accepts that code (with its own backoff, independent of PIN attempts, so wrong PINs
never block recovery; after 11 wrong PINs the admin PIN is disabled until the
code is used), clears the admin PIN
and its code, and signs in; the admin can then set a new PIN, which issues a new
code. Recovery codes exist only for the admin, and the admin cannot reset
another profile's PIN.

For a non-admin profile, or an admin whose code is lost, use an audited operator
credential reset for only the affected profile, preserving its learner tables. Rotate rather than clear `pin_secret` so existing sessions
are invalidated without making the profile unusable. The admin PIN must remain
set whenever multiple profiles exist.

## Profile list privacy and guest accounts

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
cookie. That setup is public by design (see [Optional profile PIN](#optional-profile-pin)): nothing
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

## Backups

Before remote migrations or operator credential resets, export D1 outside the
repository. **Remote read, local write:**

```sh
npx wrangler d1 export DB --remote --config wrangler.production.jsonc --output=../hanja-backup.sql
```

The export contains learner data and credential hashes/secrets; keep it private.
Validate recovery in a separate local database before relying on the export.
The repository has no automated backup or restore script. R2 audio is separate
from D1; keep the checked-in inputs and generation credentials available to
regenerate it. See [data sources](../data/SOURCES.md) for dataset provenance.
