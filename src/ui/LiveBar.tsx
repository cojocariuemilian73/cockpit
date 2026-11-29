import { OctagonX, RotateCcw } from "lucide-react";
import type { LiveConfig, LiveTx } from "../domain/types";
import type { Capability } from "../domain/live";
import { fmtUsd } from "../domain/rules";

const SHORT: Record<string, string> = { wallet: "Wallet", network: "Rețea", provider: "Execuție" };

const TX_STATE: Record<LiveTx["status"], string> = { queued: "în coadă", sent: "trimisă", unknown: "fără răspuns" };

/** Starea modului LIVE, mereu vizibilă când contează: ce e conectat, Kill-Switch, plafoane, tranzacții în zbor. */
export function LiveBar({ cap, cfg, txs, walletUsd, connected, absent, onMev, onConnect, onDisconnect, onKill, onConfig, onDismiss }: {
  cap: Capability; cfg: LiveConfig; txs: LiveTx[]; walletUsd?: number; connected: boolean; absent: boolean; onMev: (on: boolean) => void;
  onConnect: () => void; onDisconnect: () => void; onKill: (on: boolean) => void;
  onConfig: (p: Partial<Omit<LiveConfig, "killSwitch">>) => void; onDismiss: (id: string) => void;
}) {
  const num = (v: string, f: (n: number) => void) => { const n = parseFloat(v.replace(",", ".")); if (Number.isFinite(n) && n >= 0) f(n); };
  const items = cap.items.filter((i) => i.key !== "kill");
  return (
    <div className={`livebar ${cap.ready ? "ready" : ""}`} aria-label="Starea modului LIVE">
      <div className="livebar-head">
        <b>{cfg.killSwitch ? "LIVE oprit" : cap.ready ? "LIVE pregătit" : "LIVE incomplet"}</b>
        {cfg.killSwitch
          ? <button className="kill-btn rearm" onClick={() => onKill(false)}><RotateCcw size={12} strokeWidth={2} aria-hidden /> Rearmează</button>
          : <button className="kill-btn" onClick={() => onKill(true)} title="Trece imediat în DEMO și oprește cumpărările LIVE; vânzările rămân posibile"><OctagonX size={12} strokeWidth={2} aria-hidden /> Kill-Switch</button>}
      </div>
      <ul className="livebar-items" aria-label={items.map((i) => i.text).join("; ")}>
        {items.map((i) => (
          <li key={i.key} className={i.ok ? "ok" : "no"} title={i.text}>
            <span>{SHORT[i.key]}</span>
            {i.key === "wallet" && (connected
              ? <button className="link-btn" onClick={onDisconnect}>Deconectează</button>
              : absent ? <span className="dim">fără extensie</span> : <button className="link-btn" onClick={onConnect}>Conectează</button>)}
          </li>
        ))}
        {connected && <li className={walletUsd === undefined ? "no" : "ok"} title="Balanța wallet-ului, din RPC"><span className="num">{walletUsd === undefined ? "N/A" : fmtUsd(walletUsd)}</span></li>}
      </ul>
      <details className="brake-more">
        <summary>Plafoane LIVE <span className="dim num count">{fmtUsd(cfg.maxBuyUsd)} · {(cfg.maxSlippageBps / 100).toLocaleString("ro-RO")}%</span></summary>
        <div className="quick">
          <label>Max buy $ <input className="in num xs wide" type="number" min={0} step={5} value={cfg.maxBuyUsd} onChange={(e) => num(e.target.value, (n) => onConfig({ maxBuyUsd: n }))} aria-label="Plafon LIVE pe cumpărare, în dolari" /></label>
          <label>Slip max <input className="in num xs" type="number" min={0} step={0.5} value={cfg.maxSlippageBps / 100} onChange={(e) => num(e.target.value, (n) => onConfig({ maxSlippageBps: Math.round(n * 100) }))} aria-label="Alunecare maximă LIVE, procent" />%</label>
          <button role="switch" aria-checked={cfg.mevProtect} className="tgl" onClick={() => onMev(!cfg.mevProtect)} title="Cere providerului trimitere protejată (bundle Jito / RPC privat) împotriva sandwich-ului"><i aria-hidden /> MEV</button>
          <label>Prio max <input className="in num xs wide" type="number" min={0} step={0.001} value={cfg.maxPriorityFeeSol} onChange={(e) => num(e.target.value, (n) => onConfig({ maxPriorityFeeSol: n }))} aria-label="Taxă de prioritate maximă LIVE, în SOL" /></label>
        </div>
      </details>
      {txs.length > 0 && (
        <ul className="livetx" aria-live="polite">
          {txs.map((x) => (
            <li key={x.id} className={`tx-${x.status}`}>
              <span className="ell">{x.side === "buy" ? "BUY" : `SELL ${x.pct}%`} {x.symbol}{x.side === "buy" && x.sizeUsd ? ` ${fmtUsd(x.sizeUsd)}` : ""}</span>
              <span className="dim">{TX_STATE[x.status]}</span>
              {x.status === "unknown" && <button className="link-btn" onClick={() => onDismiss(x.id)} title="Ai verificat în wallet ce s-a întâmplat">Am verificat</button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
