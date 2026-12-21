import { Component, DestroyRef, afterNextRender, inject, signal, viewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { JigButton } from '@awdlab/jig/button';
import { JigInput } from '@awdlab/jig/input';
import { JigInputField } from '@awdlab/jig/input-field';
import { JigOtp } from '@awdlab/jig/otp';
import { getJson, rememberReturn, returnHost, returnTo, sendJson, startGoogleEmail } from './auth';
import { continueSignedIn } from './next';
import { Notice } from './notice';

interface EmailState { email: string | null; source: string | null; pending: string | null; suggested: string | null; google: boolean }

const MESSAGES: Record<string, string> = {
  invalid: "That doesn't look like an email address.",
  wait: 'We just sent a mail. Wait a minute before asking for another.',
  wrong: "That code isn't right. Check the mail and try again.",
  expired: 'That code ran out. Send a new one.',
  failed: "Couldn't send the mail. Check the address and try again.",
};

/**
 * `/email?return=<app url>&product=<id>`: apps send users here when they need an email for them (`emailUrl` in
 * @awdlab/account). Confirm one by code or link, or take the Google account's. Already confirmed and sent by an app →
 * straight back. `?change=1` (from the account page) changes it. `?token=…` is the link from the mail.
 */
@Component({
  selector: 'app-email',
  imports: [JigButton, JigInput, JigInputField, JigOtp],
  styles: `
    form { display: grid; gap: .75rem; margin: 1.25rem 0; }
    form button { justify-self: end; min-width: 7rem; }
    .row { display: flex; flex-wrap: wrap; gap: .75rem; justify-content: space-between; align-items: center; }
    .or { margin: 1.5rem 0 .75rem; color: var(--aw-muted); }
  `,
  template: `
    <h1>Your email</h1>
    @if (confirmedBy() === 'link') {
      <p role="status">Thanks, your email is confirmed. You can close this tab.</p>
    } @else if (state(); as s) {
      @if (s.email) {
        <p class="muted">Confirmed: <strong>{{ s.email }}</strong>. Apps send their mails there.</p>
      } @else {
        <p class="muted">{{ host() ? host() + ' needs' : 'Apps need' }} an email address to send you mails, e.g. about your projects.
          We only use it for that, and you can change it here any time.</p>
      }
      @if (s.pending) {
        <form (submit)="$event.preventDefault(); verify()" novalidate>
          <p>We sent a code to <strong>{{ s.pending }}</strong>. Type it here, or open the link in the mail.</p>
          <jig-otp id="code" label="Code" integerOnly [value]="code()" (valueChange)="code.set($event)" (completed)="verify()" />
          <div class="row">
            <button jigButton kind="link" type="button" [disabled]="busy()" (click)="state.set({ ...s, pending: null })">Use another address</button>
            <button jigButton kind="primary" type="submit" [disabled]="busy() || code()?.length !== 6">Confirm</button>
          </div>
        </form>
      } @else {
        <form (submit)="send($event)" novalidate>
          <jig-input-field label="Email" labelKind="on">
            <input jigInput id="email" type="email" autocomplete="email" maxlength="254" [value]="address()" (valueChange)="address.set($event ?? '')" />
          </jig-input-field>
          <button jigButton [kind]="s.email ? 'secondary' : 'primary'" type="submit" [disabled]="busy() || !address().trim()">Send a code</button>
        </form>
        @if (s.google) {
          <p class="or">Or take the address of your Google account, no code needed:</p>
          <button jigButton type="button" [disabled]="busy()" (click)="google()">Use my Google address</button>
        }
      }
      @if (s.email && host()) { <p><a jigButton kind="link" [href]="back()">Back to {{ host() }}</a></p> }
    } @else {
      <p class="muted" role="status">One moment…</p>
    }
  `,
})
export class Email {
  private readonly query = inject(ActivatedRoute).snapshot.queryParamMap;
  private readonly router = inject(Router);
  private readonly notice = inject(Notice);
  protected readonly state = signal<EmailState | null>(null);
  protected readonly address = signal('');
  protected readonly code = signal<string | null>(null);
  private readonly otp = viewChild(JigOtp);
  protected readonly busy = signal(false);
  protected readonly host = signal<string | null>(null);
  protected readonly back = signal('');
  protected readonly confirmedBy = signal<'link' | null>(null);

  constructor() {
    // While a code is out, the link may be opened elsewhere (the phone): notice it here and go on.
    const poll = setInterval(() => void (this.state()?.pending && this.load(true)), 4000);
    inject(DestroyRef).onDestroy(() => clearInterval(poll));
    afterNextRender(async () => {
      rememberReturn(this.query);
      this.host.set(returnHost());
      this.back.set(returnTo.get() ?? '');
      const token = this.query.get('token');
      if (token) return this.byLink(token);
      await this.load();
    });
  }

  private async load(polling = false) {
    const s = await getJson<EmailState>('/api/email');
    if (!s) return void (polling || this.router.navigateByUrl('/login'));
    // an app sent the user here, and they have one (now): back to it
    if (s.email && returnTo.get() && !this.query.has('change')) return continueSignedIn(this.router);
    if (polling && s.pending) return;
    this.state.set(s);
    if (!this.address()) this.address.set(s.email ?? s.suggested ?? '');
  }

  private async byLink(token: string) {
    const code = await sendJson('POST', '/api/email/verify', { token }).catch(() => 'network');
    if (code) {
      this.notice.error.set(code === 'expired' ? 'That link ran out or was used already. Ask for a new code.' : "Couldn't confirm that. Try again.");
      return this.load();
    }
    this.notice.error.set('');
    const s = await getJson<EmailState>('/api/email');
    if (!s) return this.confirmedBy.set('link'); // another browser, no session: nothing more to do here
    if (returnTo.get()) return continueSignedIn(this.router);
    this.state.set(s);
  }

  protected async send(e: Event) {
    e.preventDefault();
    await this.run(() => sendJson('POST', '/api/email', { email: this.address().trim() }), () => this.load());
  }

  /** Runs by itself once the last digit is in. A refused code is cleared: correcting it digit by digit would use up the tries. */
  protected async verify() {
    const code = this.code();
    if (this.busy() || code?.length !== 6) return;
    await this.run(() => sendJson('POST', '/api/email/verify', { code }).then(error => {
      if (error === 'wrong' || error === 'expired') this.otp()?.clearValue(); // and back to the first box
      return error;
    }), async () => {
      this.code.set(null);
      if (returnTo.get()) return continueSignedIn(this.router);
      await this.load();
    });
  }

  protected async google() {
    this.busy.set(true);
    try {
      await startGoogleEmail();
    } catch {
      this.busy.set(false);
      this.notice.error.set("Google isn't available right now. Send a code instead.");
    }
  }

  private async run(call: () => Promise<string | null>, then: () => Promise<unknown>) {
    this.busy.set(true);
    const code = await call().catch(() => 'network');
    this.busy.set(false);
    if (code) return this.notice.error.set(MESSAGES[code] ?? "Couldn't do that. Try again in a minute.");
    this.notice.error.set('');
    await then();
  }
}
