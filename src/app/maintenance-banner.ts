import { Component, PLATFORM_ID, inject, resource } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { maintenance } from '../../packages/account/src/maintenance';
import { noticeTitle } from './maintenance-notice';

const time = (t: number) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Maintenance announced in the ops app, like the incident note: a banner, or an overlay while a blocking window runs. */
@Component({
  selector: 'app-maintenance-banner',
  styles: `
    :host { display: contents; }
    aside {
      position: relative; width: 100%; max-width: 40rem; padding: 1rem 1.25rem; border-radius: 14px; box-sizing: border-box;
      background: var(--aw-ink); color: #fff; line-height: 1.45;
    }
    strong { display: block; margin-bottom: .25rem; }
    p { margin: 0; overflow-wrap: anywhere; }
    .overlay {
      position: fixed; inset: 0; z-index: 1000; display: grid; place-items: center; padding: 1rem;
      background: color-mix(in srgb, black 55%, transparent);
    }
  `,
  template: `
    @if (notice.value(); as n) {
      @if (n.active && n.block) {
        <div class="overlay"><aside role="alert"><strong>{{ title(n) }}</strong><p>{{ n.message }}</p></aside></div>
      } @else {
        <aside role="status"><strong>{{ title(n) }}</strong><p>{{ n.message }}</p></aside>
      }
    }
  `,
})
export class MaintenanceBanner {
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));
  protected readonly title = (n: Parameters<typeof noticeTitle>[0]) => noticeTitle(n, time);
  /** Not on the server: the notice is per visit, and ops may be unreachable from there. */
  protected readonly notice = resource({
    params: () => (this.browser ? 'account' : undefined),
    loader: ({ params }) => maintenance(params),
  });
}
