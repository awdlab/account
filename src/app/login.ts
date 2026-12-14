import { Component, afterNextRender, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { PROVIDERS, ProviderId, returnHost, returnTo, startLogin, superTokens } from './auth';
import { continueSignedIn } from './next';
import { Notice } from './notice';
import { ProviderButtons } from './provider-buttons';
import { safeReturn } from './sites';

/**
 * `/login?return=<app url>`. Already signed in → straight on (that is the single sign-on). Otherwise the sign-in
 * methods. `provider=<id>` skips the list (frame still sends it).
 */
@Component({
  selector: 'app-login',
  imports: [ProviderButtons],
  template: `
    <h1>Sign in</h1>
    @if (ready()) {
      <p class="muted">{{ host() ? 'Continue to ' + host() + ' with your awdlab account.' : 'One account for every awdlab app.' }}</p>
      <app-provider-buttons />
    } @else {
      <p class="muted" role="status">One moment…</p>
    }
  `,
})
export class Login {
  private readonly query = inject(ActivatedRoute).snapshot.queryParamMap;
  private readonly router = inject(Router);
  private readonly notice = inject(Notice);
  protected readonly ready = signal(false);
  protected readonly host = signal<string | null>(null);

  constructor() {
    afterNextRender(async () => {
      if (this.query.has('return')) returnTo.set(safeReturn(this.query.get('return'), location));
      this.host.set(returnHost());
      const { Session } = await superTokens();
      if (await Session.doesSessionExist()) return continueSignedIn(this.router);
      const provider = this.query.get('provider');
      if (PROVIDERS.some(p => p.id === provider)) {
        try {
          return await startLogin(provider as ProviderId);
        } catch {
          this.notice.error.set("Sign-in isn't available right now. Try again in a minute.");
        }
      }
      this.ready.set(true);
    });
  }
}
