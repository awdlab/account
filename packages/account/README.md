# @awdlab/account

Everything an awdlab app needs from the [awdlab account app](https://github.com/awdlab/account): the shared SuperTokens
session (browser, Express, Hono), sign-in and sign-out, the operator's legal links (Impressum, privacy notice, terms),
the terms check and the account hooks (deletion, data export).

```
pnpm add @awdlab/account supertokens-web-js supertokens-node   # + hono for a Hono server
```

The account app is `account.<parent domain>` of the app (`account.awdlab.dev` for `planner.awdlab.dev`), and
`http://localhost:4333` on localhost. The account instance decides the legal texts: on a self-hosted instance without
them there are no links and nothing to accept.

## Legal links only (static sites, no sign-in)

```ts
import { legalClient } from '@awdlab/account/legal'; // no SuperTokens needed

const links = await legalClient().links(); // [{ label: 'Impressum' | 'Privacy' | 'Terms', href }], only what is set up
```

The links come from the account instance (`/api/legal`), never from a URL rule: a self-hosted instance shows its
operator's pages, or none. Don't build these URLs by hand.

## Browser

```ts
import { account } from '@awdlab/account';

export const acc = account({ product: 'planner' });

// app start, before routing: SuperTokens' refresh interceptor, then the terms (only here, never mid-session)
await acc.ready();
if (await acc.checkTermsOnStart()) return; // on its way to the terms page

// API calls: cookies, token refresh, a 401 → sign-in (once; a second 401 within a minute → 'failed')
const res = await acc.fetch('/api/me');
const res2 = await acc.fetch('/api/x', { method: 'POST' }, () => (busy ? banner() : acc.signIn()));

acc.signIn();        // → 'redirected' | 'failed'; on 'failed' show "sign-in failed" + a button for acc.retrySignIn()
await acc.signOut(); // signs out of every awdlab app
acc.loginUrl();      // links: sign-in, terms, email, account page (all come back to the current page, or the one given)
acc.emailUrl();      // where the user confirms an email (see "Emails")
acc.accountUrl();
await acc.links();   // footer: [{ label: 'Impressum' | 'Privacy' | 'Terms', href }], only what is set up
await acc.payload(); // the access token payload, null when signed out
await acc.admin();   // the token's admin claim: show admin UI (the server still checks)
```

`acc.fetch` is plain `fetch` plus the above; wrap it into the app's own typed client.

## Server

Environment: `SUPERTOKENS_CONNECTION_URI` (+ `SUPERTOKENS_API_KEY`), `APP_URL`, `COOKIE_DOMAIN` (all three required in
production), optional `ACCOUNT_URL` (default `account.<parent domain of APP_URL>`). Without a connection URI (never in
production) the app runs in dev mode: no SuperTokens, the user id comes from the cookie `<product>_dev_uid` (`devLogin`
sets it; `devCookie` option to rename).

### Express

```ts
import { expressAuth } from '@awdlab/account/express';

const auth = expressAuth(process.env, { product: 'planner' });

app.use(auth.middleware);                // SuperTokens' /api/auth routes
app.post('/api/account/:event', express.json(), auth.hooks({
  secret: process.env.GRANT_SECRET!,     // the app's secret in the account app's GRANT_APPS
  onDeleteUser: async userId => { /* delete everything; throw if that failed */ },
  onExportUser: async userId => ({ /* everything stored for the user */ }),
}));
app.use('/api', auth.requireTerms);      // 403 { error: 'terms', termsRequired } / x-terms-outdated
app.get('/api/me', async (req, res) => {
  const s = await auth.session(req, res); // { userId, payload, admin } | null
  if (!s?.admin) return void res.status(403).end(); // an admin-only route
});
app.use(auth.errorHandler);              // session errors → 401 (the browser SDK refreshes and retries)
```

### Hono

```ts
import { honoAuth } from '@awdlab/account/hono';

const auth = honoAuth(process.env, { product: 'recipes' });

app.use('/api/auth/*', auth.routes);
app.post('/api/account/:event', auth.hooks({ secret, onDeleteUser, onExportUser }));
app.use('/api/*', auth.requireTerms);
app.get('/api/me', async c => {
  const s = await auth.session(c); // { userId, payload } | null | a 401 Response to return as is
  if (s instanceof Response) return s;
});
```

Also there: `auth.handleOf(userId)` (the user's awdlab handle), `auth.emailOf(userId)` and `auth.requireEmail` (see
"Emails"), `auth.adminOf(userId)` (whether someone else, or a
request without a session, is an admin), `auth.userId(...)`, `auth.account` (legal links and
terms on the server). Framework-neutral pieces (`initServer`, `termsGate`, `handleAccountHook`) are in
`@awdlab/account/server`.

## Terms

The account app puts the accepted versions into the access token (`terms: { account: 2, recipes: 1 }`). Terms never
accepted block the API (403); an older accepted version lets requests through (the old version binds the user until
they accept the new one), and `checkTermsOnStart` sends them to accept at the next app start. Never redirect
mid-session: it would lose the user's work.

## Emails

Not every account has an email an app may write to: Discord logins can have an unverified one or none. The account app
keeps one **confirmed** email per user (verified by the provider at sign-in, or confirmed by the user on its `/email`
page by code, link or Google) and puts it in the user metadata.

```ts
const email = await auth.emailOf(userId);           // the confirmed address, or null
app.post('/api/lobby', auth.requireEmail, handler); // 401 signed out, 403 { error: 'email' } (EMAIL_REQUIRED) without one

// browser: before the user starts something that needs it (the app's own /me tells), or on the 403
if (await isEmailRequired(res)) location.assign(acc.emailUrl()); // back to this page once it is confirmed
```

In dev mode every dev user has `<id>@dev.test` (never delivered) except `dev-no-email` (`DEV_NO_EMAIL_ID`), who has none.

## Admins

The account app's `ADMIN_IDS` are the admins of every awdlab app: it puts `admin: true` into their access token and their
user metadata. Check the signed-in user with `session().admin` (the token, no lookup) and anyone else with
`auth.adminOf(userId)` (the metadata). Each app's session refresh re-reads the metadata, so a change reaches open
sessions within an hour. In dev mode the dev user `dev-admin` (`DEV_ADMIN_ID`) is the admin.

## Account hooks

The account app calls `<hooks>/user-deleted` and `<hooks>/user-export` (`POST`, `Authorization: Bearer <secret>`,
`{ userId }`), with `hooks` from the app's entry in its `GRANT_APPS`, e.g.
`"hooks": "https://planner.awdlab.dev/api/account"`. A user is only deleted from the account app once every app
confirmed. Both handlers must be safe to repeat.

## Messages

Email and Discord go through the account app, which holds the credentials (see its README, "Messages"). The app's
`GRANT_APPS` secret (its `GRANT_SECRET`) authenticates it:

```ts
import { sendMessage } from '@awdlab/account/server';

const msg = { url: setup.account.url, secret: env.GRANT_SECRET };
await sendMessage(msg, { via: 'email', to: { email }, subject, html, attachments: [{ filename: 'img.png', content: pngDataUrl, cid: '1' }] });
await sendMessage(msg, { via: 'discord', to: { userId }, subject: 'Your turn', text: url });
await sendMessage(msg, { via: 'discord', to: { admin: true }, text: 'ops: the backup failed' });
```

`to.userId` is resolved by the account app (confirmed email / Discord login); `to.email` (email only) and `to.admin` (discord
only). It waits for delivery and throws on failure (`err.code`: `unauthorized`, `bad-request`, `no-address`, `failed`);
nothing is queued, so the caller retries or logs. Unconfigured channels (local dev) resolve `{ logged: true }`.

## Publishing

Every push to the account repo's `main` that changes `packages/account` publishes it (`.github/workflows/publish-lib.yml`):
the version in `package.json` if npm doesn't have it yet (bump it for a minor/major, or a prerelease → dist-tag `next`),
otherwise the next patch.
