# Cockpit — arhitectura

Un ecran (100vh, 3 coloane), un motor pur, margini subțiri. Regulile utilizatorului sunt date; motorul le transformă în decizii explicabile.
DEMO rulează pe hârtie (10 SOL simulați). LIVE are arhitectura completă (wallet, gardieni, Kill-Switch, coadă, reconciliere), dar providerul de execuție e **neconfigurat**: nicio tranzacție nu pleacă on-chain.

```
src/
  domain/          motorul pur: fără React, fără Date.now / Math.random / localStorage / rețea
    types.ts         schema: Token, Rule, Trade (+ auto2x, recovered, entryMove, brakeReasons, note), Settings, Durable
    rules.ts         evaluateToken · evaluateSession · sizeCeilingUsd · formatare (fără NaN în afișare)
    risk.ts          scor de risc 1–10
    brake.ts         assessBuy → BrakeDecision (frâna asimetrică) · needsSellConfirm
    tilt.ts          consecutiveLosses · entriesInWindow (Burst Cadence) · antiTilt
    labels.ts        etichetele unice: N/A · Date indisponibile · Demo · Fallback local
    live.ts          LIVE pur: liveCapability · liveBuyIssues (gardieni) · reconcile · expireTxs · DEFAULT_LIVE
    guide.ts         Ghidat / Pro: guideSteps, plainWhy (o propoziție simplă pe cauză), amountPresets (fix sau % din capital), holdMs, presetări vizibile
    autoPaper.ts     Auto-Paper Lab: labStep (runner pur, doar DEMO), labDecide, labReport, labProposals, applyPatch (praguri în LAB)
    labDefaults.ts   starea implicită a laboratorului (modul fără dependențe, ca schema să nu facă import circular)
    trap.ts          Trap Check: OG/clonă, snipe 30 s, istoric dev, bundle, vârsta wallet-ului dev, X refolosit (pragurile în TRAP)
    validation.ts    edgeReport: ≥ 50 de cazuri DEMO, media fără cele mai bune 3 câștiguri, defalcare pe setup și frână
    journal.ts       setupJournal (spike/normal × mărime × frână, cu deciziile oprite) · brakeImpact
    signals.ts       contractVerdict · traction (5m) · xSignal · filterTokens · filterTweets · lessons
    invariants.ts    badValues (NaN / Infinity / null) · checkInvariants (balanță ≥ 0, cantități, registrul numerarului)
    schema.ts        exportDurable · parseImport (validare strictă, apoi invariante)
    rng.ts           generator cu seed + hash: piața demo e reproductibilă
    defaults.ts      reguli, setări, presetări Turbo / Normal / Safe, DEMO_SOL = 10
    fixtures.ts      date fixe pentru teste
  execution/
    executor.ts      quoteBuy (sumă netă, taxă, comision, impact) · sellPart (limitat la 100%, praful se închide)
                     nextExitLeg (un singur loc pentru 2x → TP → stop/trailing → timp) · applyExitPlan · exitLegs · avgEntry
    port.ts          ExecutionPort (contractul providerului) · unconfiguredPort (activ) · swapRequest
    wallet.ts        wallet Solana din browser: doar adresa publică + balanța din RPC; nicio semnătură
  data/            marginile: rețea
    faults.ts        pana simulată (stres DEMO): lumânările și tranzacțiile răspund cu 429 până la outageUntil
    http.ts          getJson cu timeout · cache cu TTL și mărime limitată · deduplicarea cererilor în zbor · pauză după 429
    adapters.ts      contractele MarketDataAdapter · SecurityAdapter · SocialFeedAdapter
    market.ts        marketData (DexScreener + GeckoTerminal + demo) · security (GeckoTerminal + RugCheck + insideri)
    x.ts             socialFeed: proxy X (VITE_X_PROXY) sau feed DEMO cu conturi inventate; include Wallet Tracker
    live.ts · mock.ts · wallets.ts   sursele propriu-zise (cache limitat la 300 de intrări)
  store/
    cockpit.ts       reducer PUR (ora vine în acțiuni, aleatorul din `seed`, id-urile din `seq`) + hook-ul cu marginile
  ui/              doar afișare; fiecare zonă are error boundary propriu (Boundary.tsx)
    Header           DEMO / LIVE, rețea, căutare (/ și Esc), starea datelor, Live Tick, Focus, Reset (Undo), Export / Import
    RadarColumn      New Pairs · Trending · Watchlist (stea) · Wallet Tracker; filtre, contor, Reset filtre, % pe 1h
    TokenStrip + Answers   contract Curat/Atenție/Pericol · tracțiune 5m · semnal X
    Chart            lumânări (încărcare dinamică); Avg Entry, TP, 2x, stop, limită; markere C / V / 2x
    chartModel.ts    chartView (grafic / Fallback local / mesaj) · geometry pentru fallback-ul SVG
    BottomPanel      Poziții Active (toggle 2x, Sell 100% confirmat) · Istoric & Lecții · Alerte & Auto-2x · Tranzacții · Holderi
    SwapPanel        presetări + Advanced, sume 1–4, linia de previzualizare, BrakeDecision, confirmarea frânei
    XFeed            filtru text, etichetă de semnal, Quick Buy doar pe mențiunile de CA (trece prin frână)
    Overlays         toast cu Undo, banner Anti-Tilt, scurtături, portofel DEMO/LIVE
```

