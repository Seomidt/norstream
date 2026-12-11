import { liveFailureSnapshot } from './liveDiagnostics.js';
import type { LiveFailureReason } from './liveDiagnostics.js';
import { useUniformAudio } from './uniformAudio.js';
import { watchArchivePreparation } from './archivePreparation.js';
import { setPlaybackSnapshot, closePlaybackSnapshot } from '../../diagnostics/reporter.js';
import { channelEpgSummary } from '../../diagnostics/channelEpg.js';
import { TV_CODEC_OPTIONS, TV_UNIFORM_AUDIO_OPTIONS, netSummary, videoFrameSummary } from './tvCodec.js';
import type { VideoFrameSample } from './tvCodec.js';
import { ArchiveWatchdog, ArchiveVideoClock, nativeFailureDetails, playbackClock, playbackFailureKind } from './archiveWatchdog.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { VideoView, useVideoPlayer } from 'expo-video';
import type { SubtitleTrack } from 'expo-video';
import { XtreamClient, buildTimeshiftUrl, detectTimeshiftDialect, formatTimeshiftStart, panelOffsetForDate } from '@norstream/core';
import type { PanelClock, Programme, StreamFormat, TimeshiftDialect } from '@norstream/core';
import type { AppSession } from '../../session.js';
import { listChannels } from '../../storage/channels.js';
import type { StoredChannel } from '../../storage/channels.js';
import { getNowNext } from '../../storage/programmes.js';
import {
  getPanelOffsetMinutes,
  getSubtitlePreference,
  getTimeshiftDialect,
  setTimeshiftDialect,
} from '../../storage/settings.js';
import type { SubtitlePreference } from '../../storage/settings.js';
import { ensureEpg } from '../../sync/epgCache.js';
import { withPanel } from '../../sync/panelGate.js';
import { refreshPanelClock } from '../../sync/panelClock.js';
import { ChannelLogo } from '../../ui/ChannelLogo.js';
import { liveUrlFor } from '../../sources/access.js';
import { streamSource } from '../../net/doh.js';
import { theme } from '../../ui/theme.js';
import { useStyles, useTheme } from '../../ui/ThemeContext.js';
import type { ThemeColors } from '../../ui/theme.js';
import { isTV } from '../../ui/tv.js';
import { TvPressable } from '../../ui/TvPressable.js';
import { setLastChannelId } from '../../storage/settings.js';
import { recordChannelWatch, saveArchiveProgress } from '../../storage/history.js';
import { archiveComplete, archiveCompleteAt, archiveContinuation, archivePlaybackBounds, archiveWindow, MINUTE_SHORTFALL_TOLERANCE_MS } from './archiveContinuation.js';
import { PlaybackConnection } from './playbackConnection.js';
import { LivePlaybackHealth, PlaybackRecovery } from './playbackRecovery.js';
import { MAX_SEEN_WAIT_MS, WAITING_FOR_SIGNAL, isLiveResume, liveSeenLine, liveSeenState, markLiveResume, seenOnly } from './liveSeen.js';
import type { LiveSeenState } from './liveSeen.js';
import { clockOf, logEvent } from '../../diagnostics/log.js';
import { FALLBACK_FORMAT, formatForPlatform, hasFormatFallback, surfaceTypeForPlatform } from './format.js';
import { restartBlockFor, restartHint } from './restart.js';
import { TrackPicker } from './TrackPicker.js';
import { ChannelOverlay } from './ChannelOverlay.js';
import { LandscapePlayer, useLandscape } from './Landscape.js';
import { isRadioKey } from '../../sync/radioBrowser.js';
import { RadioView } from './RadioView.js';
import { useSaveSong } from '../radio/useSaveSong.js';
import { useRadioNowPlaying } from './useRadioNowPlaying.js';
import type { RadioState } from './RadioView.js';
import { pickPreferredSubtitle, sameTrack, trackName } from './tracks.js';
import type { RestartBlock } from './restart.js';
import { SeekButtons } from './SeekButtons.js';
import { ArchiveProgress } from './ArchiveProgress.js';
import { archiveProgressTime } from './archiveProgress.js';

interface Props {
  session: AppSession;
  channel: StoredChannel;
  onBack: () => void;
  /**
   * Programmet der skal afspilles fra begyndelsen. Saettes af guiden, hvor
   * start-forfra har sit synlige hjem: man trykker paa et afsluttet program,
   * ikke paa en knap man skal vide findes.
   */
  startFrom?: Programme;
  /**
   * Listen kanalen stod i, til at zappe op og ned uden at gaa tilbage.
   * Uden den er der ingen pile.
   */
  zap?: StoredChannel[];
  /** Forsidens "Fortsaet": spol hertil naar arkivstreamen er klar. */
  resumeAtSeconds?: number;
}

/** Mere laesetid til kanal og program ved zap paa TV. */
const CHANNEL_BANNER_MS = isTV ? 10_000 : 3_000;

const MAX_RETRIES = 2;
const RETRY_BACKOFF_MS = 1500;
/** Efter gentagne korte live-forbindelser: laengere pause, saa panelet naar at slippe den gamle (v424). */
const ESCALATED_BACKOFF_MS = 5000;
/** Hvor laenge afspilleren maa haenge i buffering MIDT i afspilningen foer vi
 *  kalder det et udfald og genforbinder. Laengere, saa en kort genbuffring
 *  ikke river billedet ned. */
const STALL_TIMEOUT_MS = 15_000;
/** Live maa genforbinde hurtigt; arkivets foerste seek faar laengere tid. */
const INITIAL_STALL_TIMEOUT_MS = 8000;
/** Arkivets foerste buffer og seek skal naa at blive klar foer genforbindelse. */
const ARCHIVE_INITIAL_TIMEOUT_MS = 30_000;
/** Frosset billede: hvor tit positionen tjekkes, og hvor laenge den maa staa stille foer der genforbindes (v353). */
const FROZEN_CHECK_MS = 3000;
const FROZEN_AFTER_MS = 12_000;

