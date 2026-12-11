# NorStream Home v433

Valgfri Android TV-startskærm i den eksisterende NorStream-APK. Designretning
“Nordisk ro”: mørk baggrund, stor anbefaling, app-række, Se videre og nye film.
Ingen separat APK, konto, delte legitimationsoplysninger eller ekstra release-tag.

## Installation for brugeren

1. Installér den normale NorStream TV-opdatering.
2. Vælg **Prøv NorStream Home** i velkomsten. Knappen findes også under
   **Indstillinger → Udseende og start → Åbn NorStream Home**.
3. Vælg **Brug som startskærm**, vælg NorStream Home i Androids systemdialog.

Udviklertilstand alene vælger ikke HOME. Firmware uden Androids HOME-dialog
får en tydelig forklaring. Google-launcheren deaktiveres aldrig, og der kræves
hverken root, adb eller en tilgængelighedstjeneste. Tilbagevalg sker i
NorStream Homes indstillinger → Vælg en anden startskærm.

## Data og sikkerhed

- Samme proces og app-sandbox som NorStream. Native HOME læser et atomisk
  skrevet, afgrænset JSON-snapshot; den læser ikke direkte fra SQLite.
- Katalogopslag omfatter kun aktive kilder. Der eksporteres ingen serveradresse,
  cloud-kode, API-nøgle, stream-URL eller adgangskode.
- Kun allerede identitetsbekræftede TMDB-id'er fra brugerens egen pakke kan
  anbefales. TMDB-detaljer skal bekræfte `adult === false`; ukendte svar,
  voksenkategorier og voksenmarkører udelukkes. Billeder kommer kun fra TMDB.
  Ingen panelplakat vises midlertidigt inden klassifikation.
- Samme filter gælder hero, Film, Serier og Se videre. Dette er ikke en
  børneprofil: almindelige spillefilm kan stadig have høj aldersgrænse.
- Eksisterende afsnits-id og fortsæt-position bruges. Fjernelse fra Se videre
  respekteres og sletter ikke afspilningspositionen.
- Snapshot udløber efter 24 timer. Åbn NorStream for at forny; en kold HOME
  starter straks med apps, også offline. Klassifikationer gemmes lokalt i
  højst 30 dage og genbekræftes efter syv dage. Uden TMDB-nøgle er der apps
  og genvej til NorStream; ingen ubekræftede anbefalinger.
- Ingen streamforbindelser, EPG-ændringer eller preview-afspillere i HOME.
  Metadataarbejde starter efter forsiden og stopper nye opslag ved video.
- App-rækken opregner installerede TV-apps via LEANBACK_LAUNCHER, med Alle apps.
  Der spørges ikke om QUERY_ALL_PACKAGES.

## Opdatering og kontrol

Bygges via uændret `build-android.yml` (runner, app, tv=true). Udgives via
uændret `udgiv-apk.yml`, variant `norstream-tv`, version 433. Samme package,
versionCode og signaturkrav som eksisterende TV-installationer. HOME tjekker
samme faste release-tag højst hver halve time og åbner NorStreams opdatering.

Før offentlig udgivelse kontrolleres det byggede APK-manifest: versionCode,
LEANBACK_LAUNCHER og HOME, TV-aktivitet enabled=true, samme signatur som v432.
Telefon-prebuild skal have HOME deaktiveret. App/core/radio-typekontrol og
hele testsuiten køres. Endelig fysisk kontrol: systemets HOME-valg,
fjernbetjeningsfokus, Tilbage, åbning af installerede apps, titel/afsnit,
opgradering og tilbagevalg til Google TV. Firmwareadfærd er ikke bevist af
et vellykket build.
