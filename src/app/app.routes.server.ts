import { RenderMode, ServerRoute } from '@angular/ssr';

/** Everything depends on the session cookie, so the browser renders it. */
export const serverRoutes: ServerRoute[] = [{ path: '**', renderMode: RenderMode.Client }];
