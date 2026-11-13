import { useEffect, useState } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';
import { getSetting, setSetting } from '../../storage/settings.js';
import type { SqlDatabase } from '../../storage/types.js';
import { TvPressable } from '../../ui/TvPressable.js';
import { useStyles } from '../../ui/ThemeContext.js';
import type { ThemeColors } from '../../ui/theme.js';
import { openNorStreamHome } from './runtime.js';
const KEY = 'norstream_home_intro_seen';

/** Vises én gang efter opdateringen, uden at skifte startapp paa brugerens vegne. */
export function HomeSetupPrompt({ db }: { db: SqlDatabase }) {
  const styles = useStyles(makeStyles);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let active = true;
    void getSetting(db, KEY).then(value => { if (active && value !== '1') setVisible(true); }).catch(() => undefined);
    return () => { active = false; };
  }, [db]);
  function dismiss(): void {
    setVisible(false);
    void setSetting(db, KEY, '1').catch(() => undefined);
  }
  return <Modal visible={visible} transparent onRequestClose={dismiss} animationType="fade">
    <View style={styles.backdrop}><View style={styles.card}>
      <Text style={styles.title}>Din nye startskærm er klar</Text>
      <Text style={styles.text}>NorStream Home samler dine apps, Se videre og nye film fra din pakke. Dit login er allerede klar.</Text>
      <TvPressable hasTVPreferredFocus style={styles.button} onPress={() => { dismiss(); void openNorStreamHome(db); }}>
        <Text style={styles.action}>Prøv NorStream Home</Text>
      </TvPressable>
      <TvPressable style={styles.later} onPress={dismiss}><Text style={styles.text}>Senere</Text></TvPressable>
      <Text style={styles.hint}>Du kan altid finde den under Indstillinger → Udseende og start.</Text>
    </View></View>
  </Modal>;
}
const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: '#000b', alignItems: 'center', justifyContent: 'center' },
  card: { width: '65%', maxWidth: 540, backgroundColor: colors.surfaceRaised, borderRadius: 18, padding: 24, gap: 12 },
  title: { color: colors.text, fontSize: 24, fontWeight: '700' },
  text: { color: colors.text, fontSize: 16, lineHeight: 22 },
  hint: { color: colors.textMuted, fontSize: 12 },
  button: { backgroundColor: colors.accent, padding: 12, borderRadius: 10 },
  action: { color: colors.text, fontSize: 17, fontWeight: '700', textAlign: 'center' },
  later: { padding: 8, alignItems: 'center' },
});
