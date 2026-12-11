import type { VideoFrameSample } from './tvCodec.js';

/**
 * v439: live efter et udfald uden det sidste minut igen.
 *
 * Panelet sender ved hver ny forbindelse sit forbuffer (op til et minut).
 * Faldt kanalens signal ud hos udbyderen, havde boksen allerede vist det
 * hele, og det samme minut kom igen ved hver genforbindelse. Den native
 * TS-laeser (scripts/native-live/NorstreamLiveSeen.java) kasserer det der
 * allerede er vist — men kun naar appen markerer forbindelsen som en
 * genforbindelse, saa et almindeligt kanalskift beholder sit forbuffer.
 */

/** Fragmentet sendes aldrig til panelet; det er ikke en del af HTTP-forespoergslen. */
export const LIVE_RESUME_FRAGMENT = 'norstream-resume';
export const WAITING_FOR_SIGNAL = 'Venter på signal …';
/** Saa laenge ventes der paa nyt indhold, foer afspilleren siger det som det er. */
export const MAX_SEEN_WAIT_MS = 10 * 60_000;

/** Aarsager (sourceReason) der er en live-genforbindelse efter et udfald. */
export function isLiveResume(reason: string): boolean {
  return /^genforsoeg \d+$/.test(reason) || reason === 'venter paa nyt signal';
}

type StreamSource = string | { uri: string; headers: Record<string, string> };

/** Kun raa TS over http og uden eget fragment; HLS og arkiv roeres ikke. */
export function markLiveResume(source: StreamSource): StreamSource {
  const uri = typeof source === 'string' ? source : source.uri;
  if (!/^https?:/i.test(uri) || uri.includes('#') || /\.m3u8(\?|$)/.test(uri)) return source;
  const marked = `${uri}#${LIVE_RESUME_FRAGMENT}`;
  return typeof source === 'string' ? marked : { uri: marked, headers: source.headers };
}

export interface LiveSeenState {
  waiting: boolean;
  skippedSeconds: number;
  observedAt: number;
}

/** Native tal fra timeUpdate; null naar native ikke melder dem (fx iOS). */
export function liveSeenState(sample: VideoFrameSample, now: number): LiveSeenState | null {
  if (typeof sample.liveSeenWaiting !== 'boolean') return null;
  const skipped = sample.liveSeenSkippedSeconds;
  return {
    waiting: sample.liveSeenWaiting,
    skippedSeconds: typeof skipped === 'number' && Number.isFinite(skipped) && skipped > 0 ? skipped : 0,
    observedAt: now,
  };
}

/**
 * Leverede denne forbindelse kun allerede set indhold? Native nulstiller sine
 * tal naar kilden skiftes; et tal fra foer indlaesningen (+1,5 s til selve
 * skiftet) kan stadig tilhoere den forrige forbindelse og taeller ikke.
 */
export function seenOnly(state: LiveSeenState | null, loadStartedAt: number): boolean {
  return state !== null && state.waiting && state.observedAt >= loadStartedAt + 1500;
}

export function liveSeenLine(skippedSeconds: number): string {
  return `live v439: ${skippedSeconds.toFixed(1)} s allerede vist sprunget over; nyt indhold spiller`;
}
