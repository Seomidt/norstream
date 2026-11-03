import { StyleSheet, Text, View } from 'react-native';
import { useStyles } from './ThemeContext.js';
import type { ThemeColors } from './theme.js';

/**
 * Et lille tegnet ur ved udsendelser der kan startes forfra (v430).
 *
 * Tegnet med to visere i stedet for et emoji: emojiets farve og stoerrelse
 * skifter mellem telefon og tv-boks, og det maa kunne ses i baade lyst og
 * moerkt tema. Uret tager ingen tryk og intet fokus.
 */
export function RestartClock({ size = 11 }: { size?: number }) {
  const styles = useStyles(makeStyles);
  const stroke = Math.max(1, Math.round(size / 8));
  // Visernes koordinater er inden for kanten: den indre flade er size - 2 * stroke.
  const centre = (size - 2 * stroke) / 2;
  const minute = centre * 0.8;
  const hour = centre * 0.6;
  return (
    <View
      accessibilityLabel="Kan startes forfra"
      style={[styles.clock, { width: size, height: size, borderRadius: size / 2, borderWidth: stroke }]}
    >
      {/* Minutviser lige op, timeviser mod tre. */}
      <View style={[styles.hand, { width: stroke, height: minute, left: centre - stroke / 2, top: centre - minute }]} />
      <View style={[styles.hand, { height: stroke, width: hour, left: centre, top: centre - stroke / 2 }]} />
    </View>
  );
}

/**
 * "NU" over guidens nu-linje (v430): et lille skilt i temaets lyseblaa
 * accent med en kort stilk ned mod linjen, saa man kan se at stregen er
 * klokken nu. Samme farve som live-stregen under udsendelsen.
 * `left` er nu-linjens x i forælderens koordinater.
 */
export function NowMarker({ left }: { left: number | `${number}%` }) {
  const styles = useStyles(makeStyles);
  return (
    <View pointerEvents="none" style={[styles.nowAnchor, { left }]}>
      <View style={styles.nowPill}>
        <Text style={styles.nowText} allowFontScaling={false}>NU</Text>
      </View>
      <View style={styles.nowStem} />
    </View>
  );
}

const PILL_WIDTH = 30;

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  clock: { borderColor: colors.accent, position: 'relative' },
  hand: { position: 'absolute', backgroundColor: colors.accent, borderRadius: 1 },
  nowAnchor: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: PILL_WIDTH,
    marginLeft: -PILL_WIDTH / 2,
    alignItems: 'center',
    justifyContent: 'flex-end',
    zIndex: 3,
  },
  nowPill: {
    minWidth: 26,
    height: 15,
    paddingHorizontal: 5,
    borderRadius: 8,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nowText: { color: '#FFFFFF', fontSize: 9, fontWeight: '800', letterSpacing: 1 },
  nowStem: { width: 2, height: 4, backgroundColor: colors.accent },
});
