// Defecte simulate pentru scenariile de stres DEMO: până la `outageUntil`, sursele de lumânări și tranzacții
// răspund ca la un rate-limit. Starea vine din reducer (eph.outageUntil); hook-ul o oglindește aici.

import { RateLimited } from "./http";

let outageUntil = 0;

export function setOutage(untilMs: number) { outageUntil = untilMs; }

/** Aruncă RateLimited cât timp pana simulată e activă. */
export function guardOutage(now = Date.now()) {
  if (now < outageUntil) throw new RateLimited("limită de cereri (simulată, stres DEMO)");
}
