import { Component, inject, signal } from '@angular/core';
import { JigButton } from '@awdlab/jig/button';
import { JigIcon } from '@awdlab/jig/icon';
import brandDiscord from '@iconify/icons-tabler/brand-discord';
import brandGithub from '@iconify/icons-tabler/brand-github';
import brandGoogle from '@iconify/icons-tabler/brand-google';
import { PROVIDERS, ProviderId, getJson, startLogin } from './auth';
import { Notice } from './notice';

const ICONS = { google: brandGoogle, discord: brandDiscord, github: brandGithub };

@Component({
  selector: 'app-provider-buttons',
  imports: [JigButton, JigIcon],
  styles: `
    :host { display: grid; gap: .75rem; }
    button { justify-content: flex-start; gap: .75rem; width: 100%; min-height: 2.75rem; padding-inline: 1rem; font-size: 1rem; }
  `,
  template: `
    @for (p of providers(); track p.id) {
      <button jigButton kind="secondary" type="button" [disabled]="busy()" (click)="go(p.id)">
        <jig-icon [icon]="icons[p.id]" aria-hidden="true" />Continue with {{ p.label }}
      </button>
    }
  `,
})
export class ProviderButtons {
  private readonly notice = inject(Notice);
  protected readonly icons = ICONS;
  protected readonly providers = signal<(typeof PROVIDERS)[number][]>([]);
  protected readonly busy = signal(false);

  constructor() {
    void getJson<string[]>('/api/providers').then(ids => this.providers.set(PROVIDERS.filter(p => ids?.includes(p.id))));
  }

  protected async go(id: ProviderId) {
    this.busy.set(true);
    this.notice.error.set('');
    try {
      await startLogin(id);
    } catch {
      this.notice.error.set("Sign-in isn't available right now. Try again in a minute.");
      this.busy.set(false);
    }
  }
}
