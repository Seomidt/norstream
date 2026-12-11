# NorStream Home v436 – Hjem-knap på Google TV Streamer

## Problem

På Google TV Streamer kan Restricted Settings afvise en sideloadet tilgængelighedstjeneste,
selv om brugeren accepterer kontakten. TV-indstillingerne viser ikke nødvendigvis
“Tillad begrænsede indstillinger”. v435 havde ingen reparation af denne tilladelse.

## Løsning og enkel vejledning

NorStream Home → tandhjul → Ret Hjem-knappen på Google TV viser fire trin:

1. Åbn udviklerindstillinger, slå USB-/netværksfejlretning til, og gå tilbage.
2. Tryk **Reparer Hjem-knappen**. Godkend Androids lokale USB-fejlretningsdialog.
3. Tryk **Aktivér Hjem-hjælp**, vælg NorStream Home – Hjem-knap, og slå den til.
4. Når Hjem virker, slå USB-/netværksfejlretning fra igen.

Ingen computer eller separat app er nødvendig på en boks, der tilbyder klassisk lokal ADB
på port 5555. Bokse med kun TLS-parring/kode understøttes ikke af denne reparationsvej;
den begrænsning skal vises tydeligt frem for at rapportere succes.

## Afgrænsning

- Kun `127.0.0.1:5555`. Ingen LAN-søgning eller vilkårlig vært/port.
- Brugeren starter og godkender selv. Afbryd lukker forbindelsen.
- Én fast kommando: `appops set dk.seomidt.norstream ACCESS_RESTRICTED_SETTINGS allow`
  efterfulgt af kontrol af samme appop. Kun eksplicit `allow` er succes.
- Ingen `WRITE_SECURE_SETTINGS`, ændring af andre apps eller overskrivning af
  `enabled_accessibility_services`. Androids almindelige aktiveringsdialog bruges stadig.
- En RSA-nøgle pr. installation i appens private no-backup-lager; ingen eksport/log/upload.
- Google-launcheren deaktiveres ikke. Fejlretning kan slås fra efter engangstilladelsen.

## Kontroller

Rigtig Java-kode testes uden netværk med simulerede ADB-protokolstrømme: RSA-signatur,
Androids offentlige nøgleformat, autentificering, fast kommando, afvist/ukendt tilladelse,
forkerte stream-id'er, trunkeret/corrupt svar og checksum. Typekontrol, tests og Android-build
køres før release. APK, signatur og service konfiguration kontrolleres.

Kørsel på fysisk Google TV Streamer og lokal ADB-tilgængelighed kan ikke bevises af et
cloud-build. Der meldes derfor ikke “løst på boksen” uden brugerens afprøvning.
