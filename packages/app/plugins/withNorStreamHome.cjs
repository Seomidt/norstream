const { withAndroidManifest } = require('expo/config-plugins');
// HOME er kun til tv; telefon-APK'en beholder aktiviteten deaktiveret.
module.exports = config => withAndroidManifest(config, config => {
  const tvEnabled = process.env.EXPO_TV === '1';
  const m = config.modResults.manifest;
  const app = m.application[0];
  const name = 'dk.seomidt.norstream.home.HomeActivity';
  // Modulets eget manifest har enabled=false; uden tools:replace stopper manifest-sammenfletningen.
  m.$ = m.$ || {};
  m.$['xmlns:tools'] = m.$['xmlns:tools'] || 'http://schemas.android.com/tools';
  const attrs = { 'android:name': name, 'android:enabled': tvEnabled ? 'true' : 'false', 'tools:replace': 'android:enabled' };
  const activity = app.activity.find(item => item.$['android:name'] === name);
  if (activity) Object.assign(activity.$, attrs);
  else app.activity.push({ $: attrs });
  app.service = app.service || [];
  const serviceName = 'dk.seomidt.norstream.home.HomeRedirectService';
  const serviceAttrs = { 'android:name': serviceName, 'android:enabled': tvEnabled ? 'true' : 'false', 'tools:replace': 'android:enabled' };
  const service = app.service.find(item => item.$['android:name'] === serviceName);
  if (service) Object.assign(service.$, serviceAttrs);
  else app.service.push({ $: serviceAttrs });
  if (!tvEnabled) return config;
  m.queries = m.queries || [{}];
  const queries = m.queries[0];
  queries.intent = queries.intent || [];
  if (!queries.intent.some(item => item.category?.some(c => c.$['android:name'] === 'android.intent.category.LEANBACK_LAUNCHER'))) queries.intent.push({ action: [ { $: { 'android:name': 'android.intent.action.MAIN' } } ],
    category: [ { $: { 'android:name': 'android.intent.category.LEANBACK_LAUNCHER' } } ] });
  queries.package = queries.package || [];
  for (const pkg of ['com.android.vending', 'com.google.android.apps.tv.launcherx', 'com.google.android.tvlauncher']) {
    if (!queries.package.some(item => item.$['android:name'] === pkg)) queries.package.push({ $: { 'android:name': pkg } });
  }
  if (!queries.intent.some(item => item.category?.some(c => c.$['android:name'] === 'android.intent.category.HOME'))) queries.intent.push({ action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
    category: [{ $: { 'android:name': 'android.intent.category.HOME' } }] });
  return config;
});
