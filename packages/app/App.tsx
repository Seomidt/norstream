import { HomeSetupPrompt } from './src/features/launcher/HomeSetupPrompt.js';
import { AppState } from 'react-native';
import { homeSection } from './src/features/launcher/catalogue.js';
import { allowHomeRefresh, refreshHome } from './src/features/launcher/runtime.js';
import { logEvent } from './src/diagnostics/log.js';
import { logPreviousExits } from './src/diagnostics/processExit.js';
import { processDiagnosticsNative } from './modules/process-diagnostics/index.js';
import { deferredScreen } from './src/ui/deferredScreen.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Linking, StyleSheet, Text, View } from 'react-native';
// Ikke react-natives egen SafeAreaView: den gør **ingenting paa Android**.
// Telefonens navigationslinje laa derfor oven i appens fanelinje, og det saa
// ud som et layoutproblem i appen frem for en manglende indramning.
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import type { Programme } from '@norstream/core';
import { HomeScreen } from './src/features/home/HomeScreen.js';
import type { HomePlace } from './src/features/home/HomeScreen.js';
import type { Playback } from './src/features/vod/VodDetailScreen.js';
import { createSession, reloadSources } from './src/session.js';
import { registerPanelEpgNative } from './src/sync/panelEpg.js';
import { panelEpgNative } from './modules/panel-epg/index.js';
import { parseWatchNextUri, registerWatchNextNative } from './src/features/vod/watchNext.js';
import { watchNextNative } from './modules/watch-next/index.js';
import type { AppSession } from './src/session.js';
import type { StoredChannel } from './src/storage/channels.js';
import { theme } from './src/ui/theme.js';
import type { ThemeColors } from './src/ui/theme.js';
import { ThemeProvider, useStyles, useTheme } from './src/ui/ThemeContext.js';
import { setThemePreference, useResolvedScheme } from './src/ui/themeMode.js';
import { getHomeEnabled, getThemeMode, getThemePalette, getThemePlace } from './src/storage/settings.js';
import { paletteByName } from './src/ui/theme.js';
import { CanvasContext, TV_SAFE_MARGIN, TV_SCALE, isTV } from './src/ui/tv.js';
import { startTvKeyTracking } from './src/ui/tvKeys.js';
import { TvPressable } from './src/ui/TvPressable.js';
import { ReminderBanner } from './src/features/reminders/ReminderBanner.js';
import { UpdateBanner } from './src/features/settings/UpdateBanner.js';

// Sjaeldnere skaerme skal ikke forsinke opstarten.
const OnboardingScreen = deferredScreen(
  () => (require('./src/features/onboarding/OnboardingScreen.js') as typeof import('./src/features/onboarding/OnboardingScreen.js')).OnboardingScreen,
);
const PlayerScreen = deferredScreen(
  () => (require('./src/features/player/PlayerScreen.js') as typeof import('./src/features/player/PlayerScreen.js')).PlayerScreen,
);
const VodDetailScreen = deferredScreen(
  () => (require('./src/features/vod/VodDetailScreen.js') as typeof import('./src/features/vod/VodDetailScreen.js')).VodDetailScreen,
);
const VodPlayerScreen = deferredScreen(
  () => (require('./src/features/vod/VodPlayerScreen.js') as typeof import('./src/features/vod/VodPlayerScreen.js')).VodPlayerScreen,
);
const TrailerScreen = deferredScreen(
  () => (require('./src/features/vod/TrailerScreen.js') as typeof import('./src/features/vod/TrailerScreen.js')).TrailerScreen,
);

// Panelets store EPG-fil laeses i native kode (PanelEpgModule). Registreres
// her, saa synkroniseringen ikke selv traekker React Native med i testene.
registerPanelEpgNative(panelEpgNative);
registerWatchNextNative(watchNextNative);
// Ligger uden for session-opstarten: diagnostik maa ikke forsinke forsiden.
void logPreviousExits(processDiagnosticsNative);

