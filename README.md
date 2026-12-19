# Kvittering

Simpel kvittering for private handler (fx et køb fra en ven eller DBA).

1. Tag et billede af varen (dato sættes automatisk).
2. Skriv evt. beløb og navn (ellers "Kvittering DD.MM.ÅÅ").
3. Sælger skriver under med fingeren på købers telefon.
4. Kvitteringen gemmes i oversigten og kan deles som ét billede.

Alt gemmes **kun på telefonen** (IndexedDB). Ingen server, ingen login.
En kvittering kan ikke redigeres efter den er gemt, kun slettes.

**iPhone:** læg appen på hjemmeskærmen, ellers kan Safari slette data efter 7 dage uden brug.

## Filer
- `index.html` – skærme og stil
- `app.js` – lagring, underskriftsfelt, deling, navigation
- `lib.js` – dato/navn/beløb (testes med `node test.mjs`)
- `sw.js` – virker uden net. **Hæv `VERSION` ved hver udgivelse.**

Lokalt: `python3 -m http.server` og åbn http://localhost:8000.

## Fra web-app til rigtig app (App Store / Google Play)
Appen er bygget som rene statiske filer uden server, så den kan pakkes med [Capacitor](https://capacitorjs.com) uden omskrivning:

1. `npm init -y && npm i @capacitor/core @capacitor/cli @capacitor/ios @capacitor/android`
2. Flyt webfilerne til `www/` (eller sæt `webDir: "."` i `capacitor.config.json`).
3. `npx cap init Kvittering dk.kvittering.app --web-dir www`, derefter `npx cap add ios` og `npx cap add android`.
4. Åbn i Xcode / Android Studio (`npx cap open ios`) og byg.

Kræver Apple Developer-konto (99 USD/år) og Google Play-konto (25 USD én gang). IndexedDB, kamera via `<input capture>`, `navigator.share` og canvas virker i Capacitors webview. Ved pakning: tilføj `NSCameraUsageDescription` i iOS' Info.plist.

Bemærk: kvitteringerne ligger i browserens lager. Data fra web-versionen flyttes **ikke** automatisk ind i en installeret app – brugerne skal dele/eksportere først, eller der skal bygges sky-backup.

## Underskrift på afstand

"Send et link" lægger handlen krypteret (AES-GCM) på en lille Cloudflare Worker (`relay/worker.js`, KV-lager låst til EU). Nøglen står kun i linkets `#`-del og når aldrig serveren. Sælger åbner linket, skriver under, og køberens app henter selv underskriften næste gang den åbnes. Alt slettes efter 7 dage, eller når køber har hentet underskriften.

Udgiv serveren: `cd relay && npx wrangler deploy` (kræver `npx wrangler login`).

## MitID (testmiljø)

"Bekræft med MitID" lader sælger logge ind med MitID via Idura (`kvittering.test.idura.broker`, implicit flow, ingen hemmelig nøgle). Sælger bruger altid sin egen telefon: ved et møde scanner han en QR-kode på købers telefon, ved et link sker det direkte. Svaret (id_token) går krypteret via relayet, og købers app tjekker signaturen mod Iduras nøgler, og at token er lavet til netop denne handel (nonce = handlens id). Kun navn og fødselsdato bruges; CPR bedes der ikke om. Testbrugere laves på pp.mitid.dk/test-tool. Produktion kræver CVR og en betalt Idura-aftale; skift så `IDP` i app.js.
