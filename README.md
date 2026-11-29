# Cockpit

Un ecran de decizie pentru memecoins pe Solana, cu frână. Regulile tale (lichiditate, holderi, trade-uri pe zi, risc zilnic, cooldown după pierderi, teză obligatorie) controlează direct ce poți apăsa.

- Date reale, doar citire: DexScreener și GeckoTerminal.
- Execuție **doar pe hârtie**. Nu conectează niciun portofel și nu cere chei.
- Totul rămâne în browserul tău (localStorage).

```bash
npm install
npm run dev    # http://localhost:5190
npm test
npm run deploy # publică pe GitHub Pages
```

Live: https://cojocariuemilian73.github.io/cockpit/

## J7 Local Bridge (opțional)

Aduce alertele din J7 în Cockpit. Nu cere și nu salvează nicio parolă sau cheie J7.

1. Pornește bridge-ul (Node 18+, fără `npm install`):
   ```bash
   node scripts/j7-local-bridge.mjs
   ```
   Pentru un bookmarklet rulat pe pagina J7, adaugă site-ul J7: `J7_ORIGIN=https://<site-ul-j7> node scripts/j7-local-bridge.mjs` (în PowerShell: `$env:J7_ORIGIN="https://<site-ul-j7>"; node scripts/j7-local-bridge.mjs`).
2. În Cockpit: **Setări → J7 Social Bridge** → `http://127.0.0.1:8787/events` → **Testează** → **Salvează**.
3. Trimite alerte la `POST http://127.0.0.1:8787/ingest` (text brut sau JSON `{ text, xUrl, authorHandle, extractedCa }`):
   - din terminal: `curl -X POST http://127.0.0.1:8787/ingest --data-binary "New CA <CA> https://x.com/<cont>"`;
   - bookmarklet: selectezi alerta în J7 și apeși bookmarklet-ul:
     ```
     javascript:(()=>{const t=getSelection().toString()||prompt('Alerta J7:');if(t)fetch('http://127.0.0.1:8787/ingest',{method:'POST',body:t}).then(r=>r.json()).then(j=>alert(j.ok?'Trimis în Cockpit':j.error)).catch(()=>alert('Bridge-ul nu rulează'))})()
     ```
4. Cu **Auto-Paper: ON** (doar DEMO), fiecare alertă nouă e evaluată pe loc. Laboratorul intră pe hârtie sau respinge alerta, cu motivul scris în jurnal.

Fără bridge, merge și „Lipește din J7” din feed-ul X.

Arhitectura și schema de date: [ARHITECTURA.md](ARHITECTURA.md).

Nu e sfat financiar.
