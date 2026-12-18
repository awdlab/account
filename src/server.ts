import { AngularNodeAppEngine, createNodeRequestHandler, isMainModule, writeResponseToNodeResponse } from '@angular/ssr/node';
import express, { Router } from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { adoptMetadataHandles, authRouter } from './server/auth';
import { connectRouter } from './server/connect';
import { GrantStore, grantAppsFromEnv } from './server/grants';
import { openHandles } from './server/handles';

// Local dev: config from a git-ignored `.env` (see `.env.example`); the container gets its env from compose.
if (process.env['NODE_ENV'] !== 'production' && existsSync('.env')) process.loadEnvFile('.env');

const browserDistFolder = join(import.meta.dirname, '../browser');
const app = express();
const angularApp = new AngularNodeAppEngine();
app.set('trust proxy', Number(process.env['TRUST_PROXY'] ?? 0));

// Built on first use, so `ng build` (route extraction) never needs SuperTokens or the db.
async function createApi(env: NodeJS.ProcessEnv): Promise<Router> {
  const handles = await openHandles(env['DB_PATH'] || './data/account.db');
  const router = Router();
  router.use(authRouter(env, handles));
  router.use(connectRouter(env, { store: new GrantStore(), apps: grantAppsFromEnv(env) }));
  adoptMetadataHandles(handles).then(n => n && console.log(`adopted ${n} handle(s) from user metadata`), e => console.error('adopting handles failed', e));
  return router;
}
let api: Promise<Router> | undefined;
const getApi = () => (api ??= createApi(process.env).catch(e => ((api = undefined), Promise.reject(e))));
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/')) return next();
  getApi().then(r => r(req, res, next), next);
});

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
