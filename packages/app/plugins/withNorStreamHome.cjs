const { withAndroidManifest } = require('expo/config-plugins');
// HOME er kun til tv; telefon-APK'en beholder aktiviteten deaktiveret.
module.exports = config => withAndroidManifest(config, config => {
  if (process.env.EXPO_TV !== '1') return config;
  const m = config.modResults.manifest;
  const app = m.application[0];
  const name = 'dk.seomidt.norstream.home.HomeActivity';
  // Modulets eget manifest har enabled=false; uden tools:replace stopper manifest-sammenfletningen.
  m.$ = m.$ || {};
  m.$['xmlns:tools'] = m.$['xmlns:tools'] || 'http://schemas.android.com/tools';
  const attrs = { 'android:name': name, 'android:enabled': 'true', 'tools:replace': 'android:enabled' };
  const activity = app.activity.find(item => item.$['android:name'] === name);
  if (activity) Object.assign(activity.$, attrs);
  else app.activity.push({ $: attrs });
  m.queries = m.queries || [{}];
  const queries = m.queries[0];
  queries.intent = queries.intent || [];
  if (!queries.intent.some(item => item.category?.some(c => c.$['android:name'] === 'android.intent.category.LEANBACK_LAUNCHER'))) queries.intent.push({ action: [ { $: { 'android:name': 'android.intent.action.MAIN' } } ],
    category: [ { $: { 'android:name': 'android.intent.category.LEANBACK_LAUNCHER' } } ] });
  return config;
});