export function PlayerScreen({
  session,
  channel: initialChannel,
  onBack,
  startFrom: initialStartFrom,
  zap,
  resumeAtSeconds,
}: Props) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const landscape = useLandscape();
  /**
   * Kanalen der spilles. Begynder som den man kom med, og skifter naar man
   * zapper: samme skaerm, samme afspiller, ny stream — saa panelets ene
   * forbindelse slippes og tages igen ét sted, ikke gennem en ny skaerm.
   */
  const [channel, setChannel] = useState(initialChannel);
  /** Start-forfra gaelder kun den kanal man kom med; et zap er altid direkte. */
  const [startFrom, setStartFrom] = useState(initialStartFrom);
  /** Kanalen foer sidste zap, til ⇄ mellem kampen og nyhederne. */
  const [previous, setPrevious] = useState<StoredChannel | null>(null);
  /** Banneret efter et zap: navn og nu-titel, i tre sekunder. */
  const [bannerUntil, setBannerUntil] = useState(0);
  // Uden den ligger Tilbage-knappen under telefonens navigationslinje.
  const insets = useSafeAreaInsets();
  /**
   * Null indtil arkiv-URLen er bygget, naar afspilningen kommer fra guiden.
   *
   * Panelet tillader én samtidig forbindelse. Startede vi paa live-URLen og
   * skiftede bagefter, ville arkiv-streamen bede om forbindelse nummer to og
   * blive afvist — af den stream vi selv lige havde aabnet.
   */
  const access = session.access(channel.sourceId);
  const [streamRequest, setStreamRequest] = useState(() => ({
    uri: startFrom !== undefined ? null : liveUrlFor(access, channel, formatForPlatform()),
    revision: 0,
  }));
  const source = streamRequest.uri;
  const sourceRevision = streamRequest.revision;
  const changingSource = useRef(false);
  const archiveRequest = useRef(0);
  const preparingArchive = useRef(false);
  const startFromHandled = useRef(false);
  const recovery = useRef(new PlaybackRecovery(MAX_RETRIES));
  const liveHealth = useRef(new LivePlaybackHealth());
  const cancelPendingRetry = useRef<() => void>(() => undefined);
  const nativeFailure = useRef<() => void>(() => undefined);
  const playbackStatus = useRef<(status: string) => void>(() => undefined);
  const playIntent = useRef(true);
  const refreshArchiveEnd = useRef<() => void>(() => undefined);
  /** Stykket sluttede foer spoletiden: vent paa panelets naeste minut (v424). */
  const archiveEndedShort = useRef<() => void>(() => undefined);
  /** Hvornaar et stykkeskift begyndte (EOF), til loglinjen om hvor laenge det tog. */
  const archiveSwitchStartedAt = useRef<number | null>(null);
  const archiveFormat = useRef<StreamFormat | null>(null);
  const archiveClock = useRef<PanelClock | null>(null);
  /** Hvorfor kilden sidst blev skiftet: staar i loggen, saa appens egne genindlaesninger kan skelnes fra panelets (v424). */
  const sourceReason = useRef('start');
  const requestSource = useCallback((uri: string | null, reason = 'ukendt'): void => {
    changingSource.current = true;
    sourceReason.current = reason;
    // En fejl kan kraeve en ny indlaesning af praecis samme URL.
    setStreamRequest((request) => ({ uri, revision: request.revision + 1 }));
  }, []);
  /**
   * Appen i baggrunden (v424): kilden slippes helt, saa panelets ene
   * forbindelse er fri til en anden enhed, og tages igen ved tilbagevenden.
   * Foer blev afspilleren kun pauset, og forbindelsen stod aaben i timer.
   */
  const [suspended, setSuspended] = useState(false);
  const suspendedRef = useRef(false);
  /** En live-genforbindelse er i gang: vis "Forbinder …" i stedet for et frosset billede. */
  const [reconnecting, setReconnecting] = useState(false);
  /**
   * v439: kanalens signal er vaek hos udbyderen, og panelet sender kun det
   * minut der allerede er vist. Native kasserer det (liveSeen.ts); skaermen
   * siger "Venter på signal …" og genforbinder uden at bruge forsoegene.
   */
  const [waitingForSignal, setWaitingForSignal] = useState(false);
  const liveSeen = useRef<LiveSeenState | null>(null);
  const loadStartedAt = useRef(0);
  const seenWaitSince = useRef<number | null>(null);
  const loggedSkip = useRef(false);
  /** Sidste native tal fra timeUpdate (billeder, buffer, netvaerk), til diagnoselinjerne. */
  const lastFrameSample = useRef<VideoFrameSample | null>(null);
  /** Efter et udfald: det foerste timeUpdate baerer netvaerkstallene fra den afsluttede indlaesning. */
  const pendingNetLog = useRef(false);
  /** Hoejst ét opslag af kontoens forbindelser i minuttet. */
  const lastConnectionsCheck = useRef(0);
  const [now, setNow] = useState<Programme | null>(null);
  const [next, setNext] = useState<Programme | null>(null);
  /**
   * Hvorfor start-forfra ikke kan bruges lige nu — eller `null` naar den kan.
   *
   * Knappen skjulte sig foer, naar en af forudsaetningerne manglede. Det ser
   * ud som om funktionen ikke findes, og der er ingen vej videre for den der
   * staar med telefonen. Nu staar den der og siger hvad der mangler.
   *
   * `undefined` betyder "ved det ikke endnu": foerste render sker foer
   * programdata er laest, og hverken knappen eller forklaringen maa blinke
   * forbi paa et grundlag vi ikke har naaet at faa.
   */
  const [restartBlock, setRestartBlock] = useState<RestartBlock | null | undefined>(undefined);
  const [repairing, setRepairing] = useState(false);
  /**
   * Sat naar en start-forfra endte som direkte udsendelse alligevel.
   *
   * Foer skete det i stilhed: man trykkede paa et afsluttet program og fik
   * live-udsendelsen uden et ord om hvorfor. Det ligner en app der ikke
   * virker, og der er ingen vej videre naar man ikke ved hvad der manglede.
   */
  const [fellBackToLive, setFellBackToLive] = useState(false);
  /**
   * Sat naar en start-forfra indhentede den levende kant og gled over i
   * direkte. En udsendelse man ser forfra mens den stadig sendes, har kun
   * arkiv frem til "nu"; naar afspilningen naar dertil, ville billedet ellers
   * staa sort midt i udsendelsen. Saa fortsaetter vi direkte i stedet.
   */
  const [caughtUpToLive, setCaughtUpToLive] = useState(false);
  // Kommer vi fra guiden med et program, er afspilningen en start-forfra fra
  // foerste billede — ogsaa foer dialekten er laest, saa format-fallbacket
  // aldrig naar at slaa til paa en timeshift-URL.
  const [restarted, setRestarted] = useState(startFrom !== undefined);
  const [triedFallback, setTriedFallback] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  /**
   * Radio har intet billede, saa der er intet at se paa mens man venter.
   * Derfor siges det med ord hvor langt afspilleren er: forbinder, spiller
   * (og med hvor mange lydspor), eller fejl. Det er ogsaa det der skal til
   * for at kunne sige *hvorfor* en radiokanal er stum.
   */
  const [audioState, setAudioState] = useState<string>('Forbinder …');
  const [radioState, setRadioState] = useState<RadioState>('connecting');
  const [playing, setPlaying] = useState(true);
  /**
   * Det arkiv-stykke der spiller: udsendelsen, hvor stykket begynder (ms), og
   * hvor langt ind der skal spoles naar det er klar. Et stykke slutter dér
   * hvor panelets arkiv sluttede, da det blev bedt om — ved start-forfra paa
   * en udsendelse der sendes, er det midt i den. Se archiveContinuation.
   */
  const archiveRef = useRef<{ programme: Programme; playbackStop: Date; segmentStart: number; seekSeconds: number; durationSeconds: number; format: StreamFormat; dialect: TimeshiftDialect; panelOffsetMinutes: number; requestedAt?: number } | null>(null);
  /** Afspillerens position i det nuvaerende stykke, i sekunder. */
  const positionRef = useRef(0);
  const readArchiveProgress = useCallback(() => {
    const segment = archiveRef.current;
    return segment === null ? null : archiveProgressTime(segment.programme, segment.segmentStart, positionRef.current, segment.playbackStop);
  }, []);
  /** playFromStart, til lyttere der er sat op foer den er defineret laengere nede. */
  const playFromStartRef = useRef<(programme: Programme, from?: Date, seekSeconds?: number, reconnect?: boolean, untilMs?: number) => Promise<void>>(async () => undefined);

  // "Se videre" oeverst i favoritterne: den kanal der sidst blev set.
  useEffect(() => {
    void setLastChannelId(session.db, channel.id).catch(() => undefined);
    // Og forsidens "Sidst sete".
    void recordChannelWatch(session.db, channel.id).catch(() => undefined);
  }, [session.db, channel.id]);

  /**
   * Listen der zappes i: den man kom fra. Aabnes kanallisten (v340) uden
   * en liste, bliver det favoritterne — ogsaa for pil venstre/hoejre.
   */
  const [zapChannels, setZapChannels] = useState<StoredChannel[]>(zap ?? []);
  const zapList = zapChannels;
  const zapIndex = zapList.findIndex((entry) => entry.id === channel.id);
  /** Kanallisten oven paa billedet (v340). */
  const [showingChannels, setShowingChannels] = useState(false);
  const openChannels = useCallback((): void => {
    if (zapChannels.length > 1) {
      setShowingChannels(true);
      return;
    }
    void listChannels(session.db, { favouritesOnly: true, limit: 120 })
      .then((favourites) => {
        if (favourites.length > 0) setZapChannels(favourites);
        setShowingChannels(true);
      })
      .catch(() => setShowingChannels(true));
  }, [zapChannels.length, session.db]);

  const zapTo = useCallback(
    (target: StoredChannel): void => {
      if (target.id === channel.id) return;
      setPrevious(channel);
      archiveRequest.current += 1;
      preparingArchive.current = false;
      recovery.current.reset();
      liveHealth.current.reset();
      playIntent.current = true;
      archiveFormat.current = null;
      archiveClock.current = null;
      setChannel(target);
      setStartFrom(undefined);
      setRestarted(false);
      archiveRef.current = null;
      setFellBackToLive(false);
      setCaughtUpToLive(false);
      setTriedFallback(false);
      setStreamError(null);
      setRestartBlock(undefined);
      setNow(null);
      setNext(null);
      setReconnecting(false);
      setBannerUntil(Date.now() + CHANNEL_BANNER_MS);
      requestSource(liveUrlFor(session.access(target.sourceId), target, formatForPlatform()), 'zap');
    },
    [channel, session, requestSource],
  );

  const [bannerTick, setBannerTick] = useState(0);
  useEffect(() => {
    if (bannerUntil === 0) return;
    const timer = setTimeout(() => setBannerTick((value) => value + 1), Math.max(0, bannerUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [bannerUntil]);
  const bannerShown = bannerUntil > Date.now() && bannerTick >= 0;

  /**
   * Radio spiller videre naar skaermen slukkes eller appen gaar i baggrunden,
   * med styring i notifikationen. Kraever supportsBackgroundPlayback i
   * app.json (forgrundstjeneste paa Android). Tv goer det ikke: et
   * billede uden skaerm er bare panelets ene forbindelse brugt paa ingenting.
   */
  // Radio-behandling (skjult video, baggrundslyd, radio-UI) er for AEGTE
  // radio: en internetradio-station (isRadioKey), eller en panel-kanal hvis
  // navn ligner radio OG som viser sig ikke at have billede. Foer var alene
  // navnet nok — saa en video-kanal med "radio" i navnet (fx en musik-tv-
  // kanal) fik radio-UI'et, videoen blev skjult, og i fuld skaerm stod den
  // sort selv om previewet (uden radio-grenen) viste billede. hasVideo
  // afgoeres naar streamen melder sine spor; indtil da vises billedet.
  const nameLooksRadio = /radio/i.test(channel.name);
  const definiteRadio = isRadioKey(channel.id);
  const [hasVideo, setHasVideo] = useState<boolean | null>(null);
  useEffect(() => setHasVideo(null), [channel.id]);
  const isRadio = definiteRadio || (nameLooksRadio && hasVideo === false);
  // Sang og cover, kun for internetradio (stationens egen Icecast-adresse):
  // panelets radiokanaler gaar gennem panelet og sender ingen titel.
  const nowPlaying = useRadioNowPlaying(isRadioKey(channel.id) ? channel.streamUrl : null, channel.name, isRadio && radioState === 'playing');
  const saveSong = useSaveSong(session.db, nowPlaying, channel.name);
  // En vedvarende native afspiller. En dynamisk source her oprettede en NY
  // afspiller ved hvert URL-skift; replace-effekten aabnede derefter kilden
  // endnu en gang og smed dens buffer vaek. Panelet har kun én forbindelse.
  const uniformAudio = useUniformAudio(session.db);
  const player = useVideoPlayer(null, (p) => {
    p.loop = false;
    p.staysActiveInBackground = isRadio;
    p.showNowPlayingNotification = isRadio;
    // Hvert sekund: hvor langt arkivstreamen er naaet, til "Fortsaet".
    p.timeUpdateEventInterval = 1;
  }, isTV ? (uniformAudio ? TV_UNIFORM_AUDIO_OPTIONS : TV_CODEC_OPTIONS) : undefined);
  const connection = useMemo(() => new PlaybackConnection(player), [player]);
  // onBack er en ny funktion ved hver tegning af App (tema-timeren tegner
  // mindst hver time). Gik den ind i finishArchive's afhaengigheder, genstartede
  // afspillerens effekter og tabte ventende genforsoeg (v424).
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const finishArchive = useCallback((): void => {
    // Naar udsendelsen er set til ende (EPG-slut naaet, v425, eller de 15 min
    // slutmargen, v395) afsluttes automatisk til oversigten. Intet slutvalg
    // og ingen genstart af den samme faerdige udsendelse.
    playIntent.current = false;
    archiveRequest.current += 1;
    connection.setPlayingIntent(false);
    cancelPendingRetry.current();
    try { player.pause(); } catch { /* Afspilleren kan vaere lukket. */ }
    logEvent('arkiv', 'slutgraense v425: udsendelsen er slut (EPG-slut eller slutmargen naaet); tilbage til oversigten');
    onBackRef.current();
  }, [connection, player]);
  const changePlaybackIntent = useCallback((desired: boolean): boolean => {
    playIntent.current = desired;
    connection.setPlayingIntent(desired);
    if (connection.seeking) return false;
    if (!desired) {
      liveHealth.current.suspend();
      cancelPendingRetry.current();
    } else if (player.status === 'error' && source !== null) {
      recovery.current.reset();
      liveHealth.current.reset();
      const segment = archiveRef.current;
      if (segment !== null) segment.seekSeconds = positionRef.current;
      requestSource(source, 'genoptag efter fejl');
      return false;
    } else if (player.status === 'idle' && archiveRef.current !== null && connection.committed) {
      refreshArchiveEnd.current();
      return false;
    } else {
      playbackStatus.current(player.status);
    }
    return !desired || (!connection.seeking && !changingSource.current && !preparingArchive.current);
  }, [player, connection, source, requestSource]);

  /**
   * Fremdrift i arkivet, til forsidens "Fortsaet": gemmes hvert tiende
   * sekund mens en udsendelse startet forfra spiller. Og "Fortsaet" den
   * anden vej: naar streamen er klar, spoles der til hvor man slap.
   */
  const lastSaved = useRef(0);
  const archiveVideoClock = useRef(new ArchiveVideoClock());
  useEffect(() => {
    let lastVideoLog = 0;
    const subscription = player.addListener('timeUpdate', (sample: { currentTime: number } & VideoFrameSample) => {
      const { currentTime } = sample;
      // Kun observation: ingen seek, kildevalg eller ekstra medieforbindelse.
      const context = archiveRef.current;
      setPlaybackSnapshot({ observedAt: Date.now(), mode: context === null ? 'live' : 'archive',
        status: player.status, playing: player.playing, position: currentTime,
        buffered: sample.bufferedPosition ?? undefined, duration: player.duration,
        programmeStart: context?.programme.start.getTime(), programmeStop: context?.programme.stop.getTime(),
        segmentStart: context?.segmentStart, queued: sample.videoQueuedFrames ?? undefined,
        rendered: sample.videoRenderedFrames ?? undefined, dropped: sample.videoDroppedFrames ?? undefined });
      // v439: foer connection.position, som afviser tal mens en kilde indlaeses:
      // netop da ved native om forbindelsen kun har leveret allerede vist indhold.
      const seen = context === null ? liveSeenState(sample, Date.now()) : null;
      if (seen !== null) {
        liveSeen.current = seen;
        if (!seen.waiting && player.playing) {
          seenWaitSince.current = null;
          setWaitingForSignal(false);
          if (seen.skippedSeconds > 0 && !loggedSkip.current) {
            loggedSkip.current = true;
            logEvent('afspiller', liveSeenLine(seen.skippedSeconds));
          }
        }
      }
      // Positionen bekraefter ogsaa seek mens load stadig afventer det.
      if (!connection.position(currentTime)) return;
      positionRef.current = isTV && context !== null
        ? archiveVideoClock.current.observe(currentTime, sample.videoRenderedFrames)
        : currentTime;
      lastFrameSample.current = sample;
      if (pendingNetLog.current) {
        pendingNetLog.current = false;
        logEvent('afspiller', netSummary(sample, currentTime));
      }
      // Native videofremdrift: et fremadgaaende lydur beviser ikke nye billeder.
      // TV, baade arkiv og live (v424), hoejst hver 30 s og aldrig under kilde/seek-skift.
      if (isTV && connection.active && !changingSource.current && player.playing && Date.now() - lastVideoLog >= 30_000) {
        const summary = videoFrameSummary(sample, currentTime);
        if (summary !== null) {
          logEvent(context === null ? 'afspiller' : 'arkiv', summary);
          lastVideoLog = Date.now();
        }
      }
      if (connection.active && !everReady.current) playbackStatus.current(player.status);
      const segment = archiveRef.current;
      if (segment === null && !isRadio) liveHealth.current.position(currentTime, Date.now(), player.playing);
      const absolutePosition = positionRef.current + (segment === null ? 0 : segment.segmentStart / 1000);
      if (recovery.current.position(absolutePosition, Date.now(), player.playing)) {
        cancelPendingRetry.current();
        setStreamError(null);
      }
      if (!restarted || startFrom === undefined) return;
      // Positionen i hele udsendelsen, ogsaa naar et senere stykke af arkivet spiller.
      const absolute = positionRef.current + (segment === null ? 0 : (segment.segmentStart - startFrom.start.getTime()) / 1000);
      if (absolute - lastSaved.current < 10 && absolute >= lastSaved.current) return;
      lastSaved.current = absolute;
      void saveArchiveProgress(session.db, channel.id, startFrom, absolute, Date.now()).catch(() => undefined);
    });
    return () => { subscription.remove(); closePlaybackSnapshot(); };
  }, [player, connection, restarted, startFrom, session.db, channel.id, isRadio]);
  useEffect(() => {
    try {
      player.staysActiveInBackground = isRadio;
      player.showNowPlayingNotification = isRadio;
    } catch {
      // Afspilleren er vaek.
    }
  }, [player, isRadio]);

  /**
   * Undertekster i live-tv. Samme regler som for film: det foretrukne sprog
   * fra Indstillinger vaelges af sig selv naar streamen melder sine spor,
   * og man kan skifte i vaelgeren. Streamen skifter ved start-forfra og ved
   * fallback til det andet format, og hver ny stream melder sine spor
   * paa ny — derfor vaelges der igen for hver kilde, ikke kun én gang.
   */
  const [subtitleTracks, setSubtitleTracks] = useState<SubtitleTrack[]>([]);
  const [subtitle, setSubtitle] = useState<SubtitleTrack | null>(null);
  const [showingSubtitles, setShowingSubtitles] = useState(false);
  const preference = useRef<SubtitlePreference | null>(null);
  /** Kilden der sidst fik valgt spor af sig selv; en ny kilde faar et nyt valg. */
  const autoPickedFor = useRef<string | null>(null);
  /** Brugeren har valgt selv for denne kilde; saa roeres der ikke ved det. */
  const userPickedFor = useRef<string | null>(null);

  const autoSelectSubtitle = useCallback(
    (tracks: SubtitleTrack[]): void => {
      const preferred = preference.current;
      if (preferred === null || source === null) return;
      if (userPickedFor.current === source || autoPickedFor.current === source) return;
      const track = pickPreferredSubtitle(tracks, preferred);
      if (track === null) return;
      autoPickedFor.current = source;
      try {
        player.subtitleTrack = track;
        setSubtitle(track);
      } catch {
        // Afspilleren er vaek.
      }
    },
    [player, source],
  );

  useEffect(() => {
    let cancelled = false;
    void getSubtitlePreference(session.db).then((value) => {
      if (cancelled) return;
      preference.current = value;
      try {
        autoSelectSubtitle(player.availableSubtitleTracks);
      } catch {
        // Afspilleren er vaek.
      }
    });
    return () => {
      cancelled = true;
    };
  }, [session.db, player, autoSelectSubtitle]);

  useEffect(() => {
    const subscription = player.addListener('playingChange', ({ isPlaying }: { isPlaying: boolean }) => {
      setPlaying(isPlaying);
    });
    return () => subscription.remove();
  }, [player]);

  // Kun metadata fra den kilde vi faktisk har bedt om maa godkendes.
  useEffect(() => {
    const loaded = player.addListener('sourceLoad', ({ videoSource, duration, availableVideoTracks, availableAudioTracks }) => {
      if (!connection.sourceLoaded(videoSource)) return;
      if (archiveRef.current !== null) {
        logEvent('arkiv', `metadata klar: laengde ${Number.isFinite(duration) && duration > 0 ? duration.toFixed(3) : '?'} s, ${availableVideoTracks.length} videospor, ${availableAudioTracks.length} lydspor`);
      }
      if (connection.committed && !changingSource.current) playbackStatus.current(player.status);
    });
    const status = player.addListener('statusChange', ({ status }) => connection.status(status));
    return () => { loaded.remove(); status.remove(); };
  }, [player, connection]);

  /** Et endt arkiv-stykke er ikke noedvendigvis en faerdig udsendelse.
   * Fortsaet ved dens faktiske position; mangler panelet data, vent uden at
   * gentage gamle minutter eller springe resten af udsendelsen over. */
  const caughtUpHandled = useRef(false);
  useEffect(() => {
    if (restarted) caughtUpHandled.current = false;
  }, [restarted]);
  useEffect(() => {
    let waitTimer: ReturnType<typeof setTimeout> | null = null;
    const observedPosition = (): number => isTV
      ? archiveVideoClock.current.read(player.currentTime)
      : playbackClock(positionRef.current, player.currentTime, connection.prepared);
    const continueArchive = (): void => {
      if (isRadio || !restarted || caughtUpHandled.current || changingSource.current || preparingArchive.current || !connection.committed || !playIntent.current) return;
      if (AppState.currentState !== null && AppState.currentState !== 'active') return;
      if (waitTimer !== null) return;
      const segment = archiveRef.current;
      // Intet arkiv-stykke endnu (v362): fra guiden skabes afspilleren uden
      // kilde, og play() paa en tom afspiller melder straks "spillet til
      // ende". Det blev taget for "indhentet live" — appen bad om
      // live-stroemmen og et sekund senere om arkivet, to forbindelser i
      // traek til et panel der tillader én, og skiltet "Du er naaet til
      // direkte" stod paa. Loggen fra tv'et viste det: "stroemmen sluttede
      // ved 0 s (stykke fra ?) → live" i samme sekund som "beder om arkiv".
      if (segment === null) {
        logEvent('arkiv', 'spillet til ende uden arkiv-stykke (tom afspiller): ignoreres');
        return;
      }
      const airing = segment.programme;
      // Det sidste timeUpdate kan ligge et sekund foer slut. Native tid
      // giver den faktiske ende, saa hvert styk-skift ikke gentager et sekund.
      const endedAt = isTV ? archiveVideoClock.current.read(player.currentTime, true) : player.currentTime;
      if (Number.isFinite(endedAt) && endedAt > positionRef.current) positionRef.current = endedAt;
      const nowMs = Date.now();
      const next = archiveContinuation(archivePlaybackBounds(airing, segment.playbackStop.getTime()), segment.segmentStart, positionRef.current, nowMs);
      // Leverede panelet maerkbart mindre end bestilt, skal det kunne ses:
      // ligger kanten ved EPG-slut gemmer panelet arkiv pr. udsendelse;
      // vandrer den, halter panelets arkiv efter live (v424).
      // Arkivmaaling v430: altid, ogsaa naar alt kom. Svarer paa hvor laenge
      // efter EPG-slut hele udsendelsen ligger i arkivet: et stykke der er
      // bestilt kort efter slut og leveret helt, viser at det var der.
      logEvent('arkiv', `panelet leverede ${positionRef.current.toFixed(3)} af ${segment.durationSeconds} s (kant ${clockOf(segment.segmentStart + positionRef.current * 1000)}, EPG-slut ${clockOf(airing.stop.getTime())}${segment.durationSeconds - positionRef.current > 5 ? ', for lidt' : ', helt'}; stykket bestilt ${afterEnd(airing.stop.getTime(), segment.requestedAt)})`);
      logEvent(
        'arkiv',
        `stroemmen sluttede ved ${positionRef.current.toFixed(3)} s (stykke fra ${clockOf(segment.segmentStart)}) → ${next.kind}${next.kind === 'continue' ? ` fra ${clockOf(next.from.getTime())} +${next.seekSeconds.toFixed(3)} s` : ''}`,
      );
      if (next.kind === 'wait') {
        setRadioState('connecting');
        setAudioState('Venter på næste arkivstykke …');
        // Ingen nye data endnu. Genstart ikke det samme minut, og spring
        // heller ikke de sidste sekunder over naar programmet lige sluttede.
        const waitingAt = positionRef.current;
        // Sidste billedhaendelse kan ligge foer native EOF. Sammenlign
        // samme billedur for tilbagespoling, ikke med EOF's nyere lydtid.
        const waitingObservedAt = observedPosition();
        waitTimer = setTimeout(() => {
          waitTimer = null;
          // Brugeren kan have spolet tilbage eller genoptaget i det gamle
          // stykke mens vi ventede. Afbryd aldrig sund afspilning for det.
          const position = observedPosition();
          if (position < waitingObservedAt - 1 || (player.playing && position > Math.max(waitingAt, waitingObservedAt) + 0.25)) return;
          continueArchive();
        }, 15_000);
        return;
      }
      if (next.kind === 'continue') {
        // Arkivet sluttede midt i udsendelsen: hent det igen fra det punkt man
        // naaede. Kom der intet nyt to gange i traek, har panelet ikke mere.
        if (recovery.current.ended(segment.segmentStart / 1000 + positionRef.current)) {
          archiveSwitchStartedAt.current = nowMs;
          void playFromStartRef.current(airing, next.from, next.seekSeconds, true);
          return;
        }
        logEvent('arkiv', 'to fortsaettelser uden nye sekunder: stopper gentagelsen');
        setStreamError('Arkivet leverer ikke mere lige nu. Prøv igen.');
        return;
      }
      if (next.kind === 'done') {
        // Kanten naaede EPG-slut (eller slutmargenen): der hentes ikke flere
        // stykker. Et stykkeskift efter at udsendelsen var slut, var det der
        // froes paa tv'et (v425).
        logEvent('arkiv', `udsendelsen er slut v425: kanten ${clockOf(segment.segmentStart + positionRef.current * 1000)}; EPG-slut ${clockOf(airing.stop.getTime())}, slutgraense ${clockOf(segment.playbackStop.getTime())}; henter ikke flere stykker`);
        finishArchive();
        return;
      }
      archiveRef.current = null;
      caughtUpHandled.current = true;
      setRestarted(false);
      setCaughtUpToLive(true);
      setBannerUntil(Date.now() + CHANNEL_BANNER_MS);
      recovery.current.reset();
      liveHealth.current.reset();
      requestSource(liveUrlFor(access, channel, formatForPlatform()), 'indhentet live');
    };
    refreshArchiveEnd.current = continueArchive;
    const subscription = player.addListener('playToEnd', continueArchive);
    return () => {
      subscription.remove();
      if (waitTimer !== null) clearTimeout(waitTimer);
      if (refreshArchiveEnd.current === continueArchive) refreshArchiveEnd.current = () => undefined;
    };
  }, [player, connection, sourceRevision, isRadio, restarted, access, channel, requestSource, finishArchive]);

  /**
   * Videosporet, til én linje i bjaelken paa tv: format, stoerrelse og om
   * enheden kan afkode det. Groen skaerm med lyd (DR startet forfra) kan
   * ikke ses herfra, men det kan et "understoettet: nej".
   */
  const [videoInfo, setVideoInfo] = useState<string | null>(null);
  useEffect(() => {
    const describe = (track: { mimeType: string | null; size: { width: number; height: number }; isSupported: boolean; frameRate?: number | null } | null): string | null => {
      if (track === null) return null;
      const codec = (track.mimeType ?? 'ukendt').replace('video/', '');
      const fps = typeof track.frameRate === 'number' && track.frameRate > 0 ? ` ${Math.round(track.frameRate)} fps` : '';
      return `${codec} ${track.size.width}×${track.size.height}${fps} · ${track.isSupported ? 'understøttet' : 'IKKE understøttet af enheden'}`;
    };
    const subscription = player.addListener('videoTrackChange', ({ videoTrack }: { videoTrack: { mimeType: string | null; size: { width: number; height: number }; isSupported: boolean; frameRate?: number | null } | null }) => {
      setVideoInfo(describe(videoTrack));
      // Meldte streamen et billedspor, er det ikke radio (uanset navn). Kun
      // opgradering til "har billede": et forbigaaende null under opstart maa
      // ikke faa en video-kanal til at skifte til radio-UI.
      if (videoTrack !== null) setHasVideo(true);
    });
    return () => subscription.remove();
  }, [player]);

  useEffect(() => {
    const subscription = player.addListener(
      'availableSubtitleTracksChange',
      ({ availableSubtitleTracks }: { availableSubtitleTracks: SubtitleTrack[] }) => {
        setSubtitleTracks(availableSubtitleTracks);
        setSubtitle(player.subtitleTrack);
        autoSelectSubtitle(availableSubtitleTracks);
      },
    );
    return () => subscription.remove();
  }, [player, autoSelectSubtitle]);

  function chooseSubtitle(track: SubtitleTrack | null): void {
    if (source !== null) userPickedFor.current = source;
    player.subtitleTrack = track;
    setSubtitle(track);
    setShowingSubtitles(false);
  }

  useEffect(() => {
    let cancelled = false;

    async function loadEpg(): Promise<void> {
      // Opslaget sker paa kanalens eget id — Xtreams stream_id. I v1 gik det
      // gennem epg_channel_id, som 87 % af panelets kanaler ikke har, saa
      // start-forfra var utilgaengeligt for dem uanset deres arkiv.
      const result = await getNowNext(session.db, channel.id, new Date());
      if (cancelled) return;
      setNow(result.now);
      setNext(result.next);

      const dialect = await getTimeshiftDialect(session.db, channel.sourceId);
      if (cancelled) return;
      setRestartBlock(restartBlockFor(channel.hasArchive, dialect !== null, result.now !== null));
      logEvent('epg', channelEpgSummary(channel, { hasDialect: dialect !== null, hasCurrent: result.now !== null }));

    }

    void loadEpg();
    return () => {
      cancelled = true;
    };
  }, [session.db, channel, startFrom]);

  useEffect(() => {
    if (source === null) return;
    if (suspended) {
      // Baggrund (v424): slip panelets ene forbindelse helt. Pause alene holdt
      // den aaben, og en anden enhed paa kontoen kunne ikke komme til.
      void connection.release();
      return;
    }
    let cancelled = false;
    changingSource.current = true;
    recovery.current.beginLoad();
    const segment = archiveRef.current;
    if (segment === null) liveHealth.current.beginLoad();
    const seek = segment?.seekSeconds ?? 0;
    // v439: en live-genforbindelse beder native kassere det allerede viste
    // forbuffer. Et kanalskift, en start eller "Prøv igen" beholder det.
    const resume = segment === null && isLiveResume(sourceReason.current);
    if (!resume) {
      seenWaitSince.current = null;
      setWaitingForSignal(false);
    }
    loadStartedAt.current = Date.now();
    liveSeen.current = null;
    loggedSkip.current = false;
    logEvent('afspiller', `indlaeser kilde ${sourceRevision}: ${segment === null ? 'live' : 'arkiv'}, ${/\.m3u8(\?|$)/.test(source) ? 'hls' : 'ts'}, aarsag ${sourceReason.current}${resume ? ', uden allerede vist forbuffer' : ''}`);
    positionRef.current = seek;
    archiveVideoClock.current.reset(seek, segment?.durationSeconds);
    const linear = Platform.OS === 'android' && segment !== null && (segment.dialect === 'php' || segment.format === 'ts');
    setRadioState('connecting');
    if (linear) logEvent('arkiv', `overlap v419: ${seek.toFixed(3)} s, samples springes over uden PCR-byte-seek`);
    const stopObserving = segment === null ? null : watchArchivePreparation(player, connection, seek, line => logEvent('arkiv', line));
    // v397: et arkivstykke ad gangen gennem den serialiserede forbindelse.
    // Ingen native playlist, preload eller ekstra dekoder ved arkivskift.
    void connection.load(resume ? markLiveResume(streamSource(source)) : streamSource(source), segment !== null, seek, playIntent.current, linear ? 'replay' : false)
      .then(() => {
        if (cancelled) return;
        stopObserving?.('klar');
        changingSource.current = false;
        if (archiveRef.current !== null) {
          const started = archiveSwitchStartedAt.current;
          archiveSwitchStartedAt.current = null;
          logEvent('arkiv', `nyt stykke klargjort efter metadata, buffer og bekraeftet spoling; spol ${seek.toFixed(3)} s${started === null ? '' : `; arkivskift tog ${((Date.now() - started) / 1000).toFixed(1)} s`}`);
        }
        playbackStatus.current(player.status);
      })
      .catch(() => {
        if (cancelled) return;
        stopObserving?.('fejl');
        changingSource.current = false;
        if (connection.endedBeforeSeek && segment !== null && archiveRef.current !== null) {
          // Panelets fil var kortere end spoletiden. Ingen genforsoeg paa
          // samme minut nu; vent paa at panelet har det naeste (v424).
          logEvent('arkiv', `stykket sluttede foer spoletiden v424: maal ${seek.toFixed(3)} s i stykket fra ${clockOf(segment.segmentStart)}; venter paa panelets naeste minut`);
          archiveEndedShort.current();
          return;
        }
        logEvent('afspiller', `indlaesning afbrudt i fase ${connection.preparationPhase}`);
        nativeFailure.current();
      });
    return () => {
      cancelled = true;
      stopObserving?.('afbrudt');
      connection.cancel();
    };
  }, [player, connection, source, sourceRevision, suspended]);

  // Baggrund og forgrund (v424). Kun 'background' taeller: Android melder det
  // naar aktiviteten pauses (HOME, slukket skaerm, en anden app). Radio
  // spiller videre i baggrunden med vilje og roeres ikke.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (isRadio) return;
      if (state === 'background' && !suspendedRef.current) {
        const segment = archiveRef.current;
        if (segment !== null) segment.seekSeconds = positionRef.current;
        logEvent('afspiller', `appen i baggrunden: panelets forbindelse slippes (${segment === null ? 'live' : `arkiv ved ${positionRef.current.toFixed(1)} s`})`);
        suspendedRef.current = true;
        setSuspended(true);
      } else if (state === 'active' && suspendedRef.current) {
        logEvent('afspiller', 'tilbage i forgrunden: forbindelsen tages igen');
        sourceReason.current = 'tilbage fra baggrund';
        suspendedRef.current = false;
        setSuspended(false);
      }
    });
    return () => subscription.remove();
  }, [isRadio]);

  // Har afspilleren vist det foerste billede for DENNE stream endnu? Nulstilles
  // ved hvert kildeskift (ny kanal/format), saa den foerste forbindelse
  // genforbinder hurtigt (INITIAL_STALL_TIMEOUT_MS), mens en genbuffring midt i
  // afspilningen faar den laengere snor (STALL_TIMEOUT_MS).
  const everReady = useRef(false);
  useEffect(() => {
    everReady.current = false;
  }, [source, sourceRevision]);

  // Spec sec.9: IPTV-streams falder ud hele tiden. To forsoeg med backoff,
  // derefter fallback til det andet containerformat der hvor et saadant
  // findes, og automatisk genforbindelse naar afspilningen stopper eller
  // haenger midt i. Uden det opfoerer appen sig som de Norlys-anmeldelser
  // der klagede over konstante udfald.
  useEffect(() => {
    if (source === null || suspended) return;

    let cancelled = false;
    let gaveUp = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let stallTimer: ReturnType<typeof setTimeout> | null = null;
    const archiveWatchdog = new ArchiveWatchdog(STALL_TIMEOUT_MS);
    const liveWatchdog = new ArchiveWatchdog(STALL_TIMEOUT_MS);
    // Android stopper video i baggrunden uden at aendre brugerens play-intent.
    const mayPlay = (): boolean => playIntent.current
      && (isRadio || AppState.currentState === null || AppState.currentState === 'active');
    let lastBufferLog = 0;

    const cancelRetry = (): void => {
      if (retryTimer !== null) clearTimeout(retryTimer);
      retryTimer = null;
      gaveUp = false;
    };
    cancelPendingRetry.current = cancelRetry;

    function clearStallTimer(): void {
      if (stallTimer !== null) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
    }

    function tryLiveFallback(): boolean {
      if (!hasFormatFallback() || triedFallback || restarted || archiveRef.current !== null) return false;
      const alternate = liveUrlFor(access, channel, FALLBACK_FORMAT);
      if (alternate === null || alternate === source) return false;
      setTriedFallback(true);
      recovery.current.reset();
      liveHealth.current.reset();
      logEvent('afspiller', `skifter til det andet format (${FALLBACK_FORMAT})`);
      requestSource(alternate, 'skift til hls');
      return true;
    }

    /**
     * Efter et live-EOF: hvor mange stroemme holder kontoen lige nu? Ét
     * player_api.php-kald i panel-koeen, ingen stroem. Staar der 1 af 1 mens
     * denne boks netop har tabt sin, holder en anden enhed forbindelsen (v424).
     */
    const reportPanelConnections = async (): Promise<void> => {
      const creds = access?.creds;
      if (creds == null || Date.now() - lastConnectionsCheck.current < 60_000) return;
      lastConnectionsCheck.current = Date.now();
      try {
        const info = await withPanel(false, () => new XtreamClient(creds, session.fetchImpl).getAccountInfo());
        if (cancelled) return;
        const active = info.activeConnections;
        const max = info.maxConnections;
        logEvent('panel', active === null
          ? 'forbindelser i brug: panelet oplyser det ikke'
          : `forbindelser i brug lige efter udfaldet: ${active}${max === null ? '' : ` af ${max}`}${max !== null && active >= max ? ' – en anden enhed holder kontoens forbindelse' : ''}`);
      } catch {
        if (!cancelled) logEvent('panel', 'forbindelser i brug: opslaget fejlede');
      }
    };

    // Faelles vej for baade haarde fejl og stall.
    function handleFailure(reason: LiveFailureReason = 'native'): void {
      if (cancelled) return;
      // Et udfald der ignoreres skal kunne ses i loggen (v424): foer stod en
      // EOF-linje alene, uden et ord om hvorfor der ikke blev genforbundet.
      if (gaveUp || retryTimer !== null || preparingArchive.current || changingSource.current) {
        logEvent('afspiller', `fejl ignoreret (${reason}): ${gaveUp ? 'opgivet' : retryTimer !== null ? 'genforsoeg venter' : preparingArchive.current ? 'arkiv klargoeres' : 'kildeskift i gang'}`);
        return;
      }
      clearStallTimer();
      if (!mayPlay()) {
        logEvent('afspiller', `fejl ignoreret (${reason}): ${playIntent.current ? 'appen i baggrunden' : 'pause'}`);
        return;
      }

      // v439: forbindelsen gav kun det minut der allerede er vist (native
      // kasserede det). Kanalens signal er vaek hos udbyderen; det er ikke
      // en fejl i forbindelsen, saa hverken forsoeg, HLS-skift eller
      // fejlskaerm — vent og spoerg igen, hoejst ti minutter.
      const seenState = liveSeen.current;
      if (archiveRef.current === null && !isRadio && seenState !== null && seenOnly(seenState, loadStartedAt.current)) {
        const since = seenWaitSince.current ?? Date.now();
        seenWaitSince.current = since;
        if (Date.now() - since >= MAX_SEEN_WAIT_MS) {
          logEvent('afspiller', `live v439: intet nyt indhold i ${Math.round((Date.now() - since) / 60_000)} min; opgiver`);
          gaveUp = true;
          setWaitingForSignal(false);
          setStreamError('Kanalen sender ikke lige nu. Prøv igen.');
          return;
        }
        logEvent('afspiller', `live v439: forbindelsen (${reason}) gav kun allerede vist indhold (${seenState.skippedSeconds.toFixed(1)} s); venter paa signal og genforbinder om ${ESCALATED_BACKOFF_MS / 1000} s`);
        setReconnecting(true);
        setWaitingForSignal(true);
        setRadioState('connecting');
        setAudioState(WAITING_FOR_SIGNAL);
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (cancelled || !mayPlay()) return;
          requestSource(source, 'venter paa nyt signal');
        }, ESCALATED_BACKOFF_MS);
        return;
      }

      // Under buffering kan sidste READY-timeUpdate ligge bag native uret.
      // Et bekraeftet stykke har stadig et gyldigt ur, selv om active er
      // falsk midlertidigt. Genoptag dér, aldrig fra den gamle JS-position.
      if (archiveRef.current !== null && connection.prepared) {
        try { positionRef.current = isTV ? archiveVideoClock.current.read(player.currentTime) : playbackClock(positionRef.current, player.currentTime, true); } catch { /* Afspilleren er vaek. */ }
      }

      let escalatedShortLive = false;
      if (archiveRef.current === null && !isRadio) {
        const health = liveHealth.current.failure(reason, player.currentTime, Date.now());
        if (health.escalate) {
          logEvent('afspiller', `live korte forbindelser v415: ${health.shortEnds} afslutninger efter hver 10-120 s, ${/\.m3u8(\?|$)/.test(source ?? '') ? 'hls' : 'ts'}`);
          if (tryLiveFallback()) return;
          // v424: en stroem der spiller 10-120 s mellem hver afslutning er
          // ikke doed. Foer gav v415 op her og viste "Streamen kunne ikke
          // afspilles"; nu genforbindes der videre med laengere pause.
          escalatedShortLive = true;
        }
        if (reason === 'eof' || reason === 'idle') void reportPanelConnections();
      }
      const failure = recovery.current.failure();
      const { attempt, retry } = failure;
      const unseeked = archiveRef.current;
      if (retry && unseeked !== null && unseeked.seekSeconds > 0 && unseeked.format === 'ts' && unseeked.dialect === 'path' && (connection.committed || connection.seekTimedOut) && !connection.active && (player.status === 'readyToPlay' || connection.seekTimedOut)) {
        // Et panel kan sende TS uden laengde/seek-map. Det er klar data,
        // men seek ignoreres; proev HLS-segmenter ved samme absolutte tid.
        archiveFormat.current = 'm3u8';
        logEvent('arkiv', 'TS naaede ikke spoletiden: proever HLS fra samme position');
      }
      if (archiveRef.current === null) logEvent('afspiller', liveFailureSnapshot(player, reason, /\.m3u8(\?|$)/.test(source ?? '') ? 'hls' : 'ts', lastFrameSample.current));
      logEvent('afspiller', netSummary(lastFrameSample.current, positionRef.current));
      pendingNetLog.current = true;
      logEvent('afspiller', `fejl/haengt ved ${Math.round(positionRef.current)} s, forsoeg ${attempt} af ${MAX_RETRIES}${restarted ? ' (arkiv)' : ''}${escalatedShortLive ? `; genforbinder videre om ${ESCALATED_BACKOFF_MS / 1000} s` : ''}`);
      if (retry) {
        if (archiveRef.current === null) {
          // Et frosset sidste billede ligner en app der er gaaet i staa (v424).
          setReconnecting(true);
          setRadioState('connecting');
          setAudioState('Forbinder …');
        }
        const reconnect = (): void => {
          retryTimer = null;
          if (cancelled || source === null || !mayPlay()) {
            logEvent('afspiller', `genforbindelse sprunget over: ${cancelled ? 'afbrudt' : source === null ? 'ingen kilde' : playIntent.current ? 'appen i baggrunden' : 'pause'}`);
            return;
          }
          logEvent('afspiller', `genforbinder nu, forsoeg ${attempt}`);
          // Start-forfra: genforbind fra det punkt man naaede, ikke fra
          // udsendelsens begyndelse (samme URL ville starte forfra).
          const segment = archiveRef.current;
          if (restarted && segment !== null) {
            // En fejl midt i stykket er ikke en slut: EPG-slut afslutter kun
            // naar stykket selv naaede sin bestilte laengde (panelets stykke
            // slutter op til fem sekunder foer det bestilte minut, v424).
            // Ellers ville et haeng inde i slutmargenen, mens kampen
            // traekker over, sende brugeren tilbage til oversigten (v425).
            const streamEnded = positionRef.current >= segment.durationSeconds - MINUTE_SHORTFALL_TOLERANCE_MS / 1000;
            const next = archiveContinuation(archivePlaybackBounds(segment.programme, segment.playbackStop.getTime()), segment.segmentStart, positionRef.current, Date.now(), streamEnded);
            if (next.kind === 'continue') {
              void playFromStartRef.current(segment.programme, next.from, next.seekSeconds, true);
              return;
            }
            if (next.kind === 'wait') {
              retryTimer = setTimeout(reconnect, 15_000);
              return;
            }
            if (next.kind === 'done') {
              finishArchive();
              return;
            }
            // Ogsaa ved 0–5 s bevares arkivets spoletid. Hver genindlaesning
            // af samme URL faar en ny revision og nulstiller ikke budgettet.
            segment.seekSeconds = positionRef.current;
          }
          requestSource(source, `genforsoeg ${attempt}`);
        };
        retryTimer = setTimeout(reconnect, escalatedShortLive ? ESCALATED_BACKOFF_MS : attempt * RETRY_BACKOFF_MS);
        return;
      }

      // Foerst efter at begge forsoeg fejlede proever vi det andet format, og
      // kun hvor der findes et brugbart et — se hasFormatFallback(). Under
      // start-forfra springes fallback ogsaa over: arkivets beholder og
      // position bevares, i stedet for at skifte til live ved en fejl.
      if (tryLiveFallback()) return;

      logEvent('afspiller', 'opgiver: "Streamen kunne ikke afspilles"');
      gaveUp = true;
      // Den raa besked fra expo-video maa aldrig vises. Den stammer fra
      // ExoPlayer eller AVPlayer, som rutinemaessigt skriver den fejlende URI
      // ind i teksten — og live-URLen har panelets adgangskode som et
      // sti-segment. En fast dansk tekst i stedet, aldrig error.message.
      setStreamError('Streamen kunne ikke afspilles. Prøv igen.');
    }

    const failPreparation = (): void => handleFailure('klargoering');
    nativeFailure.current = failPreparation;
    // Kort fil: samme absolutte punkt om 15 s, uden at bruge genforsoegsbudgettet.
    // Kommer der heller intet nyt anden gang, har panelet ikke mere lige nu.
    const endedShort = (): void => {
      if (cancelled || retryTimer !== null) return;
      const segment = archiveRef.current;
      if (segment === null) return;
      if (!recovery.current.ended(segment.segmentStart / 1000 + positionRef.current)) {
        logEvent('arkiv', 'to korte stykker ved samme sekund: stopper gentagelsen');
        setStreamError('Arkivet leverer ikke mere lige nu. Prøv igen.');
        return;
      }
      setRadioState('connecting');
      setAudioState('Venter på næste arkivstykke …');
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (cancelled || !mayPlay()) return;
        const current = archiveRef.current;
        if (current === null) return;
        logEvent('arkiv', `beder igen om arkivet fra ${clockOf(current.segmentStart + positionRef.current * 1000)} efter 15 s`);
        archiveSwitchStartedAt.current = Date.now();
        void playFromStartRef.current(current.programme, new Date(current.segmentStart + positionRef.current * 1000), 0, true);
      }, 15_000);
    };
    archiveEndedShort.current = endedShort;
    const handleStatus = (status: string): void => {
      if (cancelled) return;

      if (status === 'readyToPlay') {
        if (!connection.committed || changingSource.current) return;
        if (!connection.active) return; // connection ejer hele seek-deadlinen
        if (!everReady.current) logEvent('afspiller', `klar (${restarted ? 'arkiv' : 'live'}, ${/\.m3u8(\?|$)/.test(source) ? 'hls' : 'ts'})`);
        everReady.current = true;
        setReconnecting(false);
        if (archiveRef.current === null && !isRadio) liveHealth.current.ready(player.currentTime, Date.now());
        clearStallTimer();
        try {
          const audioTracks = player.availableAudioTracks;
          // Et spor der findes men ikke er valgt, vaelges. ExoPlayer goer
          // det selv for video; for en stream uden billede har det vist
          // sig ikke altid at ske.
          if (player.audioTrack === null && audioTracks.length > 0) {
            const first = audioTracks[0];
            if (first !== undefined) player.audioTrack = first;
          }
          setAudioState(
            audioTracks.length === 0
              ? 'Spiller, men streamen melder intet lydspor'
              : `Spiller · ${audioTracks.length} lydspor · lyd ${Math.round(player.volume * 100)} %${player.muted ? ' · dæmpet' : ''}`,
          );
        } catch {
          setAudioState('Spiller');
        }
        try {
          // Radio-afgoerelse: er streamen klar helt uden billedspor, er det
          // lyd alene (en aegte radiokanal). Har den billede, er det video —
          // ogsaa selv om navnet indeholder "radio". setHasVideo(true) fra
          // videoTrackChange nedgraderes aldrig.
          const hasVideoTrack = player.availableVideoTracks.length > 0 || player.videoTrack !== null;
          setHasVideo((prev) => (prev === true ? true : hasVideoTrack));
        } catch {
          // Afspilleren er vaek.
        }
        setRadioState('playing');
        // Sporene kan vaere meldt foer lytteren kom paa. Laeses her igen.
        setSubtitleTracks(player.availableSubtitleTracks);
        setSubtitle(player.subtitleTrack);
        autoSelectSubtitle(player.availableSubtitleTracks);
        return;
      }

      if (status === 'idle' && archiveRef.current !== null && connection.prepared && !changingSource.current && mayPlay()) {
        // STATE_ENDED kan naa JS uden playToEnd. Brug samme fortsaettelse,
        // saa igangvaerende arkiv ikke fryser eller bruger retry-budgettet.
        refreshArchiveEnd.current();
        return;
      }
      if (status === 'idle' && isTV && archiveRef.current === null && connection.prepared && !changingSource.current) {
        logEvent('afspiller', 'live stoppet v396: idle uden kildeskift');
        handleFailure('idle');
        return;
      }
      if (status === 'error') {
        logEvent('afspiller', `status: error ved ${Math.round(positionRef.current)} s`);
        setAudioState('Streamen svarede med en fejl');
        setRadioState('error');
        handleFailure('native');
        return;
      }
      if (status === 'loading') {
        if (everReady.current && Date.now() - lastBufferLog >= 5000) {
          // expo's bufferedPosition er 0 her; den ufiltrerede native buffer siger om det er sult.
          const native = lastFrameSample.current?.nativeBufferedPosition;
          const ahead = typeof native === 'number' && Number.isFinite(native) ? ` (native buffer foran ${Math.max(0, native - positionRef.current).toFixed(1)} s)` : '';
          logEvent('afspiller', `buffrer ved ${Math.round(positionRef.current)} s${ahead}`);
          lastBufferLog = Date.now();
        }
        setAudioState('Forbinder …');
        setRadioState('connecting');
      }

      // Spec sec.9 kraever ogsaa genforbindelse paa buffer-haendelser:
      // bliver afspilleren haengende i 'loading' uden at komme videre, er
      // streamen faldet ud midt i afspilningen, selv om der aldrig kom en
      // egentlig fejl.
      // Mens replace/metadata klargoeres har connection sin egen deadline.
      // En status-timer her kunne udloepe under changingSource, blive
      // ignoreret og staa som en doed timer, saa intet senere blev opdaget.
      // Arkivets stopvagt nedenfor overlever READY/loading-oscillation.
      // En READY-haendelse alene maa ikke give en ny ventetid uden billeder.
      if (status === 'loading' && mayPlay() && archiveRef.current === null && !changingSource.current && stallTimer === null) {
        stallTimer = setTimeout(() => handleFailure('buffer-timeout'), everReady.current ? STALL_TIMEOUT_MS : restarted ? ARCHIVE_INITIAL_TIMEOUT_MS : INITIAL_STALL_TIMEOUT_MS);
      }
    };
    playbackStatus.current = handleStatus;
    const subscription = player.addListener('statusChange', ({ status, error }) => {
      if (status === 'error') logEvent('afspiller', `native fejltype: ${playbackFailureKind(error?.message)} (${nativeFailureDetails(error)})`);
      handleStatus(status);
    });

    // En live TS-forbindelse kan slutte med EOF uden nogen native fejl.
    // Samme retry-budget og serialiserede forbindelse som ved netvaerksfejl.
    const liveEnd = player.addListener('playToEnd', () => {
      if (archiveRef.current !== null || !connection.committed || changingSource.current) return;
      logEvent('afspiller', 'live stoppet v396: EOF; genforbinder');
      handleFailure('eof');
    });
    const appState = AppState.addEventListener('change', state => {
      liveWatchdog.reset();
      if (state !== 'active' && !isRadio) {
        liveHealth.current.suspend();
        cancelRetry();
        clearStallTimer();
      } else if (state === 'active') {
        handleStatus(player.status);
      }
    });

    // Frosset billede (v353): afspilleren melder 'readyToPlay' og 'playing',
    // men tiden staar stille. Det er det brugeren saa som "billedet fryser
    // jaevnligt ved fuld skaerm; tilbage til guiden og ind igen, saa koerer
    // det" — altsaa en ny forbindelse hjaelper. Staar positionen stille i
    // FROZEN_AFTER_MS mens der skulle spilles, genforbindes der som ved et
    // stall. Pause og en stream der er sluttet taeller ikke (playing er falsk).
    let lastPosition = positionRef.current;
    let stillSince: number | null = null;
    const frozenTimer = setInterval(() => {
      if (cancelled || changingSource.current || preparingArchive.current) {
        archiveWatchdog.reset();
        liveWatchdog.reset();
        return;
      }
      if (archiveRef.current !== null) {
        try {
          const status = player.status;
          if (status === 'idle' && connection.prepared && mayPlay()) {
            refreshArchiveEnd.current();
            return;
          }
          const expected = mayPlay() && connection.prepared
            && (status === 'loading' || status === 'readyToPlay')
            && (isTV || player.playing || status === 'loading');
          const position = isTV ? archiveVideoClock.current.read(player.currentTime) : playbackClock(positionRef.current, player.currentTime, connection.prepared);
          if (connection.prepared) positionRef.current = position;
          if (archiveWatchdog.stalled(position, Date.now(), expected)) {
            let buffered = -1;
            try { buffered = player.bufferedPosition; } catch { /* Buffermaaling maa ikke blokere genforbindelse. */ }
            logEvent('afspiller', `arkiv uden fremdrift v384: ${position.toFixed(3)} s, ${status}, buffer til ${Number.isFinite(buffered) && buffered >= 0 ? Math.round(buffered) : '?'} s: genforbinder`);
            logEvent('afspiller', netSummary(lastFrameSample.current, position));
            handleFailure();
          }
        } catch {
          // Afspilleren er vaek. Ingen ekstra forbindelse aabnes her.
        }
        return;
      }
      if (isTV) {
        // playing er falsk ved baade EOF og buffering. Det er brugerens
        // afspilningsvalg og native fremdrift der afgoer om live er haengt.
        // READY/loading maa ikke blive ved med at nulstille ventetiden.
        try {
          const position = playbackClock(positionRef.current, player.currentTime, connection.prepared);
          if (connection.prepared) positionRef.current = position;
          if (liveWatchdog.stalled(position, Date.now(), mayPlay() && connection.prepared)) {
            logEvent('afspiller', `live uden fremdrift v396: ${position.toFixed(3)} s, ${player.status}: genforbinder`);
            handleFailure('ur-stoppet');
          }
        } catch { /* Afspilleren er vaek. */ }
        return;
      }
      let shouldAdvance = false;
      try {
        shouldAdvance = player.playing && player.status === 'readyToPlay';
      } catch {
        return;
      }
      // Interval-haendelser kan vaere forsinket af JS. Kontroller native
      // afspilningsuret foer en forbindelse med fuld buffer rives ned.
      let position = positionRef.current;
      try {
        const nativePosition = player.currentTime;
        position = playbackClock(position, nativePosition, connection.active);
        positionRef.current = position;
      } catch {
        return;
      }
      if (!shouldAdvance || position !== lastPosition) {
        lastPosition = position;
        stillSince = null;
        return;
      }
      if (stillSince === null) {
        stillSince = Date.now();
        return;
      }
      if (Date.now() - stillSince < FROZEN_AFTER_MS) return;
      stillSince = null;
      // v363: hvor langt bufferen naaede, saa loggen skelner "data i bufferen,
      // dekoderen staar" (buffer langt foran) fra "sultet, men status spiller".
      let buffered = -1;
      try {
        buffered = player.bufferedPosition;
      } catch {
        // Afspilleren er vaek.
      }
      logEvent(
        'afspiller',
        `afspilningsuret staar stille ved ${position.toFixed(3)} s i ${Math.round(FROZEN_AFTER_MS / 1000)} s (buffer til ${buffered < 0 ? '?' : Math.round(buffered)} s): genforbinder`,
      );
      handleFailure('ur-stoppet');
    }, FROZEN_CHECK_MS);

    return () => {
      cancelled = true;
      clearStallTimer();
      clearInterval(frozenTimer);
      if (retryTimer !== null) clearTimeout(retryTimer);
      subscription.remove();
      liveEnd.remove();
      appState.remove();
      if (cancelPendingRetry.current === cancelRetry) cancelPendingRetry.current = () => undefined;
      if (nativeFailure.current === failPreparation) nativeFailure.current = () => undefined;
      if (archiveEndedShort.current === endedShort) archiveEndedShort.current = () => undefined;
      if (playbackStatus.current === handleStatus) playbackStatus.current = () => undefined;
    };
  }, [player, connection, source, sourceRevision, suspended, triedFallback, restarted, access, channel, autoSelectSubtitle, requestSource, finishArchive, isRadio, session.fetchImpl]);

  const playFromStart = useCallback(
    async (programme: Programme, from: Date = programme.start, seekSeconds = 0, reconnect = false, untilMs?: number): Promise<void> => {
      if (preparingArchive.current) return;
      const request = ++archiveRequest.current;
      preparingArchive.current = true;
      changingSource.current = true;
      startFromHandled.current = true;
      if (!reconnect) {
        recovery.current.reset();
        liveHealth.current.reset();
        lastSaved.current = 0;
        playIntent.current = true;
        archiveFormat.current = null;
        archiveClock.current = null;
        }
      try {
        // Offsettet fra forbindelsen kan vaere fra foer sommer/vintertid.
        // Hent panelets eget ur ved en ny start, og genbrug det ved stykker
        // og genforsoeg, saa de ikke giver ekstra baggrundskald.
        const [dialect, clock] = await Promise.all([
          getTimeshiftDialect(session.db, channel.sourceId),
          archiveClock.current !== null
            ? Promise.resolve(archiveClock.current)
            : access?.creds == null
              ? getPanelOffsetMinutes(session.db, channel.sourceId).then((offsetMinutes): PanelClock => ({ offsetMinutes }))
              : refreshPanelClock(session.db, channel.sourceId, access.creds, session.fetchImpl),
        ]);
        if (request !== archiveRequest.current) return;
        archiveClock.current = clock;
        if (dialect === null || access?.creds == null) {
          // Uden dialekt kan arkiv-URLen ikke bygges. Kom vi fra guiden, staar
          // skaermen sort uden dette: fald tilbage paa live frem for ingenting —
          // men sig det, i stedet for at lade folk tro at trykket ikke virkede.
          archiveRef.current = null;
          requestSource(liveUrlFor(access, channel, formatForPlatform()), 'arkiv uden dialekt');
          setRestarted(false);
          setFellBackToLive(true);
          setRestartBlock(restartBlockFor(channel.hasArchive, false, true));
          return;
        }
        setFellBackToLive(false);
        setCaughtUpToLive(false);

        // Fra `from` til udsendelsens slutning — men aldrig ud i fremtiden
        // (v347): bedes panelet om arkiv der endnu ikke findes (en udsendelse
        // der stadig sendes), leverede det en stroem der froes efter et minut
        // paa tv'et, mens faerdige udsendelser spillede igennem. Nu bedes der
        // kun om det der ligger dér (til lidt foer nu); naar det stykke er
        // spillet, henter archiveContinuation det naeste uden at skifte til
        // en ny native afspiller eller genbruge et gammelt spoletidspunkt.
        const previous = archiveRef.current;
        const sameProgramme = previous?.programme.channelId === programme.channelId && previous.programme.start.getTime() === programme.start.getTime();
        const bounds = archivePlaybackBounds(programme, untilMs ?? (reconnect && sameProgramme ? previous?.playbackStop.getTime() : undefined));
        // Bevar slutgraensen, ogsaa naar panelet mangler det naeste minut.
        if (reconnect && sameProgramme && previous !== null) previous.playbackStop = bounds.stop;
        const window = archiveWindow(bounds, from, seekSeconds, Date.now());
        if (window === null || window.seekSeconds >= window.minutes * 60) {
          changingSource.current = false;
          setStreamError('Arkivet er ikke klart endnu. Prøv igen om lidt.');
          return;
        }
        // Arkivadressen er panelets lokale tid. Offsettet slaas op for netop
        // udsendelsens dato i panelets zone, saa en udsendelse fra foer et skift
        // mellem sommer- og vintertid faar sin egen time (v423: ingen fast +60).
        const requestFrom = window.from;
        const offset = panelOffsetForDate(clock, requestFrom);
        logEvent(
          'arkiv',
          `beder om ${dialect}-arkiv fra ${clockOf(window.from.getTime())}, ${window.minutes} min (udsendelse ${clockOf(programme.start.getTime())}–${clockOf(programme.stop.getTime())}, offset ${offset} min, spol ${window.seekSeconds.toFixed(3)} s; ${afterEnd(programme.stop.getTime())})`,
        );
        logEvent('arkiv', `paneltid v423: ${formatTimeshiftStart(requestFrom, offset)}, offset ${offset} min${clock.timeZone === undefined ? ', maalt fast ur' : `, zone ${clock.timeZone}`}`);
        logEvent('arkiv', `slutgraense v395: guide ${clockOf(programme.stop.getTime())}, arkiv til ${clockOf(bounds.stop.getTime())}`);
        const format = archiveFormat.current ?? formatForPlatform();
        archiveRef.current = { programme, playbackStop: bounds.stop, segmentStart: window.from.getTime(), seekSeconds: window.seekSeconds, durationSeconds: window.minutes * 60, format, dialect, panelOffsetMinutes: offset, requestedAt: Date.now() };
        positionRef.current = window.seekSeconds;
        // Samme beholder som live (.ts paa Android): arkivet som HLS gav groen
        // skaerm med lyd paa DR-kanalerne paa tv, mens live i .ts var fint.
        // Streamformat under Indstillinger gaelder ogsaa her.
        requestSource(
          buildTimeshiftUrl(
            access.creds,
            channel.streamId,
            requestFrom,
            window.minutes,
            dialect,
            offset,
            format,
          ),
          reconnect ? 'arkiv fortsaettelse' : 'start forfra',
        );
        setStreamError(null);
        setStartFrom(programme);
        setRestarted(true);
      } catch {
        if (request !== archiveRequest.current) return;
        changingSource.current = false;
        setStreamError('Arkivet kunne ikke åbnes. Prøv igen.');
      } finally {
        if (request === archiveRequest.current) preparingArchive.current = false;
      }
    },
    [session.db, access, channel, requestSource],
  );
  playFromStartRef.current = playFromStart;

  /**
   * Raader bod paa det der spaerrer for start-forfra, og opdaterer tilstanden.
   *
   * Begge veje er billige og kan koeres af brugeren selv: dialekten findes med
   * de samme to probes som under onboarding, og programdata hentes for netop
   * denne ene kanal. Alternativet — at bede folk logge ud og ind igen for at
   * faa onboarding til at koere forfra — er ikke et svar.
   */
  const repairRestart = useCallback(async (): Promise<void> => {
    if (restartBlock === null || restartBlock === undefined) return;
    if (restartBlock === 'no-archive') return;
    setRepairing(true);
    try {
      if (restartBlock === 'no-dialect') {
        const offset = await getPanelOffsetMinutes(session.db, channel.sourceId);
        let found: TimeshiftDialect | null = null;
        if (access?.creds != null) {
          // Proben aabner op til fire arkivadresser. Slip live-stroemmen foerst,
          // saa der aldrig er to stroemme mod et panel med én (v424).
          logEvent('arkiv', 'dialekt-probe: live slippes imens');
          sourceReason.current = 'efter dialekt-probe';
          suspendedRef.current = true;
          setSuspended(true);
          await new Promise((resolve) => setTimeout(resolve, 400));
          try {
            found = await detectTimeshiftDialect(access.creds, channel.streamId, session.fetchImpl, new Date(), offset);
          } finally {
            suspendedRef.current = false;
            setSuspended(false);
          }
          logEvent('arkiv', `dialekt-probe: ${found ?? 'ingen dialekt fundet'}`);
        }
        await setTimeshiftDialect(session.db, found, channel.sourceId);
      } else {
        try {
          await ensureEpg(session.db, session.credsBySource, session.fetchImpl, [channel.id]);
        } catch {
          // Kunne panelet ikke naas, staar beskeden bare uaendret.
        }
      }

      const [result, dialect] = await Promise.all([
        getNowNext(session.db, channel.id, new Date()),
        getTimeshiftDialect(session.db, channel.sourceId),
      ]);
      setNow(result.now);
      setNext(result.next);
      setRestartBlock(restartBlockFor(channel.hasArchive, dialect !== null, result.now !== null));
      logEvent('epg', channelEpgSummary(channel, { hasDialect: dialect !== null, hasCurrent: result.now !== null }));
    } finally {
      setRepairing(false);
    }
  }, [restartBlock, session, channel, access]);


  // Guiden aabner afspilleren med et afsluttet program: byg arkiv-URLen med
  // det samme, i stedet for at vente paa at brugeren finder en knap.
  useEffect(() => {
    if (startFrom === undefined || startFromHandled.current) return;
    startFromHandled.current = true;
    void playFromStart(startFrom, startFrom.start, resumeAtSeconds ?? 0);
  }, [startFrom, playFromStart, resumeAtSeconds]);

  // Et sent database-svar maa ikke starte arkivet efter Tilbage eller et zap.
  useEffect(() => () => {
    archiveRequest.current += 1;
    preparingArchive.current = false;
    startFromHandled.current = false;
  }, []);

  // Bjaelken lover "Start forfra bliver muligt kl. X". Intet andet tegner
  // skaermen igen under rolig live-afspilning (timeUpdate skriver kun refs),
  // og paa tv ejer Landscape bjaelkens synlighed: pil op viste ellers den
  // gamle linje laenge efter at udsendelsen var slut. Én timer ved
  // archiveCompleteAt (sluttid rundet op til helt minut + RESTART_SETTLE_MS)
  // tegner igen netop naar knappen kan komme.
  const [, setRestartTick] = useState(0);
  useEffect(() => {
    if (now === null) return;
    const wait = archiveCompleteAt(now) - Date.now();
    if (wait <= 0) return;
    const timer = setTimeout(() => setRestartTick((value) => value + 1), wait);
    return () => clearTimeout(timer);
  }, [now]);

  // Bjaelken bygges op forfra hver gang den kommer frem, og paa tv skal
  // en knap have fokus med det samme: ellers skulle man trykke sig ned til
  // den ("skal trykke en masse gange"). Spoler man, er det 30 s frem;
  // ellers Start forfra; og er den der ikke, Tekst (Tilbage paa telefonen).
  //
  // Start forfra tilbydes kun naar udsendelsen er slut og helt i arkivet
  // (v425). Startet forfra midt i en udsendelse maatte arkivet hentes i
  // stykker op til den levende kant, og hvert stykkeskift froes eller
  // hakkede paa tv'et (v373-v424). Saa laenge den sendes, staar der i
  // stedet en linje om hvornaar den kan startes forfra. Afspilleren kan
  // stadig spille ethvert program den faar som startFrom; det er kun
  // knappen der venter.
  //
  // Knappen gaelder den udsendelse bjaelken selv naevner: `now`, som den
  // blev laest da kanalen blev aabnet (eller zappet til). Den laeses ikke
  // igen hen over et programskift, med vilje: det er den udsendelse man
  // sad og saa, der skal kunne startes forfra naar den er slut, ogsaa mens
  // den naeste er begyndt. Sluttede den foer man kom, naas den fra guiden
  // eller "Hele dagen", som kender den.
  const canRestart = !restarted && restartBlock === null && now !== null && archiveComplete(now, Date.now());
  const restartLater = !restarted && restartBlock === null && now !== null && !canRestart;
  // Raekkefoelgen er Googles: den primaere handling foerst, for det er den
  // fokus lander paa. Start forfra eller spoling, saa tekst, saa zap.
  const actions = (
    <>
      {restarted && isTV && <ArchiveProgress read={readArchiveProgress} />}
      {/* Ingen Tilbage-knap paa tv: Google — "brug fjernbetjeningens
          Tilbage, vis ikke en knap paa skaermen". */}
      {!isTV && (
        <TvPressable style={styles.button} onPress={onBack}>
          <Text style={styles.buttonText}>Tilbage</Text>
        </TvPressable>
      )}
      {canRestart && (
        <TvPressable
          style={[styles.button, styles.buttonAccent]}
          hasTVPreferredFocus={isTV}
          onPress={() => {
            void playFromStart(now);
          }}
        >
          <Text style={styles.buttonText}>Start forfra</Text>
        </TvPressable>
      )}
      {/* Udsendelsen sendes stadig: sig hvornaar knappen kommer. Ikke en
          deaktiveret knap, for den kan ikke faa fokus paa tv og bliver en
          faelde (docs/ANDROID-TV.md); en tekst uden fokus siger det samme. */}
      {restartLater && (
        <Text style={styles.restartLaterText}>Start forfra bliver muligt, når udsendelsen er slut (kl. {hhmm(now.stop)})</Text>
      )}
      {/* Startet forfra paa tv: pause og spoling, saa reklamerne kan
          springes over. Paa telefonen har afspillerens egne knapper det. */}
      {restarted && isTV && <SeekButtons player={player} playing={playing} preferFocus onPlaybackIntentChange={changePlaybackIntent} onSeek={seekArchive} />}
      <TvPressable
        style={styles.button}
        hasTVPreferredFocus={isTV && !restarted && !canRestart}
        onPress={() => {
          setSubtitleTracks(player.availableSubtitleTracks);
          setSubtitle(player.subtitleTrack);
          setShowingSubtitles((value) => !value);
        }}
      >
        <Text style={styles.buttonText}>
          Tekst{subtitle !== null ? `: ${trackName(subtitle)}` : ''}
        </Text>
      </TvPressable>
      {/* Kanallisten oven paa billedet (v340): paa tv ogsaa med pil ned fra billedet. */}
      <TvPressable style={styles.button} onPress={openChannels}>
        <Text style={styles.buttonText}>Kanaler</Text>
      </TvPressable>
      {/* De to zap-pile (‹ ›) er fjernet: paa tv zapper man med fjernbetjeningens
          pil venstre/hoejre i fuld skaerm, saa knapperne var overfloedige. */}
      {previous !== null && (
        <TvPressable style={styles.button} hitSlop={6} onPress={() => zapTo(previous)}>
          <Text style={styles.buttonText}>⇄ {shortName(previous.name)}</Text>
        </TvPressable>
      )}
      {restarted && isTV && videoInfo !== null && <Text style={styles.videoInfo}>{videoInfo}</Text>}
    </>
  );

  function seekArchive(seconds: number): void {
    const segment = archiveRef.current;
    if (segment === null || changingSource.current || preparingArchive.current || !connection.prepared) return;
    if (Platform.OS !== 'android' || (segment.dialect !== 'php' && segment.format !== 'ts')) {
      const native = player.currentTime;
      const base = (isTV ? archiveVideoClock.current.seekTarget : null)
        ?? (Number.isFinite(native) && native >= 0 && native <= segment.durationSeconds + 2 ? native : positionRef.current);
      const maximum = Number.isFinite(player.duration) && player.duration > 0 ? Math.min(segment.durationSeconds, player.duration) : segment.durationSeconds;
      const target = Math.max(0, Math.min(maximum, base + seconds));
      // Bevar bekraeftet fremdrift indtil native har naaet spoletiden.
      // Et gammelt 80 s-sample efter seek til 70 maa ikke ophaeve spoling.
      archiveVideoClock.current.requestSeek(target);
      try { player.seekBy(seconds); }
      catch (error) { archiveVideoClock.current.cancelSeek(); throw error; }
      return;
    }
    const start = segment.programme.start.getTime();
    const stop = segment.playbackStop.getTime();
    const available = Date.now() - 90_000;
    const latest = stop <= available ? stop - 2000 : available - 60_000;
    const target = Math.max(start, Math.min(latest, segment.segmentStart + (positionRef.current + seconds) * 1000));
    recovery.current.reset();
    void playFromStart(segment.programme, new Date(target), 0, true);
  }

  const subtitlePicker = showingSubtitles ? (
    <TrackPicker
      title="Undertekster"
      options={[
        { key: 'none', label: 'Ingen', active: subtitle === null, onPress: () => chooseSubtitle(null) },
        ...subtitleTracks.map((track, index) => ({
          key: track.id ?? `${track.language}-${index}`,
          label: trackName(track),
          active: subtitle !== null && sameTrack(subtitle, track),
          onPress: () => chooseSubtitle(track),
        })),
      ]}
      emptyText="Streamen har ingen undertekstspor. De fleste live-kanaler sender teksten indbrændt i billedet eller slet ikke."
      onClose={() => setShowingSubtitles(false)}
    />
  ) : null;

  const channelOverlay = showingChannels ? (
    <ChannelOverlay
      session={session}
      channels={zapChannels}
      currentId={channel.id}
      onPick={(target) => {
        setShowingChannels(false);
        zapTo(target);
      }}
      onClose={() => setShowingChannels(false)}
    />
  ) : null;

  const banner = bannerShown ? (
    <View style={styles.banner} pointerEvents="none">
      <Text style={styles.bannerName} numberOfLines={1}>
        {zapIndex === -1 ? '' : `${zapIndex + 1} · `}
        {channel.name}
      </Text>
      <Text style={styles.bannerTitle} numberOfLines={1}>
        {now?.title ?? 'Henter programdata …'}
        {next !== null ? `  ·  Derefter: ${next.title}` : ''}
      </Text>
    </View>
  ) : null;

  // Mens billedet buffres, staar skaermen ellers sort — det foelte langsomt,
  // som om kanalen ikke kom. Et roligt lag med logo, navn og "Forbinder …"
  // giver med det samme svar paa at der sker noget. Kun paa video (radioen har
  // sin egen skaerm) og kun til billedet er klart (radioState skifter til
  // 'playing'); en fejl viser sin egen tekst i stedet.
  const connectingOverlay =
    !isRadio && radioState === 'connecting' && (hasVideo !== true || restarted || reconnecting) && streamError === null ? (
      <View style={styles.connecting} pointerEvents="none">
        <ChannelLogo uris={channel.logoUrls} name={channel.name} memoryKey={channel.id} size={48} />
        <Text style={styles.connectingName} numberOfLines={1}>
          {channel.name}
        </Text>
        <ActivityIndicator color={colors.accent} />
        <Text style={styles.connectingHint}>{waitingForSignal ? WAITING_FOR_SIGNAL : audioState === 'Venter på næste arkivstykke …' ? audioState : 'Forbinder …'}</Text>
      </View>
    ) : null;

  const failureOverlay = streamError === null ? null : (
    <View style={styles.connecting}>
      <Text style={styles.connectingName}>{streamError}</Text>
      <TvPressable hasTVPreferredFocus={isTV} onPress={() => {
        recovery.current.reset();
        liveHealth.current.reset();
        playIntent.current = true;
        const segment = archiveRef.current;
        if (segment !== null) {
          archiveClock.current = null;
          void playFromStart(segment.programme, new Date(segment.segmentStart + positionRef.current * 1000), 0, true);
        } else {
          // Tilbage til standardformatet (v424): foer blev kanalen haengende
          // paa HLS efter et formatskift, indtil man zappede.
          setTriedFallback(false);
          setStreamError(null);
          setReconnecting(false);
          requestSource(liveUrlFor(access, channel, formatForPlatform()), 'proev igen');
        }
      }}>
        <Text style={styles.connectingName}>Prøv igen</Text>
      </TvPressable>
    </View>
  );

  if (isRadio) {
    const shown: RadioState = radioState === 'playing' && !playing ? 'paused' : radioState;
    return (
      <RadioView
        channel={channel}
        state={shown}
        nowPlaying={nowPlaying}
        saveSong={saveSong}
        stateText={shown === 'paused' ? 'Pause' : streamError ?? audioState}
        hiddenVideo={<VideoView style={styles.hiddenVideo} player={player} nativeControls={false} />}
        hasPrevious={zapList.length > 1 && zapIndex !== -1}
        hasNext={zapList.length > 1 && zapIndex !== -1}
        onBack={onBack}
        onPrevious={() => {
          const target = zapList[(zapIndex - 1 + zapList.length) % zapList.length];
          if (target !== undefined) zapTo(target);
        }}
        onNext={() => {
          const target = zapList[(zapIndex + 1) % zapList.length];
          if (target !== undefined) zapTo(target);
        }}
        onToggle={() => {
          try {
            if (!changePlaybackIntent(!player.playing)) return;
            if (player.playing) player.pause();
            else player.play();
          } catch {
            // Afspilleren er vaek.
          }
        }}
      />
    );
  }

  if (landscape) {
    return (
      <LandscapePlayer
        // Paa tv uden afspillerens egne knapper: de tog fjernbetjeningen,
        // saa Tilbage foerst lukkede dem og saa maaske kanalen. Appens egen
        // bjaelke har det samme, og Tilbage gaar altid til listen.
        video={<VideoView style={[StyleSheet.absoluteFill, restarted && radioState === 'connecting' && { opacity: 0 }]} player={player} nativeControls={!isTV} surfaceType={surfaceTypeForPlatform()} />}
        bar={actions}
        playing={playing}
        // Paa tv: staar man og spoler (start-forfra/arkiv), skjules bjaelken fra
        // start, saa pil venstre/hoejre spoler med det samme. Paa en direkte
        // live-kanal bliver bjaelken fremme, saa "Start forfra" (eller hvornaar den kommer) kan ses.
        initialBarShown={!isTV || !restarted}
        selectShowsControls={restarted}
        // Kanallisten og (paa tv) tekstvalget har fjernbetjeningen: saa roerer
        // afspilleren ikke tastetrykkene, og den usynlige fokusflade fjernes, saa
        // fokus bliver i listen og man kan gaa op til "Ingen" (v438).
        suspended={showingChannels || (isTV && showingSubtitles)}
        onPlayerKey={(key) => {
          try {
            if (key === 'select' || key === 'playPause') {
              if (!changePlaybackIntent(!player.playing)) return true;
              if (player.playing) player.pause();
              else player.play();
              return true;
            }
            // Pil venstre/hoejre paa en LIVE-kanal: zap til forrige/naeste kanal
            // i den liste man kom fra (som en fjernbetjenings kanal-op/-ned).
            // I arkivet (start forfra) spoler de i stedet — der er noget at spole i.
            if ((key === 'left' || key === 'right') && !restarted) {
              if (zapList.length > 1 && zapIndex !== -1) {
                const target =
                  key === 'left'
                    ? zapList[(zapIndex - 1 + zapList.length) % zapList.length]
                    : zapList[(zapIndex + 1) % zapList.length];
                if (target !== undefined) {
                  zapTo(target);
                  return true;
                }
              }
              return false;
            }
            // Pil ned paa billedet: kanallisten oven paa (v340). Pil op henter bjaelken.
            if (key === 'down') {
              openChannels();
              return true;
            }
            if (key === 'up') return false;
            // Spoling kun i arkivet: en live-kanal har intet at spole i.
            if (!restarted) return false;
            if (key === 'left' || key === 'rewind') seekArchive(-10);
            else seekArchive(30);
            return true;
          } catch {
            return false;
          }
        }}
        overlays={
          <>
            {banner}
            {connectingOverlay}
            {failureOverlay}
            {subtitlePicker}
            {channelOverlay}
          </>
        }
      />
    );
  }

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      {/* allowsFullscreen findes ikke i den installerede expo-video (57.0.3) —
          fuldskaerm er slaaet til som standard via fullscreenOptions.enable. */}
      <View>
        <VideoView style={styles.video} player={player} nativeControls />
        {banner}
      </View>

      <View style={styles.info}>
        <View style={styles.channelLine}>
          <ChannelLogo uris={channel.logoUrls} name={channel.name} memoryKey={channel.id} size={36} />
          <Text style={styles.channelName}>{channel.name}</Text>
        </View>
        {/* Kommer vi fra guiden, er det programmet der genafspilles der staar
            oeverst — ikke det der sendes lige nu. */}
        <Text style={styles.nowTitle}>
          {startFrom?.title ?? now?.title ?? 'Ingen programdata'}
        </Text>
        {(startFrom ?? now) !== null && (
          <Text style={styles.airtime}>{airtime(startFrom ?? now)}</Text>
        )}
        {startFrom === undefined && next !== null && (
          <Text style={styles.nextTitle}>Derefter: {next.title}</Text>
        )}
        {restarted && <Text style={styles.badge}>Afspilles fra begyndelsen</Text>}
        {caughtUpToLive && (
          <Text style={styles.badge}>Du er nået til direkte — ser resten live</Text>
        )}
        {fellBackToLive && (
          <Text style={styles.warn}>
            Udsendelsen kunne ikke hentes fra arkivet. Du ser direkte i stedet.
          </Text>
        )}
        {streamError !== null && <Text style={styles.error}>{streamError}</Text>}
      </View>

      <View style={[styles.actions, { paddingBottom: theme.spacing.md + insets.bottom }]}>{actions}</View>

      {subtitlePicker}
      {channelOverlay}
      {(fellBackToLive || !restarted) && restartBlock !== null && restartBlock !== undefined && (
        <RestartBlocked
          block={restartBlock}
          busy={repairing}
          onRepair={() => {
            void repairRestart();
          }}
        />
      )}
    </View>
  );
}

