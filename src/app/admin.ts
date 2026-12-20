import { Component, afterNextRender, computed, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { JigButton } from '@awdlab/jig/button';
import { download, sendJson, superTokens } from './auth';

interface Request {
  id: number; userId: string; oldHandle: string; details: string; createdAt: number;
  /** The lost account's user id; null once it is no longer lost (restored to someone, or never existed). */
  oldUserId: string | null;
  handle: string | null; emails: string[]; providers: string[]; signedUp: number | null;
}

interface Account {
  id: string; handle: string | null; emails: string[]; providers: string[];
  signedUp: number | null; lastLogin: number | null;
  /** live: a normal user; recovered: linked to a lost user id; lost: only its handle is left (2026-12 incident). */
  status: 'live' | 'recovered' | 'lost';
}

const ERRORS: Record<string, string> = {
  taken: 'Someone else has that handle.', invalid: 'Use 3 to 20 lowercase letters, digits or underscores.',
  blocked: "That handle isn't allowed.", self: "You can't delete your own account here.",
  'already-linked': 'That account is already linked to an old one.', 'not-lost': 'That account is not lost (any more).',
  'no-user': 'No such account.', apps: "Some apps couldn't delete the user's data: nothing else was deleted. Try again later.",
};

/** `/admin`: recovery requests for accounts lost in the 2026-12 incident, and every account. Only for ADMIN_IDS. */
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
    section { margin-top: 2.5rem; }
    .tools { display: flex; flex-wrap: wrap; gap: .5rem 1rem; align-items: center; margin-bottom: .75rem; }
    .tools input, .tools select, td input {
      font: inherit; color: inherit; padding: .35rem .6rem; border: 1px solid #0003; border-radius: 8px; background: #fff;
    }
    .tools input { flex: 1 1 14rem; }
    .scroll { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: .9rem; }
    th { text-align: left; font-weight: 600; color: var(--aw-muted); white-space: nowrap; }
    th, td { padding: .5rem .5rem; border-top: 1px solid #0002; vertical-align: top; }
    td.when { white-space: nowrap; font-variant-numeric: tabular-nums; }
    td.row-actions { white-space: nowrap; text-align: right; }
    td.row-actions button + button { margin-left: .75rem; }
    td input { width: 10rem; padding: .2rem .4rem; }
    .id { display: block; font-size: .75rem; color: var(--aw-muted); font-family: ui-monospace, monospace; overflow-wrap: anywhere; }
    .tag { display: inline-block; padding: .05rem .5rem; border-radius: 99px; font-size: .8rem; font-weight: 600; }
    .tag.live { background: #0000000d; }
    .tag.recovered { background: #d9f5e3; color: #0d5a2b; }
    .tag.lost { background: #ffe0e7; color: var(--aw-deep); }
  `,
  template: `
    <h1>Admin</h1>
    @switch (state()) {
      @case ('loading') { <p class="muted" role="status">One moment…</p> }
      @case ('forbidden') {
        <p class="muted">This page is for admins. Sign in with an admin account.</p>
        <a jigButton kind="primary" routerLink="/login">Sign in</a>
      }
      @default {
        <h2>Recovery requests</h2>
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

        <section aria-labelledby="accounts">
          <h2 id="accounts">Accounts</h2>
          <p class="muted">{{ accounts().length }} in all · {{ count('live') }} live · {{ count('recovered') }} recovered ·
            {{ count('lost') }} lost. Last sign-ins are tracked from this release on.</p>
          <div class="tools">
            <input type="search" placeholder="Handle, email or id" aria-label="Search accounts"
              [value]="query()" (input)="query.set($any($event.target).value)" />
            <select aria-label="Status" [value]="status()" (change)="status.set($any($event.target).value)">
              <option value="">Any status</option><option value="live">Live</option>
              <option value="recovered">Recovered</option><option value="lost">Lost</option>
            </select>
          </div>
          <div class="scroll">
            <table>
              <thead><tr><th>Handle</th><th>Email · sign-in</th><th>Status</th><th>Signed up</th><th>Last sign-in</th><th></th></tr></thead>
              <tbody>
                @for (a of shown(); track a.id) {
                  <tr>
                    <td>
                      @if (editing() === a.id) {
                        <form (submit)="saveHandle($event, a)">
                          <input [value]="draft()" (input)="draft.set($any($event.target).value.toLowerCase())" maxlength="20"
                            aria-label="New handle" autocapitalize="none" spellcheck="false" />
                        </form>
                      } @else {
                        {{ a.handle ? '@' + a.handle : '—' }}
                      }
                      <span class="id">{{ a.id }}</span>
                    </td>
                    <td>{{ a.emails.join(', ') || '—' }}<br /><span class="muted">{{ a.providers.join(', ') }}</span></td>
                    <td><span class="tag" [class]="a.status">{{ a.status }}</span></td>
                    <td class="when">{{ day(a.signedUp) }}</td>
                    <td class="when">{{ day(a.lastLogin) }}</td>
                    <td class="row-actions">
                      @if (editing() === a.id) {
                        <button jigButton kind="link" type="button" (click)="editing.set(null)">Cancel</button>
                        <button jigButton kind="primary" type="button" [disabled]="busy()" (click)="saveHandle($event, a)">Save</button>
                      } @else {
                        @if (a.status === 'lost') {
                          <button jigButton kind="link" type="button" [disabled]="busy()" (click)="link(a)">Link…</button>
                        } @else {
                          <button jigButton kind="link" type="button" [disabled]="busy()" (click)="edit(a)">Edit</button>
                        }
                        <button jigButton kind="link" type="button" [disabled]="busy()" (click)="exportData(a)">Export</button>
                        <button jigButton kind="link" type="button" [disabled]="busy()" (click)="remove(a)">Delete</button>
                      }
                    </td>
                  </tr>
                } @empty {
                  <tr><td colspan="6" class="muted">No accounts match.</td></tr>
                }
              </tbody>
            </table>
          </div>
        </section>

        <section aria-labelledby="deletions-title" id="deletions">
          <h2 id="deletions-title">Deletions</h2>
          <p class="muted">
            Accounts deleted in the last 90 days, by user id only. After a backup is restored, those deleted since that backup
            are back in the restored data: re-delete them (every app's hooks run again).
            @if (since()) { Showing deletions since {{ day(since()) }}. <a routerLink="/admin" fragment="deletions" (click)="since.set(0)">Show all</a> }
          </p>
          @if (deletions().length) {
            <p><button jigButton type="button" [disabled]="busy()" (click)="redeleteAll()">Re-delete all {{ deletions().length }} shown</button></p>
          }
          <div class="table">
            <table>
              <thead><tr><th>User id</th><th>Deleted</th><th></th></tr></thead>
              <tbody>
                @for (d of deletions(); track d.userId + d.at) {
                  <tr>
                    <td><code>{{ d.userId }}</code></td>
                    <td>{{ day(d.at) }}</td>
                    <td><button jigButton kind="link" type="button" [disabled]="busy()" (click)="redelete(d.userId)">Re-delete</button></td>
                  </tr>
                } @empty {
                  <tr><td colspan="3" class="muted">No deletions{{ since() ? ' since then' : '' }}.</td></tr>
                }
              </tbody>
            </table>
          </div>
        </section>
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
  protected readonly day = (t: number | null) =>
    t ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';

  protected readonly accounts = signal<Account[]>([]);
  protected readonly query = signal('');
  protected readonly status = signal('');
  protected readonly editing = signal<string | null>(null);
  protected readonly draft = signal('');
  protected readonly count = (s: Account['status']) => this.accounts().filter(a => a.status === s).length;
  protected readonly shown = computed(() => {
    const q = this.query().trim().toLowerCase().replace(/^@/, ''), s = this.status();
    return this.accounts().filter(a => (!s || a.status === s) &&
      (!q || [a.id, a.handle ?? '', ...a.emails].some(v => v.toLowerCase().includes(q))));
  });

  protected readonly deletions = signal<{ userId: string; at: number }[]>([]);
  /** From the ops app's link after a restore: `?since=<ISO or ms>`. */
  protected readonly since = signal(0);

  constructor() {
    afterNextRender(() => {
      const raw = new URLSearchParams(location.search).get('since') ?? '';
      const t = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw);
      this.since.set(Number.isFinite(t) ? t : 0);
      void this.load();
    });
  }

  private async loadDeletions() {
    const res = await fetch(`/api/admin/deletions?since=${this.since()}`, { credentials: 'include' });
    if (res.ok) this.deletions.set(await res.json());
  }

  protected async redelete(userId: string) {
    this.busy.set(true);
    const code = await sendJson('POST', `/api/admin/deletions/${encodeURIComponent(userId)}/redelete`).catch(() => 'network');
    this.busy.set(false);
    this.error.set(code ? `Re-deleting ${userId} didn't work: ${code}` : '');
    await this.load();
  }

  /** One after another; lists the ones that failed. */
  protected async redeleteAll() {
    if (!confirm(`Re-delete all ${this.deletions().length} shown accounts in every app?`)) return;
    this.busy.set(true);
    const failed: string[] = [];
    for (const d of this.deletions())
      if (await sendJson('POST', `/api/admin/deletions/${encodeURIComponent(d.userId)}/redelete`).catch(() => 'network')) failed.push(d.userId);
    this.busy.set(false);
    this.error.set(failed.length ? `Re-deleting failed for: ${failed.join(', ')}` : '');
    await this.load();
  }

  private async load() {
    await superTokens();
    const res = await fetch('/api/admin/requests', { credentials: 'include' });
    if (!res.ok) return this.state.set('forbidden');
    this.requests.set(await res.json());
    const accounts = await fetch('/api/admin/accounts', { credentials: 'include' });
    if (accounts.ok) this.accounts.set(await accounts.json());
    else this.error.set("Couldn't load the accounts.");
    await this.loadDeletions();
    this.state.set('list');
    if (location.hash === '#deletions') setTimeout(() => document.getElementById('deletions')?.scrollIntoView());
  }

  protected edit(a: Account) {
    this.editing.set(a.id);
    this.draft.set(a.handle ?? '');
  }

  protected async saveHandle(e: Event, a: Account) {
    e.preventDefault();
    this.busy.set(true);
    const code = await sendJson('PUT', `/api/admin/accounts/${encodeURIComponent(a.id)}/handle`, { handle: this.draft().trim() })
      .catch(() => 'network');
    this.busy.set(false);
    this.error.set(code ? ERRORS[code] ?? `That didn't work: ${code}` : '');
    if (code) return;
    this.editing.set(null);
    await this.load();
  }

  /** Gives the lost account `old` to a live user the admin names, without them having asked. */
  protected async link(old: Account) {
    const who = prompt(`Give @${old.handle} (old id ${old.id}) to which new account? Its handle, email or id:`)
      ?.trim().toLowerCase().replace(/^@/, '');
    if (!who) return;
    const matches = this.accounts().filter(a => a.status === 'live' &&
      [a.id, a.handle ?? '', ...a.emails].some(v => v.toLowerCase() === who));
    if (matches.length !== 1)
      return this.error.set(matches.length ? `"${who}" matches ${matches.length} accounts: use the id.` : `No live account is "${who}".`);
    const to = matches[0];
    if (!confirm(`Link @${old.handle} to ${to.handle ? '@' + to.handle + ', ' : ''}${to.emails.join(', ') || to.id}? ` +
      `They are signed out, and their next sign-in is the old account with its data and handle. ` +
      `What they did as ${to.handle ? '@' + to.handle : 'the new account'} is not merged. This can't be undone here.`)) return;
    this.busy.set(true);
    const code = await sendJson('POST', `/api/admin/accounts/${encodeURIComponent(old.id)}/link`, { userId: to.id }).catch(() => 'network');
    this.busy.set(false);
    this.error.set(code ? ERRORS[code] ?? `That didn't work: ${code}` : '');
    await this.load();
  }

  protected async remove(a: Account) {
    const name = a.handle ?? a.id;
    const what = a.status === 'lost'
      ? `This forgets the lost account @${name}: its handle becomes free and it can no longer be recovered.`
      : `This permanently deletes ${a.handle ? '@' + name : name} (${a.emails.join(', ') || 'no email'}): sign-in, sessions, handle ` +
        `and everything the apps keep under ${a.id}.`;
    if (prompt(`${what} This can't be undone.\n\nType "${name}" to confirm.`)?.trim() !== name) return;
    this.busy.set(true);
    const code = await sendJson('DELETE', `/api/admin/accounts/${encodeURIComponent(a.id)}`).catch(() => 'network');
    this.busy.set(false);
    this.error.set(code ? ERRORS[code] ?? `That didn't work: ${code}` : '');
    await this.load();
  }

  protected async exportData(a: Account) {
    this.busy.set(true);
    const ok = await download(`/api/admin/accounts/${encodeURIComponent(a.id)}/export`, `awdlab-export-${a.handle ?? a.id}.json`)
      .catch(() => false);
    this.busy.set(false);
    this.error.set(ok ? '' : "Couldn't export that account.");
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
