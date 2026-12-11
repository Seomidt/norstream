import { useEffect, useRef, useState } from 'react';
import { BackHandler, FlatList, StyleSheet, Text, TVFocusGuideView, View } from 'react-native';
import { theme } from '../../ui/theme.js';
import { useStyles } from '../../ui/ThemeContext.js';
import type { ThemeColors } from '../../ui/theme.js';
import { isTV } from '../../ui/tv.js';
import { TvPressable } from '../../ui/TvPressable.js';

export interface TrackOption {
  key: string;
  label: string;
  active: boolean;
  onPress: () => void;
}

/**
 * Listen over spor, lagt oven paa afspilleren. Samme i film og live.
 *
 * Paa tv som kanallisten (v340): fokus fanges i listen i alle retninger, det
 * valgte spor har fokus fra start, og Tilbage lukker. Foer laa fokus tilbage
 * paa knappen "Tekst" i bjaelken, og naar bjaelken gemte sig, tog afspillerens
 * usynlige fokusflade fokus: saa kunne man ikke gaa op til "Ingen" (v438).
 * Afspilleren skal samtidig vaere `suspended`, se PlayerScreen/VodPlayerScreen.
 */
export function TrackPicker({
  title,
  options,
  emptyText,
  onClose,
}: {
  title: string;
  options: TrackOption[];
  emptyText: string;
  onClose: () => void;
}) {
  const styles = useStyles(makeStyles);
  // Det valgte spor (ellers det foerste) beder om fokus i ÉN tegning, lidt
  // efter at listen er kommet frem, ligesom kanallisten: en fast anmodning
  // trak fokus tilbage ved hver omtegning, og for tidligt sad raekken ikke i
  // vinduet endnu.
  const initialKey = useRef(options.find((option) => option.active)?.key ?? options[0]?.key ?? null);
  const [initialFocus, setInitialFocus] = useState(false);
  useEffect(() => {
    if (!isTV) return undefined;
    const timer = setTimeout(() => setInitialFocus(true), 120);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!initialFocus) return undefined;
    const frame = requestAnimationFrame(() => setInitialFocus(false));
    return () => cancelAnimationFrame(frame);
  }, [initialFocus]);
  // Tilbage lukker listen, foer appen faar lov at lukke afspilleren.
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => subscription.remove();
  }, [onClose]);
  return (
    <TVFocusGuideView style={styles.picker} trapFocusUp trapFocusDown trapFocusLeft trapFocusRight>
      <View style={styles.pickerHeader}>
        <Text style={styles.pickerTitle}>{title}</Text>
        <TvPressable hitSlop={12} onPress={onClose}>
          <Text style={styles.pickerClose}>✕</Text>
        </TvPressable>
      </View>
      <FlatList
        removeClippedSubviews={false}
        data={options}
        keyExtractor={(option) => option.key}
        ListEmptyComponent={<Text style={styles.pickerEmpty}>{emptyText}</Text>}
        renderItem={({ item }) => (
          <TvPressable
            style={styles.pickerRow}
            hasTVPreferredFocus={initialFocus && item.key === initialKey.current}
            onPress={item.onPress}
          >
            <Text style={[styles.pickerLabel, item.active && styles.pickerActive]}>
              {item.active ? '✓ ' : ''}
              {item.label}
            </Text>
          </TvPressable>
        )}
      />
    </TVFocusGuideView>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  picker: {
    position: 'absolute',
    left: theme.spacing.md,
    right: theme.spacing.md,
    bottom: 96,
    maxHeight: 320,
    backgroundColor: colors.surface,
    borderRadius: theme.radius,
    borderColor: colors.border,
    borderWidth: StyleSheet.hairlineWidth,
    elevation: 8,
  },
  pickerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: theme.spacing.md,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  pickerTitle: { color: colors.text, fontSize: 15, fontWeight: '700' },
  pickerClose: { color: colors.textMuted, fontSize: 18 },
  pickerRow: { paddingHorizontal: theme.spacing.md, paddingVertical: theme.spacing.sm + 2 },
  pickerLabel: { color: colors.text, fontSize: 15 },
  pickerActive: { color: colors.accent, fontWeight: '700' },
  pickerEmpty: { color: colors.textMuted, padding: theme.spacing.md },
});
