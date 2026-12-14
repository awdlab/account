import { Component, afterNextRender, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { PROVIDERS, ProviderId, returnTo, startLogin, superTokens } from './auth';
import { Notice } from './notice';
import { ProviderButtons } from './provider-buttons';
import { safeReturn } from './sites';

/**
 * `/login?return=<app url>&provider=<id>`. Already signed in → straight back to the app (that is the single sign-on).
 * With a provider → straight to it. Otherwise the provider buttons.
 */
@Component({
  selector: 'app-login',
  imports: [ProviderButtons],
  template: `
    <h1>Sign in to awdlab</h1>
    @if (ready()) {
      <p>One account for every awdlab app.</p>
      <app-provider-buttons />
    } @else {
      <p role="status">One moment…</p>
    }
  `,
})
export class Login {
  private readonly query = inject(ActivatedRoute).snapshot.queryParamMap;
  private readonly notice = inject(Notice);
  protected readonly ready = signal(false);

  constructor() {
    afterNextRender(async () => {
      const back = safeReturn(this.query.get('return'), location);
      if (this.query.has('return')) returnTo.set(back);
      const { Session } = await superTokens();
      if (back && (await Session.doesSessionExist())) return location.assign(back);
      const provider = this.query.get('provider');
      if (PROVIDERS.some(p => p.id === provider)) {
        try {
          return await startLogin(provider as ProviderId);
        } catch {
          this.notice.error.set("Sign-in isn't available right now. Please try again later.");
        }
      }
      this.ready.set(true);
    });
  }
}
