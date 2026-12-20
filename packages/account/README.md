# @awdlab/account

What an awdlab app needs from the [awdlab account app](https://github.com/awdlab/account): sign-in links, the
operator's legal links (Impressum, privacy notice, terms), the terms check and the account hooks (deletion, data
export). No dependencies.

```
pnpm add @awdlab/account
```

The account instance decides everything: an app only knows its URL and its own id. On a self-hosted instance without
legal texts there are no links and nothing to accept.

```ts
import { account } from '@awdlab/account';

export const acc = account({ url: 'https://account.awdlab.dev', product: 'recipes' });
```

## Browser

```ts
// once, at app start (before routing), with the SuperTokens session's payload:
const payload = await Session.getAccessTokenPayloadSecurely().catch(() => null);
if (payload && (await acc.checkTermsOnStart(payload))) return; // on its way to the terms page

// sign-in, footer
location.assign(acc.loginUrl(location.href));
const links = await acc.links(); // [{ label: 'Impressum' | 'Privacy' | 'Terms', href }], only what is set up
```

`checkTermsOnStart` redirects only at start, never later: a redirect in the middle of something loses the user's work.

## Server

`acc.terms(payload)` → `{ missing, outdated }`. Block only what was never accepted; outdated terms still let requests
through (the old version binds the user until they accept the new one at the next start).

```ts
// Express (Hono: the same with c.json / c.header)
const { missing, outdated } = await acc.terms(session.getAccessTokenPayload());
if (missing.length) return res.status(403).json({ error: 'terms', termsRequired: missing });
if (outdated.length) res.set('x-terms-outdated', outdated.join(','));
```

`/api/legal` is cached (5 minutes) and fails open: if the account app is down, nothing is blocked.

## Account hooks

The account app calls `<hooks>/user-deleted` and `<hooks>/user-export` when a user deletes their account or downloads
their data. `hooks` is the app's entry in the account app's `GRANT_APPS` (e.g. `https://recipes.awdlab.dev/api/account`);
the secret is the same one the app redeems grants with.

```ts
import { handleAccountHook } from '@awdlab/account/server';

const hooks = {
  secret: process.env.GRANT_SECRET!,
  onDeleteUser: async userId => db.deleteUser(userId), // everything; safe to repeat; throw if it failed
  onExportUser: async userId => db.exportUser(userId), // a JSON object
};

// Express
app.post('/api/account/:event', express.json(), async (req, res) => {
  const r = await handleAccountHook({ event: req.params.event, authorization: req.headers.authorization, body: req.body }, hooks);
  res.status(r.status).json(r.body);
});

// Hono
app.post('/api/account/:event', async c => {
  const r = await handleAccountHook({ event: c.req.param('event'), authorization: c.req.header('authorization'), body: await c.req.json().catch(() => null) }, hooks);
  return c.json(r.body, r.status as 200);
});
```

Keep these routes out of session middleware and CSRF checks: the caller is the account server, authenticated by the
secret.
