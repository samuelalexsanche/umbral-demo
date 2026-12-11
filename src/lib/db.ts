"use client";
// Capa de datos de la plataforma. Las pantallas solo usan estas funciones.
// - Modo local (sin variables de Supabase): todo vive en localStorage, para desarrollar sin backend.
// - Modo Supabase: se hidrata con lo que el usuario puede ver (RLS) y cada cambio sube solo la diferencia.
import { useEffect, useState, useSyncExternalStore } from "react";
import { SEED, seedDB } from "./seed";
import { REMOTE } from "./backend";
import { adminUsers, loadAll, pushDiff, rpc, sb } from "./supabase";
import { cleanEmail, cleanLine, cleanPhone, cleanText, isEmail, isPhone, scrub } from "./sanitize";
import type { Activity, AdvisorApplication, Article, AsesorTipo, BankRate, Course, DB, Development, Lead, Listing, Material, Org, PlatformRequest, Role, User } from "./types";

const KEY = "umbral-db";
const SESSION = "umbral-session";

const EMPTY: DB = { version: SEED.version, orgs: [], developments: [], listings: [], users: [], leads: [], activity: [], requests: [], applications: [], banks: [], articles: [], materials: [], courses: [], amenities: [], rr: 0 };

let cache: DB | null = null;
let hydrated = !REMOTE;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function load(): DB {
  if (cache) return cache;
  if (typeof window === "undefined") return REMOTE ? EMPTY : SEED;
  if (REMOTE) {
    void hydrate();
    return EMPTY;
  }
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as DB) : null;
    cache = parsed && parsed.version === SEED.version ? parsed : seedDB();
  } catch {
    cache = seedDB();
  }
  return cache;
}

function save(next: DB) {
  cache = next;
  if (!REMOTE) {
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* sin espacio o en modo privado: sigue en memoria */
    }
  }
  notify();
}

/* ─── Supabase: hidratación ─────────────────────────────────── */
let hydrating: Promise<void> | null = null;
let authWired = false;

function hydrate(): Promise<void> {
  if (hydrating) return hydrating;
  hydrating = (async () => {
    if (!authWired) {
      authWired = true;
      sb().auth.onAuthStateChange((event) => {
        if (event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "USER_UPDATED" || event === "MFA_CHALLENGE_VERIFIED") {
          hydrating = null;
          void hydrate();
        }
      });
    }
    const { data } = await sb().auth.getSession();
    // Una sesión que aún no pasó la verificación en dos pasos no cuenta como sesión iniciada.
    const uidNow = data.session && !(await mfaPending()) ? data.session.user.id : null;
    try {
      const rows = await loadAll();
      cache = { ...EMPTY, ...rows };
    } catch {
      cache = cache ?? EMPTY;
    }
    sessionCache = uidNow;
    hydrated = true;
    notify();
  })();
  return hydrating;
}

/** Recarga desde Supabase (después de un error de escritura, o para traer cambios de otros). */
export function refresh() {
  if (!REMOTE) return Promise.resolve();
  hydrating = null;
  return hydrate();
}

/** En modo Supabase, falso mientras llegan los datos. */
export function useHydrated() {
  return useSyncExternalStore(subscribe, () => hydrated, () => !REMOTE);
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (!REMOTE && (e.key === KEY || e.key === SESSION)) {
      cache = null;
      sessionCache = undefined;
      cb();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}

export function useDB(): DB {
  return useSyncExternalStore(subscribe, load, () => (REMOTE ? EMPTY : SEED));
}

export function getDB(): DB {
  return load();
}

export function resetDemo() {
  if (REMOTE) return;
  save(seedDB());
  setSession(null);
}

let onSyncError: ((msg: string) => void) | null = null;
/** Para avisar en pantalla cuando Supabase rechaza un cambio. */
export function setSyncErrorHandler(fn: (msg: string) => void) {
  onSyncError = fn;
}

function mutate(fn: (db: DB) => void) {
  const prev = load();
  const next = structuredClone(prev);
  fn(next);
  save(next);
  if (REMOTE)
    void pushDiff(prev, next).then((err) => {
      if (err) {
        onSyncError?.("No se pudo guardar el cambio. Se recargaron los datos.");
        void refresh();
      }
    });
}

/** Identificador con azar criptográfico (no adivinable). */
export const uid = (p: string) => {
  const b = new Uint8Array(8);
  globalThis.crypto.getRandomValues(b);
  return `${p}-${Array.from(b, (x) => x.toString(36).padStart(2, "0")).join("").slice(0, 12)}`;
};
export const now = () => new Date().toISOString();

export function slugify(s: string) {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 70);
}

function uniqueSlug(base: string, taken: string[]) {
  let s = slugify(base) || "inmueble";
  let n = 2;
  while (taken.includes(s)) s = `${slugify(base)}-${n++}`;
  return s;
}

/* ─── Sesión ─────────────────────────────────────────────────── */
let sessionCache: string | null | undefined;
function readSession(): string | null {
  if (REMOTE) {
    if (!hydrated) void hydrate();
    return sessionCache ?? null;
  }
  if (sessionCache !== undefined) return sessionCache;
  if (typeof window === "undefined") return null;
  try {
    sessionCache = localStorage.getItem(SESSION);
  } catch {
    sessionCache = null;
  }
  return sessionCache;
}
function setSession(id: string | null) {
  sessionCache = id;
  if (!REMOTE) {
    try {
      if (id) localStorage.setItem(SESSION, id);
      else localStorage.removeItem(SESSION);
    } catch {}
  }
  notify();
}

