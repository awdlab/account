# awdlab account

The one sign-in for every awdlab app: https://account.awdlab.dev.

It runs the OAuth providers (Google, Discord, GitHub) against the shared SuperTokens core and puts the session cookie
on the parent domain (`COOKIE_DOMAIN=.awdlab.dev`), so every app on `*.awdlab.dev` that uses the same core sees it.

## Sending users here

```
https://account.awdlab.dev/login?return=<url back into your app>[&provider=google|discord|github]
```

- Already signed in: straight back to `return`. With `provider`: straight to that provider. Otherwise a provider list.
- `return` must be an `https://` URL on the same parent domain (any localhost port in dev), else it is ignored.
- Register only `https://account.<domain>/auth/callback` as the redirect URI on the OAuth clients.

## Data grants

An app that needs to read a user's data at a provider (today: Planner importing from Google) sends the user to

```
https://account.awdlab.dev/api/grants/connect?grant=<kind>&return=<url back into your app>
```

The user signs in if needed, consents at the provider, and comes back to `return?grant=<one-time code>` (or
`return?grantError=denied|scopes|failed`). The app's **server** then redeems the code within 5 minutes:

```
POST https://account.awdlab.dev/api/grants/redeem   Authorization: Bearer <app secret>   {"code": "...", "userId": "<supertokens user id>", "kind": "<kind>"}
-> 200 {"accessToken", "expiresAt", "email"}   (once; 404 for anything else)
```

Send the `kind` you expect: a code of another kind is used up with a 404 and its access is revoked, so a hand-made link
can't give your app access it doesn't show. Offline kinds need it; for the others it is optional.

- Kinds live in `src/server/grants.ts`, both for `planner`: `google-planner-import` (Calendar + Tasks read-only) has
  no refresh token and nothing is stored beyond the 5 minutes; `google-planner-birthdays` (contacts read-only) is an
  offline kind, see below. An app can only use the kinds that list it.
- Apps come from `GRANT_APPS` (JSON `[{id, origins, secret}]`); `return` must be on one of the app's origins.
- Register `https://account.<domain>/api/grants/callback` on the Google client too. Until Google verifies the consent
  screen for these scopes, only test users listed in the Google Cloud console can consent.

### Offline grants

For an app that keeps reading while the user is away. Redeeming stores Google's refresh token (never in an answer):
one row per user and kind in `grant_tokens` with the app id, the Google email, the time, and the token sealed with
AES-256-GCM. Reconnecting replaces it. The app's server then calls, with its secret as for redeem:

```
POST /api/grants/token    {"kind": "google-planner-birthdays", "userId": "..."}
-> 200 {"accessToken", "expiresAt", "email"}   fresh from the stored grant
-> 404  wrong secret, or a kind that is unknown, not the app's or off (no GRANT_TOKEN_KEY): the setup, not the user
-> 409 {"error": "reconnect"}   nothing stored, or Google no longer accepts the token and it is deleted: the user has to consent (again)
-> 502 {"error": "failed"}      Google failed, or GRANT_TOKEN_KEY can't open the token: try again later; the token stays

POST /api/grants/revoke   {"kind": "google-planner-birthdays", "userId": "..."}
-> 204  forgotten and revoked at Google (best effort); also when there was nothing
-> 404  as for token
```

Deleting the account revokes and deletes the stored grants; the export lists kind, Google email and time, never the
token. `GRANT_TOKEN_KEY` (32 random bytes, `openssl rand -base64 32`) turns this on: without it `connect` sends
offline kinds back with `grantError=failed`, and a malformed key stops the start. Keep it stable. With another key the
stored access can't be read: it is kept, `token` answers 502, and it works again once the right key is back. If the key is
lost for good, users disconnect and connect again (and remove the old access in their Google account, as it can't be
revoked without the key). If it is removed, `token` and `revoke` answer 404, and deleting an account no longer revokes at
Google: only the stored row goes, and the user has to remove the access in their Google account.

After restoring a backup, a stored access can be left without a calendar in Planner; connecting again replaces it.

## Legal texts and terms

Optional, per instance: `LEGAL_DIR` points at a read-only folder with the operator's texts (layout and an example in
[legal.example/](legal.example)). Unset, there are no legal pages and nothing to accept: right for a home server. The
texts are not in this repo or the image: awdlab's live in awdware-secrets and are mounted into the stack. Read at
startup: restart after changing them.

