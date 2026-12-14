import { Service, signal } from '@angular/core';

/** The page's error line (shown in the shell's alert region). */
@Service()
export class Notice {
  readonly error = signal('');
}
