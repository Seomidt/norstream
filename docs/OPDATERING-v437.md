## v437 - opdatering maa ikke laase ved 8 procent (6. december 2026)

Brugeren oplever baade intet svar paa Opdater og en hentning der stopper ved 8 %.
En regressionstest gengiver, at downloadAsync OG cancelAsync aldrig svarer:
v436 slipper ikke sin Promise/koe, saa knappen forbliver spaerret. v437 racer
native transfer og pause mod en selvstaendig tidsgraense: 45 s uden bytes under
aktiv hentning, 10 s for et haengende pauseforloeb. Normal afspilningspause
bruger fortsat ingen downloadtid. Afbrydelse afventes ikke ved timeout.

Hvert forsoeg skriver en separat .part.apk; kun en afsluttet, stoerrelsestjekket
fil flyttes til den endelige cache. Sene native callbacks ignoreres. En gammel
haengende native opgave kan derfor ikke skrive i naeste forsoegs installationsfil.
En Android-installation der returnerer annulleret skjuler ikke laengere banneret
i seks timer; forklaring og Installér nu bliver staaende. Installer-intentet
angiver APK MIME-type sammen med laesetilladelsen til content-URI.

Kontrol: 1690 tests i alle workspaces, fuld typekontrol og TV-prebuild bestaaet.
Den offentlige v436-APK blev hentet helt, 107643592 bytes, SHA256
bf1aab7c431152d75585bccede0333d46452a64ea585bfe56eb804d31c87bd74.
Det beviser ikke aarsagen til netvaerksstoppet paa den fysiske boks. Ingen
fysisk TV-test udfoert. En gammel udgave der fortsat haenger kan kraeve en
engangsinstallation af den nye APK oven paa den eksisterende app. Afinstaller
ikke og ryd ikke appdata. Build og offentlig udgivelse kontrolleres separat.