- `/impressum` (sent with `X-Robots-Tag: noindex`, address drawn client-side as SVG), `/privacy`, `/terms/<doc>?v=<n>`.
- `GET /api/legal` (any origin): `{impressum, privacy, terms: {doc: version}}`, links null when not set up. Apps take
  their footer links and the current versions from it.
- Terms: `terms/account.md` applies to everyone, `terms/<app id>.md` to users of that app. Bump the frontmatter
  `version` only for material changes; keep the old file as `<doc>.v<n>.md`. Each acceptance is stored
  (`terms` table: user, doc, version, time) and the accepted versions ride in the access token as `terms: {doc: version}`.
- Send users to `/login?return=<url>&product=<app id>` or, when the app finds an outdated version at its start,
  `/terms?product=<app id>&return=<url>`. They accept what's missing (one checkbox per doc) and come back.
- An app checks `session.getAccessTokenPayload().terms` against `/api/legal` on its server: block only docs never
  accepted; for an outdated version send the user to `/terms` at the next app start, never in the middle of something.

## Account hooks (deletion and export)

An entry in `GRANT_APPS` may have `hooks`, the base URL of the app's account hooks. The account app POSTs
`{"userId": "..."}` with `Authorization: Bearer <the app's secret>` to

- `<hooks>/user-deleted`: delete everything stored for that user, answer 2xx. A repeat must also answer 2xx. The user is
  only removed from the core and here once every app answered 2xx; otherwise nothing else happens and the user (or the
  admin) tries again later.
- `<hooks>/user-export`: answer with a JSON object of everything stored for that user. It goes into the user's download
  under the app's id (`{"error": "unavailable"}` if the app failed).

Users delete their account and download their data on the account page; admins do both per user on `/admin`.

## Maintenance notices

The ops app (`ops.<domain>`) announces maintenance; `maintenance(product)` asks its public `/api/status` and returns
the current notice for this app, else the next announced one, or null. Show `message` as a banner while `active` (an
overlay when `block`), and the time from `from` when it has not started yet. Without an ops app (self-hosting, local
dev) it is always null and never fails, so there is nothing to set up.

```ts
import { maintenance } from '@awdlab/account';

const notice = await maintenance('planner'); // { message, from, until, block, active } | null
```

## Deletions log and backups

Every account deletion appends `{userId, at}` to `deletions.jsonl` next to the db (nothing else about the person);
entries older than 90 days, as long as backups are kept, are dropped daily. A restored backup brings back users who
deleted their account after it was taken: `/admin` lists the deletions (`?since=<ISO or ms>`, which the ops app links
to after a restore) with "Re-delete", which runs every app's `user-deleted` hook and the core deletion again.

`docker kill -s USR2 <container>` writes a consistent copy of the db to `backup.db` next to it, while the app keeps
running: the ops app's backups use it.

## What an app needs

Use [`@awdlab/account`](packages/account) (npm): the shared SuperTokens session in the browser and on the server
(Express, Hono), sign-in and sign-out, legal links, the terms check and the account hooks. Signing out in any app signs
out of all of them.

The package lives in `packages/account`, outside the pnpm workspace (`pnpm lib:build`; its tests run with `pnpm test`),
and `.github/workflows/publish-lib.yml` publishes it on every push to `main` that changes it.

## Dev

