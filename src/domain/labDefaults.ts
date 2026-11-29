// Starea implicită a laboratorului Auto-Paper, într-un modul fără dependențe: schema o folosește fără să tragă frâna după ea.

import type { LabState } from "./autoPaper";

export const DEFAULT_LAB: LabState = { on: false, trades: [], log: [], lastScanAt: 0, entered: 0, refused: 0 };
