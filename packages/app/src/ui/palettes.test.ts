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
    expect(PALETTES.map(p => p.name)).toEqual(['elektrisk', 'klassisk']);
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
