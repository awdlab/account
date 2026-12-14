import { Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import { Me } from './auth';
import { HandleForm } from './handle-form';
import { continueSignedIn } from './next';

/** After the first sign-in: every awdlab account has a handle before it goes back to an app. */
@Component({
  selector: 'app-handle',
  imports: [HandleForm],
  template: `
    <h1>Pick your handle</h1>
    <p class="muted">It's how people find you in every awdlab app. You can change it later.</p>
    <app-handle-form action="Continue" kind="primary" (saved)="done($event)" />
  `,
})
export class Handle {
  private readonly router = inject(Router);

  protected done(handle: string) {
    void continueSignedIn(this.router, { handle } as Me);
  }
}
