import { AngularNodeAppEngine, createNodeRequestHandler, isMainModule, writeResponseToNodeResponse } from '@angular/ssr/node';
import express, { Router } from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { authRouter } from './server/auth';

// Local dev: config from a git-ignored `.env` (see `.env.example`); the container gets its env from compose.
if (process.env['NODE_ENV'] !== 'production' && existsSync('.env')) process.loadEnvFile('.env');

const browserDistFolder = join(import.meta.dirname, '../browser');
const app = express();
const angularApp = new AngularNodeAppEngine();
app.set('trust proxy', Number(process.env['TRUST_PROXY'] ?? 0));

// Built on first use, so `ng build` (route extraction) never needs SuperTokens.
let api: Router | undefined;
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/')) return next();
  try {
    (api ??= authRouter(process.env))(req, res, next);
  } catch (e) {
    next(e);
  }
});

app.use(express.static(browserDistFolder, { maxAge: '1y', index: false, redirect: false }));

app.use((req, res, next) => {
  angularApp.handle(req).then(response => (response ? writeResponseToNodeResponse(response, res) : next())).catch(next);
});

if (isMainModule(import.meta.url) || process.env['pm_id']) {
  api = authRouter(process.env); // fail fast on missing config
  const port = process.env['PORT'] || 4000;
  const server = app.listen(port, error => {
    if (error) throw error;
    console.log(`Node Express server listening on http://localhost:${port}`);
  });
  const stop = () => server.close(() => process.exit(0));
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

export const reqHandler = createNodeRequestHandler(app);
