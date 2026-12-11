import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { isTV: false, OS: 'android' }, useColorScheme: () => 'dark' }));

const { DEFAULT_PALETTE, PALETTES, colorsFor, darkColors, elektriskDark, lightColors, paletteByName } = await import('./theme.js');
const { setThemePreference, themePreference } = await import('./themeMode.js');
const { ThemeProvider, useTheme } = await import('./ThemeContext.js');

describe('farvetemaer v431', () => {
  it('har Elektrisk som standard og Klassisk som det gamle natblaa', () => {
    expect(DEFAULT_PALETTE).toBe('elektrisk');
    expect(colorsFor('dark')).toBe(elektriskDark);
    expect(colorsFor('dark', 'klassisk')).toBe(darkColors);
    expect(colorsFor('light', 'klassisk')).toBe(lightColors);
    expect(PALETTES.map(p => p.name)).toEqual(['elektrisk', 'klassisk', 'nordlys', 'solnedgang', 'violet', 'grafit', 'hav']);
  });

  it('har en laesbar accent i alle temaer: lys tekst paa accenten mindst lige saa tydelig som paa Elektrisk (v432)', () => {
    const channel = (value: number): number => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const luminance = (hex: string): number => {
      const n = parseInt(hex.slice(1), 16);
      return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
    };
    const contrast = (a: string, b: string): number => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
      return (hi + 0.05) / (lo + 0.05);
    };
    const floor = contrast(elektriskDark.text, elektriskDark.accent);
    for (const palette of PALETTES) {
      expect(contrast(palette.dark.text, palette.dark.accent), palette.name).toBeGreaterThanOrEqual(floor - 0.01);
      // Accenten skal ogsaa kunne ses som streg paa temaets egen bund.
      expect(contrast(palette.dark.accent, palette.dark.background), palette.name).toBeGreaterThanOrEqual(3);
      expect(contrast('#ffffff', palette.light.accent), palette.name).toBeGreaterThanOrEqual(3);
    }
  });

  it('giver standarden for et ukendt navn, ogsaa fra en aeldre sikkerhedskopi', () => {
    expect(paletteByName('findes-ikke').name).toBe('elektrisk');
    expect(paletteByName(null).name).toBe('elektrisk');
    setThemePreference({ palette: 'noget' as never });
    expect(themePreference().palette).toBe('elektrisk');
  });

  it('ThemeProvider skifter farver straks naar temaet vaelges i Indstillinger', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const seen: string[] = [];
    function Probe() { seen.push(useTheme().colors.background); return null; }
    setThemePreference({ palette: 'elektrisk' });
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(createElement(ThemeProvider, { scheme: 'dark', children: createElement(Probe) })); });
    expect(seen.at(-1)).toBe(elektriskDark.background);
    await act(async () => { setThemePreference({ palette: 'klassisk' }); });
    expect(seen.at(-1)).toBe(darkColors.background);
    await act(async () => { tree.unmount(); });
    setThemePreference({ palette: 'elektrisk' });
  });
});
