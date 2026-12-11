import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIVE_RESUME_FRAGMENT, isLiveResume, liveSeenLine, liveSeenState, markLiveResume, seenOnly } from './liveSeen.js';

describe('v439: live efter et udfald uden det sidste minut igen', () => {
  it('kun genforbindelser efter et udfald markeres; start, kanalskift og "Prøv igen" beholder forbufferet', () => {
    expect(isLiveResume('genforsoeg 1')).toBe(true);
    expect(isLiveResume('genforsoeg 2')).toBe(true);
    expect(isLiveResume('venter paa nyt signal')).toBe(true);
    for (const reason of ['start', 'zap', 'skift til hls', 'genoptag efter fejl', 'tilbage fra baggrund', 'proev igen', 'genforsoeg']) {
      expect(isLiveResume(reason)).toBe(false);
    }
  });

  it('markerer kun raa TS over http med et fragment, som aldrig er en del af HTTP-forespoergslen', () => {
    expect(markLiveResume('http://panel.example/live/u/p/1.ts')).toBe(`http://panel.example/live/u/p/1.ts#${LIVE_RESUME_FRAGMENT}`);
    expect(markLiveResume({ uri: 'http://1.2.3.4/live/u/p/1.ts', headers: { Host: 'panel.example' } }))
      .toEqual({ uri: `http://1.2.3.4/live/u/p/1.ts#${LIVE_RESUME_FRAGMENT}`, headers: { Host: 'panel.example' } });
    expect(markLiveResume('http://panel.example/live/u/p/1.m3u8')).toBe('http://panel.example/live/u/p/1.m3u8');
    expect(markLiveResume('http://panel.example/live/u/p/1.m3u8?token=1')).toBe('http://panel.example/live/u/p/1.m3u8?token=1');
    expect(markLiveResume('http://panel.example/a.ts#x')).toBe('http://panel.example/a.ts#x');
    expect(markLiveResume('file:///data/a.ts')).toBe('file:///data/a.ts');
  });

  it('kun et native tal fra efter kildeskiftet kan sige at forbindelsen gav allerede vist indhold', () => {
    expect(liveSeenState({}, 10)).toBeNull();
    expect(liveSeenState({ liveSeenWaiting: null }, 10)).toBeNull();
    const waiting = liveSeenState({ liveSeenWaiting: true, liveSeenSkippedSeconds: 59.5 }, 10_000)!;
    expect(waiting).toEqual({ waiting: true, skippedSeconds: 59.5, observedAt: 10_000 });
    expect(liveSeenState({ liveSeenWaiting: false, liveSeenSkippedSeconds: NaN }, 1)!.skippedSeconds).toBe(0);
    expect(seenOnly(waiting, 8_000)).toBe(true);
    // Et tal fra den forrige forbindelse (foer selve skiftet) taeller ikke.
    expect(seenOnly(waiting, 9_000)).toBe(false);
    expect(seenOnly({ ...waiting, waiting: false }, 0)).toBe(false);
    expect(seenOnly(null, 0)).toBe(false);
    expect(liveSeenLine(44.96)).toBe('live v439: 45.0 s allerede vist sprunget over; nyt indhold spiller');
  });

  it('afspilleren venter paa signal uden forsoeg, HLS-skift eller fejlskaerm, og markerer genforbindelser', () => {
    const screen = readFileSync(new URL('./PlayerScreen.tsx', import.meta.url), 'utf8');
    expect(screen).toContain('resume ? markLiveResume(streamSource(source)) : streamSource(source)');
    expect(screen).toContain("requestSource(source, 'venter paa nyt signal')");
    const waitPath = screen.indexOf('seenOnly(seenState, loadStartedAt.current)');
    expect(waitPath).toBeGreaterThan(0);
    // Ventevejen ligger foer forsoegsbudgettet og HLS-skiftet.
    expect(waitPath).toBeLessThan(screen.indexOf('const failure = recovery.current.failure();'));
    expect(waitPath).toBeLessThan(screen.indexOf('liveHealth.current.failure(reason'));
    expect(screen).toContain('waitingForSignal ? WAITING_FOR_SIGNAL');
  });

  it('native regler: allerede vist indhold kasseres efter PTS, kun efter et udfald og paa samme tidslinje', () => {
    const dir = mkdtempSync(join(tmpdir(), 'live-seen-'));
    const root = new URL('../../../../../scripts/native-live/', import.meta.url);
    execFileSync('java', ['com.sun.tools.javac.Main', '-d', dir,
      fileURLToPath(new URL('NorstreamLiveSeen.java', root)), fileURLToPath(new URL('NorstreamLiveSeenTest.java', root))], { timeout: 25000 });
    const report = execFileSync('java', ['-cp', dir, 'expo.modules.video.NorstreamLiveSeenTest'], { timeout: 15000, encoding: 'utf8' });
    expect(report).toContain('OK');
  }, 45_000);

  it('native patch: live-grenen er installeret, og reglerne naar appen via timeUpdate', () => {
    const require = createRequire(import.meta.url);
    const video = require.resolve('expo-video/package.json').replace('package.json', 'android/src/main/java/expo/modules/video/');
    const utils = readFileSync(video + 'utils/DataSourceUtils.kt', 'utf8');
    expect(utils).toContain('NorstreamLiveSeen.sourceChanged()');
    expect(utils).toContain('} else if (liveTs) {');
    expect(utils).toContain('videoSource.uri?.fragment == "norstream-resume"');
    expect(utils).toContain('fragment(null)');
    expect(utils).toContain('getDeclaredField("timestampAdjusters")');
    expect(utils).toContain('if (position == 0L && liveStream) seen.restart()');
    // En .ts-film (kendt laengde, kan spoles) roeres aldrig.
    expect(utils).toContain('liveStream = !seekMap.isSeekable && seekMap.durationUs == androidx.media3.common.C.TIME_UNSET');
    expect(utils).toContain('if (!liveStream || offsetUs == androidx.media3.common.C.TIME_UNSET) {');
    expect(utils).toContain('track.sampleMetadata(presentationUs, flags, size, offset, cryptoData)');
    expect(readFileSync(video + 'NorstreamLiveSeen.java', 'utf8'))
      .toBe(readFileSync(new URL('../../../../../scripts/native-live/NorstreamLiveSeen.java', import.meta.url), 'utf8'));
    const player = readFileSync(video + 'player/VideoPlayer.kt', 'utf8');
    expect(player).toContain('updatePayload.liveSeenWaiting = expo.modules.video.NorstreamLiveSeen.waiting()');
    expect(readFileSync(video + 'records/VideoEventPayloads.kt', 'utf8')).toContain('@Field var liveSeenSkippedSeconds: Double? = null');
    const pkg = readFileSync(new URL('../../../package.json', import.meta.url), 'utf8');
    expect(pkg).toContain('node ../../scripts/patch-live-seen.mjs');
  });
});
