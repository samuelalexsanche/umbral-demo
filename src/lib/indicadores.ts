"use client";
// Divisas e indicadores en vivo, compartidos por todo el sitio (la barra del menú y la tarjeta de noticias
// leen la misma consulta, no hacen cada una la suya).
// - Dólar, euro y dólar canadiense: Coinbase cada 30 s (respaldo diario: open.er-api).
// - Oro y plata: gold-api.com (USD por onza troy), convertidos a pesos.
// - UDIS y CETES 28 días: Banxico, a través del Worker del agente (la API de Banxico pide un token que vive en el Worker).
//   Mientras el Worker no tenga BANXICO_TOKEN, esos dos no se muestran.
import { useSyncExternalStore } from "react";
import { AGENT_URL } from "./agent";

export type Indicator = { id: string; label: string; short: string; value: number; kind: "mxn" | "pct" | "udi"; prev?: number; note?: string };
type State = { items: Indicator[]; at: number; failed: boolean };

const INDICADORES_URL = AGENT_URL.replace(/\/chat$/, "/indicadores");
let state: State = { items: [], at: 0, failed: false };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let banxico: { udis?: number; cetes28?: number; fecha?: string; at: number } = { at: 0 };

async function money() {
  try {
    const j = await (await fetch("https://api.coinbase.com/v2/exchange-rates?currency=USD", { cache: "no-store" })).json();
    const mxn = Number(j.data.rates.MXN), eur = Number(j.data.rates.EUR), cad = Number(j.data.rates.CAD);
    if (!(mxn > 0 && eur > 0 && cad > 0)) throw new Error();
    return { usd: mxn, eur: mxn / eur, cad: mxn / cad };
  } catch {
    const j = await (await fetch("https://open.er-api.com/v6/latest/MXN")).json();
    if (j.result !== "success") throw new Error();
    return { usd: 1 / j.rates.USD, eur: 1 / j.rates.EUR, cad: 1 / j.rates.CAD };
  }
}

async function metal(sym: "XAU" | "XAG") {
  try {
    const j = await (await fetch(`https://api.gold-api.com/price/${sym}`, { cache: "no-store" })).json();
    const p = Number(j.price);
    return p > 0 ? p : null;
  } catch {
    return null;
  }
}

async function loadBanxico() {
  if (Date.now() - banxico.at < 30 * 60_000) return;
  banxico.at = Date.now();
  try {
    const r = await fetch(INDICADORES_URL, { cache: "no-store" });
    if (!r.ok) return;
    const j = await r.json();
    banxico = { at: Date.now(), udis: Number(j.udis) > 0 ? Number(j.udis) : undefined, cetes28: Number(j.cetes28) > 0 ? Number(j.cetes28) : undefined, fecha: typeof j.fecha === "string" ? j.fecha : undefined };
  } catch {}
}

async function tick() {
  try {
    const [m, xau, xag] = await Promise.all([money(), metal("XAU"), metal("XAG"), loadBanxico()]);
    const old = new Map(state.items.map((i) => [i.id, i.value]));
    const items: Indicator[] = [
      { id: "usd", label: "Dólar", short: "USD", value: m.usd, kind: "mxn" },
      { id: "cad", label: "Dólar canadiense", short: "CAD", value: m.cad, kind: "mxn" },
      { id: "eur", label: "Euro", short: "EUR", value: m.eur, kind: "mxn" },
    ];
    if (banxico.udis) items.push({ id: "udis", label: "UDIS", short: "UDIS", value: banxico.udis, kind: "udi", note: "Banxico" });
    if (banxico.cetes28) items.push({ id: "cetes", label: "CETES 28 días", short: "CETES", value: banxico.cetes28, kind: "pct", note: "Banxico" });
    if (xau) items.push({ id: "oro", label: "Oro (onza)", short: "Oro", value: xau * m.usd, kind: "mxn" });
    if (xag) items.push({ id: "plata", label: "Plata (onza)", short: "Plata", value: xag * m.usd, kind: "mxn" });
    for (const i of items) i.prev = old.get(i.id);
    state = { items, at: Date.now(), failed: false };
  } catch {
    state = { ...state, failed: true };
  }
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  if (!timer) {
    void tick();
    timer = setInterval(tick, 30_000);
  }
  return () => {
    listeners.delete(cb);
    if (!listeners.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

const EMPTY: State = { items: [], at: 0, failed: false };
export function useIndicators(): State {
  return useSyncExternalStore(subscribe, () => state, () => EMPTY);
}

export function formatIndicator(i: Pick<Indicator, "value" | "kind">) {
  if (i.kind === "pct") return `${i.value.toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
  if (i.kind === "udi") return `$${i.value.toLocaleString("es-MX", { minimumFractionDigits: 4, maximumFractionDigits: 4 })}`;
  return `$${i.value.toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
