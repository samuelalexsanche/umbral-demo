// Alta de desarrolladoras: formulario por etapas con liga privada (token) y avance guardado.
// Datos en D1 (binding ALTAS). Los archivos se guardan en trozos de 1 MB dentro de D1 (R2 no está habilitado).
// Seguridad:
// - Cada liga es un token aleatorio de 32 caracteres; sin token válido no se lee ni se escribe nada.
// - Las rutas /admin/* exigen el secreto ALTAS_ADMIN en "Authorization: Bearer"; nunca se exponen al navegador.
// - Límites: datos ≤ 900 KB, archivo ≤ 25 MB, total por liga ≤ 400 MB, tipos de archivo en lista blanca.
// - Los archivos se sirven con nosniff y, si no son imagen rasterizada, como descarga (un SVG o PDF nunca se ejecuta en la página).

const CHUNK = 1024 * 1024;
const MAX_FILE = 25 * 1024 * 1024;
const MAX_TOTAL = 400 * 1024 * 1024;
const MAX_DATA = 900 * 1024;
const TIPOS = {
  "image/jpeg": 1, "image/png": 1, "image/webp": 1, "image/heic": 0, "image/svg+xml": 0,
  "application/pdf": 0, "application/postscript": 0, "application/illustrator": 0,
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": 0, "application/vnd.ms-excel": 0, "text/csv": 0,
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": 0, "application/msword": 0,
  "application/octet-stream": 0,
};
const ETAPAS = ["1", "2", "3", "4"];
const okToken = (t) => /^[A-Za-z0-9_-]{32}$/.test(t || "");
const okId = (t) => /^[A-Za-z0-9_-]{16,40}$/.test(t || "");
const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001F\u007F‪-‮⁦-⁩]/g, "").slice(0, n);
const rand = (n) => {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  return Array.from(a, (b) => abc[b & 63]).join("");
};
const now = () => new Date().toISOString();

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS altas (token TEXT PRIMARY KEY, empresa TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}', etapas TEXT NOT NULL DEFAULT '{}', publicada TEXT NOT NULL DEFAULT '{}', creada TEXT NOT NULL, actualizada TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS archivos (id TEXT PRIMARY KEY, token TEXT NOT NULL, campo TEXT NOT NULL, nombre TEXT NOT NULL, tipo TEXT NOT NULL, tam INTEGER NOT NULL, partes INTEGER NOT NULL, recibidas INTEGER NOT NULL DEFAULT 0, creada TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS archivos_token ON archivos(token)",
  "CREATE TABLE IF NOT EXISTS partes (archivo TEXT NOT NULL, n INTEGER NOT NULL, datos BLOB NOT NULL, PRIMARY KEY (archivo, n))",
  "CREATE TABLE IF NOT EXISTS eventos (id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL, tipo TEXT NOT NULL, detalle TEXT, at TEXT NOT NULL)",
];
let ready = false;
async function init(db) {
  if (ready) return;
  await db.batch(SCHEMA.map((s) => db.prepare(s)));
  ready = true;
}

const hits = new Map();
function limited(key, max) {
  const t = Date.now();
  if (hits.size > 5000) hits.clear();
  const a = (hits.get(key) || []).filter((x) => t - x < 60000);
  a.push(t);
  hits.set(key, a);
  return a.length > max;
}

async function alta(db, token) {
  return db.prepare("SELECT token, empresa, data, etapas, publicada, creada, actualizada FROM altas WHERE token = ?").bind(token).first();
}
async function archivos(db, token) {
  const r = await db.prepare("SELECT id, campo, nombre, tipo, tam, partes, recibidas, creada FROM archivos WHERE token = ? ORDER BY creada").bind(token).all();
  return (r.results || []).map((a) => ({ ...a, completo: a.recibidas >= a.partes }));
}
const view = async (db, a) => ({
  empresa: a.empresa, data: JSON.parse(a.data), etapas: JSON.parse(a.etapas), publicada: JSON.parse(a.publicada),
  actualizada: a.actualizada, archivos: await archivos(db, a.token),
});

