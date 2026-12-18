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

```
cp .env.example .env   # fill in from awdware-secrets/test/account
pnpm install
pnpm start             # http://localhost:4300, the OAuth clients must allow http://localhost:4300/auth/callback
pnpm test
```

On localhost, cookies ignore the port, so playdesk on :4200 shares the session without `COOKIE_DOMAIN`.

## Deploy

Same as playdesk: every push to `main` builds `ghcr.io/awdlab/account:test` and deploys the test environment;
prod (`:latest`) only by a manual workflow run with target `prod`. Stacks live in `awdware-secrets/{test,prod}/account`.
The repo needs the `awdserver` environment secrets `ADDRESS`, `SSH_USER`, `SSH_KEY`, `UPDATE_PATH`, `UPDATE_PATH_TEST`.
