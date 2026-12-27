import { createContext, useContext } from 'react';
import type { ThemeName } from '../types.js';

/**
 * Colors by purpose. Regular text always uses the terminal's own foreground and secondary text is
 * dimmed, so every theme stays readable on both dark and light backgrounds.
 */
export interface Theme {
  accent?: string;
  planner?: string;
  implementer?: string;
  reviewer?: string;
  success?: string;
  warning?: string;
  danger?: string;
}

export const THEMES: Record<ThemeName, Theme> = {
  dark: {
    accent: 'cyan',
    planner: 'magentaBright',
    implementer: 'greenBright',
    reviewer: 'blueBright',
    success: 'green',
    warning: 'yellow',
    danger: 'redBright',
  },
  light: {
    accent: '#0969da',
    planner: '#8250df',
    implementer: '#116329',
    reviewer: '#0550ae',
    success: '#1a7f37',
    warning: '#7d4e00',
    danger: '#cf222e',
  },
  ocean: {
    accent: '#56b6c2',
    planner: '#c099ff',
    implementer: '#7ee0b8',
    reviewer: '#82aaff',
    success: '#7ee0b8',
    warning: '#ffc777',
    danger: '#ff757f',
  },
  mono: {},
};

export const THEME_DESCRIPTIONS: Record<ThemeName, string> = {
  dark: 'bright colors for dark terminals',
  light: 'deeper colors for light terminals',
  ocean: 'soft pastel colors for dark terminals',
  mono: 'no colors, only bold and dim text',
};

export const ThemeContext = createContext<Theme>(THEMES.dark);

export function useTheme(): Theme {
  return useContext(ThemeContext);
}