**Convention: locally the account app is always http://localhost:4333** (never :4300). playdesk and awd-frame send
users there, and their `pnpm start` brings it up for you in Docker (`prestart` runs `docker compose -f
../account/compose.local.yml up -d`; if Docker isn't running they just print a notice and carry on).

```
cp .env.example .env   # fill in from awdware-secrets/test/account (APP_URL there should say http://localhost:4333)
pnpm local:up          # build + start the container `awdlab-account-local` on :4333 (restarts with Docker Desktop)
pnpm local:logs        # follow the logs
pnpm local:rebuild     # rebuild the image from scratch after changing the code
pnpm local:down        # stop and remove the container (the sqlite data lives on in the `account-local-data` volume)
pnpm start             # alternative without Docker: ng serve on http://localhost:4333
pnpm test
```

- The container reads secrets from `.env` at runtime (it is not baked into the image) and overrides `APP_URL`,
  `COOKIE_DOMAIN=` (empty) and `NODE_ENV=development` (production requires a `COOKIE_DOMAIN`) in `compose.local.yml`.
- On localhost, cookies ignore the port, so playdesk on :4200 shares the session without `COOKIE_DOMAIN`.
- One-time, manual: the Google, Discord and GitHub OAuth apps used for local dev must allow the redirect URI
  `http://localhost:4333/auth/callback`.

## Confirmed emails

The only address apps write to (`emailOf` in the package, `to: {userId}` messages); stored in the `emails` table and
mirrored into the user metadata (`email`). It comes from:

- the sign-in, when the provider says it verified the address (Google always, GitHub and Discord per account);
- `/email?return=<app url>&product=<id>`: the user types an address and confirms it by a 6-digit code or the link in the
  mail (30 minutes, 5 tries, one mail a minute), or takes their Google account's address. The Google round trip uses
  the sign-in's `/auth/callback` (no extra redirect URI at Google) and does not sign in or link that Google account.

A Discord account registered by phone has no email: it signs in anyway (`requireEmail: false`, SuperTokens stores a
`…@stfakeemail.supertokens.com` placeholder that never counts) and confirms one on `/email` when an app asks for it.
SuperTokens' own `emails` (shown in `/admin` and the export) are the providers' addresses, confirmed or not.

## Deploy

Same as playdesk: every push to `main` builds `ghcr.io/awdlab/account:test` and deploys the test environment;
prod (`:latest`) only by a manual workflow run with target `prod`. Stacks live in `awdware-secrets/{test,prod}/account`.
The repo needs the `awdserver` environment secrets `ADDRESS`, `SSH_USER`, `SSH_KEY`, `UPDATE_PATH`, `UPDATE_PATH_TEST`.

## Messages

Delivery credentials for the awdlab apps live only here: apps send email and Discord DMs through `POST /api/messages`
with their `GRANT_APPS` secret, via `sendMessage` in `@awdlab/account/server` (see the package README).

- `via: 'email'`: SMTP from `MAIL_URL` (e.g. `smtps://name%40gmail.com:app-password@smtp.gmail.com`), sender `MAIL_FROM`
  or the URL's user. To `{userId}` (their confirmed email, see "Confirmed emails"), or a raw `{email}`. HTML, text, attachments (base64, `cid` for
  inline images). Reserved domains (`example.com`, `.test`, ...) are only logged.
- `via: 'discord'`: a DM from the bot (`DISCORD_BOT_TOKEN`, see below) to `{userId}` (their Discord login; they must share
  a server with the bot) or `{admin: true}` (`DISCORD_NOTIFY_USER_ID`).
- The request waits for the delivery: 200 `{ok}` (`logged: true` when the channel is not configured), 400, 401,
  422 `no-address`, 502 `failed`. Nothing is queued or stored; the calling app retries or drops. Bodies are not logged.

## 2026-12 incident: lost accounts

Until 2026-12 the SuperTokens core ran on an in-memory db (wrong env names in awdware-secrets `*/auth`), so a restart
dropped every user. Their data in the apps is still there under their old user id, and their handles stay taken here.

- Every page shows an incident banner linking to `/recover`. Picking a handle of a lost account (its owner is not in the
  core) says so and links there too. Handles of live or restored accounts are just "taken".
- `/recover`: a signed-in user names their old handle and describes the account. The request is stored and the admin
  gets a Discord DM (`DISCORD_BOT_TOKEN`, `DISCORD_NOTIFY_USER_ID`; unset or `placeholder`: only logged).
- `/admin` (users in `ADMIN_IDS`, comma separated; they are the admins of every awdlab app too: `admin: true` in their
  access token and user metadata, see the package README): open requests. "Link old account" maps the requester's SuperTokens
  user to the old user id (`createUserIdMapping`), so every app sees the old id and data again, with the old handle.
  Anything an app stored under the new id meanwhile is not merged. Check the details yourself first.
- `/admin` also lists every account: live, recovered (has a user id mapping) or lost (only its handle is left), with
  sign-up and last sign-in (stamped on every new session from this release on). Admins can change a handle, export an
  account, or delete it for good (every app's data via its hooks, core user, sessions, metadata, handle, requests).
  "Link…" on a lost account does what approving a request does, without a request: name the new account by handle,
  email or id.

Discord DMs need a bot: discord.com/developers → New Application → Bot → Reset Token (`DISCORD_BOT_TOKEN`). Invite it
to any server you are in (OAuth2 → URL Generator → scope `bot`, no permissions): a bot can only DM people it shares a
server with. Your user id (`DISCORD_NOTIFY_USER_ID`): Settings → Advanced → Developer Mode, then right-click yourself →
Copy User ID.

Switching the core to Postgres drops the accounts made since the data loss as well. Delete them first, together with
their handles, so those don't look lost (one-off, loopback only, right before the switch):

```
docker exec account node -e "fetch('http://localhost/api/local/forget-current-users', { method: 'POST' }).then(r => r.json()).then(console.log)"
```
