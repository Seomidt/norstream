import { copyFile } from 'node:fs/promises';
// v439: reglerne for allerede set live-indhold. Kaldes fra live-grenen i
// DataSourceUtils.kt (patch-archive-ts) og timeUpdate i VideoPlayer.kt (patch-tv-codec).
const root = new URL('../node_modules/expo-video/android/src/main/java/expo/modules/video/', import.meta.url);
await copyFile(new URL('native-live/NorstreamLiveSeen.java', import.meta.url), new URL('NorstreamLiveSeen.java', root));
console.log('Expo-video: live-TS uden gentaget forbuffer efter udfald klargjort');
