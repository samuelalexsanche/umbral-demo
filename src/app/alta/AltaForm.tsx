"use client";
// Formulario de alta de desarrolladoras. Cada desarrolladora recibe una liga privada (?t=TOKEN).
// Todo se guarda solo: al instante en este navegador y, un segundo después, en el servidor de Umbral,
// así pueden salir y volver (incluso desde otra computadora) y seguir donde se quedaron.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { CheckCircle, CloudArrowUp, Plus, Trash, Warning, FileText, ArrowLeft, ArrowRight } from "@phosphor-icons/react";
import { Button, Field, Input, Select, Textarea, Logo, Badge, cx } from "@/components/ui";
import { AMENITIES } from "@/lib/seed";

const API = "https://umbral-agente.mattera.workers.dev";
const CHUNK = 1024 * 1024;
const MAX = 25 * 1024 * 1024;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Modelo = Row & { id: string };
type Unidad = Row & { id: string };
type Desarrollo = Row & { id: string; amenidades: string[]; modelos: Modelo[]; unidades: Unidad[] };
type Asesor = Row & { id: string };
type Faq = { id: string; q: string; a: string };
type Data = {
  empresa: Row & { creditos?: string[] };
  desarrollos: Desarrollo[];
  asesores: Asesor[];
  faqs: Faq[];
  extra: Row;
};
type Archivo = { id: string; campo: string; nombre: string; tipo: string; tam: number; completo: boolean; local?: boolean; progreso?: number; error?: string };
type Etapas = Record<string, { enviada: string; veces: number }>;

const newId = () => {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("") + Date.now().toString(36);
};
const emptyData = (): Data => ({ empresa: {}, desarrollos: [], asesores: [], faqs: [], extra: {} });
const nuevoDesarrollo = (): Desarrollo => ({ id: newId(), nombre: "", amenidades: [], modelos: [], unidades: [] });

const ETAPAS = [
  { n: "1", t: "Empresa y marca", d: "Datos de contacto, formas de pago y logotipo." },
  { n: "2", t: "Desarrollos y fotos", d: "Cada desarrollo con su ubicación, descripción, fotos y brochure." },
  { n: "3", t: "Modelos e inventario", d: "Tipologías, planos, precios y unidades disponibles." },
  { n: "4", t: "Equipo y verificación", d: "Asesores, preguntas frecuentes y documentos del Sello verde." },
];

const SELLO = [
  ["sello:identidad", "Identidad y razón social", "Constancia de situación fiscal y acta constitutiva (o poder del representante)."],
  ["sello:trayectoria", "Trayectoria", "Acta constitutiva o lista de proyectos con año."],
  ["sello:entregados", "Proyectos entregados", "Lista de proyectos entregados con dirección (y fotos si tienen)."],
  ["sello:licencias", "Permisos de construcción", "Licencia de construcción vigente de cada desarrollo y régimen de condominio si ya existe."],
] as const;

function fmtBytes(n: number) {
  return n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

// Fotos muy pesadas se reducen a 2400 px de lado mayor (calidad de sobra para la web).
async function prepare(file: File): Promise<Blob> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 3 * 1024 * 1024) return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    const out = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.88));
    return out && out.size < file.size ? out : file;
  } catch {
    return file;
  }
}

function guessType(f: File) {
  if (f.type) return f.type;
  const ext = f.name.split(".").pop()?.toLowerCase();
  return ({ ai: "application/postscript", eps: "application/postscript", csv: "text/csv", heic: "image/heic" } as Record<string, string>)[ext || ""] || "application/octet-stream";
}

