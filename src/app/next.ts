import { Router } from '@angular/router';
import { Me, getJson, product, returnTo } from './auth';
import { safeReturn } from './sites';

/**
 * Signed in: accept the terms still missing (the account's, and the app's the user came from), pick a handle if there
 * is none, then back to the app (or the account page). The terms check fails open: the apps enforce it themselves.
 */
export async function continueSignedIn(router: Router, me?: Me | null): Promise<void> {
  const terms = await getJson<{ missing: unknown[] }>(`/api/terms?product=${encodeURIComponent(product.get() ?? '')}`);
  if (terms?.missing.length) return void router.navigateByUrl('/terms');
  me ??= await getJson<Me>('/api/me');
  if (me && !me.handle) return void router.navigateByUrl('/handle');
  const back = safeReturn(returnTo.get(), location);
  returnTo.set(null);
  product.set(null);
  if (back) location.assign(back);
  else await router.navigateByUrl('/');
}
