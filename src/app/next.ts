import { Router } from '@angular/router';
import { Me, getJson, returnTo } from './auth';
import { safeReturn } from './sites';

/** Signed in: pick a handle first if there is none, then back to the app (or the account page). */
export async function continueSignedIn(router: Router, me?: Me | null): Promise<void> {
  me ??= await getJson<Me>('/api/me');
  if (me && !me.handle) return void router.navigateByUrl('/handle');
  const back = safeReturn(returnTo.get(), location);
  returnTo.set(null);
  if (back) location.assign(back);
  else await router.navigateByUrl('/');
}