export default function AltaForm() {
  const token = useSearchParams().get("t") || "";
  const [estado, setEstado] = useState<"cargando" | "listo" | "invalido">("cargando");
  const [empresa, setEmpresa] = useState("");
  const [data, setData] = useState<Data>(emptyData);
  const [archivos, setArchivos] = useState<Archivo[]>([]);
  const [etapas, setEtapas] = useState<Etapas>({});
  const [paso, setPaso] = useState("1");
  const [guardado, setGuardado] = useState<"" | "guardando" | "guardado" | "sin-conexion">("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const local = `umbral-alta:${token}`;

  // Carga: servidor primero; si en este navegador hay algo más nuevo sin subir, gana lo local.
  useEffect(() => {
    if (!/^[A-Za-z0-9_-]{32}$/.test(token)) { setEstado("invalido"); return; }
    (async () => {
      try {
        const r = await fetch(`${API}/alta/${token}`);
        if (!r.ok) throw new Error(String(r.status));
        const j = await r.json();
        let d: Data = { ...emptyData(), ...j.data };
        try {
          const l = JSON.parse(localStorage.getItem(local) || "null");
          if (l && l.at > j.actualizada) d = { ...emptyData(), ...l.data };
        } catch {}
        setEmpresa(j.empresa);
        setData(d);
        setArchivos(j.archivos);
        setEtapas(j.etapas || {});
        const p = localStorage.getItem(`${local}:paso`);
        if (p) setPaso(p);
        setEstado("listo");
      } catch {
        setEstado("invalido");
      }
    })();
  }, [token, local]);

  const subir = useCallback(async (d: Data) => {
    setGuardado("guardando");
    try {
      const r = await fetch(`${API}/alta/${token}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data: d }) });
      if (!r.ok) throw new Error();
      setGuardado("guardado");
    } catch {
      setGuardado("sin-conexion");
    }
  }, [token]);

  const update = useCallback((fn: (d: Data) => Data) => {
    setData((prev) => {
      const next = fn(prev);
      try { localStorage.setItem(local, JSON.stringify({ at: new Date().toISOString(), data: next })); } catch {}
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => subir(next), 1200);
      return next;
    });
  }, [local, subir]);

  useEffect(() => {
    if (estado === "listo") localStorage.setItem(`${local}:paso`, paso);
    window.scrollTo({ top: 0 });
  }, [paso, estado, local]);

  // Aviso al cerrar si queda algo sin subir.
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => {
      if (guardado === "guardando" || archivos.some((a) => a.local && !a.completo && !a.error)) e.preventDefault();
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [guardado, archivos]);

  async function subirArchivo(campo: string, file: File) {
    const id = newId();
    const tipo = guessType(file);
    if (file.size > MAX) {
      setArchivos((a) => [...a, { id, campo, nombre: file.name, tipo, tam: file.size, completo: false, local: true, error: "Pasa de 25 MB. Compártelo en la liga de carpeta (paso 4)." }]);
      return;
    }
    const blob = await prepare(file);
    const nombre = blob === file ? file.name : file.name.replace(/\.\w+$/, "") + ".jpg";
    const t = blob === file ? tipo : "image/jpeg";
    const partes = Math.ceil(blob.size / CHUNK);
    setArchivos((a) => [...a, { id, campo, nombre, tipo: t, tam: blob.size, completo: false, local: true, progreso: 0 }]);
    for (let n = 0; n < partes; n++) {
      const q = new URLSearchParams({ n: String(n), partes: String(partes), tam: String(blob.size), tipo: t, nombre, campo });
      let ok = false, msg = "No se pudo subir. Revisa tu conexión e inténtalo de nuevo.";
      for (let intento = 0; intento < 3 && !ok; intento++) {
        try {
          const r = await fetch(`${API}/alta/${token}/archivo/${id}?${q}`, { method: "POST", body: blob.slice(n * CHUNK, (n + 1) * CHUNK) });
          if (r.ok) ok = true;
          else { msg = (await r.json().catch(() => ({}))).error || msg; if (r.status < 500 && r.status !== 429) break; }
        } catch {}
        if (!ok) await new Promise((res) => setTimeout(res, 1500 * (intento + 1)));
      }
      if (!ok) { setArchivos((a) => a.map((x) => (x.id === id ? { ...x, error: msg } : x))); return; }
      setArchivos((a) => a.map((x) => (x.id === id ? { ...x, progreso: (n + 1) / partes, completo: n + 1 === partes } : x)));
    }
  }

  async function borrarArchivo(f: Archivo) {
    setArchivos((a) => a.filter((x) => x.id !== f.id));
    if (!f.error) await fetch(`${API}/alta/${token}/archivo/${f.id}`, { method: "DELETE" }).catch(() => {});
  }

  async function enviarEtapa(n: string) {
    if (timer.current) { clearTimeout(timer.current); await subir(data); }
    const r = await fetch(`${API}/alta/${token}/enviar`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ etapa: n }) }).catch(() => null);
    if (r && r.ok) {
      setEtapas((await r.json()).etapas);
      if (n !== "4") setPaso(String(Number(n) + 1));
      else window.scrollTo({ top: 0 });
    } else {
      setGuardado("sin-conexion");
    }
  }

  if (estado === "cargando") return <p className="p-10 text-center text-ink-3">Cargando tu información…</p>;
  if (estado === "invalido")
    return (
      <Shell>
        <div className="grid gap-3 rounded-[18px] border border-line bg-card p-8 text-center">
          <Warning size={40} className="mx-auto text-warn" />
          <p className="font-display text-2xl font-semibold">Esta liga no es válida</p>
          <p className="text-ink-2">Revisa que la hayas copiado completa o pide una nueva al equipo de Umbral.</p>
        </div>
      </Shell>
    );

  const props = { data, update, archivos, subirArchivo, borrarArchivo, token };
  const todas = ETAPAS.every((e) => etapas[e.n]);

  return (
    <Shell guardado={guardado}>
      <div className="grid gap-2">
        <p className="text-sm font-semibold uppercase tracking-wider text-brick">Alta en Umbral</p>
        <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">{empresa}</h1>
        <p className="max-w-[65ch] text-ink-2">
          Llena lo que tengas a la mano. <strong>Todo se guarda solo</strong>: puedes salir y volver con esta misma liga cuando quieras, desde cualquier computadora o celular.
          Al terminar cada etapa, presiona <em>Enviar etapa</em> para que el equipo de Umbral la revise y la publique. Si te falta algo, envíala igual y complétala después.
        </p>
      </div>

      {todas && (
        <div className="flex items-start gap-3 rounded-[14px] border border-ok/30 bg-ok-soft p-4 text-ok">
          <CheckCircle size={24} weight="fill" className="mt-0.5 shrink-0" />
          <p><strong>¡Listo! Recibimos las cuatro etapas.</strong> Te avisaremos cuando tu perfil esté publicado. Puedes seguir corrigiendo o agregando cosas aquí; cada cambio nos llega.</p>
        </div>
      )}

      <nav aria-label="Etapas" className="grid gap-2 sm:grid-cols-4">
        {ETAPAS.map((e) => (
          <button key={e.n} type="button" onClick={() => setPaso(e.n)}
            className={cx("press grid gap-1 rounded-[14px] border p-3 text-left", paso === e.n ? "border-ink bg-card" : "border-line bg-paper hover:border-ink-3")}>
            <span className="flex items-center gap-2 text-sm font-semibold">
              <span className={cx("grid size-6 place-items-center rounded-full text-xs", etapas[e.n] ? "bg-ok text-white" : paso === e.n ? "bg-ink text-paper" : "bg-sunk text-ink-2")}>
                {etapas[e.n] ? <CheckCircle size={14} weight="bold" /> : e.n}
              </span>
              {e.t}
            </span>
            <span className="text-xs text-ink-3">{etapas[e.n] ? "Enviada" : e.d}</span>
          </button>
        ))}
      </nav>

      <div className="grid gap-6">
        {paso === "1" && <Etapa1 {...props} />}
        {paso === "2" && <Etapa2 {...props} />}
        {paso === "3" && <Etapa3 {...props} />}
        {paso === "4" && <Etapa4 {...props} />}
      </div>

      <div className="sticky bottom-0 -mx-4 flex flex-wrap items-center justify-between gap-3 border-t border-line bg-paper/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-[14px] sm:border">
        <Button variant="ghost" onClick={() => setPaso(String(Number(paso) - 1))} disabled={paso === "1"}><ArrowLeft size={16} /> Anterior</Button>
        <span className="text-xs text-ink-3">{etapas[paso] ? `Etapa enviada. Si cambias algo, envíala de nuevo.` : "Guardado automático activado."}</span>
        <div className="flex gap-2">
          {paso !== "4" && <Button variant="outline" onClick={() => setPaso(String(Number(paso) + 1))}>Siguiente <ArrowRight size={16} /></Button>}
          <Button onClick={() => enviarEtapa(paso)}>{etapas[paso] ? "Volver a enviar" : "Enviar etapa"}</Button>
        </div>
      </div>
    </Shell>
  );
}

function Shell({ children, guardado }: { children: ReactNode; guardado?: string }) {
  return (
    <div className="min-h-dvh">
      <header className="border-b border-line bg-card">
        <div className="mx-auto flex h-16 max-w-[1100px] items-center justify-between px-4 sm:px-6">
          <Logo />
          {guardado && (
            <span className={cx("text-sm", guardado === "sin-conexion" ? "font-semibold text-bad" : "text-ink-3")} aria-live="polite">
              {guardado === "guardando" ? "Guardando…" : guardado === "guardado" ? "Guardado" : "Sin conexión: se guardó en este navegador, reintenta en un momento"}
            </span>
          )}
        </div>
      </header>
      <main className="mx-auto grid max-w-[1100px] gap-8 px-4 py-10 sm:px-6">{children}</main>
    </div>
  );
}

type P = {
  data: Data;
  update: (fn: (d: Data) => Data) => void;
  archivos: Archivo[];
  subirArchivo: (campo: string, f: File) => Promise<void>;
  borrarArchivo: (f: Archivo) => void;
  token: string;
};

function Card({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="grid gap-5 rounded-[18px] border border-line bg-card p-5 sm:p-7">
      <div className="grid gap-1">
        <h2 className="font-display text-xl font-semibold">{title}</h2>
        {hint && <p className="text-sm text-ink-3">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

const grid2 = "grid gap-4 sm:grid-cols-2";
const grid3 = "grid gap-4 sm:grid-cols-3";

/** Campo de texto ligado a una ruta del objeto. */
function T({ label, value, onChange, hint, area, type, placeholder, max = 2000 }: { label: string; value?: string; onChange: (v: string) => void; hint?: string; area?: number; type?: string; placeholder?: string; max?: number }) {
  const id = useId();
  return (
    <Field label={label} hint={hint} htmlFor={id}>
      {area ? (
        <Textarea id={id} rows={area} value={value || ""} maxLength={max} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <Input id={id} type={type || "text"} value={value || ""} maxLength={max} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} inputMode={type === "number" ? "decimal" : undefined} />
      )}
    </Field>
  );
}

function S({ label, value, onChange, options, hint }: { label: string; value?: string; onChange: (v: string) => void; options: [string, string][]; hint?: string }) {
  const id = useId();
  return (
    <Field label={label} hint={hint} htmlFor={id}>
      <Select id={id} value={value || ""} onChange={(e) => onChange(e.target.value)}>
        <option value="">Selecciona</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </Select>
    </Field>
  );
}

function Archivos({ campo, label, hint, accept, multiple, p }: { campo: string; label: string; hint?: string; accept?: string; multiple?: boolean; p: P }) {
  const lista = p.archivos.filter((a) => a.campo === campo);
  const ref = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const add = async (files: FileList | null) => {
    if (!files) return;
    for (const f of Array.from(files)) await p.subirArchivo(campo, f);
  };
  return (
    <div className="grid gap-2">
      <p className="text-sm font-semibold text-ink-2">{label}</p>
      {hint && <p className="-mt-1 text-xs text-ink-3">{hint}</p>}
      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}
        className={cx("grid place-items-center gap-2 rounded-[12px] border-2 border-dashed p-5 text-center text-sm", over ? "border-brick bg-brick-soft" : "border-line bg-paper")}
      >
        <CloudArrowUp size={28} className="text-ink-3" />
        <span className="text-ink-2">Arrastra aquí o</span>
        <Button size="sm" variant="outline" type="button" onClick={() => ref.current?.click()}>Elegir {multiple ? "archivos" : "archivo"}</Button>
        <input ref={ref} type="file" hidden accept={accept} multiple={multiple} onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
      </div>
      {lista.length > 0 && (
        <ul className={cx("grid gap-2", /image/.test(accept || "") && "grid-cols-2 sm:grid-cols-4")}>
          {lista.map((f) => (
            <li key={f.id} className="relative grid gap-1 rounded-[10px] border border-line bg-paper p-2 text-xs">
              {/^image\/(jpeg|png|webp)$/.test(f.tipo) && f.completo ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`${API}/alta/${p.token}/archivo/${f.id}`} alt="" loading="lazy" className="aspect-[4/3] w-full rounded-[6px] object-cover" />
              ) : (
                <span className="flex items-center gap-2"><FileText size={18} className="shrink-0 text-ink-3" /></span>
              )}
              <span className="truncate font-medium" title={f.nombre}>{f.nombre}</span>
              <span className={cx(f.error ? "text-bad" : "text-ink-3")}>
                {f.error ? f.error : f.completo ? fmtBytes(f.tam) : `Subiendo… ${Math.round((f.progreso || 0) * 100)} %`}
              </span>
              <button type="button" onClick={() => p.borrarArchivo(f)} aria-label={`Quitar ${f.nombre}`} className="absolute right-1.5 top-1.5 grid size-7 place-items-center rounded-full bg-card/90 text-ink-2 shadow-sm hover:text-bad">
                <Trash size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const IMG = "image/jpeg,image/png,image/webp";
const DOC = "application/pdf,image/jpeg,image/png";

// ---------- Etapa 1 ----------
function Etapa1(p: P) {
  const e = p.data.empresa;
  const set = (k: string) => (v: string) => p.update((d) => ({ ...d, empresa: { ...d.empresa, [k]: v } }));
  const creditos = e.creditos || [];
  const toggle = (c: string) => p.update((d) => {
    const cur = d.empresa.creditos || [];
    return { ...d, empresa: { ...d.empresa, creditos: cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c] } };
  });
  return (
    <>
      <Card title="Datos de la empresa">
        <div className={grid2}>
          <T label="Nombre comercial *" value={e.nombre} onChange={set("nombre")} max={120} />
          <T label="Razón social" value={e.razonSocial} onChange={set("razonSocial")} max={160} />
          <T label="RFC" value={e.rfc} onChange={set("rfc")} max={13} />
          <T label="Año de fundación" type="number" value={e.fundacion} onChange={set("fundacion")} max={4} />
        </div>
        <T label="Frase corta *" hint="Una línea que los describa. Máximo 120 caracteres." value={e.frase} onChange={set("frase")} max={120} placeholder="Desarrollos verticales en las zonas que más crecen de Guadalajara." />
        <T label="Descripción de la empresa *" hint="2 a 4 líneas: qué construyen, dónde y para quién." area={3} value={e.descripcion} onChange={set("descripcion")} max={800} />
        <T label="Historia" hint="Un párrafo: cómo empezaron, logros, proyectos emblemáticos." area={5} value={e.historia} onChange={set("historia")} max={2500} />
        <div className={grid3}>
          <T label="Proyectos realizados" type="number" value={e.proyectos} onChange={set("proyectos")} max={5} />
          <T label="Unidades entregadas" type="number" value={e.unidadesEntregadas} onChange={set("unidadesEntregadas")} max={7} />
          <T label="Municipios donde construyen *" value={e.municipios} onChange={set("municipios")} placeholder="Guadalajara, Zapopan" max={200} />
        </div>
      </Card>

      <Card title="Contacto de ventas" hint="Lo que verán los compradores y a donde llegarán los prospectos.">
        <div className={grid2}>
          <T label="Teléfono de ventas *" type="tel" value={e.telefono} onChange={set("telefono")} max={20} />
          <T label="WhatsApp de ventas" type="tel" value={e.whatsapp} onChange={set("whatsapp")} max={20} />
          <T label="Correo de ventas *" type="email" value={e.correo} onChange={set("correo")} max={120} />
          <T label="Sitio web" value={e.web} onChange={set("web")} placeholder="https://" max={200} />
          <T label="Dirección de oficina o sala de ventas" value={e.direccion} onChange={set("direccion")} max={250} />
          <T label="Horario de atención" value={e.horario} onChange={set("horario")} placeholder="Lunes a sábado de 10:00 a 19:00" max={120} />
          <T label="Instagram" value={e.instagram} onChange={set("instagram")} max={200} />
          <T label="Facebook" value={e.facebook} onChange={set("facebook")} max={200} />
        </div>
        <T label="¿En cuántos minutos se comprometen a responder a un prospecto?" type="number" value={e.respuestaMin} onChange={set("respuestaMin")} max={4} />
      </Card>

      <Card title="Formas de compra">
        <div className="flex flex-wrap gap-2">
          {[["contado", "Contado"], ["bancario", "Crédito bancario"], ["directo", "Crédito directo con ustedes"], ["infonavit", "Infonavit / Fovissste / Cofinavit"]].map(([v, l]) => (
            <label key={v} className={cx("press flex cursor-pointer items-center gap-2 rounded-full border px-4 py-2 text-sm", creditos.includes(v) ? "border-ink bg-ink text-paper" : "border-line bg-paper")}>
              <input type="checkbox" className="sr-only" checked={creditos.includes(v)} onChange={() => toggle(v)} />{l}
            </label>
          ))}
        </div>
        <T label="Condiciones de pago generales" hint="Enganche, plazos, descuento de contado, apartado." area={3} value={e.condiciones} onChange={set("condiciones")} max={1500} />
        <T label="Bancos con los que trabajan" value={e.bancos} onChange={set("bancos")} max={300} />
        <T label="Promociones vigentes (con fecha de vencimiento)" area={2} value={e.promociones} onChange={set("promociones")} max={1000} />
      </Card>

      <Card title="Marca" hint="De preferencia en vector (SVG, PDF o AI). Si solo tienen PNG, que sea con fondo transparente.">
        <div className={grid2}>
          <Archivos p={p} campo="marca:logo" label="Logotipo completo (horizontal) *" accept=".svg,.pdf,.ai,.eps,image/png" />
          <Archivos p={p} campo="marca:simbolo" label="Símbolo o ícono (cuadrado)" accept=".svg,.pdf,.ai,.eps,image/png" />
        </div>
        <Archivos p={p} campo="marca:portada" label="Foto de portada" hint="Horizontal, que represente a la empresa (un proyecto emblemático, su equipo, su oficina)." accept={IMG} />
      </Card>

      <Card title="Responsable de la cuenta en Umbral" hint="Recibirá el acceso al panel para actualizar precios e inventario.">
        <div className={grid2}>
          <T label="Nombre *" value={e.respNombre} onChange={set("respNombre")} max={120} />
          <T label="Puesto" value={e.respPuesto} onChange={set("respPuesto")} max={120} />
          <T label="Correo *" type="email" value={e.respCorreo} onChange={set("respCorreo")} max={120} />
          <T label="Celular *" type="tel" value={e.respCelular} onChange={set("respCelular")} max={20} />
        </div>
        <S label="¿Cada cuánto actualizarán precios y disponibilidad?" value={e.actualiza} onChange={set("actualiza")} options={[["diario", "Diario"], ["semanal", "Cada semana"], ["quincenal", "Cada quincena"], ["mensual", "Cada mes"]]} />
      </Card>
    </>
  );
}

// ---------- Etapa 2 ----------
function Etapa2(p: P) {
  const devs = p.data.desarrollos;
  const setDev = (id: string, k: string, v: string | string[]) =>
    p.update((d) => ({ ...d, desarrollos: d.desarrollos.map((x) => (x.id === id ? { ...x, [k]: v } : x)) }));
  const add = () => p.update((d) => ({ ...d, desarrollos: [...d.desarrollos, nuevoDesarrollo()] }));
  const del = (id: string) => {
    if (!confirm("¿Quitar este desarrollo y todo lo que tiene capturado?")) return;
    p.update((d) => ({ ...d, desarrollos: d.desarrollos.filter((x) => x.id !== id) }));
  };
  return (
    <>
      {devs.length === 0 && (
        <Card title="Sus desarrollos" hint="Agreguen uno por cada proyecto que quieran publicar (en venta o próximos a lanzar).">
          <Button onClick={add} className="justify-self-start"><Plus size={16} /> Agregar desarrollo</Button>
        </Card>
      )}
      {devs.map((v, i) => {
        const set = (k: string) => (val: string) => setDev(v.id, k, val);
        const am = v.amenidades || [];
        return (
          <Card key={v.id} title={v.nombre || `Desarrollo ${i + 1}`}>
            <div className={grid2}>
              <T label="Nombre del desarrollo *" value={v.nombre} onChange={set("nombre")} max={120} />
              <S label="Tipo *" value={v.tipo} onChange={set("tipo")} options={[["torre", "Torre / edificio"], ["fraccionamiento", "Fraccionamiento"], ["privada", "Privada / condominio horizontal"]]} />
              <T label="Colonia *" value={v.colonia} onChange={set("colonia")} max={120} />
              <T label="Municipio *" value={v.municipio} onChange={set("municipio")} max={120} />
              <T label="Dirección completa" value={v.direccion} onChange={set("direccion")} max={250} />
              <T label="Liga de Google Maps" hint="En Google Maps: Compartir → Copiar vínculo." value={v.maps} onChange={set("maps")} max={300} />
            </div>
            <T label="Descripción *" hint="3 a 6 líneas: concepto, ubicación, a quién va dirigido y qué lo hace diferente." area={4} value={v.descripcion} onChange={set("descripcion")} max={2500} />
            <div className={grid3}>
              <T label="Tipologías (resumen)" value={v.tipologias} onChange={set("tipologias")} placeholder="1 y 2 recámaras, 55 a 95 m²" max={200} />
              <T label="Precio desde (MXN) *" type="number" value={v.precioDesde} onChange={set("precioDesde")} max={12} />
              <T label="Total de unidades" type="number" value={v.totalUnidades} onChange={set("totalUnidades")} max={6} />
              <S label="Entrega *" value={v.entrega} onChange={set("entrega")} options={[["preventa", "Preventa"], ["entrega-inmediata", "Entrega inmediata"]]} />
              <T label="Fecha de entrega" value={v.fechaEntrega} onChange={set("fechaEntrega")} placeholder="12/2027" max={20} />
              <T label="Avance de obra (%)" type="number" value={v.avance} onChange={set("avance")} max={3} />
            </div>
            <div className={grid3}>
              <S label="¿Es lanzamiento?" value={v.lanzamiento} onChange={set("lanzamiento")} options={[["si", "Sí"], ["no", "No"]]} />
              <S label="¿Crédito directo en este desarrollo?" value={v.creditoDirecto} onChange={set("creditoDirecto")} options={[["si", "Sí"], ["no", "No"]]} />
              <T label="Licencia de construcción" value={v.licencia} onChange={set("licencia")} placeholder="Número y vigencia" max={120} />
            </div>
            <T label="Condiciones de pago de este desarrollo" area={2} value={v.condiciones} onChange={set("condiciones")} placeholder="30 % enganche, 40 % durante obra, 30 % contra entrega" max={1500} />
            <div className="grid gap-2">
              <p className="text-sm font-semibold text-ink-2">Amenidades</p>
              <div className="flex flex-wrap gap-2">
                {AMENITIES.map((a) => (
                  <label key={a} className={cx("press cursor-pointer rounded-full border px-3 py-1.5 text-sm", am.includes(a) ? "border-ink bg-ink text-paper" : "border-line bg-paper")}>
                    <input type="checkbox" className="sr-only" checked={am.includes(a)} onChange={() => setDev(v.id, "amenidades", am.includes(a) ? am.filter((x) => x !== a) : [...am, a])} />{a}
                  </label>
                ))}
              </div>
              <T label="Otras amenidades" value={v.otrasAmenidades} onChange={set("otrasAmenidades")} placeholder="Separadas por coma" max={400} />
            </div>
            <Archivos p={p} campo={`dev:${v.id}:fotos`} multiple accept={IMG}
              label="Fotos y renders *" hint="Entre 8 y 20, horizontales, sin marcas de agua ni textos. Fachada, interiores, vistas, amenidades y entorno. Súbanlas en el orden en que quieren que aparezcan." />
            <div className={grid2}>
              <Archivos p={p} campo={`dev:${v.id}:brochure`} label="Brochure" accept="application/pdf" />
              <Archivos p={p} campo={`dev:${v.id}:avance`} multiple accept={IMG} label="Fotos de avance de obra" hint="Con la fecha en el nombre si se puede." />
            </div>
            <T label="Videos o recorridos virtuales" hint="Ligas de YouTube, Vimeo, Matterport, una por renglón." area={2} value={v.videos} onChange={set("videos")} max={1000} />
            <Button variant="ghost" className="justify-self-start text-bad" onClick={() => del(v.id)}><Trash size={16} /> Quitar este desarrollo</Button>
          </Card>
        );
      })}
      {devs.length > 0 && <Button variant="outline" onClick={add} className="justify-self-start"><Plus size={16} /> Agregar otro desarrollo</Button>}
    </>
  );
}

// ---------- Etapa 3 ----------
function Tabla<R extends { id: string }>({ rows, cols, onChange, onAdd, onDel, addLabel }: {
  rows: R[]; cols: { k: string; l: string; w?: string; type?: string; opts?: [string, string][] }[];
  onChange: (id: string, k: string, v: string) => void; onAdd: () => void; onDel: (id: string) => void; addLabel: string;
}) {
  return (
    <div className="grid gap-2">
      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-[12px] border border-line">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="bg-sunk text-left text-xs text-ink-2">
              <tr>{cols.map((c) => <th key={c.k} className="px-2 py-2 font-semibold" style={{ width: c.w }}>{c.l}</th>)}<th className="w-10" /></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-line">
                  {cols.map((c) => (
                    <td key={c.k} className="p-1">
                      {c.opts ? (
                        <select aria-label={c.l} value={(r as unknown as Row)[c.k] || ""} onChange={(e) => onChange(r.id, c.k, e.target.value)} className="h-9 w-full rounded-[8px] border border-line bg-card px-1.5">
                          <option value="">—</option>
                          {c.opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                      ) : (
                        <input aria-label={c.l} value={(r as unknown as Row)[c.k] || ""} inputMode={c.type === "number" ? "decimal" : undefined} maxLength={c.type === "number" ? 12 : 200}
                          onChange={(e) => onChange(r.id, c.k, e.target.value)} className="h-9 w-full rounded-[8px] border border-line bg-card px-2" />
                      )}
                    </td>
                  ))}
                  <td className="p-1 text-center">
                    <button type="button" aria-label="Quitar renglón" onClick={() => onDel(r.id)} className="grid size-8 place-items-center rounded-full text-ink-3 hover:text-bad"><Trash size={15} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Button size="sm" variant="outline" onClick={onAdd} className="justify-self-start"><Plus size={14} /> {addLabel}</Button>
    </div>
  );
}

const MOD_COLS = [
  { k: "nombre", l: "Modelo", w: "16%" },
  { k: "tipo", l: "Tipo", opts: [["departamento", "Depto."], ["casa", "Casa"], ["townhouse", "Townhouse"], ["terreno", "Terreno"]] as [string, string][] },
  { k: "recamaras", l: "Rec.", type: "number" },
  { k: "banos", l: "Baños", type: "number" },
  { k: "estac", l: "Estac.", type: "number" },
  { k: "m2", l: "m² const.", type: "number" },
  { k: "m2Terreno", l: "m² terreno", type: "number" },
  { k: "niveles", l: "Niveles", type: "number" },
  { k: "precio", l: "Precio desde", type: "number", w: "12%" },
  { k: "caracteristicas", l: "Características", w: "22%" },
];
const UNI_COLS = [
  { k: "torre", l: "Torre/etapa" },
  { k: "unidad", l: "Unidad" },
  { k: "nivel", l: "Nivel", type: "number" },
  { k: "modelo", l: "Modelo" },
  { k: "vista", l: "Vista", w: "14%" },
  { k: "recamaras", l: "Rec.", type: "number" },
  { k: "banos", l: "Baños", type: "number" },
  { k: "estac", l: "Estac.", type: "number" },
  { k: "m2", l: "m²", type: "number" },
  { k: "precio", l: "Precio", type: "number", w: "12%" },
  { k: "estatus", l: "Estatus", w: "11%", opts: [["disponible", "Disponible"], ["apartado", "Apartado"], ["vendido", "Vendido"]] as [string, string][] },
];

function Etapa3(p: P) {
  const devs = p.data.desarrollos;
  if (!devs.length)
    return <Card title="Primero agreguen sus desarrollos" hint="En la etapa 2. Aquí aparecerá cada uno para capturar sus modelos e inventario."><span /></Card>;
  const patch = (devId: string, key: "modelos" | "unidades", fn: (rows: Row[]) => Row[]) =>
    p.update((d) => ({ ...d, desarrollos: d.desarrollos.map((x) => (x.id === devId ? { ...x, [key]: fn(x[key] || []) } : x)) }));
  return (
    <>
      {devs.map((v, i) => (
        <Card key={v.id} title={v.nombre || `Desarrollo ${i + 1}`} hint="Precios en pesos sin signo ni comas. Medio baño = .5 (ej. 2.5).">
          <div className="grid gap-2">
            <p className="font-semibold">Modelos o tipologías</p>
            <Tabla rows={v.modelos || []} cols={MOD_COLS} addLabel="Agregar modelo"
              onAdd={() => patch(v.id, "modelos", (r) => [...r, { id: newId() }])}
              onDel={(id) => patch(v.id, "modelos", (r) => r.filter((x) => x.id !== id))}
              onChange={(id, k, val) => patch(v.id, "modelos", (r) => r.map((x) => (x.id === id ? { ...x, [k]: val } : x)))} />
          </div>
          <Archivos p={p} campo={`dev:${v.id}:planos`} multiple accept={DOC} label="Planos de cada modelo" hint="Nombren cada archivo como el modelo (ej. modelo-a.pdf)." />
          <div className="grid gap-2">
            <p className="font-semibold">Inventario de unidades</p>
            <p className="text-sm text-ink-3">
              La forma más rápida: <strong>suban su lista de precios o el inventario que ya tengan</strong> (Excel o PDF, tal cual sale de su sistema) y nosotros lo capturamos.
              Si prefieren, captúrenlo aquí unidad por unidad.
            </p>
            <Archivos p={p} campo={`dev:${v.id}:inventario`} multiple accept=".xlsx,.xls,.csv,application/pdf" label="Lista de precios o inventario" />
            <Tabla rows={v.unidades || []} cols={UNI_COLS} addLabel="Agregar unidad"
              onAdd={() => patch(v.id, "unidades", (r) => {
                const last = r[r.length - 1];
                return [...r, last ? { ...last, id: newId(), unidad: "", precio: "", estatus: "disponible" } : { id: newId(), estatus: "disponible" }];
              })}
              onDel={(id) => patch(v.id, "unidades", (r) => r.filter((x) => x.id !== id))}
              onChange={(id, k, val) => patch(v.id, "unidades", (r) => r.map((x) => (x.id === id ? { ...x, [k]: val } : x)))} />
            <p className="text-xs text-ink-3">Al agregar una unidad se copian los datos de la anterior para que solo cambien lo distinto. Si una unidad apartada no debe mostrar precio, déjenlo vacío.</p>
          </div>
        </Card>
      ))}
    </>
  );
}

// ---------- Etapa 4 ----------
function Etapa4(p: P) {
  const { asesores, faqs, extra } = p.data;
  const setA = (id: string, k: string, v: string) => p.update((d) => ({ ...d, asesores: d.asesores.map((x) => (x.id === id ? { ...x, [k]: v } : x)) }));
  const setF = (id: string, k: "q" | "a", v: string) => p.update((d) => ({ ...d, faqs: d.faqs.map((x) => (x.id === id ? { ...x, [k]: v } : x)) }));
  const setE = (k: string) => (v: string) => p.update((d) => ({ ...d, extra: { ...d.extra, [k]: v } }));
  const SUGERIDAS = ["¿Cuánto es el apartado y es reembolsable?", "¿Cuál es el enganche mínimo?", "¿Cuánto cuesta el mantenimiento?", "¿Se aceptan mascotas?", "¿Se puede rentar en Airbnb?", "¿Cuándo se escritura?", "¿Qué incluye el departamento (cocina, closets, aires)?", "¿Hay penalización si cancelo?"];
  return (
    <>
      <Card title="Asesores de su equipo" hint="Quién atiende a los prospectos. A cada uno le llega su acceso a Umbral.">
        {asesores.map((a) => (
          <div key={a.id} className="grid gap-3 rounded-[14px] border border-line bg-paper p-4">
            <div className={grid2}>
              <T label="Nombre completo" value={a.nombre} onChange={(v) => setA(a.id, "nombre", v)} max={120} />
              <T label="Puesto" value={a.puesto} onChange={(v) => setA(a.id, "puesto", v)} max={120} />
              <T label="Correo" type="email" value={a.correo} onChange={(v) => setA(a.id, "correo", v)} max={120} />
              <T label="Celular / WhatsApp" type="tel" value={a.celular} onChange={(v) => setA(a.id, "celular", v)} max={20} />
            </div>
            <T label="Breve bio (opcional)" area={2} value={a.bio} onChange={(v) => setA(a.id, "bio", v)} max={600} />
            <Archivos p={p} campo={`asesor:${a.id}:foto`} accept={IMG} label="Foto (de cara, fondo liso)" />
            <Button size="sm" variant="ghost" className="justify-self-start text-bad" onClick={() => p.update((d) => ({ ...d, asesores: d.asesores.filter((x) => x.id !== a.id) }))}><Trash size={14} /> Quitar</Button>
          </div>
        ))}
        <Button variant="outline" onClick={() => p.update((d) => ({ ...d, asesores: [...d.asesores, { id: newId() }] }))} className="justify-self-start"><Plus size={16} /> Agregar asesor</Button>
      </Card>

      <Card title="Preguntas frecuentes" hint="Con esto responde el asistente de su perfil a cualquier hora. Escriban la respuesta como la daría su equipo. Mínimo 10.">
        {faqs.map((f, i) => (
          <div key={f.id} className="grid gap-2 rounded-[14px] border border-line bg-paper p-4">
            <T label={`Pregunta ${i + 1}`} value={f.q} onChange={(v) => setF(f.id, "q", v)} max={200} />
            <T label="Respuesta" area={2} value={f.a} onChange={(v) => setF(f.id, "a", v)} max={1200} />
            <Button size="sm" variant="ghost" className="justify-self-start text-bad" onClick={() => p.update((d) => ({ ...d, faqs: d.faqs.filter((x) => x.id !== f.id) }))}><Trash size={14} /> Quitar</Button>
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => p.update((d) => ({ ...d, faqs: [...d.faqs, { id: newId(), q: "", a: "" }] }))}><Plus size={14} /> Agregar pregunta</Button>
          {SUGERIDAS.filter((s) => !faqs.some((f) => f.q === s)).slice(0, 4).map((s) => (
            <button key={s} type="button" onClick={() => p.update((d) => ({ ...d, faqs: [...d.faqs, { id: newId(), q: s, a: "" }] }))}
              className="press rounded-full border border-dashed border-line px-3 py-1.5 text-xs text-ink-2 hover:border-ink-3">+ {s}</button>
          ))}
        </div>
      </Card>

      <Card title="Sello verde" hint={<>Documentos para verificar a la desarrolladora. <strong>Son solo para revisión interna de Umbral y no se publican.</strong></>}>
        {SELLO.map(([campo, t, d]) => <Archivos key={campo} p={p} campo={campo} multiple accept={DOC} label={t} hint={d} />)}
        <S label="¿Se comprometen a mandar fotos de avance de obra cada mes?" value={extra.avanceMensual} onChange={setE("avanceMensual")} options={[["si", "Sí"], ["no", "No por ahora"]]} />
      </Card>

      <Card title="¿Algo más?" hint="Si tienen muchas fotos o archivos de más de 25 MB, compártannos una carpeta de Drive, Dropbox o WeTransfer.">
        <T label="Liga de carpeta compartida" value={extra.carpeta} onChange={setE("carpeta")} placeholder="https://drive.google.com/…" max={400} />
        <T label="Comentarios para el equipo de Umbral" area={3} value={extra.comentarios} onChange={setE("comentarios")} max={2000} />
        <Badge tone="neutral" className="justify-self-start">Confirmamos que tenemos los derechos de uso de las fotos, renders y logotipos que compartimos.</Badge>
        <S label="Confirmación" value={extra.derechos} onChange={setE("derechos")} options={[["si", "Sí, lo confirmamos"]]} />
      </Card>
    </>
  );
}
