import { Component, afterNextRender, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { JigButton } from '@awdlab/jig/button';
import { JigInput } from '@awdlab/jig/input';
import { JigInputField } from '@awdlab/jig/input-field';
import { getJson, sendJson } from './auth';
import { Notice } from './notice';

const MESSAGES: Record<string, string> = {
  'not-lost': "No lost account has that handle. It may belong to an active account or have been restored already.",
  details: 'Tell us a bit more (at least 20 characters).',
};

/** `/recover?handle=<old handle>`: ask for an account lost in the 2026-12 incident back. */
@Component({
  selector: 'app-recover',
  imports: [JigButton, JigInput, JigInputField, RouterLink],
  styles: `
    form { display: grid; gap: .75rem; }
    textarea { min-height: 9rem; resize: vertical; }
    button { justify-self: end; }
    ul { margin: 0 0 1.25rem; padding-left: 1.2rem; color: var(--aw-muted); }
    .error { margin: 0; color: var(--aw-deep); font-weight: 600; }
    .error:empty { display: none; }
  `,
  template: `
    <h1>Get your account back</h1>
    @switch (state()) {
      @case ('loading') { <p class="muted" role="status">One moment…</p> }
      @case ('signed-out') {
        <p class="muted">Sign in first: that creates your new account. Then come back here to ask for your old one.</p>
        <a jigButton kind="primary" routerLink="/login">Sign in</a>
      }
      @case ('sent') {
        <p role="status">Thanks, your request is in. We'll check it and link your old account to this sign-in. You'll have to
          sign in once more after that.</p>
        <a jigButton kind="secondary" routerLink="/">Your account</a>
      }
      @default {
        <p class="muted">Tell us which account was yours. We check every request by hand, so the more you tell us, the
          faster it goes. Helpful details:</p>
        <ul>
          <li>the email and sign-in (Google, Discord, GitHub) you used</li>
          <li>roughly when you signed up</li>
          <li>things only you would know: levels you made, scores, people you follow</li>
        </ul>
        <form (submit)="send($event)" novalidate>
          <jig-input-field label="Your old handle" labelKind="on">
            <input jigInput id="old-handle" autocapitalize="none" spellcheck="false" maxlength="21"
              [value]="handle()" (valueChange)="handle.set(($event ?? '').toLowerCase()); error.set('')" />
          </jig-input-field>
          <jig-input-field label="Details" labelKind="on">
            <textarea jigInput id="details" maxlength="4000" [value]="details()"
              (valueChange)="details.set($event ?? ''); error.set('')"></textarea>
          </jig-input-field>
          <p class="error" role="alert">{{ error() }}</p>
          <button jigButton kind="primary" type="submit" [disabled]="busy()">Send request</button>
        </form>
      }
    }
  `,
})
export class Recover {
  private readonly query = inject(ActivatedRoute).snapshot.queryParamMap;
  private readonly notice = inject(Notice);
  protected readonly state = signal<'loading' | 'signed-out' | 'form' | 'sent'>('loading');
  protected readonly handle = signal('');
  protected readonly details = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);

  constructor() {
    this.handle.set(this.query.get('handle') ?? '');
    afterNextRender(async () => this.state.set((await getJson('/api/me')) ? 'form' : 'signed-out'));
  }

  protected async send(e: Event) {
    e.preventDefault();
    if (!this.handle().trim()) return this.error.set('Enter the handle your old account had.');
    if (this.details().trim().length < 20) return this.error.set(MESSAGES['details']);
    this.busy.set(true);
    const code = await sendJson('POST', '/api/recovery', { oldHandle: this.handle(), details: this.details() }).catch(() => 'network');
    this.busy.set(false);
    if (code) return this.error.set(MESSAGES[code] ?? "Couldn't send your request. Try again.");
    this.notice.recovery.set({ oldHandle: this.handle().trim().replace(/^@/, ''), status: 'open' });
    this.state.set('sent');
  }
}
