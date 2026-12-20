import type { MaintenanceNotice } from '../../packages/account/src/maintenance';

/** The banner's lead line: a planned window with its time, or that maintenance is running (until when, if known). */
export function noticeTitle(n: MaintenanceNotice, time: (t: number) => string): string {
  if (n.active) return n.until ? `Maintenance in progress until ${time(n.until)}.` : 'Maintenance in progress.';
  return n.until ? `Maintenance planned: ${time(n.from)} – ${time(n.until)}.` : `Maintenance planned: ${time(n.from)}.`;
}
