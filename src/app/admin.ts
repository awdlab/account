import { Component, afterNextRender, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { JigButton } from '@awdlab/jig/button';
import { sendJson, superTokens } from './auth';

interface Request {
  id: number; userId: string; oldHandle: string; details: string; createdAt: number;
  /** The lost account's user id; null once it is no longer lost (restored to someone, or never existed). */
  oldUserId: string | null;
  handle: string | null; emails: string[]; providers: string[]; signedUp: number | null;
}

/** `/admin`: recovery requests for accounts lost in the 2026-12 incident. Only for ADMIN_IDS. */
@Component({
  selector: 'app-admin',
  imports: [JigButton, RouterLink],
  styles: `
    article { border-top: 1px solid #0002; padding: 1rem 0; }
    h2 { font-size: 1.15rem; margin: 0 0 .5rem; }
    dl { display: grid; grid-template-columns: auto 1fr; gap: .2rem .75rem; margin: 0 0 .75rem; font-size: .9rem; }
    dt { color: var(--aw-muted); }
    dd { margin: 0; overflow-wrap: anywhere; }
    blockquote { margin: 0 0 .75rem; padding: .5rem .75rem; background: #0000000a; border-radius: 8px; white-space: pre-wrap; overflow-wrap: anywhere; }
    .actions { display: flex; gap: .75rem; justify-content: flex-end; }
    .warn { color: var(--aw-deep); font-weight: 600; }
  `,
  template: `
    <h1>Recovery requests</h1>
    @switch (state()) {
      @case ('loading') { <p class="muted" role="status">One moment…</p> }
      @case ('forbidden') {
        <p class="muted">This page is for admins. Sign in with an admin account.</p>
        <a jigButton kind="primary" routerLink="/login">Sign in</a>
      }
      @default {
        @for (q of requests(); track q.id) {
          <article>
            <h2>&#64;{{ q.oldHandle }} <span class="muted">#{{ q.id }} · {{ date(q.createdAt) }}</span></h2>
            <blockquote>{{ q.details }}</blockquote>
            <dl>
              <dt>Requester</dt><dd>{{ q.emails.join(', ') || 'no email' }} via {{ q.providers.join(', ') || '?' }}</dd>
              <dt>Their handle</dt><dd>{{ q.handle ? '@' + q.handle : 'none yet' }}</dd>
              <dt>Signed up</dt><dd>{{ q.signedUp ? date(q.signedUp) : '?' }}</dd>
              <dt>New id</dt><dd>{{ q.userId }}</dd>
              <dt>Old id</dt><dd>{{ q.oldUserId ?? '—' }}</dd>
            </dl>
            @if (!q.oldUserId) { <p class="warn">&#64;{{ q.oldHandle }} is not a lost account (any more). Reject this.</p> }
            <div class="actions">
              <button jigButton kind="link" type="button" [disabled]="busy()" (click)="decide(q, 'reject')">Reject</button>
              <button jigButton kind="primary" type="button" [disabled]="busy() || !q.oldUserId" (click)="decide(q, 'approve')">
                Link old account</button>
            </div>
          </article>
        } @empty {
          <p class="muted">No open requests.</p>
        }
        @if (error()) { <p class="warn" role="alert">{{ error() }}</p> }
      }
    }
  `,
})
export class Admin {
  protected readonly state = signal<'loading' | 'forbidden' | 'list'>('loading');
  protected readonly requests = signal<Request[]>([]);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly date = (t: number) => new Date(t).toLocaleString();

  constructor() {
    afterNextRender(() => this.load());
  }

  private async load() {
    await superTokens();
    const res = await fetch('/api/admin/requests', { credentials: 'include' });
    if (!res.ok) return this.state.set('forbidden');
    this.requests.set(await res.json());
    this.state.set('list');
  }

  protected async decide(q: Request, action: 'approve' | 'reject') {
    const question = action === 'approve'
      ? `Link @${q.oldHandle} (old id ${q.oldUserId}) to ${q.emails.join(', ') || q.userId}? They get the old account's data and handle. This can't be undone here.`
      : `Reject the request for @${q.oldHandle}?`;
    if (!confirm(question)) return;
    this.busy.set(true);
    const code = await sendJson('POST', `/api/admin/requests/${q.id}/${action}`).catch(() => 'network');
    this.busy.set(false);
    this.error.set(code ? `That didn't work: ${code}` : '');
    await this.load();
  }
}