/**
 * Forklaringen paa hvorfor der ikke kan startes forfra, med den handling der
 * kan aendre det. Egen komponent, saa afspillerens returnering ikke vokser til
 * noget man skal laese to gange.
 */
function RestartBlocked({
  block,
  busy,
  onRepair,
}: {
  block: RestartBlock;
  busy: boolean;
  onRepair: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const hint = restartHint(block);
  return (
    <View style={styles.blocked}>
      <Text style={styles.blockedTitle}>Start forfra er ikke klar</Text>
      <Text style={styles.blockedText}>{hint.text}</Text>
      {hint.action !== null && (
        <TvPressable style={styles.blockedAction} disabled={busy} onPress={onRepair}>
          {busy ? (
            <ActivityIndicator color={colors.accent} />
          ) : (
            <Text style={styles.blockedActionText}>{hint.action}</Text>
          )}
        </TvPressable>
      )}
    </View>
  );
}

/** "3.2 min efter EPG-slut" / "12.0 min foer EPG-slut", til arkivmaalingen (v430). */
function afterEnd(stopMs: number, atMs: number = Date.now()): string {
  const minutes = (atMs - stopMs) / 60_000;
  return `${Math.abs(minutes).toFixed(1)} min ${minutes >= 0 ? 'efter' : 'foer'} EPG-slut`;
}

/** Lokal tid som "14:30" til bjaelken (clockOf i loggen har sekunder med). */
function hhmm(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** "13:30 – 14:30", som paa afspillerens tidslinje hos de store udbydere. */
function airtime(programme: Programme | null | undefined): string {
  if (programme === null || programme === undefined) return '';
  return `${hhmm(programme.start)} – ${hhmm(programme.stop)}`;
}

/** Kanalnavnet uden panelets praefiks og kvalitetsmaerke, til en lille knap. */
function shortName(name: string): string {
  const withoutPrefix = name.includes('|') ? name.slice(name.lastIndexOf('|') + 1) : name;
  return withoutPrefix.replace(/\b(FHD|UHD|HD|SD|4K|HEVC|RAW)\b/gi, '').replace(/\s+/g, ' ').trim().slice(0, 14);
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  banner: {
    position: 'absolute',
    top: theme.spacing.sm,
    left: theme.spacing.sm,
    right: 64,
    padding: theme.spacing.sm,
    borderRadius: theme.radius,
    backgroundColor: '#000000aa',
  },
  bannerName: { color: colors.text, fontSize: 16, fontWeight: '700' },
  bannerTitle: { color: colors.textMuted, fontSize: 13, marginTop: 2 },
  connecting: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing.sm,
    backgroundColor: '#000000',
  },
  connectingName: { color: colors.text, fontSize: 18, fontWeight: '700' },
  connectingHint: { color: colors.textMuted, fontSize: 14 },
  container: { flex: 1, backgroundColor: '#000000' },
  video: { width: '100%', aspectRatio: 16 / 9, backgroundColor: '#000000' },
  hiddenVideo: { width: 1, height: 1 },
  info: { padding: theme.spacing.md },
  channelLine: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
  channelName: { color: colors.text, fontSize: 20, fontWeight: '600', flexShrink: 1 },
  airtime: { color: colors.textMuted, fontSize: 13, marginTop: 2 },
  blocked: {
    marginHorizontal: theme.spacing.md,
    padding: theme.spacing.md,
    borderRadius: theme.radius,
    backgroundColor: colors.surface,
  },
  blockedTitle: { color: colors.text, fontSize: 14, fontWeight: '600' },
  blockedText: {
    color: colors.textMuted,
    fontSize: 13,
    marginTop: theme.spacing.xs,
    lineHeight: 18,
  },
  blockedAction: { alignSelf: 'flex-start', marginTop: theme.spacing.sm, minHeight: 20 },
  blockedActionText: { color: colors.accent, fontSize: 14, fontWeight: '600' },
  nowTitle: { color: colors.text, fontSize: 15, marginTop: theme.spacing.xs },
  nextTitle: { color: colors.textMuted, fontSize: 13, marginTop: 2 },
  badge: { color: colors.accent, fontSize: 13, marginTop: theme.spacing.sm },
  warn: {
    color: colors.danger,
    fontSize: 13,
    marginTop: theme.spacing.sm,
    lineHeight: 18,
  },
  error: { color: colors.danger, fontSize: 13, marginTop: theme.spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', padding: theme.spacing.md, gap: theme.spacing.sm },
  button: {
    backgroundColor: colors.surfaceRaised,
    borderRadius: theme.radius,
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.lg,
  },
  buttonAccent: { backgroundColor: colors.accent },
  videoInfo: { color: colors.textMuted, fontSize: 12, alignSelf: 'center', paddingHorizontal: theme.spacing.sm },
  // Hvornaar Start forfra kommer, der hvor knappen ellers staar (v425).
  restartLaterText: { color: colors.textMuted, fontSize: 12, alignSelf: 'center', paddingHorizontal: theme.spacing.sm },
  buttonDone: { backgroundColor: colors.surface },
  buttonText: { color: colors.text, fontSize: 15, fontWeight: '600' },
});