## Contractul BrakeDecision

`assessBuy(input)` întoarce `{ triggered, severity: none|caution|high|block, reasons[], facts[] (≤ 3, scurte), fix: { kind: demo|reduce|thesis|amount|token|wait|confirm, text } | null, recommendedAction: proceed|confirm|reduce|wait, requiresConfirmation, snapshotPrice, requote, move }`, plus verificările, scorul de risc, cotația și plafonul. UI-ul îl afișează; reducerul îl recalculează la execuție. Motive:

- **blochează:** fără token / preț, mod LIVE, sumă invalidă, balanță insuficientă, cooldown, sesiune închisă, plafon, teză scurtă, regulă critică, impact peste alunecare.
- **cere confirmare:** spike pe 5 min (pragul e reglabil), risc ≥ 7, impact ≥ 1% / 3%, lichiditate necunoscută, date mai vechi decât `staleSec`, preț mutat față de previzualizare, Anti-Tilt (≥ 3 pierderi), Burst Cadence, atenționări din reguli.
- **ce vede panoul:** cel mult 3 fapte și o singură linie de rezolvare („Treci în DEMO”, „Redu mărimea…”, „Confirmă riscul…”). Teza, motivele rămase și regulile stau în „Teză și detalii”, închis implicit.
- **N/A e separat:** o valoare lipsă apare ca `N/A` / „Date indisponibile”, grupată într-un singur motiv; nu e nici regulă respectată, nici atenționare de regulă, dar cere confirmare.
- **vânzarea nu trece prin frână.** Doar Sell 100% pe o poziție ≥ `bigPositionPct` din capital cere o confirmare vizibilă.

## Modul LIVE

- **Capacitate explicită** (`liveCapability`): Kill-Switch, wallet, rețea, provider. Bara LIVE din panoul de execuție arată fiecare punct. „Pregătit” apare doar când toate patru sunt bifate.
- **Gardieni la BUY** (`liveBuyIssues`, în frână): Kill-Switch, wallet, rețea, provider, plafonul LIVE pe tranzacție, balanța reală a wallet-ului (N/A blochează), alunecarea și prioritatea maxime. Toți blochează. Panoul arată cel mult 3 fapte și o singură rezolvare (Conectează / Treci în DEMO / Redu mărimea / Safe).
- **SELL, 2x, TP, SL nu au frână.** În LIVE, pasul din planul de ieșire (`nextExitLeg`) devine o vânzare în coadă. Pe o poziție e cel mult una în zbor. Kill-Switch-ul nu oprește vânzările.
- **Coada și reconcilierea**: `liveTxs` (queued → sent → confirmat / eșuat / necunoscut). Hook-ul trimite fiecare id o singură dată spre `executionPort`. `txSettled` trece prin `reconcile`:
  - un id necunoscut sau un răspuns dublu nu schimbă nimic;
  - eșecul nu atinge pozițiile;
  - un răspuns incomplet e tratat ca eșec.
  - După 90 s fără răspuns, tranzacția devine „necunoscută”: nu se retrimite și se verifică în wallet.
