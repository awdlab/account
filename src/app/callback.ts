import { Component, afterNextRender, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { JigButton } from '@awdlab/jig/button';
import { returnTo, superTokens } from './auth';
import { Notice } from './notice';
import { safeReturn } from './sites';

@Component({
  selector: 'app-callback',
  imports: [JigButton, RouterLink],
  template: `
    <h1>Signing in</h1>
    @if (failed()) {
      <a jigButton kind="primary" routerLink="/login">Try again</a>
    } @else {
      <p role="status">Signing you in…</p>
    }
  `,
})
export class Callback {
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
        this.notice.error.set("Sign-in didn't work.");
        this.failed.set(true);
        return;
      }
      const back = safeReturn(returnTo.get(), location);
      returnTo.set(null);
      location.assign(back ?? '/');
    });
  }
}
