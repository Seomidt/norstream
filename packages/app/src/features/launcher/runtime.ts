import { norStreamHomeNative } from '../../../modules/norstream-home/index.js';
import { buildHomeSnapshot } from './catalogue.js';
import type { SqlDatabase } from '../../storage/types.js';

let allowed = true;
export function allowHomeRefresh(value: boolean): void { allowed = value; }
let inFlight: Promise<void> | null = null;
/** Kun ét snapshot ad gangen. Opstart og afspilning venter aldrig paa det. */
export function refreshHome(db: SqlDatabase): Promise<void> {
  const native = norStreamHomeNative;
  if (native === null || !allowed) return Promise.resolve();
  if (inFlight !== null) return inFlight;
  inFlight = buildHomeSnapshot(db, undefined, Date.now(), 0)
    .then(snapshot => native.publish(JSON.stringify(snapshot)))
    .then(() => buildHomeSnapshot(db, undefined, Date.now(), 24, () => allowed))
    .then(snapshot => native.publish(JSON.stringify(snapshot)))
    .catch(() => undefined).finally(() => { inFlight = null; });
  return inFlight;
}
export async function openNorStreamHome(db: SqlDatabase): Promise<void> {
  // Aabn straks med sidste snapshot. Resten fyldes paa uden spinner.
  void refreshHome(db);
  await norStreamHomeNative?.open();
}