- **Kill-Switch**: trece imediat în DEMO, anulează cumpărările netrimise și blochează BUY până la rearmare.
- Pozițiile LIVE (`mode: "live"`) nu intră în registrul numerarului DEMO. Reset Demo le păstrează.

## Jurnalul pe setup

Fiecare decizie oprită sau ajustată de frână intră în `brakeLog` (blocat / oprit / renunțat / confirmat, limitat la 200). `setupJournal` grupează trade-urile și deciziile după mișcare (spike / normală), mărime față de capital (mică < 1%, medie < 3%, mare) și frână. Pentru fiecare grup arată câștigate, media %, rezultatul și câte au fost oprite. `brakeImpact` compară rezultatul trade-urilor făcute peste frână cu al celor fără frână. Tabelul e în „Istoric & Lecții”.

## Validarea pe hârtie

Regula din Decizii e calculată de `edgeReport` și arătată în tab-ul **Validare**:
- Contează doar cazurile DEMO închise, cu rezultat finit. Nu contează cele LIVE, cele injectate de stres (`stress: true`) și nici trade-urile cu mărime 0.
- Bara arată cazurile până la pragul de 50.
- „Fără top 3” scoate cele mai bune 3 câștiguri (sau câte există) și face media pe ce rămâne, în $ și în %. Sub 4 cazuri, media e N/A.
- Verdictul are trei stări:
  - „Eșantion insuficient”, sub 50 de cazuri, oricât de bună ar fi media;
  - „Trece”, când media fără top 3 e > 0;
  - „Nu trece”, altfel.
- Defalcarea arată aceleași cifre pe spike / tracțiune normală, pe execuție normală / confirmat peste frână și **după ieșire** (`exitKind`: 2x Auto-Breakeven, take profit, stop loss, stop la intrare / trailing, timp, manual).
- „Unde se strică media”: grupul cu rezultatul total cel mai negativ, cu ≥ 3 cazuri. Stop loss-ul nu intră aici, pentru că pierde prin definiție.

## Ghidat și Pro

Comutatorul este lângă BUY / SELL (`settings.uiMode`, implicit Ghidat). Schimbă prezentarea și viteza, nu regulile: `assessBuy` dă aceeași decizie în ambele moduri.

- **Ghidat**:
  - pașii intrării (Contract, Lichiditate, Mărime, Teză, Frână) și o propoziție simplă despre ce oprește intrarea (`plainWhy`);
  - doar presetările Normal și Safe, doar ordine la piață;
  - sumele peste plafon nu se pot alege;
  - apăsare de 1,2 s.
- **Pro**:
  - Turbo și Advanced, ordine limită;
  - presete de sumă fixe sau în % din capital (0,5 / 1 / 2 / 5%);
  - date dense în bandă (Δ5m, Δ1h, Tx 5m);
  - Sell 25% / 50% / 100% pe fiecare poziție, cu planul de ieșire pe rând (2x / TP / SL-TR: activ / executat / oprit);
  - apăsare de 0,6 s.
- Trecerea în Ghidat readuce Normal dacă era Turbo sau Advanced și trece ordinul limită la piață. Balanța, pozițiile, jurnalul și validarea nu se ating.
- Protecția MEV (`live.mevProtect`, implicit pornită) pleacă în fiecare `SwapRequest`. O aplică providerul, când există.

## Trap Check

`trapCheck(token)` dă șase verificări, fiecare cu nivelul roșu / avertisment / OK / N/A și un fapt scurt (≤ 40 de caractere).

| Verificare | Roșu | Avertisment |
|---|---|---|
| OG / clonă | clonă (există un token mai vechi cu același simbol) | — |
| Snipe 30 s | > 30% din supply | > 15% |
| Istoric dev | ≥ 3 monede și ≥ 80% moarte („Dev: 6/6 dead”) | orice monedă moartă |
| Bundle | > 25% | > 15% |
| Wallet dev | — | mai tânăr de 24 h |
| X refolosit | — | link-ul a mai fost folosit pe monede vechi |

