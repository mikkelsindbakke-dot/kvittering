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
