import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({ back: new Set<() => boolean>() }));
vi.mock('react-native', async () => {
  const React = await import('react');
  return {
    Platform: { isTV: true, OS: 'android' },
    View: 'View', Text: 'Text', TVFocusGuideView: 'TVFocusGuideView',
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 0.5 },
    BackHandler: {
      addEventListener: (_: string, handler: () => boolean) => {
        f.back.add(handler);
        return { remove: () => f.back.delete(handler) };
      },
    },
    FlatList: ({ data, renderItem }: { data: unknown[]; renderItem: (info: { item: unknown; index: number }) => React.ReactNode }) =>
      React.createElement('FlatList', { children: data.map((item, index) => renderItem({ item, index })) }),
  };
});
vi.mock('../../ui/ThemeContext.js', () => ({ useStyles: () => new Proxy({}, { get: () => ({}) }) }));
vi.mock('../../ui/TvPressable.js', async () => {
  const React = await import('react');
  return { TvPressable: (props: Record<string, unknown>) => React.createElement('TvPressable', props) };
});

const { TrackPicker } = await import('./TrackPicker.js');

let tree: ReactTestRenderer | null = null;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback, 16));
  vi.stubGlobal('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id));
});
afterEach(async () => {
  if (tree !== null) await act(async () => { tree?.unmount(); });
  tree = null;
  f.back.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function render(onClose = vi.fn()) {
  const options = [
    { key: 'none', label: 'Ingen', active: false, onPress: vi.fn() },
    { key: 'da', label: 'Dansk', active: true, onPress: vi.fn() },
  ];
  act(() => { tree = create(createElement(TrackPicker, { title: 'Undertekster', options, emptyText: 'tom', onClose })); });
  const rows = () => tree!.root.findAllByType('TvPressable' as never).filter((node) => node.props.hasTVPreferredFocus !== undefined);
  return { options, rows, onClose };
}

it('fanger fokus paa tv, saa man kan gaa op fra et valgt spor til "Ingen" (v438)', () => {
  render();
  const guide = tree!.root.findByType('TVFocusGuideView' as never);
  expect(guide.props).toMatchObject({ trapFocusUp: true, trapFocusDown: true, trapFocusLeft: true, trapFocusRight: true });
  // Lukkeknappen, "Ingen" og sporet ligger alle inde i fokusfaelden.
  expect(guide.findAllByType('TvPressable' as never)).toHaveLength(3);
});

it('giver det valgte spor fokus i én tegning, ikke hele tiden', () => {
  const { rows } = render();
  expect(rows().map((row) => row.props.hasTVPreferredFocus)).toEqual([false, false]);
  act(() => { vi.advanceTimersByTime(120); });
  expect(rows().map((row) => row.props.hasTVPreferredFocus)).toEqual([false, true]);
  act(() => { vi.advanceTimersByTime(16); });
  expect(rows().map((row) => row.props.hasTVPreferredFocus)).toEqual([false, false]);
});

it('Tilbage lukker listen i stedet for afspilleren', () => {
  const { onClose } = render();
  const handlers = [...f.back];
  expect(handlers).toHaveLength(1);
  expect(handlers[0]!()).toBe(true);
  expect(onClose).toHaveBeenCalledTimes(1);
});
