import { Component, afterNextRender, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { JigButton } from '@awdlab/jig/button';
import { superTokens } from './auth';
import { continueSignedIn } from './next';
import { Notice } from './notice';

@Component({
  selector: 'app-callback',
  imports: [JigButton, RouterLink],
  template: `
    <h1>Signing in</h1>
    @if (failed()) {
      <p class="muted">The sign-in didn't go through.</p>
      <a jigButton kind="primary" routerLink="/login">Try again</a>
    } @else {
      <p class="muted" role="status">One moment…</p>
    }
  `,
})
export class Callback {
  private readonly router = inject(Router);
  private readonly notice = inject(Notice);
  protected readonly failed = signal(false);

  constructor() {
    afterNextRender(async () => {
      try {
        const { ThirdParty } = await superTokens();
        const res = await ThirdParty.signInAndUp();
        if (res.status !== 'OK') throw new Error(res.status);
      } catch (e) {
        console.error('sign-in failed', e);
        this.notice.error.set(e instanceof Error && e.message === 'NO_EMAIL_GIVEN_BY_PROVIDER'
          ? 'That account has no email address. Pick another sign-in method.' : '');
        this.failed.set(true);
        return;
      }
      await continueSignedIn(this.router);
    });
  }
}