- În frână:
  - roșu = confirmare, cu recomandarea „așteaptă”;
  - avertisment = confirmare;
  - N/A intră la „Date indisponibile”, deci nu trece niciodată drept sigur.
- Bundle și dev mort au și reguli. Regula încălcată blochează, dar faptul afișat vine din Trap Check, o singură dată.
- La o clonă, rezolvarea este **Deschide OG** (`fix.kind = "og"`): selectează OG-ul și nu cumpără nimic.
- SELL, 2x, TP și SL nu trec prin Trap Check.
- UI:
  - tab-ul **Trap Check** are patru coloane: Red flags / Avertismente / OK / N/A;
  - insigna din bandă arată „Trap N”, „Trap N/A” sau „Trap OK”;
  - fiecare postare X cu un CA are eticheta OG / Clonă / N/A, minutul față de lansare și, la o clonă, „Vezi OG”.
- Surse:
  - în DEMO, datele sunt generate determinist (`mock.ts`, inclusiv clona „PUFF”);
  - în LIVE, OG/clonă vine din căutarea DexScreener (același simbol, aceeași rețea, pool mai vechi, ≥ 1.000 $ lichiditate);
  - numărul de monede ale dev-ului vine din RugCheck;
  - snipe, vârsta wallet-ului dev și X refolosit rămân N/A: nu au sursă gratuită.
- Stresul „Date lipsă / 429” șterge și Trap Check, iar „Restabilește” îl readuce.

## Complet / Companion

Comutatorul din antet setează `settings.layout` (implicit `complet`). Schimbă doar ce se vede: frâna, J7, laboratorul, registrul și izolarea LIVE rămân aceleași (testele din `store/layout.test.ts`).

- **Companion** e o coloană de cel mult 820 px, pentru jumătate de ecran lângă terminalul de grafic/execuție. Arată, în ordine:
  - banda tokenului, lipită sus;
  - frâna și swap-ul;
  - cele trei răspunsuri;
  - feed-ul X / J7;
  - Poziții / Validare / Laborator / Trap Check / Alerte.
- Companion ascunde radarul, graficul și tab-urile Tranzacții / Holderi (`COMPANION_HIDDEN_TABS`).
- E făcut doar din CSS: `data-layout` pe `.term`, iar coloanele devin `display: contents`.

## Claritate

- **Prețurile foarte mici** (`domain/format.ts`): sub 0,0001 $, zerourile se scriu ca indice, de exemplu `$0.0₇4123`, cu 4 cifre semnificative. Tooltip-ul are valoarea exactă. Axa graficului folosește același format.
- **Pașii BUY** (`guideSteps`) au trei stări: ✓ îndeplinit, ! atenție, × blochează. Fiecare are motivul scurt în tooltip, de exemplu „peste plafon: max $35,96”, „lipsesc 5 cuv.”, „LP nears / neblocat”.
- **Mișcarea bruscă** (`suddenMove`): la |Δ5m| ≥ 10%, lângă tracțiune apare ▼/▲ cu procentul. E conturată când contrazice eticheta, de exemplu o cădere în timp ce cumpărătorii domină.
- **Ascunse de reguli**: `filterTokens` întoarce `hiddenReasons` (regula → câte tokenuri). Lista arată motivul principal, iar tooltip-ul pe toate.
- **Copiere CA** (`copyText`): doar clipboard, cu feedback „Copiat”. Nicio execuție și nicio legătură cu alte site-uri.

## Temă (paleta Kairos)

Culorile stau într-un singur bloc `:root` din `styles.css`. Hex-urile Kairos vin din `kairos/src/app/globals.css`:
- fundal `#0d0d0d`, panou `#171717`, card `#1c1c1c`, linie `#3c3c3c`;
- text `#ffffff` / `#c8c8c8` / `#8f8f8f`;
- accent alb cu hover `#e2e2e2`, alertă `#ff7a86`.

