import { Component, afterNextRender, inject, signal } from '@angular/core';
import { JigButton } from '@awdlab/jig/button';
import { Me, getJson, superTokens } from './auth';
import { Notice } from './notice';
import { ProviderButtons } from './provider-buttons';

@Component({
  selector: 'app-home',
  imports: [JigButton, ProviderButtons],
  styles: `dl { display: grid; grid-template-columns: auto 1fr; gap: .5rem 1rem; margin: 0 0 1.5rem; } dd { margin: 0; }`,
  template: `
    @switch (state()) {
      @case ('loading') { <h1>Your awdlab account</h1><p role="status">Loading…</p> }
      @case ('out') {
        <h1>Sign in to awdlab</h1>
        <p>One account for every awdlab app.</p>
        <app-provider-buttons />
      }
      @case ('in') {
        <h1>Your awdlab account</h1>
        <dl>
          <dt>Email</dt><dd>{{ me()?.emails?.join(', ') || '—' }}</dd>
          <dt>Signed in with</dt><dd>{{ me()?.providers?.join(', ') || '—' }}</dd>
        </dl>
        <button jigButton kind="secondary" type="button" (click)="signOut()">Sign out of all awdlab apps</button>
      }
    }
  `,
})
export class Home {
  private readonly notice = inject(Notice);
  protected readonly me = signal<Me | null>(null);
  protected readonly state = signal<'loading' | 'in' | 'out'>('loading');

  constructor() {
    afterNextRender(() => this.load());
  }

  private async load() {
    const me = await getJson<Me>('/api/me');
    this.me.set(me);
    this.state.set(me ? 'in' : 'out');
  }

  protected async signOut() {
    try {
      await (await superTokens()).Session.signOut();
      await this.load();
    } catch {
      this.notice.error.set("Couldn't sign out. Please try again.");
    }
  }
}
