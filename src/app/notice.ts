import { Service, signal } from '@angular/core';

/** The page's error line (shown in the shell's alert region). */
@Service()
export class Notice {
  readonly error = signal('');
  /** The signed-in user's latest request to get a lost account back. */
  readonly recovery = signal<{ oldHandle: string; status: 'open' | 'approved' | 'rejected' } | null>(null);
}
