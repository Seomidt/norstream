# NorStream Home v435

## Rettelser

- Valgfri Hjem-hjælp under NorStream Home → tandhjul → Ret Hjem-knappen på Google TV.
  Brugeren skal selv aktivere **NorStream Home – Hjem-knap** i Androids tilgængelighedsindstillinger én gang.
- Hjælpen er slået fra som standard. Tjenesten aktiveres kun i TV-builds og modtager kun
  `typeWindowStateChanged` fra Googles to kendte TV-launcherpakker. Omdirigering kræver,
  at eventets præcise aktivitet også er registreret som launcher/Home. Butik, indstillinger,
  andre apps og telefoner omdirigeres ikke. Ingen vinduesindhold, tastelogning eller gestusadgang.
- Der bruges et separat eksplicit tilvalg. At aktivere Android-tjenesten alene slår ikke
  overstyringen til. Fra-valg i NorStream virker straks; Vælg en anden startskærm slår den fra.
- Google-launcheren forbliver installeret og aktiveret. Ingen ADB, root eller skjulte ændringer.
- **Hent apps** på forsiden, i Alle apps og i indstillinger åbner Google Play Butik på enheden.
  Nyinstallerede apps opdateres ved tilbagekomst fra butikken og ved pakkeændringer.
- Layout følger referencen “Nordisk ro”: bredt baggrundsbillede bag topmenuen,
  brede TV-appbannere, vandrette filmkort, Se videre med fremdrift og resterende minutter.
  Billeder og titler er rigtige, klassificerede titler fra brugerens egen pakke; referencebilledets
  opdigtede film og tjenestelogoer indsættes ikke som falskt katalog.
- Layout skaleres med TV-lærredets bredde. Fokusrammer tegnes over billederne.
- Eksisterende filter mod voksenindhold og håndtering af afspilningspositioner bevares.

## Verifikation

Den native beslutningskode testes som rigtig Java-kode, herunder tilvalg/fra-valg,
telefon, butik, ukendt pakke, indstillinger, null og gentagne events. Katalogtesten
kontrollerer resterende afsnitstid. Hele testpakken og typekontrol køres i build-workflowet.
TV-prebuild kontrolleres for aktiv HOME og tjeneste; telefon-prebuild må ikke aktivere dem.

Efter build skal APK-version 435, HOME, LEANBACK, tjenestetilladelse og signatur mod v434
kontrolleres før release. Fysisk Google TV Streamer er ikke tilgængelig fra udviklingsmiljøet:
brugeren skal afprøve Hjem fra NorStream og en anden app, retur fra Play Butik og genstart.
En kort visning af Google kan forekomme før den valgte startskærm åbnes, fordi hjælpen
reagerer på Googles vinduesskift. Firmware kan begrænse tilgængelighedstjenester.
