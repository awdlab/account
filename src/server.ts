import { AngularNodeAppEngine, createNodeRequestHandler, isMainModule, writeResponseToNodeResponse } from '@angular/ssr/node';
import express, { Router } from 'express';
import { existsSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { adminIds, adoptGoogleEmails, adoptMetadataHandles, authRouter, syncAdmins } from './server/auth';
import { connectRouter } from './server/connect';
import { GrantStore, grantAppsFromEnv } from './server/grants';
import { openDeletions } from './server/deletions';
import { emailRouter } from './server/email';
import { openHandles } from './server/handles';
import { legalRouter, loadLegal } from './server/legal';
import { messagesRouter } from './server/messages';
import { storedGrants } from './server/stored-grants';
import { tokenBoxFromEnv } from './server/token-box';

// Local dev: config from a git-ignored `.env` (see `.env.example`); the container gets its env from compose.
if (process.env['NODE_ENV'] !== 'production' && existsSync('.env')) process.loadEnvFile('.env');

const browserDistFolder = join(import.meta.dirname, '../browser');
const app = express();
const angularApp = new AngularNodeAppEngine();
app.set('trust proxy', Number(process.env['TRUST_PROXY'] ?? 0));

// Built on first use, so `ng build` (route extraction) never needs SuperTokens or the db.
async function createApi(env: NodeJS.ProcessEnv): Promise<Router> {
  const dbPath = env['DB_PATH'] || './data/account.db';
  const handles = await openHandles(dbPath);
  // The db file is locked by this process, so backups run in here: `docker kill -s USR2 <container>` (the ops app)
  // writes `backup.db` next to the db, atomically via a temp file.
  process.on('SIGUSR2', () => {
    const dest = join(dirname(dbPath), 'backup.db');
    handles.backup(dest + '.tmp').then(() => rename(dest + '.tmp', dest)).catch(e => console.error('backup failed', e));
  });
  // Next to the db, but not in it: a restored backup must not take the log of later deletions back with it.
  const deletions = openDeletions(join(dirname(dbPath), 'deletions.jsonl'));
  const prune = () => deletions.prune().catch(e => console.error('pruning the deletions log failed', e));
  void prune();
  setInterval(prune, 86_400_000).unref();
  const apps = grantAppsFromEnv(env), legal = await loadLegal(env['LEGAL_DIR']);
  // Offline grants need the key (a malformed one throws here) and the Google client.
  const box = tokenBoxFromEnv(env), clientId = env['GOOGLE_CLIENT_ID'], clientSecret = env['GOOGLE_CLIENT_SECRET'];
  const stored = box && clientId && clientSecret ? storedGrants({ handles, box, clientId, clientSecret }) : null;
  const router = Router();
  const auth = authRouter(env, handles, apps, deletions, stored?.revokeAll); // initializes SuperTokens, which messages uses too
  // Before auth: its 16kb JSON parser on all of /api would answer 413 to mails with images (messages allows 8mb).
  const emailOf = async (id: string) => (await handles.email(id))?.email ?? null;
  router.use(messagesRouter(env, apps, { emailOf }));
  router.use(auth);
  router.use(emailRouter(env, handles));
  router.use(connectRouter(env, { store: new GrantStore(), apps, stored }));
  router.use(legalRouter(legal, env['APP_URL']!, handles));
  syncAdmins(adminIds(env)).then(n => n && console.log(`synced the admin flag of ${n} user(s)`), e => console.error('syncing admins failed', e));
  adoptMetadataHandles(handles).then(n => n && console.log(`adopted ${n} handle(s) from user metadata`), e => console.error('adopting handles failed', e));
  adoptGoogleEmails(handles).then(n => n && console.log(`confirmed the Google email of ${n} user(s)`), e => console.error('adopting Google emails failed', e));
  return router;
}
let api: Promise<Router> | undefined;
const getApi = () => (api ??= createApi(process.env).catch(e => ((api = undefined), Promise.reject(e))));
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/')) return next();
  getApi().then(r => r(req, res, next), next);
});

// The Impressum carries the operator's home address: keep it out of search engines.
app.use('/impressum', (_req, res, next) => (res.set('x-robots-tag', 'noindex'), next()));

app.use(express.static(browserDistFolder, { maxAge: '1y', index: false, redirect: false }));

app.use((req, res, next) => {
  angularApp.handle(req).then(response => (response ? writeResponseToNodeResponse(response, res) : next())).catch(next);
});

if (isMainModule(import.meta.url) || process.env['pm_id']) {
  const port = process.env['PORT'] || 4000;
  // Fail fast on missing config before accepting requests.
  getApi().then(() => {
    const server = app.listen(port, error => {
      if (error) throw error;
      console.log(`Node Express server listening on http://localhost:${port}`);
    });
    const stop = () => server.close(() => process.exit(0));
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  });
}

export const reqHandler = createNodeRequestHandler(app);