Tokenii semantici sunt `--bg-app`, `--bg-panel`, `--bg-card`, `--border-subtle`, `--text-primary`, `--text-muted`, `--accent-kairos`, `--status-ok`, `--status-warn`, `--status-danger`. Variabilele vechi (`--bg`, `--panel`, `--line`, `--text`, `--pass`, `--fail`…) sunt alias-uri, iar transparențele sunt `color-mix` pe tokeni. Pentru altă paletă se schimbă doar blocul `--kairos-*`. Verdele și galbenul de stare rămân, pentru că sunt semnale de trading.

## J7 Social Bridge & Quick-Ingest

`data/j7Bridge.ts` aduce alertele J7 în Cockpit, fără chei și fără credențiale. Un URL cu utilizator/parolă sau cu parametri de tip cheie/token e refuzat.

- **Modelul** `J7Event`: `id`, `authorHandle`, `authorDisplayName`, `text`, `timestamp`, `xUrl`, `extractedCa`, `source` (`j7-bridge` / `j7-paste` / `demo`).
- **Quick-Ingest** („Lipește din J7” în feed-ul X), prin `parseJ7Paste`:
  - extrage primul CA Solana din afara link-urilor (base58, 32–44 de caractere, cu litere și cifre);
  - extrage primul link x.com / twitter.com, normalizat la `https://x.com/<cale>`;
  - autorul vine din @-ul din text sau, dacă lipsește, din link;
  - postarea intră în feed cu eticheta J7, iar tokenul se încarcă (fără cumpărare).
- **Endpoint opțional** (Setări → J7 Social Bridge, ex. `http://127.0.0.1:8787/events`):
  - are buton de test; e citit la 10 s, cu timeout de 4 s;
  - răspunsul e o listă sau `{ events: [...] }` și se validează câmp cu câmp;
  - la eroare starea devine `down`, iar feed-ul rămâne pe Demo / N/A;
  - tokenii noi (cel mult 3 pe ciclu) intră în listă fără să schimbe selecția (`addTokens`);
  - endpoint-ul trebuie să trimită CORS (`Access-Control-Allow-Origin`, `Access-Control-Allow-Private-Network: true` pentru 127.0.0.1).
- **X refolosit**:
  - `durable.j7.seen` păstrează cheie → CA-uri, în ordinea apariției. Cheile sunt link-ul X exact și, pentru link-ul unui cont (nu al unei postări), contul.
  - Un CA care apare pe o cheie după alt CA primește `trap.xReused = n` (avertisment în Trap Check, confirmare la BUY), plus eticheta „X refolosit” în feed. CA-ul inițial nu e marcat.
  - Valoarea doar crește. Lipsa refolosirii rămâne N/A, nu „X nou”.
- **Semnal X**: „· J7” când există evenimente J7, altfel „· Demo” ca înainte.
- **Auto-Paper**: tokenii aduși de J7 sunt în listă, deci laboratorul îi evaluează în DEMO. În LIVE, J7 doar informează: laboratorul e oprit și nu pleacă nimic.

### J7 → Auto-Paper: evaluare imediată

- La o alertă J7 nouă (endpoint sau lipire), dacă laboratorul e ON în DEMO, `labOnAlert` decide pe loc, fără să aștepte scanarea de 20 s.
- Dacă tokenul nu e încă încărcat, decizia vine la `addToken` / `addTokens`.
- Intră doar dacă trec toate condițiile:
  - nu există o poziție deschisă pe token;
  - link-ul X nu e refolosit;
  - lichiditatea e cunoscută (dată critică);
  - `labDecide` trece: fără blocaj, fără Trap roșu, reguli active;
  - fereastra de reintrare, cel mult 5 poziții, capital disponibil.
- Jurnalul notează motivul exact, cu `via: "j7"`:
  - „Intrare auto pe alertă J7 · @autor · reguli trecute”;
  - „Respins alertă J7 · @autor · X refolosit (1 coin vechi)”.
- O alertă se evaluează o singură dată (`lab.j7Done`).

### Bridge-ul local (`scripts/j7-local-bridge.mjs`)

- Folosește doar `node:http` și ascultă pe `127.0.0.1:8787` (`PORT` pentru alt port).
- Rute:
  - `GET /health` (butonul Testează);
  - `GET /events` (`{ events }`, formatul din `j7Bridge.ts`);
  - `POST /ingest` (text sau JSON, cel mult 64 KB și 50 de alerte pe cerere, deduplicare după conținut, coadă de 200 în memorie).