type Route =
  | { name: 'loading' }
  | { name: 'onboarding'; notice?: string }
  | { name: 'home' }
  /** `startFrom` er sat naar afspilningen kommer fra guidens start-forfra. */
  | { name: 'player'; channel: StoredChannel; startFrom?: Programme; zap?: StoredChannel[]; resumeAtSeconds?: number }
  /** En film eller serie. Afspilleren husker hvilken titel den kom fra. */
  /** `autoPlay`: aabnet fra Google TV's "Fortsaet med at se" — afspil med det samme. */
  | { name: 'vodDetail'; itemKey: string; autoPlay?: { episodeKey: string | null } }
  | { name: 'vodPlayer'; itemKey: string; playback: Playback }
  | {
      name: 'trailer';
      /** Null for en biograffilm der ikke er i panelet: Tilbage gaar til Hjem. */
      itemKey: string | null;
      trailerId: string | null;
      title: string;
      year: number | null;
      kind: 'movie' | 'series';
    }
  | { name: 'error' };

/**
 * Opstarten laeser Keychain, aabner SQLite og koerer migreringen. Alle tre
 * kan kaste — f.eks. hvis enheden har en database fra en tidligere
 * skema-version, hvor en kolonne mangler. Uden en fejlrute ville appen blive
 * staaende paa spinneren for evigt uden vej ud, saa vi fanger og tilbyder et
 * nyt forsoeg.
 */
const BOOT_ERROR_TEXT =
  'Appen kunne ikke starte. Prøv igen. Fortsætter fejlen, kan du installere den nyeste opdatering ovenpå appen.';

export default function App() {
  const scheme = useResolvedScheme();
  return (
    <ThemeProvider scheme={scheme}>
      <AppInner />
    </ThemeProvider>
  );
}