export function useSessionUser(): User | null {
  const id = useSyncExternalStore(subscribe, readSession, () => null);
  const db = useDB();
  if (!id) return null;
  const u = db.users.find((x) => x.id === id);
  return u && u.active ? u : null;
}

type LoginResult = { ok: true; user: User } | { ok: false; error: string; mfa?: boolean };

// Freno de intentos en este navegador: tras 5 fallos seguidos espera 1 minuto.
// El freno real lo pone Supabase Auth (límite por IP); este evita martillar desde la pantalla.
let fails = 0;
let lockedUntil = 0;
const failed = (): LoginResult => {
  fails += 1;
  if (fails >= 5) {
    lockedUntil = Date.now() + 60_000;
    fails = 0;
  }
  return { ok: false, error: "El correo o la contraseña no coinciden." };
};

async function finishLogin(uid: string): Promise<LoginResult> {
  await refresh();
  const u = load().users.find((x) => x.id === uid);
  if (!u || !u.active) {
    await sb().auth.signOut();
    return { ok: false, error: "Esta cuenta está desactivada o no tiene perfil. Pide ayuda al administrador." };
  }
  const org = u.orgId ? load().orgs.find((o) => o.id === u.orgId) : null;
  if (org && org.status === "suspendida") {
    await sb().auth.signOut();
    return { ok: false, error: `${org.name} está suspendida en la plataforma.` };
  }
  return { ok: true, user: u };
}

/* ─── Verificación en dos pasos (TOTP) ─────────────────────── */
/** true si la cuenta tiene un factor verificado y la sesión aún no pasó el segundo paso. */
export async function mfaPending(): Promise<boolean> {
  if (!REMOTE) return false;
  const { data } = await sb().auth.mfa.getAuthenticatorAssuranceLevel();
  return !!data && data.nextLevel === "aal2" && data.currentLevel !== "aal2";
}

/** Segundo paso del inicio de sesión: valida el código de 6 dígitos. */
export async function verifyMfa(code: string): Promise<LoginResult> {
  if (Date.now() < lockedUntil) return { ok: false, mfa: true, error: "Demasiados intentos. Espera un minuto e intenta de nuevo." };
  code = code.replace(/\D/g, "");
  if (code.length !== 6) return { ok: false, mfa: true, error: "Escribe los 6 dígitos de tu app." };
  const { data: f } = await sb().auth.mfa.listFactors();
  const factor = f?.totp.find((x) => x.status === "verified");
  if (!factor) return { ok: false, error: "No hay verificación en dos pasos activa en esta cuenta." };
  const { data: u } = await sb().auth.getUser();
  const { error } = await sb().auth.mfa.challengeAndVerify({ factorId: factor.id, code });
  if (error || !u.user) {
    const r = failed();
    return { ok: false, mfa: true, error: r.ok ? "" : "El código no es correcto o ya venció. Usa el que aparece ahora en tu app." };
  }
  fails = 0;
  return finishLogin(u.user.id);
}

/** Estado de la verificación en dos pasos del usuario actual. */
export async function mfaStatus(): Promise<{ enabled: boolean; factorId?: string }> {
  if (!REMOTE) return { enabled: false };
  const { data } = await sb().auth.mfa.listFactors();
  const f = data?.totp.find((x) => x.status === "verified");
  return { enabled: !!f, factorId: f?.id };
}