- CORS doar pentru Cockpit (GitHub Pages), localhost și `J7_ORIGIN`, cu `Access-Control-Allow-Private-Network`. Un alt site primește 403. Cererile fără Origin (curl, webhook, userscript) trec.
- Pornire și bookmarklet: vezi README.

## Auto-Paper Lab

Paper trading automat, **doar în DEMO**, pe un registru separat (`durable.lab`). Numerarul DEMO, trade-urile utilizatorului și cele 50 de cazuri din Validare nu se ating. Invariantul o verifică: niciun trade `source: "auto-paper"` nu poate fi în `trades`.

- **Runner** (`labStep`, rulat după fiecare tick sau patch de preț):
  - ieșirile folosesc același `applyExitPlan`: 2x Auto-Breakeven, TP, SL / trailing, timp;
  - la fiecare 20 s evaluează tokenurile în ordinea id-ului;
  - folosește `assessBuy` cu regulile active, fără cele de sesiune, care țin de comportamentul omului;
  - refuză orice blocaj și orice semnal roșu din Trap Check;
  - intră peste avertismente și N/A, ca să le poată măsura;
  - intră cu 20 $ din 1.000 $ notional, cu cel mult 5 poziții deschise și fără reintrare pe același token timp de 30 min.
- **Jurnal**: fiecare decizie (intrat / refuzat + motiv / închis + ieșire) se notează cu instantaneul `LabSnap`: spike sau normal, lichiditate, câte semnale Trap roșii și N/A, risc, severitate. Un refuz se notează o singură dată până i se schimbă motivul.
- **Raport**: aceleași statistici ca Validarea (`edgeReport`), plus rata de refuz a frânei.
- **Propuneri** (`labProposals`, de la 20 de cazuri închise):
  - ipoteze: fără spike (`settings.spikeBlock`), lichiditate minimă mai mare (cel mai bun prag dintre 75k–500k), blocaj la ≥ 3 N/A în Trap Check (`settings.trapNaMax`);
  - o propunere apare doar dacă afectează ≥ 3 cazuri, păstrează ≥ 10 și crește media pe caz;
  - **Aplică regula** schimbă regulile utilizatorului și păstrează starea dinainte; **Anulează** o readuce.
- **Progres și ipoteze** (`labProgress`, `labHypotheses`): sus în Laborator apar „Spre propuneri: N / 20 cazuri închise” și cele trei ipoteze, fiecare evaluată sau aplicată. Fiecare propunere arată media înainte, media după, media fără top 3, cazurile afectate și avertismentul că e testată pe aceleași cazuri.
- **LIVE**: comutatorul nu există, `labToggle` nu face nimic, trecerea în LIVE oprește laboratorul, iar `labStep` refuză orice pas.
- **Limite**: hârtie pe date gratuite, fără sandwich și fără alunecarea extremă din congestie. Testul unei propuneri e pe aceleași cazuri pe care s-a găsit tiparul (in-sample).

## Stres DEMO

Acțiunea `stress` funcționează doar în DEMO; în LIVE nu face nimic, iar butoanele nu apar. Toate scenariile sunt deterministe:
- **Serie de pierderi**: `tiltLosses` trade-uri închise pe −25%, marcate `stress`. Trec prin registrul numerarului; pornesc Anti-Tilt și, cu regulile de sesiune active, cooldown-ul. Vânzarea rămâne liberă.
- **Revenire**: un câștig de +40%; seria de pierderi revine la 0.
- **Pump ×2,2 / Dump −40%**: mută prețul tokenului demo ales, apoi motorul decide singur (2x Auto-Breakeven, TP, stop). Fără o poziție deschisă, nu se mișcă nimic.
- **Date lipsă / 429**: scoate lichiditatea, holderii și autoritățile tokenului (frâna cere confirmare pe N/A), marchează sursa ca picată și pornește o pană de 60 s pe lumânări și tranzacții. Graficul rămâne pe „Fallback local”, fără mesaj peste serie.
- **Restabilește**: readuce datele tokenului și oprește pana.

