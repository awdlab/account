import { Component } from '@angular/core';

/** The awdlab mark (three rounded blocks) and wordmark. */
@Component({
  selector: 'app-logo',
  styles: `
    :host { display: inline-flex; align-items: center; gap: .6rem; font-weight: 750; font-size: 1.15rem; letter-spacing: -.02em; }
    svg { width: 2rem; height: 2rem; border-radius: .45rem; flex: none; }
  `,
  template: `
    <svg viewBox="0 0 100 100" aria-hidden="true">
      <rect width="100" height="100" fill="#FF0040" />
      <g fill="#fff">
        <rect x="29.6" y="23.8" width="24" height="24" rx="2" />
        <rect x="9.6" y="52.3" width="24" height="24" rx="2" />
        <rect x="66.4" y="52.3" width="24" height="24" rx="2" />
      </g>
    </svg>
    awdlab
  `,
})
export class Logo {}
