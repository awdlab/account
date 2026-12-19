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
POST https://account.awdlab.dev/api/grants/redeem   Authorization: Bearer <app secret>   {"code": "...", "userId": "<supertokens user id>"}
-> 200 {"accessToken", "expiresAt", "email"}   (once; 404 for anything else)
```

- Kinds live in `src/server/grants.ts` (`google-planner-import`: Calendar + Tasks read-only, for `planner`). No refresh
  tokens; nothing is stored beyond the 5 minutes.
- Apps come from `GRANT_APPS` (JSON `[{id, origins, secret}]`); `return` must be on one of the app's origins.
- Register `https://account.<domain>/api/grants/callback` on the Google client too. Until Google verifies the consent
  screen for these scopes, only test users listed in the Google Cloud console can consent.

## What an app needs

Backend: SuperTokens `Session.init({ cookieDomain: '.awdlab.dev' })` (no ThirdParty recipe), same connection URI and
`apiBasePath: '/api/auth'` so token refresh works locally. Switching from host-only cookies? Also
`olderCookieDomain: ''` until the refresh token lifetime has passed.

Frontend: `Session.init({ tokenTransferMethod: 'cookie', sessionTokenFrontendDomain: '.awdlab.dev' })`.

Signing out in any app signs out of all of them.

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

## Deploy

Same as playdesk: every push to `main` builds `ghcr.io/awdlab/account:test` and deploys the test environment;
prod (`:latest`) only by a manual workflow run with target `prod`. Stacks live in `awdware-secrets/{test,prod}/account`.
The repo needs the `awdserver` environment secrets `ADDRESS`, `SSH_USER`, `SSH_KEY`, `UPDATE_PATH`, `UPDATE_PATH_TEST`.

## 2026-12 incident: lost accounts

Until 2026-12 the SuperTokens core ran on an in-memory db (wrong env names in awdware-secrets `*/auth`), so a restart
dropped every user. Their data in the apps is still there under their old user id, and their handles stay taken here.

- Every page shows an incident banner linking to `/recover`. Picking a handle of a lost account (its owner is not in the
  core) says so and links there too. Handles of live or restored accounts are just "taken".
- `/recover`: a signed-in user names their old handle and describes the account. The request is stored and the admin
  gets a Discord DM (`DISCORD_BOT_TOKEN`, `DISCORD_NOTIFY_USER_ID`; unset or `placeholder`: only logged).
- `/admin` (users in `ADMIN_IDS`, comma separated): open requests. "Link old account" maps the requester's SuperTokens
  user to the old user id (`createUserIdMapping`), so every app sees the old id and data again, with the old handle.
  Anything an app stored under the new id meanwhile is not merged. Check the details yourself first.
- `/admin` also lists every account: live, recovered (has a user id mapping) or lost (only its handle is left), with
  sign-up and last sign-in (stamped on every new session from this release on). Admins can change a handle or delete an
  account for good (core user, sessions, metadata, handle, requests); data the apps keep under that id stays.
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
