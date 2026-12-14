import { Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { Notice } from './notice';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet],
  styles: `
    :host { display: grid; place-items: center; min-height: 100dvh; padding: 2rem 1rem; box-sizing: border-box; }
    main { width: 100%; max-width: 24rem; }
    .error { color: var(--jig-color-error-700, #b91c1c); }
    .error:empty { display: none; }
  `,
  template: `
    <main>
      <router-outlet />
      <p class="error" role="alert">{{ notice.error() }}</p>
    </main>
  `,
})
export class App {
  protected readonly notice = inject(Notice);
}