function AppInner() {
  const { colors, scheme } = useTheme();
  const styles = useStyles(makeStyles);
  const [route, setRoute] = useState<Route>({ name: 'loading' });
  const [session, setSession] = useState<AppSession | null>(null);
  const [bootAttempt, setBootAttempt] = useState(0);
  // Samme funktion hver gang: en ny onBack ved hver tegning af App (tema-
  // timeren tegner mindst hver time) genstartede afspillerens effekter (v424).
  const goHome = useCallback(() => setRoute({ name: 'home' }), []);
  /**
   * Hvor brugeren stod i Hjem, loeftet herop.
   *
   * HomeScreen afmonteres naar afspilleren aabnes, og med den forsvandt baade
   * den valgte fane og hvor langt man var naaet ned i land -> kategori ->
   * kanaler. "Tilbage" landede saa altid paa Favoritter, uanset hvor turen
   * begyndte. Tilstanden bor her, hvor den overlever afspilleren.
   */
  const [place, setPlace] = useState<HomePlace>({ tab: 'home', browse: null, vod: null });
  // Slaaet Hjem fra i Indstillinger, starter appen i Guiden (v428).
  const [homeEnabled, setHomeEnabledState] = useState(true);

  useEffect(() => {
    let cancelled = false;

    async function boot(): Promise<void> {
      const startedAt = Date.now();
      // Sessionen aabnes altid: den er ogsaa det der flytter en installation
      // fra tiden med ét panel over paa kilder. Foerst bagefter kan vi vide
      // om der er noget at vise.
      const created = await createSession();
      if (cancelled) return;
      // Temaet (foelg solen, moerkt, lyst) og stedet solen regnes for.
      const [mode, placeKey, home, palette] = await Promise.all([getThemeMode(created.db), getThemePlace(created.db), getHomeEnabled(created.db), getThemePalette(created.db)]);
      setThemePreference({ mode, palette: paletteByName(palette).name, ...(placeKey === null ? {} : { placeKey }) });
      setHomeEnabledState(home);
      if (!home) setPlace(current => current.tab === 'home' ? { ...current, tab: 'guide' } : current);
      logEvent('opstart', `startfane: ${home ? 'Hjem' : 'Guide (Hjem slaaet fra)'}`);
      setSession(created);
      logEvent('opstart', `klar til forside: ${Date.now() - startedAt} ms`);
      setRoute(created.sources.length === 0 ? { name: 'onboarding' } : { name: 'home' });
      // Nye udgaver: UpdateBanner ser efter dem lidt efter start, henter paa
      // tv af sig selv og lader brugeren installere fra bjaelken (v341: foer
      // startede boksen ogsaa Androids installer af sig selv ved opstart, og
      // de to veje hentede den samme fil oven i hinanden).
    }

    boot().catch(() => {
      if (cancelled) return;
      setRoute({ name: 'error' });
    });

    return () => {
      cancelled = true;
    };
  }, [bootAttempt]);

  /**
   * Links fra Google TV's "Fortsaet med at se" (v338): `norstream://vod/…`
   * aabner titlen og fortsaetter afspilningen. Baade naar appen startes af
   * linket og naar den allerede koerer. Foerst naar sessionen er klar.
   */
  const sessionReady = session !== null;
  useEffect(() => {
    if (!sessionReady) return undefined;
    const open = (url: string | null): void => {
      if (url === null) return;
      const section = homeSection(url);
      if (section !== null) {
        setPlace({ tab: section === 'settings' || section === 'update' ? 'settings' : section === 'home' ? 'home' : 'vod',
          browse: null, vod: section === 'movies' || section === 'series' ? { name: 'countries', kind: section === 'movies' ? 'movie' : 'series' } : null });
        setRoute({ name: 'home' });
        return;
      }
      const target = parseWatchNextUri(url);
      if (target === null) return;
      setRoute({ name: 'vodDetail', itemKey: target.itemKey, autoPlay: { episodeKey: target.episodeKey } });
    };
    void Linking.getInitialURL().then(open).catch(() => undefined);
    const subscription = Linking.addEventListener('url', ({ url }) => open(url));
    return () => subscription.remove();
  }, [sessionReady]);

  useEffect(() => {
    allowHomeRefresh(route.name === 'home');
    if (!isTV || session === null || route.name !== 'home') return;
    const refresh = (): void => { void refreshHome(session.db); };
    // Vent til forsiden er tegnet. Ingen klassifikationskald under video.
    const timer = setTimeout(refresh, 2500);
    const interval = setInterval(refresh, 5 * 60_000);
    const sub = AppState.addEventListener('change', state => {
      if (state === 'background' || state === 'active') refresh();
    });
    return () => { allowHomeRefresh(false); clearTimeout(timer); clearInterval(interval); sub.remove(); };
  }, [session, route.name]);

  async function afterOnboarding(): Promise<void> {
    try {
      const created = session === null ? await createSession() : await reloadSources(session);
      if (created.sources.length === 0) return;
      setSession(created);
      setRoute({ name: 'home' });
    } catch {
      // Samme grund som i boot(): databasen kan kaste, og en spinner uden
      // udgang er vaerre end en fejlbesked med en knap.
      setRoute({ name: 'error' });
    }
  }

  /**
   * Telefonens egen tilbage-knap.
   *
   * Appen har ingen navigationsstak — ruterne er en union her — og Android
   * goer det eneste den kan uden en: lukker appen. Midt i en film. Nu foelger
   * knappen den samme vej som "Tilbage" paa skaermen: afspiller -> titel ->
   * hjem, og inde i Hjem ét niveau op i land -> kategori -> kanaler. Foerst
   * paa forsiden faar Android lov til at lukke.
   */
  const homeBack = useRef<() => boolean>(() => false);
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      switch (route.name) {
        case 'player':
        case 'vodDetail':
          setRoute({ name: 'home' });
          return true;
        case 'vodPlayer':
          setRoute({ name: 'vodDetail', itemKey: route.itemKey });
          return true;
        case 'trailer':
          setRoute(route.itemKey === null ? { name: 'home' } : { name: 'vodDetail', itemKey: route.itemKey });
          return true;
        case 'home':
          return homeBack.current();
        default:
          return false;
      }
    });
    return () => subscription.remove();
  }, [route]);

  function retryBoot(): void {
    setSession(null);
    setRoute({ name: 'loading' });
    setBootAttempt((n) => n + 1);
  }

  /** Skaermene der ligger oven paa Hjem, med Hjem i behold nedenunder. */
  const overHome =
    route.name === 'player' || route.name === 'vodDetail' || route.name === 'trailer' || route.name === 'vodPlayer';

  // Paa tv tegnes alt i et mindre laerred og skaleres op: se ui/tv.ts.
  // Skaleringen sker om laerredets midte, saa det skubbes foerst ind i
  // fladens midte (positivt: laerredet er mindre end fladen) og vokser
  // derfra ud til kanterne. Fladen maales paa det yderste lag.
  // Laerredet holder TV_SAFE_MARGIN fri langs alle kanter: fjernsynet kan
  // beskaere billedet, og saa skal det yderste ikke vaere noget der bruges.
  //
  // Laerredet maa IKKE have flex: 1 sammen med hoejden: i Yoga slaar
  // flex: 1 (flexBasis 0 + vokse) den faste hoejde, saa laerredet blev lige
  // saa hoejt som hele fladen og efter skaleringen halvanden gang hoejere.
  // Derfor laa menulinjen nederst langt under skaermens kant, mens bredden
  // (tvaeraksen) passede. Laerredet laegges absolut, saa flex ikke blander sig.
  useEffect(() => {
    startTvKeyTracking();
  }, []);

  const [frame, setFrame] = useState({ width: 0, height: 0 });
  // Afspilleren fylder hele fladen, uden fri kant: fjernsynet beskaerer
  // alligevel video i kanten, og en stribe af appens baggrund rundt om
  // billedet saa ud som om appen ikke fyldte skaermen.
  const fullscreen = route.name === 'player' || route.name === 'vodPlayer' || (isTV && route.name === 'trailer');
  const visible = fullscreen ? 1 : 1 - 2 * TV_SAFE_MARGIN;
  const canvasWidth = (frame.width * visible) / TV_SCALE;
  const canvasHeight = (frame.height * visible) / TV_SCALE;
  const canvas =
    isTV && frame.width > 0
      ? {
          position: 'absolute' as const,
          left: 0,
          top: 0,
          width: canvasWidth,
          height: canvasHeight,
          backgroundColor: colors.background,
          // Intet maa tegnes uden for laerredet: en liste der loeb ud over
          // kanten stod i den frie kant, ogsaa mens afspilleren daekkede
          // laerredet ("jeg kan skimte menuen bag ved kanalen").
          overflow: 'hidden' as const,
          transform: [
            { translateX: (frame.width - canvasWidth) / 2 },
            { translateY: (frame.height - canvasHeight) / 2 },
            { scale: TV_SCALE },
          ],
        }
      : styles.root;
  const canvasSize = useMemo(
    () => (isTV && frame.width > 0 ? { width: canvasWidth, height: canvasHeight } : null),
    [canvasWidth, canvasHeight, frame.width],
  );

  return (
    <SafeAreaProvider>
    <CanvasContext.Provider value={canvasSize}>
      {/* Det yderste lag males, saa der ikke staar hvidt uden om laerredet, og maales. */}
      <View
        style={[styles.root, fullscreen && styles.rootBlack]}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout;
          setFrame((current) => (current.width === width && current.height === height ? current : { width, height }));
        }}
      >
      <View style={canvas}>
      {/* Afspillerne tager selv hoejde for udskaeringen: i landskab skal
          billedet helt ud til kanten, i portraet laegger de selv toppen til. */}
      <SafeAreaView
        style={styles.root}
        edges={fullscreen ? [] : ['top', 'left', 'right']}
      >
        <StatusBar style={scheme === 'light' ? 'dark' : 'light'} />
      {route.name === 'loading' && (
        <View style={styles.centered}>
          <ActivityIndicator color={colors.accent} />
        </View>
      )}
      {route.name === 'error' && (
        <View style={styles.centered}>
          <Text style={styles.errorText}>{BOOT_ERROR_TEXT}</Text>
          <TvPressable style={styles.button} onPress={retryBoot}>
            <Text style={styles.buttonText}>Prøv igen</Text>
          </TvPressable>
        </View>
      )}
      {route.name === 'onboarding' && (
        <OnboardingScreen
          notice={route.notice}
          onDone={() => {
            void afterOnboarding();
          }}
        />
      )}
      {/* Hjem bliver staaende under afspilleren og filmsiderne, ikke
          afmonteret: saa staar kanallisten, favoritterne og guiden praecis
          hvor man forlod dem naar man kommer tilbage, rullet og det hele.
          Foer blev alt tegnet forfra fra toppen. Skaermene ovenpaa daekker
          hele fladen, og Hjem tager ingen tryk imens. */}
      {(route.name === 'home' || overHome) && session !== null && (
        <View style={styles.homeHost} pointerEvents={route.name === 'home' ? 'auto' : 'none'}>
        <HomeScreen
          session={session}
          place={place}
          onPlaceChange={setPlace}
          covered={route.name !== 'home'}
          onSelect={(channel, startFrom, neighbours, resumeAtSeconds) =>
            setRoute({ name: 'player', channel, startFrom, zap: neighbours, resumeAtSeconds })
          }
          onOpenVod={(item) => setRoute({ name: 'vodDetail', itemKey: item.key })}
          onTrailer={(title) =>
            setRoute({ name: 'trailer', itemKey: null, trailerId: null, title: title.title, year: title.year, kind: 'movie' })
          }
          backRef={homeBack}
          homeEnabled={homeEnabled}
          onHomeEnabledChange={setHomeEnabledState}
          onSourcesChanged={() => {
            void (async () => {
              // Kilderne er skiftet: sessionen skal laese legitimation for de
              // nye og glemme de fjernede, ellers bygger afspilleren URL'er
              // for et panel der ikke laengere findes.
              setSession(await reloadSources(session));
            })();
          }}
          onSignedOut={(notice) => {
            setSession(null);
            setPlace({ tab: homeEnabled ? 'home' : 'guide', browse: null, vod: null });
            setRoute({ name: 'onboarding', notice });
          }}
        />
        </View>
      )}
      {route.name === 'player' && session !== null && (
        <ThemeProvider scheme="dark">
        <View style={styles.overlay}>
          <PlayerScreen
            // Ny kanal fra en paamindelse mens afspilleren er aaben: tegnes forfra.
            key={`${route.channel.id}:${route.startFrom?.start.getTime() ?? 'live'}`}
            session={session}
            channel={route.channel}
            startFrom={route.startFrom}
            zap={route.zap}
            resumeAtSeconds={route.resumeAtSeconds}
            onBack={goHome}
          />
        </View>
        </ThemeProvider>
      )}
      {route.name === 'vodDetail' && session !== null && (
        <View style={styles.overlay}>
          <VodDetailScreen
            session={session}
            itemKey={route.itemKey}
            autoPlay={route.autoPlay ?? null}
            onOpenCollection={(collectionId) => {
              setPlace(current => ({ ...current, tab: 'vod', vod: { name: 'collection', collectionId } }));
              setRoute({ name: 'home' });
            }}
            onBack={() => setRoute({ name: 'home' })}
            onPlay={(playback) => setRoute({ name: 'vodPlayer', itemKey: route.itemKey, playback })}
            onTrailer={(trailerId, title, year, kind) =>
              setRoute({ name: 'trailer', itemKey: route.itemKey, trailerId, title, year, kind })
            }
          />
        </View>
      )}
      {route.name === 'trailer' && session !== null && (
        <ThemeProvider scheme="dark">
        <View style={styles.overlay}>
          <TrailerScreen
            session={session}
            trailerId={route.trailerId}
            title={route.title}
            year={route.year}
            kind={route.kind}
            onBack={() => setRoute(route.itemKey === null ? { name: 'home' } : { name: 'vodDetail', itemKey: route.itemKey })}
          />
        </View>
        </ThemeProvider>
      )}
      {route.name === 'vodPlayer' && session !== null && (
        <ThemeProvider scheme="dark">
        <View style={styles.overlay}>
          <VodPlayerScreen
            session={session}
            playback={route.playback}
            onBack={() => setRoute({ name: 'vodDetail', itemKey: route.itemKey })}
          />
        </View>
        </ThemeProvider>
      )}
      {isTV && session !== null && route.name === 'home' && <HomeSetupPrompt db={session.db} />}
      {/* Paamindelser om udsendelser: oven paa alt, ogsaa afspilleren. */}
      {session !== null && route.name !== 'loading' && route.name !== 'onboarding' && (
        <ReminderBanner db={session.db} onOpen={(channel) => setRoute({ name: 'player', channel })} />
      )}
      {/* Ny udgave klar: popup uden genstart og uden Indstillinger. Venter
          mens der afspilles, saa den aldrig afbryder en film. */}
      {route.name !== 'loading' && (
        <UpdateBanner quiet={route.name === 'player' || route.name === 'vodPlayer' || route.name === 'trailer'} />
      )}
      </SafeAreaView>
      </View>
      </View>
    </CanvasContext.Provider>
    </SafeAreaProvider>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  rootBlack: { backgroundColor: '#000000' },
  homeHost: { flex: 1 },
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.background,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: theme.spacing.lg,
  },
  errorText: {
    color: colors.text,
    fontSize: 15,
    textAlign: 'center',
    marginBottom: theme.spacing.lg,
  },
  button: {
    backgroundColor: colors.accent,
    borderRadius: theme.radius,
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.lg,
  },
  buttonText: { color: colors.text, fontSize: 16, fontWeight: '600' },
});
