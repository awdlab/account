import { Component, input, output, signal } from '@angular/core';
import { JigButton } from '@awdlab/jig/button';
import { JigInput } from '@awdlab/jig/input';
import { JigInputField } from '@awdlab/jig/input-field';
import { RouterLink } from '@angular/router';
import { sendJson } from './auth';

const MESSAGES: Record<string, string> = {
  taken: 'Someone already has that handle. Try another.',
  invalid: 'Use 3 to 20 lowercase letters, digits or underscores.',
  blocked: "That handle isn't allowed. Try another.",
  lost: 'That handle belongs to an account lost in the December 2026 incident. Is it yours?',
};
const HANDLE_RE = /^[a-z0-9_]{3,20}$/;

@Component({
  selector: 'app-handle-form',
  imports: [JigButton, JigInput, JigInputField, RouterLink],
  styles: `
    form { display: grid; gap: .75rem; }
    button { justify-self: end; min-width: 7rem; }
    .error { margin: 0; color: var(--aw-deep); font-weight: 600; }
    .error:empty { display: none; }
  `,
  template: `
    <form (submit)="save($event)" novalidate>
        <jig-input-field label="Handle" labelKind="on">
          <input jigInput id="handle" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="20"
            [value]="value()" (valueChange)="type($event ?? '')" [attr.aria-invalid]="error() ? 'true' : null" aria-describedby="handle-error" />
        </jig-input-field>
      <p id="handle-error" class="error" role="alert">{{ error() }}
        @if (lost(); as h) { <a routerLink="/recover" [queryParams]="{ handle: h }">Request it back</a> }
      </p>
      <button jigButton [kind]="kind()" type="submit" [disabled]="busy() || value() === current()">{{ action() }}</button>
    </form>
  `,
})
export class HandleForm {
  /** The handle the user has now (null: none yet). */
  readonly current = input<string | null>(null);
  readonly action = input('Save');
  readonly kind = input<'primary' | 'secondary'>('secondary');
  readonly saved = output<string>();
  protected readonly value = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  /** The handle belongs to an account lost in the 2026-12 incident: its owner can ask for it back. */
  protected readonly lost = signal<string | null>(null);

  ngOnInit() {
    this.value.set(this.current() ?? '');
  }

  protected type(raw: string) {
    this.value.set(raw.toLowerCase());
    this.error.set('');
    this.lost.set(null);
  }

  protected async save(e: Event) {
    e.preventDefault();
    const handle = this.value().trim();
    if (!HANDLE_RE.test(handle)) return this.error.set(MESSAGES['invalid']);
    this.busy.set(true);
    const code = await sendJson('PUT', '/api/me/handle', { handle }).catch(() => 'network');
    this.busy.set(false);
    if (code === 'lost') this.lost.set(handle);
    if (code) return this.error.set(MESSAGES[code] ?? "Couldn't save your handle. Try again.");
    this.saved.emit(handle);
  }
}
