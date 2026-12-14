/// <reference types="@awdlab/jig-custom-types" />
import { createTheme } from '@awdlab/jig-themes/api';
import { animation, backdrop, coral, font, ring, shadow, sizes } from '@awdlab/jig-themes/nova/base';
import { buttonStyles } from '@awdlab/jig-themes/nova/button';
import { globalStyles } from '@awdlab/jig-themes/nova/global';
import { iconStyles } from '@awdlab/jig-themes/nova/icon';

export const KINDS = { button: ['primary', 'secondary', 'link', 'text', 'icon'] } as const;
export const COLORS = ['primary', 'secondary', 'accent', 'surface', 'info', 'success', 'warning', 'error'] as const;

declare module '@awdlab/jig-custom-types' {
  export interface JigThemeTypes {
    kind: typeof KINDS;
    color: typeof COLORS;
  }
}

/** Stock nova, trimmed to the controls this app uses. Using another jig control? Add nova's part for it here. */
export const theme = createTheme('awdlab account', [
  coral, sizes, shadow, backdrop, font, ring, animation, globalStyles, buttonStyles, iconStyles,
], { kinds: KINDS, colors: COLORS });
