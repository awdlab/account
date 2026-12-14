import { Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { Backdrop } from './backdrop';
import { Logo } from './logo';
import { Notice } from './notice';

@Component({
  selector: 'app-root',
  imports: [Backdrop, Logo, RouterOutlet],
  styles: `
    :host { display: grid; place-items: center; min-height: 100dvh; padding: 1.5rem 1rem; box-sizing: border-box; }
    main {
      position: relative; width: 100%; max-width: 25rem; box-sizing: border-box; padding: 1.75rem 1.75rem 2rem;
      background: #fff; color: var(--aw-ink); border-radius: 20px; box-shadow: 10px 10px 0 var(--aw-deep);
    }
    app-logo { margin-bottom: 1.75rem; }
    .error { margin: 1rem 0 0; color: var(--aw-deep); font-weight: 600; }
    .error:empty { display: none; }
  `,
  template: `
    <app-backdrop />
    <main>
      <app-logo />
      <router-outlet />
      <p class="error" role="alert">{{ notice.error() }}</p>
    </main>
  `,
})
export class App {
  protected readonly notice = inject(Notice);
}