/** Paso 1 de la activación: devuelve el QR (SVG) y la clave para escribirla a mano. */
export async function mfaEnroll(): Promise<{ ok: true; factorId: string; qr: string; secret: string } | { ok: false; error: string }> {
  const { data: list } = await sb().auth.mfa.listFactors();
  for (const f of list?.all ?? []) if (f.status !== "verified") await sb().auth.mfa.unenroll({ factorId: f.id });
  const { data, error } = await sb().auth.mfa.enroll({ factorType: "totp", friendlyName: `Umbral ${new Date().toISOString().slice(0, 10)}` });
  if (error || !data) return { ok: false, error: "No se pudo iniciar la activación. Intenta de nuevo." };
  return { ok: true, factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
}

/** Paso 2 de la activación: confirma con el primer código de la app. */
export async function mfaConfirm(factorId: string, code: string): Promise<{ ok: boolean; error?: string }> {
  code = code.replace(/\D/g, "");
  if (code.length !== 6) return { ok: false, error: "Escribe los 6 dígitos de tu app." };
  const { error } = await sb().auth.mfa.challengeAndVerify({ factorId, code });
  if (error) return { ok: false, error: "El código no es correcto. Usa el que aparece ahora en tu app." };
  await refresh();
  return { ok: true };
}

/** Desactiva la verificación (requiere sesión que ya pasó el segundo paso). */
export async function mfaDisable(factorId: string): Promise<{ ok: boolean; error?: string }> {
  const { error } = await sb().auth.mfa.unenroll({ factorId });
  if (error) return { ok: false, error: "No se pudo desactivar. Vuelve a entrar con tu código e intenta de nuevo." };
  await refresh();
  return { ok: true };
}

export async function login(email: string, password: string): Promise<LoginResult> {
  if (Date.now() < lockedUntil) return { ok: false, error: "Demasiados intentos. Espera un minuto e intenta de nuevo." };
  email = cleanEmail(email);
  if (!isEmail(email) || !password || password.length > 128) return failed();
  if (REMOTE) {
    const { data, error } = await sb().auth.signInWithPassword({ email, password });
    if (error || !data.user) return failed();
    fails = 0;
    if (await mfaPending()) return { ok: false, mfa: true, error: "" };
    return finishLogin(data.user.id);
  }

  const u = load().users.find((x) => x.email.toLowerCase() === email);
  if (!u || u.password !== password) return failed();
  fails = 0;
  if (!u.active) return { ok: false, error: "Esta cuenta está desactivada. Pide a tu administrador que la reactive." };
  const org = u.orgId ? load().orgs.find((o) => o.id === u.orgId) : null;
  if (org && org.status === "suspendida") return { ok: false, error: `${org.name} está suspendida en la plataforma.` };
  setSession(u.id);
  return { ok: true, user: u };
}

/** Solo modo local: entrar con una cuenta de prueba sin contraseña. */
export function loginAs(userId: string): User | null {
  if (REMOTE) return null;
  // Si en este navegador la cuenta de prueba quedó desactivada, borrada o con su desarrolladora suspendida
  // por pruebas anteriores, se restaura desde los datos iniciales para que el rol siempre abra su panel.
  const seedUser = SEED.users.find((x) => x.id === userId);
  let db = load();
  const broken = (d: DB) => {
    const u = d.users.find((x) => x.id === userId);
    const org = u?.orgId ? d.orgs.find((o) => o.id === u.orgId) : undefined;
    return !u || !u.active || (!!u.orgId && (!org || org.status !== "activa"));
  };
  if (broken(db) && seedUser) {
    mutate((d) => {
      const i = d.users.findIndex((x) => x.id === userId);
      const fresh = structuredClone(seedUser);
      if (i >= 0) d.users[i] = { ...d.users[i], ...fresh };
      else d.users.push(fresh);
      const seedOrg = SEED.orgs.find((o) => o.id === seedUser.orgId);
      if (seedOrg) {
        const j = d.orgs.findIndex((o) => o.id === seedOrg.id);
        if (j >= 0) d.orgs[j].status = "activa";
        else d.orgs.push(structuredClone(seedOrg));
      }
    });
    db = load();
  }
  if (broken(db)) {
    save(seedDB());
    db = load();
  }
  setSession(userId);
  return db.users.find((x) => x.id === userId) ?? null;
}

export async function logout() {
  if (REMOTE) {
    await sb().auth.signOut();
    sessionCache = null;
    await refresh();
    return;
  }
  setSession(null);
}

export async function resetPassword(email: string) {
  if (!REMOTE) return { ok: false as const, error: "Solo disponible con Supabase." };
  const { error } = await sb().auth.resetPasswordForEmail(email.trim().toLowerCase(), { redirectTo: `${window.location.origin}${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/panel/cuenta/` });
  return error ? { ok: false as const, error: "No se pudo enviar el correo." } : { ok: true as const };
}

/* ─── Permisos ───────────────────────────────────────────────── */
export const ROLE_LABEL: Record<Role, string> = {
  superadmin: "Administrador general",
  desarrolladora: "Desarrolladora",
  asesor: "Asesor",
};

export const roleLabel = (u: Pick<User, "role" | "asesorTipo"> & { orgId?: string }) =>
  u.role === "asesor" ? (u.orgId ? "Asesor de desarrolladora" : u.asesorTipo === "interno" ? "Asesor interno" : "Asesor independiente") : ROLE_LABEL[u.role];

const ownsOrg = (u: User, orgId?: string) => u.role === "superadmin" || (u.role === "desarrolladora" && !!orgId && u.orgId === orgId);

// Ningún asesor da de alta ni modifica inventario, desarrollos ni información.
export const can = {
  manageOrgs: (u: User) => u.role === "superadmin",
  manageCatalogs: (u: User) => u.role === "superadmin",
  manageAdvisors: (u: User) => u.role === "superadmin",
  /** Solo una desarrolladora pide altas para su equipo; un asesor no puede. */
  requestTeam: (u: User) => u.role === "desarrolladora" && !!u.orgId,
  manageContent: (u: User) => u.role === "superadmin",
  editOrgProfile: (u: User, orgId: string) => ownsOrg(u, orgId),
  manageDevelopments: (u: User, orgId: string) => ownsOrg(u, orgId),
  editListing: (u: User, l: Pick<Listing, "orgId">) => ownsOrg(u, l.orgId),
  manageMaterials: (u: User, orgId: string) => ownsOrg(u, orgId),
  postForOrg: (u: User, orgId?: string) => u.role === "superadmin" || (u.role === "desarrolladora" && !!orgId && u.orgId === orgId),
  seeLead: (u: User, l: Lead) =>
    u.role === "superadmin" || (u.role === "desarrolladora" && !!l.orgId && u.orgId === l.orgId) || (u.role === "asesor" && u.asesorTipo === "interno" && l.asesorId === u.id),
  reassignLead: (u: User) => u.role === "superadmin",
  manageAgent: (u: User, orgId: string) => ownsOrg(u, orgId),
  usePortal: (u: User) => u.role === "asesor" || u.role === "desarrolladora" || u.role === "superadmin",
  receiveLeads: (u: User) => u.role === "superadmin" || u.role === "desarrolladora" || (u.role === "asesor" && u.asesorTipo === "interno"),
};

export function visibleListings(db: DB, u: User) {
  if (u.role === "superadmin") return db.listings;
  if (u.role === "desarrolladora") return db.listings.filter((l) => l.orgId === u.orgId);
  return db.listings.filter((l) => l.status === "publicado" || l.status === "vendido");
}

export function visibleLeads(db: DB, u: User) {
  return db.leads.filter((l) => can.seeLead(u, l));
}

export function visibleUsers(db: DB, u: User) {
  if (u.role === "superadmin") return db.users;
  if (u.role === "desarrolladora") return db.users.filter((x) => x.orgId === u.orgId);
  return db.users.filter((x) => x.id === u.id);
}

/* ─── Equipo público de una desarrolladora ───────────────────── */
export type TeamMember = { id: string; name: string; title: string; photo?: string };

/** Asesores activos que pertenecen a la desarrolladora. En Supabase sale de org_team(), que solo expone nombre, puesto y foto. */
export function useOrgTeam(orgId?: string): TeamMember[] {
  const db = useDB();
  const [remote, setRemote] = useState<TeamMember[]>([]);
  useEffect(() => {
    if (!REMOTE || !orgId) return;
    let alive = true;
    rpc<TeamMember[]>("org_team", { org: orgId }).then((r) => alive && setRemote(Array.isArray(r) ? r : [])).catch(() => {});
    return () => {
      alive = false;
    };
  }, [orgId, db]);
  if (!orgId) return [];
  if (REMOTE) return remote;
  return db.users
    .filter((u) => u.role === "asesor" && u.orgId === orgId && u.active)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((u) => ({ id: u.id, name: u.name, title: u.title, photo: u.photo }));
}

/* ─── Bitácora ───────────────────────────────────────────────── */
function log(db: DB, actor: User, text: string, orgId?: string) {
  const a: Activity = { id: uid("ac"), at: now(), userId: actor.id, orgId: orgId ?? actor.orgId, text: cleanText(text, 500) };
  db.activity.unshift(a);
  db.activity = db.activity.slice(0, 200);
}

/* ─── Usuarios ───────────────────────────────────────────────── */
export function tempPassword() {
  const w = ["casa", "patio", "llave", "nogal", "teja", "jardin", "cantera", "roble"];
  const r = new Uint32Array(3);
  globalThis.crypto.getRandomValues(r);
  return `${w[r[0] % w.length]}-${1000 + (r[1] % 9000)}-${r[2].toString(36).slice(0, 4)}`;
}

export type NewUser = { name: string; email: string; phone: string; title: string; role: Role; orgId?: string; asesorTipo?: AsesorTipo; company?: string };

type Created = { ok: true; user: User; password: string } | { ok: false; error: string };

export async function createUser(actor: User, data: NewUser): Promise<Created> {
  if (REMOTE) {
    if (actor.role !== "superadmin") return { ok: false, error: "Solo el administrador general da de alta usuarios." };
    const r = await adminUsers<Created>({ action: "create", user: { ...data, title: data.title.trim() || roleLabel(data) } });
    if (r.ok) await refresh();
    return r;
  }
  const db = load();
  if (actor.role !== "superadmin") return { ok: false, error: "Solo el administrador general da de alta usuarios." };
  data = { ...scrub(data), email: cleanEmail(data.email), phone: cleanPhone(data.phone) };
  if (cleanLine(data.name).length < 3) return { ok: false, error: "Escribe nombre y apellido." };
  if (!isEmail(data.email)) return { ok: false, error: "Correo inválido." };
  if (!["superadmin", "desarrolladora", "asesor"].includes(data.role)) return { ok: false, error: "Rol inválido." };
  if (db.users.some((x) => x.email.toLowerCase() === data.email.trim().toLowerCase())) return { ok: false, error: "Ya existe un usuario con ese correo." };
  if (data.role === "desarrolladora" && !data.orgId) return { ok: false, error: "Elige la desarrolladora a la que pertenece." };
  if (data.orgId && !db.orgs.some((o) => o.id === data.orgId)) return { ok: false, error: "La desarrolladora no existe." };
  const password = tempPassword();
  const user: User = {
    id: uid("u"),
    name: data.name.trim(),
    email: data.email.trim().toLowerCase(),
    password,
    role: data.role,
    orgId: data.role === "superadmin" ? undefined : data.orgId || undefined,
    asesorTipo: data.role === "asesor" ? (data.asesorTipo ?? "externo") : undefined,
    company: data.company?.trim() || undefined,
    phone: data.phone.trim(),
    mobile: data.phone.trim(),
    title: data.title.trim() || roleLabel(data),
    active: true,
    createdBy: actor.id,
    createdAt: now(),
    mustChangePassword: true,
  };
  mutate((d) => {
    d.users.push(user);
    log(d, actor, `dio de alta a ${user.name} como ${roleLabel(user).toLowerCase()}`, user.orgId);
  });
  return { ok: true, user, password };
}

export function updateUser(actor: User, id: string, patch: Partial<User>) {
  if (actor.role !== "superadmin" && actor.id !== id) return;
  // Nadie cambia su propio rol, tipo, desarrolladora, estado, correo ni contraseña desde su perfil:
  // solo pasan los campos de perfil de esta lista.
  const SELF: (keyof User)[] = ["name", "phone", "mobile", "title", "company", "bio", "photo"];
  const ADMIN: (keyof User)[] = [...SELF, "role", "asesorTipo", "orgId", "active"];
  const allowed = new Set(actor.role === "superadmin" ? ADMIN : SELF);
  patch = scrub(Object.fromEntries(Object.entries(patch).filter(([k]) => allowed.has(k as keyof User))) as Partial<User>);
  if (patch.name !== undefined && patch.name.length < 2) return;
  mutate((d) => {
    const u = d.users.find((x) => x.id === id);
    if (!u) return;
    Object.assign(u, patch);
    if (patch.active !== undefined) log(d, actor, `${patch.active ? "reactivó" : "desactivó"} la cuenta de ${u.name}`, u.orgId);
  });
}

/** Regla de contraseñas: 10+ caracteres, con letras y números. La misma que exige Supabase Auth. */
export function passwordProblem(pw: string): string | null {
  if (pw.length < 10) return "Usa al menos 10 caracteres.";
  if (pw.length > 72) return "Usa máximo 72 caracteres.";
  if (!/[a-zA-ZÀ-ÿ]/.test(pw) || !/\d/.test(pw)) return "Combina letras y números.";
  if (/^(.)\1+$/.test(pw) || /^(demo|umbral|password|contrase)/i.test(pw)) return "Esa contraseña es muy fácil de adivinar.";
  return null;
}

export async function changePassword(userId: string, password: string): Promise<{ ok: boolean; error?: string }> {
  const problem = passwordProblem(password);
  if (problem) return { ok: false, error: problem };
  if (REMOTE) {
    const { error } = await sb().auth.updateUser({ password });
    if (error) return { ok: false, error: error.message.includes("different") ? "Usa una contraseña distinta a la anterior." : "No se pudo cambiar la contraseña." };
  }
  mutate((d) => {
    const u = d.users.find((x) => x.id === userId);
    if (u) {
      if (!REMOTE) u.password = password;
      u.mustChangePassword = false;
    }
  });
  return { ok: true };
}

/* ─── Inmuebles ──────────────────────────────────────────────── */
export function saveListing(actor: User, data: Omit<Listing, "id" | "slug" | "views" | "createdAt" | "updatedAt" | "createdBy"> & { id?: string }) {
  if (!can.editListing(actor, data)) return null;
  data = scrub(data);
  if (!data.title || data.title.length < 3) return null;
  data.price = Math.max(0, Math.min(2_000_000_000, data.price || 0));
  let saved: Listing | null = null;
  mutate((d) => {
    if (data.id) {
      const l = d.listings.find((x) => x.id === data.id);
      if (!l) return;
      const prevStatus = l.status;
      const { id: _i, ...rest } = data as Listing;
      void _i;
      Object.assign(l, rest, { id: l.id, slug: l.slug, views: l.views, createdAt: l.createdAt, createdBy: l.createdBy, updatedAt: now() });
      saved = l;
      log(d, actor, prevStatus !== l.status ? `cambió ${l.title} a ${l.status}` : `editó ${l.title}`, l.orgId);
    } else {
      const l: Listing = {
        ...data,
        id: uid("l"),
        slug: uniqueSlug(data.title, d.listings.map((x) => x.slug)),
        createdBy: actor.id,
        views: 0,
        createdAt: now(),
        updatedAt: now(),
      };
      d.listings.unshift(l);
      saved = l;
      log(d, actor, `creó ${l.title}`, l.orgId);
    }
  });
  return saved as Listing | null;
}

export function setListingStatus(actor: User, id: string, status: Listing["status"]) {
  mutate((d) => {
    const l = d.listings.find((x) => x.id === id);
    if (!l || !can.editListing(actor, l) || !["publicado", "borrador", "pausado", "vendido"].includes(status)) return;
    l.status = status;
    l.updatedAt = now();
    const verb: Record<string, string> = { publicado: "publicó", borrador: "regresó a borrador", pausado: "pausó", vendido: "marcó como vendido" };
    log(d, actor, `${verb[status]} ${l.title}`, l.orgId);
  });
}

export function deleteListing(actor: User, id: string) {
  mutate((d) => {
    const l = d.listings.find((x) => x.id === id);
    if (!l || !can.editListing(actor, l)) return;
    d.listings = d.listings.filter((x) => x.id !== id);
    if (l) log(d, actor, `eliminó ${l.title}`, l.orgId);
  });
}

export function addView(id: string) {
  if (REMOTE) {
    void rpc("add_view", { listing: id }).catch(() => {});
    return;
  }
  const db = load();
  const l = db.listings.find((x) => x.id === id);
  if (!l) return;
  mutate((d) => {
    const x = d.listings.find((y) => y.id === id);
    if (x) x.views += 1;
  });
}

/* ─── Desarrollos y organizaciones ───────────────────────────── */
export function saveDevelopment(actor: User, data: Omit<Development, "id" | "slug" | "createdAt"> & { id?: string }) {
  if (!can.manageDevelopments(actor, data.orgId)) return;
  data = scrub(data);
  if (!data.name || data.name.length < 2) return;
  data.progress = Math.max(0, Math.min(100, Math.round(data.progress || 0)));
  mutate((d) => {
    if (data.id) {
      const dev = d.developments.find((x) => x.id === data.id);
      if (dev) Object.assign(dev, data, { id: dev.id, slug: dev.slug, createdAt: dev.createdAt, orgId: actor.role === "superadmin" ? data.orgId : dev.orgId });
      log(d, actor, `editó el desarrollo ${data.name}`, data.orgId);
    } else {
      d.developments.push({ ...data, id: uid("dev"), slug: uniqueSlug(data.name, d.developments.map((x) => x.slug)), createdAt: now() });
      log(d, actor, `creó el desarrollo ${data.name}`, data.orgId);
    }
  });
}

export function saveOrg(actor: User, data: Partial<Org> & { id?: string; name: string }) {
  if (data.id ? !can.editOrgProfile(actor, data.id) : !can.manageOrgs(actor)) return null;
  data = scrub(data);
  if (!data.name || data.name.length < 2) return null;
  if (data.email && !isEmail(data.email)) delete data.email;
  if (data.color && !/^#[0-9a-f]{6}$/i.test(data.color)) delete data.color;
  // Solo el administrador otorga el sello y la verificación.
  if (actor.role !== "superadmin") {
    delete data.seal;
    delete data.verified;
    delete data.trust;
    delete data.status;
  }
  let created: Org | null = null;
  mutate((d) => {
    if (data.id) {
      const o = d.orgs.find((x) => x.id === data.id);
      if (o) Object.assign(o, data, { id: o.id, slug: o.slug, createdAt: o.createdAt });
      log(d, actor, `actualizó el perfil de ${data.name}`, data.id);
    } else {
      const o: Org = {
        id: uid("org"),
        slug: uniqueSlug(data.name, d.orgs.map((x) => x.slug)),
        name: data.name,
        verified: false,
        status: "activa",
        initials: data.name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase(),
        color: data.color ?? "#2E3A45",
        tagline: data.tagline ?? "",
        description: data.description ?? "",
        history: data.history ?? "",
        paymentTerms: data.paymentTerms ?? "",
        seal: false,
        trust: [],
        since: data.since ?? new Date().getFullYear(),
        municipios: data.municipios ?? [],
        phone: data.phone ?? "",
        email: data.email ?? "",
        address: data.address ?? "",
        hours: data.hours ?? "",
        credits: data.credits ?? ["bancario", "contado"],
        responseMinutes: 30,
        agent: { enabled: false, name: `Asistente ${data.name}`, greeting: `Hola, soy el asistente de ${data.name}. ¿En qué te ayudo?`, suggested: [], kb: [], notes: "" },
        createdAt: now(),
      };
      d.orgs.push(o);
      created = o;
      log(d, actor, `dio de alta la desarrolladora ${o.name}`, o.id);
    }
  });
  return created as Org | null;
}

/* ─── Prospectos ─────────────────────────────────────────────── */
/** La plataforma reparte los prospectos por turnos entre los asesores internos activos. */
function nextInterno(d: DB): string | undefined {
  const pool = d.users.filter((x) => x.role === "asesor" && x.asesorTipo === "interno" && x.active).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (!pool.length) return undefined;
  const pick = pool[d.rr % pool.length];
  d.rr = (d.rr + 1) % 1_000_000;
  return pick.id;
}

export async function createLead(data: Omit<Lead, "id" | "status" | "notes" | "createdAt" | "asesorId">): Promise<boolean> {
  data = scrub(data);
  data.name = cleanLine(data.name, 120);
  data.phone = cleanPhone(data.phone);
  data.email = cleanEmail(data.email ?? "");
  if (data.name.length < 2 || !isPhone(data.phone) || (data.email && !isEmail(data.email))) return false;
  if (Array.isArray(data.transcript)) data.transcript = data.transcript.slice(-40);
  if (REMOTE) {
    try {
      await rpc("create_lead", { payload: data });
      return true;
    } catch {
      return false;
    }
  }
  let lead: Lead | null = null;
  mutate((d) => {
    lead = { ...data, id: uid("ld"), asesorId: nextInterno(d), status: "nuevo", notes: [], createdAt: now() };
    d.leads.unshift(lead);
  });
  return !!lead;
}

export function updateLead(actor: User, id: string, patch: Partial<Lead>, note?: string) {
  // Quien ve el prospecto cambia su etapa; solo el administrador lo reasigna.
  const allowed = new Set<string>(can.reassignLead(actor) ? ["status", "asesorId"] : ["status"]);
  patch = Object.fromEntries(Object.entries(patch).filter(([k]) => allowed.has(k))) as Partial<Lead>;
  if (patch.status && !["nuevo", "contactado", "cita", "apartado", "cerrado", "descartado"].includes(patch.status)) delete patch.status;
  const text = note ? cleanText(note, 2000) : "";
  mutate((d) => {
    const l = d.leads.find((x) => x.id === id);
    if (!l || !can.seeLead(actor, l)) return;
    Object.assign(l, patch);
    if (text) l.notes.push({ at: now(), by: actor.id, text });
    if (patch.status) log(d, actor, `movió el prospecto de ${l.name} a ${patch.status}`, l.orgId);
    if (patch.asesorId) log(d, actor, `reasignó el prospecto de ${l.name}`, l.orgId);
  });
}

export async function addPlatformRequest(r: Omit<PlatformRequest, "id" | "createdAt">): Promise<boolean> {
  r = scrub(r);
  if (REMOTE) {
    try {
      await rpc("submit_request", { payload: r });
      return true;
    } catch {
      return false;
    }
  }
  mutate((d) => {
    d.requests.unshift({ ...r, id: uid("rq"), createdAt: now() });
  });
  return true;
}

export function addAmenity(actor: User, name: string) {
  if (!can.manageCatalogs(actor)) return;
  name = cleanLine(name, 60);
  if (name.length < 2) return;
  mutate((d) => {
    if (!d.amenities.includes(name)) d.amenities.push(name);
    log(d, actor, `agregó la amenidad ${name} al catálogo`);
  });
}

/* ─── Asesores: solicitudes ──────────────────────────────────── */
export async function submitApplication(a: Omit<AdvisorApplication, "id" | "status" | "createdAt">): Promise<{ ok: true } | { ok: false; error: string }> {
  a = scrub(a);
  a.email = cleanEmail(a.email);
  a.phone = cleanPhone(a.phone);
  if (cleanLine(a.name).length < 5 || !isEmail(a.email) || !isPhone(a.phone)) return { ok: false, error: "Revisa tu nombre, correo y teléfono." };
  // Nadie se cuela por aquí a un equipo: la pertenencia solo la pide la desarrolladora.
  delete (a as Partial<AdvisorApplication>).orgId;
  delete (a as Partial<AdvisorApplication>).requestedBy;
  if (REMOTE) {
    try {
      return await rpc<{ ok: true } | { ok: false; error: string }>("submit_application", { payload: a });
    } catch {
      return { ok: false, error: "No se pudo enviar. Intenta de nuevo en un momento." };
    }
  }
  const db = load();
  const email = a.email.trim().toLowerCase();
  if (db.users.some((x) => x.email === email)) return { ok: false, error: "Ese correo ya tiene acceso. Entra desde Acceso." };
  if (db.applications.some((x) => x.email === email && x.status === "pendiente")) return { ok: false, error: "Ya hay una solicitud pendiente con ese correo." };
  mutate((d) => {
    d.applications.unshift({ ...a, email, id: uid("ap"), status: "pendiente", createdAt: now() });
  });
  return { ok: true };
}

/** La desarrolladora pide al administrador dar de alta a un asesor de su equipo. */
export async function requestTeamMember(actor: User, a: { name: string; email: string; phone: string; title: string; message: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!can.requestTeam(actor)) return { ok: false, error: "Solo una desarrolladora puede pedir altas para su equipo." };
  a = scrub(a);
  a.phone = cleanPhone(a.phone);
  if (cleanLine(a.name).length < 3) return { ok: false, error: "Escribe nombre y apellido." };
  if (!isEmail(a.email)) return { ok: false, error: "Escribe un correo válido." };
  if (!isPhone(a.phone)) return { ok: false, error: "Escribe un teléfono válido." };
  const db = load();
  const email = cleanEmail(a.email);
  if (db.users.some((x) => x.email === email)) return { ok: false, error: "Ese correo ya tiene acceso a la plataforma." };
  if (db.applications.some((x) => x.email === email && x.status === "pendiente")) return { ok: false, error: "Ya hay una solicitud pendiente con ese correo." };
  const org = db.orgs.find((o) => o.id === actor.orgId);
  const ap: AdvisorApplication = {
    id: uid("ap"), orgId: actor.orgId, requestedBy: actor.id, name: a.name.trim(), email, phone: a.phone.trim(), title: a.title.trim() || "Asesor inmobiliario",
    company: org?.name ?? "", experience: "", zone: "", message: a.message.trim(), status: "pendiente", createdAt: now(),
  };
  if (REMOTE) {
    const { error } = await sb().from("applications").insert({ id: ap.id, data: ap });
    if (error) return { ok: false, error: "No se pudo enviar la solicitud." };
    await refresh();
    return { ok: true };
  }
  mutate((d) => {
    d.applications.unshift(ap);
    log(d, actor, `pidió dar de alta a ${ap.name} en su equipo`, actor.orgId);
  });
  return { ok: true };
}

/**
 * Aprobar = asignar el acceso. Sin correo de acceso válido no se aprueba.
 * Si la solicitud viene de una desarrolladora, el asesor queda como miembro de ella.
 */
export async function approveApplication(actor: User, id: string, tipo: AsesorTipo, accessEmail: string): Promise<Created> {
  const email = cleanEmail(accessEmail);
  if (!isEmail(email)) return { ok: false, error: "Asigna un correo de acceso válido." };
  if (tipo !== "interno" && tipo !== "externo") return { ok: false, error: "Elige el tipo de acceso." };
  if (REMOTE) {
    const r = await adminUsers<Created>({ action: "approve", applicationId: id, tipo, email });
    if (r.ok) await refresh();
    return r;
  }
  const ap = load().applications.find((x) => x.id === id);
  if (!ap || ap.status !== "pendiente" || actor.role !== "superadmin") return { ok: false as const, error: "La solicitud ya no está pendiente." };
  const r = await createUser(actor, { name: ap.name, email, phone: ap.phone, title: ap.title || "Asesor inmobiliario", role: "asesor", asesorTipo: ap.orgId ? "externo" : tipo, orgId: ap.orgId, company: ap.company });
  if (!r.ok) return r;
  mutate((d) => {
    const x = d.applications.find((y) => y.id === id);
    if (x) Object.assign(x, { status: "aprobada", reviewedBy: actor.id, reviewedAt: now(), userId: r.user.id });
    const org = d.orgs.find((o) => o.id === ap.orgId);
    log(d, actor, org ? `aprobó a ${ap.name} como asesor de ${org.name}` : `aprobó la solicitud de ${ap.name} como asesor ${tipo === "interno" ? "interno" : "independiente"}`, ap.orgId);
  });
  return r;
}

export function rejectApplication(actor: User, id: string, note: string) {
  if (actor.role !== "superadmin") return;
  mutate((d) => {
    const x = d.applications.find((y) => y.id === id);
    if (!x) return;
    Object.assign(x, { status: "rechazada", reviewedBy: actor.id, reviewedAt: now(), reviewNote: cleanText(note, 1000) });
    log(d, actor, `rechazó la solicitud de ${x.name}`, x.orgId);
  });
}

/* ─── Tasas bancarias ────────────────────────────────────────── */
export function saveBank(actor: User, b: Omit<BankRate, "id" | "updatedAt"> & { id?: string }) {
  if (actor.role !== "superadmin") return;
  b = scrub(b);
  mutate((d) => {
    if (b.id) {
      const x = d.banks.find((y) => y.id === b.id);
      if (x) Object.assign(x, b, { updatedAt: now() });
    } else d.banks.push({ ...b, id: uid("bk"), updatedAt: now() });
    log(d, actor, `actualizó la tasa de ${b.bank}`);
  });
}

export function deleteBank(actor: User, id: string) {
  if (actor.role !== "superadmin") return;
  mutate((d) => {
    d.banks = d.banks.filter((x) => x.id !== id);
  });
}

/* ─── Noticias y publicaciones ───────────────────────────────── */
export function saveArticle(actor: User, a: Omit<Article, "id" | "slug" | "createdBy"> & { id?: string }) {
  if (!can.postForOrg(actor, a.orgId) && !(actor.role === "superadmin")) return null;
  a = scrub(a);
  if (!a.title || a.title.length < 3) return null;
  let saved: Article | null = null;
  mutate((d) => {
    if (a.id) {
      const x = d.articles.find((y) => y.id === a.id);
      if (!x || !(actor.role === "superadmin" || can.postForOrg(actor, x.orgId))) return;
      Object.assign(x, a, { id: x.id, slug: x.slug, createdBy: x.createdBy });
      saved = x;
      log(d, actor, `editó la publicación ${a.title}`, a.orgId);
    } else {
      const x: Article = { ...a, id: uid("ar"), slug: uniqueSlug(a.title, d.articles.map((y) => y.slug)), createdBy: actor.id };
      d.articles.unshift(x);
      saved = x;
      log(d, actor, `publicó ${a.title}`, a.orgId);
    }
  });
  return saved as Article | null;
}

export function deleteArticle(actor: User, id: string) {
  mutate((d) => {
    const x = d.articles.find((y) => y.id === id);
    if (!x || !(actor.role === "superadmin" || can.postForOrg(actor, x.orgId))) return;
    d.articles = d.articles.filter((y) => y.id !== id);
  });
}

/* ─── Material descargable ───────────────────────────────────── */
export function saveMaterial(actor: User, m: Omit<Material, "id" | "createdAt"> & { id?: string }) {
  if (!can.manageMaterials(actor, m.orgId)) return;
  m = scrub(m);
  if (!m.url || !m.title) return;
  mutate((d) => {
    if (m.id) {
      const x = d.materials.find((y) => y.id === m.id);
      if (x && can.manageMaterials(actor, x.orgId)) Object.assign(x, m, { id: x.id, createdAt: x.createdAt });
    } else d.materials.unshift({ ...m, id: uid("m"), createdAt: now() });
    log(d, actor, `subió material: ${m.title}`, m.orgId);
  });
}

export function deleteMaterial(actor: User, id: string) {
  mutate((d) => {
    const x = d.materials.find((y) => y.id === id);
    if (!x || !can.manageMaterials(actor, x.orgId)) return;
    d.materials = d.materials.filter((y) => y.id !== id);
  });
}

/* ─── Academia ───────────────────────────────────────────────── */
export function saveCourse(actor: User, c: Omit<Course, "id" | "createdAt"> & { id?: string }) {
  if (!(actor.role === "superadmin" || (c.orgId && can.postForOrg(actor, c.orgId)))) return;
  c = scrub(c);
  if (!c.title) return;
  mutate((d) => {
    if (c.id) {
      const x = d.courses.find((y) => y.id === c.id);
      if (x) Object.assign(x, c, { id: x.id, createdAt: x.createdAt });
    } else d.courses.unshift({ ...c, id: uid("c"), createdAt: now() });
    log(d, actor, `guardó en academia: ${c.title}`, c.orgId);
  });
}

export function deleteCourse(actor: User, id: string) {
  mutate((d) => {
    const x = d.courses.find((y) => y.id === id);
    if (!x || !(actor.role === "superadmin" || (x.orgId && can.postForOrg(actor, x.orgId)))) return;
    d.courses = d.courses.filter((y) => y.id !== id);
  });
}

/* ─── Carga inicial en Supabase ──────────────────────────────── */
/** Sube a una base vacía los datos de arranque (Grupo Casillas, tasas, noticias, material, academia). No toca usuarios. */
export async function importSeed(actor: User): Promise<{ ok: boolean; error?: string }> {
  if (!REMOTE || actor.role !== "superadmin") return { ok: false, error: "Solo el administrador, con Supabase conectado." };
  const s = seedDB();
  const tables: [string, { id: string }[]][] = [
    ["orgs", s.orgs], ["developments", s.developments], ["listings", s.listings.map((l) => ({ ...l, createdBy: actor.id }))],
    ["banks", s.banks], ["articles", s.articles.map((a) => ({ ...a, createdBy: actor.id }))], ["materials", s.materials], ["courses", s.courses],
  ];
  for (const [table, rows] of tables) {
    const { error } = await sb().from(table).upsert(rows.map((d) => ({ id: d.id, data: d })), { onConflict: "id", ignoreDuplicates: true });
    if (error) return { ok: false, error: `${table}: ${error.message}` };
  }
  await sb().from("settings").upsert([{ id: "amenities", data: s.amenities }, { id: "rr", data: 0 }], { onConflict: "id", ignoreDuplicates: true });
  await refresh();
  return { ok: true };
}