async function serveFile(db, id, token) {
  const f = token
    ? await db.prepare("SELECT * FROM archivos WHERE id = ? AND token = ?").bind(id, token).first()
    : await db.prepare("SELECT * FROM archivos WHERE id = ?").bind(id).first();
  if (!f || f.recibidas < f.partes) return null;
  const r = await db.prepare("SELECT datos FROM partes WHERE archivo = ? ORDER BY n").bind(id).all();
  const parts = (r.results || []).map((p) => new Uint8Array(p.datos));
  const body = new Blob(parts);
  const inline = TIPOS[f.tipo] === 1;
  return new Response(body, {
    headers: {
      "Content-Type": inline ? f.tipo : "application/octet-stream",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(f.nombre)}`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, max-age=300",
    },
  });
}

async function deleteFile(db, id) {
  await db.batch([db.prepare("DELETE FROM partes WHERE archivo = ?").bind(id), db.prepare("DELETE FROM archivos WHERE id = ?").bind(id)]);
}

// ---- Rutas públicas (con token) ----
async function publicRoutes(req, env, url, json, origin, allowed) {
  const m = url.pathname.match(/^\/alta\/([^/]+)(?:\/(archivo|enviar)(?:\/([^/]+))?)?$/);
  if (!m) return null;
  const [, token, sub, fid] = m;
  if (!okToken(token)) return json({ error: "Liga no válida" }, 404, origin);
  if (req.method !== "GET" && !allowed.includes(origin)) return json({ error: "origen no permitido" }, 403, origin);
  const ip = req.headers.get("CF-Connecting-IP") || "x";
  if (limited(`${ip}:${sub || "d"}`, sub === "archivo" ? 400 : 60)) return json({ error: "Demasiadas solicitudes, espera un minuto." }, 429, origin);
  const db = env.ALTAS;
  await init(db);
  const a = await alta(db, token);
  if (!a) return json({ error: "Liga no válida o vencida" }, 404, origin);

  if (!sub && req.method === "GET") return json(await view(db, a), 200, origin);

  if (!sub && req.method === "PUT") {
    const text = await req.text();
    if (text.length > MAX_DATA) return json({ error: "Demasiada información en un solo guardado" }, 413, origin);
    let p;
    try { p = JSON.parse(text); } catch { return json({ error: "JSON inválido" }, 400, origin); }
    if (!p || typeof p.data !== "object" || Array.isArray(p.data)) return json({ error: "Faltan datos" }, 400, origin);
    const t = now();
    await db.prepare("UPDATE altas SET data = ?, actualizada = ? WHERE token = ?").bind(JSON.stringify(p.data), t, token).run();
    return json({ ok: true, actualizada: t }, 200, origin);
  }

  if (sub === "enviar" && req.method === "POST") {
    let p = {};
    try { p = await req.json(); } catch {}
    const e = String(p.etapa || "");
    if (!ETAPAS.includes(e)) return json({ error: "Etapa no válida" }, 400, origin);
    const et = JSON.parse(a.etapas);
    const t = now();
    et[e] = { enviada: t, veces: ((et[e] && et[e].veces) || 0) + 1 };
    await db.batch([
      db.prepare("UPDATE altas SET etapas = ?, actualizada = ? WHERE token = ?").bind(JSON.stringify(et), t, token),
      db.prepare("INSERT INTO eventos (token, tipo, detalle, at) VALUES (?, 'etapa', ?, ?)").bind(token, e, t),
    ]);
    return json({ ok: true, etapas: et }, 200, origin);
  }

  if (sub === "archivo" && req.method === "GET" && okId(fid)) {
    return (await serveFile(db, fid, token)) || json({ error: "No encontrado" }, 404, origin);
  }

  if (sub === "archivo" && req.method === "DELETE" && okId(fid)) {
    const f = await db.prepare("SELECT id FROM archivos WHERE id = ? AND token = ?").bind(fid, token).first();
    if (f) await deleteFile(db, fid);
    return json({ ok: true }, 200, origin);
  }

  // Subida por trozos: POST /alta/:t/archivo/:id?n=0&partes=3&campo=..&nombre=..&tipo=..&tam=..  (cuerpo = bytes del trozo)
  if (sub === "archivo" && req.method === "POST" && okId(fid)) {
    const q = url.searchParams;
    const n = Number(q.get("n")), partes = Number(q.get("partes")), tam = Number(q.get("tam"));
    const tipo = clean(q.get("tipo"), 120) || "application/octet-stream";
    if (!(tipo in TIPOS)) return json({ error: "Tipo de archivo no permitido. Usa JPG, PNG, WebP, PDF, SVG, Excel o Word." }, 415, origin);
    if (!Number.isInteger(n) || !Number.isInteger(partes) || n < 0 || partes < 1 || n >= partes) return json({ error: "Trozo no válido" }, 400, origin);
    if (!(tam > 0) || tam > MAX_FILE || partes !== Math.ceil(tam / CHUNK)) return json({ error: "El archivo pasa de 25 MB. Compártelo con una liga de Drive o Dropbox." }, 413, origin);
    const buf = await req.arrayBuffer();
    if (buf.byteLength > CHUNK || buf.byteLength === 0) return json({ error: "Trozo no válido" }, 400, origin);
    let f = await db.prepare("SELECT token, partes FROM archivos WHERE id = ?").bind(fid).first();
    if (f && f.token !== token) return json({ error: "No encontrado" }, 404, origin);
    if (!f) {
      if (n !== 0) return json({ error: "Falta el primer trozo" }, 400, origin);
      const used = await db.prepare("SELECT COALESCE(SUM(tam),0) AS t, COUNT(*) AS c FROM archivos WHERE token = ?").bind(token).first();
      if (used.t + tam > MAX_TOTAL || used.c >= 800) return json({ error: "Se llenó el espacio de esta liga. Manda lo demás con una liga de Drive o Dropbox." }, 413, origin);
      await db.prepare("INSERT INTO archivos (id, token, campo, nombre, tipo, tam, partes, creada) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(fid, token, clean(q.get("campo"), 120) || "general", clean(q.get("nombre"), 160) || "archivo", tipo, tam, partes, now()).run();
      f = { partes };
    }
    if (f.partes !== partes) return json({ error: "Trozo no válido" }, 400, origin);
    await db.batch([
      db.prepare("INSERT OR REPLACE INTO partes (archivo, n, datos) VALUES (?, ?, ?)").bind(fid, n, buf),
      db.prepare("UPDATE archivos SET recibidas = (SELECT COUNT(*) FROM partes WHERE archivo = ?) WHERE id = ?").bind(fid, fid),
    ]);
    return json({ ok: true }, 200, origin);
  }
  return json({ error: "no encontrado" }, 404, origin);
}

// ---- Rutas de administración (solo con ALTAS_ADMIN) ----
async function adminRoutes(req, env, url) {
  if (!url.pathname.startsWith("/admin/")) return null;
  const j = (b, s = 200) => new Response(JSON.stringify(b, null, 1), { status: s, headers: { "Content-Type": "application/json" } });
  const auth = req.headers.get("Authorization") || "";
  if (!env.ALTAS_ADMIN || auth.length !== 7 + env.ALTAS_ADMIN.length || auth !== `Bearer ${env.ALTAS_ADMIN}`) return j({ error: "no autorizado" }, 401);
  const db = env.ALTAS;
  await init(db);
  const p = url.pathname;
  if (p === "/admin/altas" && req.method === "POST") {
    const b = await req.json().catch(() => ({}));
    const empresa = clean(b.empresa, 120);
    if (empresa.length < 2) return j({ error: "Falta empresa" }, 400);
    const token = rand(32), t = now();
    await db.prepare("INSERT INTO altas (token, empresa, data, creada, actualizada) VALUES (?, ?, ?, ?, ?)").bind(token, empresa, JSON.stringify({ empresa: { nombre: empresa } }), t, t).run();
    return j({ token });
  }
  if (p === "/admin/altas" && req.method === "GET") {
    const r = await db.prepare("SELECT a.token, a.empresa, a.etapas, a.publicada, a.creada, a.actualizada, (SELECT COUNT(*) FROM archivos f WHERE f.token = a.token) AS archivos FROM altas a ORDER BY a.actualizada DESC").all();
    return j((r.results || []).map((a) => ({ ...a, etapas: JSON.parse(a.etapas), publicada: JSON.parse(a.publicada) })));
  }
  if (p === "/admin/eventos" && req.method === "GET") {
    const desde = Number(url.searchParams.get("desde") || 0);
    const r = await db.prepare("SELECT e.id, e.token, a.empresa, e.tipo, e.detalle, e.at FROM eventos e JOIN altas a ON a.token = e.token WHERE e.id > ? ORDER BY e.id").bind(desde).all();
    return j(r.results || []);
  }
  let m = p.match(/^\/admin\/altas\/([^/]+)$/);
  if (m && okToken(m[1])) {
    const a = await alta(db, m[1]);
    if (!a) return j({ error: "no existe" }, 404);
    if (req.method === "GET") return j(await view(db, a));
    if (req.method === "PATCH") {
      const b = await req.json().catch(() => ({}));
      if (b.publicada && typeof b.publicada === "object") {
        await db.prepare("UPDATE altas SET publicada = ? WHERE token = ?").bind(JSON.stringify(b.publicada), m[1]).run();
      }
      if (typeof b.empresa === "string" && b.empresa.trim().length > 1) {
        await db.prepare("UPDATE altas SET empresa = ? WHERE token = ?").bind(clean(b.empresa, 120), m[1]).run();
      }
      return j({ ok: true });
    }
  }
  m = p.match(/^\/admin\/archivo\/([^/]+)$/);
  if (m && okId(m[1]) && req.method === "GET") return (await serveFile(db, m[1], null)) || j({ error: "no existe" }, 404);
  return j({ error: "no encontrado" }, 404);
}

export async function altasRouter(req, env, url, json, origin, allowed) {
  if (!env.ALTAS) return null;
  if (url.pathname.startsWith("/admin/")) return adminRoutes(req, env, url);
  if (url.pathname.startsWith("/alta/")) return publicRoutes(req, env, url, json, origin, allowed);
  return null;
}