## Execuția în doi pași

1. Ținut apăsat → `buy { nonce, tokenId, snapshotPrice }`. Același nonce de două ori e ignorat. Tokenul schimbat înseamnă că nu se execută nimic.
2. Dacă frâna cere confirmare, `eph.confirm` primește un id. `confirmBuy { id }` reevaluează totul. Un id vechi sau un dublu click nu fac nimic. Dacă prețul s-a mișcat peste `requotePct` sau suma s-a schimbat, apare o confirmare nouă, la prețul nou.

## Starea

- **Durabilă** (`Durable`), salvată în `localStorage` (`cockpit.v5`, în același format ca exportul; o stare `cockpit.v4` primește o dată regulile de insideri): mod, rețea, numerar, capital, reguli, idei, trade-uri, ordine, alerte, setări, tokenuri, watchlist, portofele urmărite, `brakeHits`, `tiltHiddenDay`, `live` (plafoane + Kill-Switch), `liveTxs`, `brakeLog`. Un export vechi fără ultimele trei primește valori implicite.
- **De rulare** (nu se salvează): `wallet`, `provider`. La pornire trece prin aceeași validare ca un import.
- **Efemeră** (`eph`): confirmarea de cumpărare, Sell 100% în așteptare, filtrele radarului, filtrul X, Undo, ultimul nonce. Se curăță la schimbarea tokenului (confirmările), a rețelei, la Reset Demo și la Import.
- **Numerarul urmează registrul:** `cash = capital − Σ intrări + Σ încasări`. E verificat ca invariant după fiecare acțiune din testul cu 400 de pași aleatori.

## Principii păstrate

- O valoare lipsă nu trece niciodată (verificare `unknown` → confirmare; filtrele din radar o resping).
- Stopul se poate doar strânge. După TP sau 2x, stopul merge la intrare sau devine trailing.
- Cooldown, limite de sesiune și teză obligatorie, recalculate mereu din trade-uri.
- Cumpărarea nu are scurtătură de tastatură; tastele 1–4 doar aleg suma.

## Insiderii

Pentru tokenul selectat (doar Solana), raportul complet RugCheck dă:
- `devHoldPct`: cât deține acum creatorul.
- `insiderPct`: cât dețin portofelele legate prin transferuri.
- `devDead`: câte alte monede ale creatorului au market cap sub 10k$.

`parseInsiders` le transformă în procente din supply. Ce raportul nu dă rămâne N/A, nu 0. Regulile implicite `m-insider` (≤ 20%) și `m-devdead` (≤ 2) cer confirmare. Peste 30% insideri sau ≥ 3 monede moarte urcă scorul de risc. Bundle-ul la lansare rămâne N/A, pentru că nu are o sursă gratuită. Pump.fun blochează cererile din browser.

## Graficul la eroare

La rate-limit sau eroare, niciun mesaj nu acoperă o serie existentă: dacă există lumânări, rămân cu eticheta „Fallback local”; dacă lipsește biblioteca sau istoricul, seria e desenată în SVG din prețurile deja primite (buffer de 300), cu markere și reperele Avg Entry / preț. „Reîncearcă” reia importul și cererea. Mesajul apare doar când nu există nicio serie.

## Ce rămâne simulat

- Execuția: pe hârtie, cu alunecarea ca cost maxim. În LIVE, `executionPort` e `unconfiguredPort`: orice tranzacție se încheie cu eșec explicit. Un provider real (RPC + agregator, semnătură în wallet) se pune în `execution/port.ts` și se testează separat, pe sume mici.
- Tokenurile demo, istoricul și banda lor: generate din seed.
- Feed-ul X și Wallet Tracker: DEMO, cu conturi inventate, până la un proxy propriu.
- Bundle la lansare: fără sursă gratuită (apare ca N/A). Istoricul dev-ului vine doar când RugCheck îl are.
- Numerarul DEMO e ținut în $; afișarea în SOL urmează prețul SOL (10 SOL exact la pornire și la Reset).

Pornire: `npm run dev` (port 5190) · teste: `npm test` (198) · publicare: `npm run deploy`.
