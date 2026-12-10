#!/usr/bin/env node
// Administración de las ligas de alta de desarrolladoras (solo para el equipo).
// Lee el secreto de ~/.mattera/umbral-altas-admin; nunca lo imprime.
//   node scripts/altas.mjs nueva "Grupo Ejemplo"   → crea una liga privada
//   node scripts/altas.mjs lista                   → todas las altas y sus etapas
//   node scripts/altas.mjs novedades               → etapas enviadas desde la última revisión
//   node scripts/altas.mjs bajar <token>           → baja datos y archivos a altas/<empresa>/
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const W = "https://umbral-agente.mattera.workers.dev";
const SITE = process.env.SITE_URL || "https://samuelalexsanche.github.io/umbral-demo";
const KEY = readFileSync(join(homedir(), ".mattera/umbral-altas-admin"), "utf8").trim();
const H = { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };
const STATE = join(homedir(), ".mattera/umbral-altas-ultimo-evento");
const api = async (p, o = {}) => {
  const r = await fetch(W + p, { ...o, headers: { ...H, ...(o.headers || {}) } });
  if (!r.ok) throw new Error(`${p}: ${r.status} ${await r.text()}`);
  return r;
};
const slug = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const safe = (s) => s.replace(/[^\w.\- ]+/g, "_").slice(0, 120);
const [cmd, arg] = process.argv.slice(2);

if (cmd === "nueva") {
  if (!arg) throw new Error('Uso: nueva "Nombre de la desarrolladora"');
  const { token } = await (await api("/admin/altas", { method: "POST", body: JSON.stringify({ empresa: arg }) })).json();
  console.log(`${arg}\n${SITE}/alta/?t=${token}`);
} else if (cmd === "lista") {
  for (const a of await (await api("/admin/altas")).json())
    console.log(`${a.empresa}\t${a.token}\tetapas: ${Object.keys(a.etapas).join(",") || "ninguna"}\tarchivos: ${a.archivos}\túltimo cambio: ${a.actualizada}`);
} else if (cmd === "novedades") {
  const desde = existsSync(STATE) ? Number(readFileSync(STATE, "utf8")) : 0;
  const ev = await (await api(`/admin/eventos?desde=${desde}`)).json();
  if (!ev.length) console.log("Sin novedades.");
  for (const e of ev) console.log(`${e.at}\t${e.empresa}\tenvió la etapa ${e.detalle}\t${e.token}`);
  if (ev.length) writeFileSync(STATE, String(ev[ev.length - 1].id));
} else if (cmd === "bajar") {
  const a = await (await api(`/admin/altas/${arg}`)).json();
  const dir = join("altas", slug(a.empresa));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "datos.json"), JSON.stringify(a, null, 2));
  let n = 0;
  for (const f of a.archivos.filter((x) => x.completo)) {
    const sub = join(dir, "archivos", ...f.campo.split(":").map(safe));
    mkdirSync(sub, { recursive: true });
    const out = join(sub, `${f.id.slice(0, 6)}-${safe(f.nombre)}`);
    if (existsSync(out)) continue;
    writeFileSync(out, Buffer.from(await (await api(`/admin/archivo/${f.id}`)).arrayBuffer()));
    n++;
  }
  console.log(`Guardado en ${dir} (${n} archivos nuevos de ${a.archivos.length}).`);
} else {
  console.log("Comandos: nueva, lista, novedades, bajar");
}
