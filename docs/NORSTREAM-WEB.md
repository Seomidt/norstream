# NorStream Web – iPhone

Separat Next.js App Router-app i `packages/web`. Bygget fra den aktuelle v430-kilde. TV-/Android-koden, workflows og versionCode er uændrede. Fælles Xtream-mapping, EPG-datoer, tidszoneberegning og URL-bygning kommer fra `@norstream/core`.

## Funktioner

Login hos konfigurerede Xtream-udbydere, live-TV via HLS, film, serier med individuelle afsnit, kategorier, søgning, favoritter, Se videre med genoptagelse og sletning, datoopdelt kanalguide og HLS-arkiv for afsluttede udsendelser. Safari kan tilføje appen til hjemmeskærmen. Kataloget genbruges i den aktuelle session; Opdatér henter et nyt katalog. Katalogets DOM viser først 72 poster og udvides ved rulning. EPG hentes frisk pr. kanal, ikke ved at hente hele XMLTV-filen.

Favoritter og afspilningspositioner gemmes lokalt under en kontospecifik identitet. De synkroniseres endnu ikke med TV eller Google Drive. Login-cookie varer 12 timer. Brugeren vælger udbyder og indtaster eget login; en tom konfiguration giver en tydelig besked.

## Hosting og konfiguration

Kræver en Node 24-server bag HTTPS, egnet til lange streamingforbindelser. Brug Dockerfile med repository-roden som build context. Railway kan bruge `packages/web/railway.json` som konfigurationsfil. En kortlivet serverless-funktion er ikke en egnet streamingproxy.

Miljøvariabler – kun på serveren, aldrig med `NEXT_PUBLIC_`:

| Variabel | Værdi |
|---|---|
| `NORSTREAM_APP_ORIGIN` | Den præcise HTTPS-adresse, fx `https://tv.example.dk` |
| `NORSTREAM_SESSION_KEY` | 32 kryptografisk tilfældige bytes som 64 hex-tegn. Samme nøgle på alle replikaer. |
| `NORSTREAM_PANELS` | JSON-array: `[{"id":"min-udbyder","name":"Min udbyder","origin":"https://panel.example:443"}]` |
| `NORSTREAM_MEDIA_ORIGINS` | Kommaadskilte præcise origins for udbyderens eventuelle redirect-/segmentservere |
| `NORSTREAM_IMAGE_ORIGINS` | Kommaadskilte billed-origins. Standard: `https://image.tmdb.org` |

Ingen rigtige credentials må gemmes i repository, logs eller docs. Nøglen genereres og indsættes via hostingens hemmelige variabler. Ved rotation udløber eksisterende sessioner og den afledte lokale kontoidentitet ændres. Bevar nøglen stabilt og tag hensyn til dette ved rotation.

Serveren har ingen sessionsdatabase: AES-256-GCM-krypteret HttpOnly/Secure/SameSite=Strict-cookie og formålsadskilte medietokens, bundet til session og udløbstid. Ingen udbyderkodeord i localStorage eller læsbare medieadresser. Session og streamdata er private/no-store. Samme-origin-kontrol på POST. Billeder går også gennem serveren; kun rasterformater. Metadata, playlister og billeder har størrelsesgrænser. Udbyderens fejl returneres aldrig råt.

Udgående hosts/porte kræver eksplicit allowlist, også redirects. DNS-adresser valideres i den faktiske TCP-forbindelse for at blokere lokale/private adresser og metadata-tjenester. Ingen åben URL-proxy. HLS-underplaylister, segmenter, nøgler og init-filer omskrives til sessionsbeskyttede adresser. Range/206 videresendes til VOD. Streamingkroppen sendes videre uden at samle videofilen i hukommelsen. Proxy/CDN må ikke logge query-strenge eller cookies og skal ratebegrænse login per klient-IP; appen har desuden en begrænset per-konto-loginbremse. Sessionerne kan skaleres over flere replikaer med samme nøgle; loginbremse er per proces, så den erstatter ikke en fælles grænse ved indgangen.

## Kørsel

Fra repository-roden:

```sh
npm ci --workspace @norstream/web --ignore-scripts
npm test --workspace @norstream/web
npm run typecheck --workspace @norstream/web
npm run build --workspace @norstream/web
npm run start --workspace @norstream/web
```

Ved første typekontrol før build kan `next-env.d.ts` blot have sine to standardreferencer; Next genererer sine routetyper under build.

## Afspilning og grænser

Webversionen bruger Safaris native `<video playsinline controls>`. Live og arkiv beder om HLS. Film/afsnit bruger udbyderens faktiske filendelse. Der er **ingen transcoding**: MKV, AVI, ikke-understøttede codecs og paneler, der kun har rå TS/PHP-arkiv, kan kræve en separat FFmpeg/HLS-tjeneste. Ingen automatiske gentagelsesløkker eller falske løfter om arkivets fuldstændighed. Start forfra vises først efter sluttid rundet op til helt minut + 2 minutter, som i TV-appen; dette er ikke garanti for, at udbyderen er færdig med at optage. Arkiv bruger path/HLS-dialekten og kræver et bekræftet panelur.

Når afspilleren lukkes, fjernes src og forbindelsen frigives. Ved baggrund frigives forbindelsen også; fortsættelse kræver et tryk. VOD-position gemmes løbende, ved pause og lukning. På genåbning af en film eller et afsnit kan man altid vælge afspilning fra begyndelsen. Én upstream-forbindelse pr. valgt medie; HLS kan dog bruge separate segment- og nøgleforespørgsler. **En konto med én tilladt afspilning giver ikke ekstra pladser til samtidig TV og iPhone.** Serverproxyen kan også optræde med en anden IP end TV'et; udbyderens kontopolitik skal kontrolleres før drift.

## Verifikation før live

Automatiske tests dækker sessionkryptering, token-manipulation, udløb, kontoisolation, CSRF, host/DNS-regler, HLS-omskrivning, størrelsesgrænser, login, katalog/EPG, Range/206 og arkivafvisning for igangværende udsendelser. Produktionsbuild skal bestå. Der er endnu ingen fysisk iPhone-test eller test mod brugerens udbyder. Test én livekanal, en film, et konkret serieafsnit og et afsluttet arkivprogram til slut. Kontrollér samtidig adgangspolitik/IP og eventuelle CDN-origins.
