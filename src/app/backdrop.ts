import { Component } from '@angular/core';
import { JigIcon } from '@awdlab/jig/icon';
import brackets from '@iconify/icons-tabler/brackets-angle';
import brush from '@iconify/icons-tabler/brush';
import cards from '@iconify/icons-tabler/cards';
import click from '@iconify/icons-tabler/click';
import code from '@iconify/icons-tabler/code';
import colorPicker from '@iconify/icons-tabler/color-picker';
import components from '@iconify/icons-tabler/components';
import confetti from '@iconify/icons-tabler/confetti';
import cursorText from '@iconify/icons-tabler/cursor-text';
import dice from '@iconify/icons-tabler/dice-5';
import droplet from '@iconify/icons-tabler/droplet';
import flask from '@iconify/icons-tabler/flask';
import forms from '@iconify/icons-tabler/forms';
import gamepad from '@iconify/icons-tabler/device-gamepad-2';
import gitBranch from '@iconify/icons-tabler/git-branch';
import layoutGrid from '@iconify/icons-tabler/layout-grid';
import paint from '@iconify/icons-tabler/paint';
import palette from '@iconify/icons-tabler/palette';
import photo from '@iconify/icons-tabler/photo';
import plane from '@iconify/icons-tabler/plane';
import puzzle from '@iconify/icons-tabler/puzzle';
import rocket from '@iconify/icons-tabler/rocket';
import sliders from '@iconify/icons-tabler/adjustments-horizontal';
import spray from '@iconify/icons-tabler/spray';
import star from '@iconify/icons-tabler/star';
import target from '@iconify/icons-tabler/target';
import terminal from '@iconify/icons-tabler/terminal-2';
import toggle from '@iconify/icons-tabler/toggle-right';
import trophy from '@iconify/icons-tabler/trophy';

type IconifyIcon = typeof plane;

/** What awdlab makes: playdesk's games, paint, jig's controls, frame's photos and the lab itself. */
const ICONS: IconifyIcon[] = [
  plane, dice, gamepad, trophy, star, puzzle, cards, confetti, target, // playdesk
  brush, palette, colorPicker, droplet, spray, paint, // paint
  components, toggle, sliders, forms, layoutGrid, cursorText, click, // jig
  photo, // frame
  code, terminal, flask, rocket, brackets, gitBranch, // awdlab
];

const COLS = 11, ROWS = 8;

/** Small seeded PRNG: the same scatter on every load (and nothing random during rendering). */
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Piece { x: number; y: number; size: number; turn: number; alpha: number; icon: IconifyIcon | null }

/** One piece per grid cell, jittered: an app icon, or now and then one of the logo's white blocks. */
function scatter(): Piece[] {
  const rand = mulberry32(0xa3d1ab);
  const pieces: Piece[] = [];
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      if (rand() < 0.12) continue;
      const block = rand() < 0.14;
      pieces.push({
        x: ((col + 0.15 + rand() * 0.7) / COLS) * 100,
        y: ((row + 0.15 + rand() * 0.7) / ROWS) * 100,
        size: block ? 14 + rand() * 18 : 24 + rand() * 30,
        turn: (rand() - 0.5) * 50,
        alpha: block ? 0.5 + rand() * 0.3 : 0.2 + rand() * 0.22,
        icon: block ? null : ICONS[Math.floor(rand() * ICONS.length)],
      });
    }
  }
  return pieces;
}
const PIECES = scatter();

@Component({
  selector: 'app-backdrop',
  imports: [JigIcon],
  host: { 'aria-hidden': 'true' },
  styles: `
    :host { position: fixed; inset: 0; overflow: hidden; background: var(--aw-red); pointer-events: none; }
    span {
      position: absolute; display: block; color: #fff; translate: -50% -50%;
      font-size: var(--size); width: 1em; height: 1em; line-height: 0;
    }
    .block { background: #fff; border-radius: 12%; }
    jig-icon { width: 1em; height: 1em; }
  `,
  template: `
    @for (p of pieces; track $index) {
      <span [class.block]="!p.icon" [style.left.%]="p.x" [style.top.%]="p.y" [style.--size.px]="p.size"
        [style.rotate.deg]="p.turn" [style.opacity]="p.alpha">
        @if (p.icon) { <jig-icon [icon]="p.icon" /> }
      </span>
    }
  `,
})
export class Backdrop {
  protected readonly pieces = PIECES;
}
