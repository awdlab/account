/// <reference types="@awdlab/jig-custom-types" />
import { createTheme, createThemePart } from '@awdlab/jig-themes/api';
import { animation, backdrop, colorsTemplate, font, novaColorValues, ring, shadow, sizes } from '@awdlab/jig-themes/nova/base';
import { buttonStyles } from '@awdlab/jig-themes/nova/button';
import { globalStyles } from '@awdlab/jig-themes/nova/global';
import { iconStyles } from '@awdlab/jig-themes/nova/icon';
import { inputStyles } from '@awdlab/jig-themes/nova/input';
import { inputFieldStyles } from '@awdlab/jig-themes/nova/input-field';
import { otpStyles } from '@awdlab/jig-themes/nova/otp';

export const KINDS = {
  button: ['primary', 'secondary', 'link', 'text', 'icon'],
  inputFieldLabel: ['in', 'on', 'over', 'floatIn', 'floatOn', 'floatOver', 'hidden'],
} as const;
export const COLORS = ['primary', 'secondary', 'accent', 'surface', 'info', 'success', 'warning', 'error'] as const;

declare module '@awdlab/jig-custom-types' {
  export interface JigThemeTypes {
    kind: typeof KINDS;
    color: typeof COLORS;
  }
}

/**
 * Nova's colours with the awdlab red as primary. Nova's ramp puts 500 at 50% lightness (a bright red that takes dark
 * text), so 500–700 are pinned to the deep reds with white text (6:1 and up). Light only: everything sits on the card.
 */
const nova = novaColorValues('#C2002F', false);
const awdlabColors = createThemePart({
  scope: 'color',
  variables: [colorsTemplate],
  root: {
    values: {
      ...nova,
      primary: {
        ...nova.primary,
        500: '#C2002F', 600: '#A30027', 700: '#850020',
        '500-contrast': '#ffffff', '600-contrast': '#ffffff', '700-contrast': '#ffffff',
      },
    },
  },
});

/** Stock nova, trimmed to the controls this app uses. Using another jig control? Add nova's part for it here. */
export const theme = createTheme('awdlab account', [
  awdlabColors, sizes, shadow, backdrop, font, ring, animation, globalStyles,
  buttonStyles, iconStyles, inputStyles, inputFieldStyles, otpStyles,
], { kinds: KINDS, colors: COLORS });
