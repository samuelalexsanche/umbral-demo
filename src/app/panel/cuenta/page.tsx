"use client";
import { useEffect, useState } from "react";
import { REMOTE } from "@/lib/backend";
import { toast } from "sonner";
import { changePassword, mfaConfirm, mfaDisable, mfaEnroll, mfaStatus, passwordProblem, roleLabel, updateUser, useDB, useSessionUser } from "@/lib/db";
import { Avatar, Button, Field, Input, Textarea } from "@/components/ui";
import { PageHead } from "@/components/panel/Shell";

export default function Cuenta() {
  const me = useSessionUser();
  const db = useDB();
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [err, setErr] = useState("");
  const [p, setP] = useState<{ name: string; phone: string; mobile: string; title: string; company: string; bio: string } | null>(null);
  if (!me) return null;
  const prof = p ?? { name: me.name, phone: me.phone, mobile: me.mobile ?? "", title: me.title, company: me.company ?? "", bio: me.bio ?? "" };
  const setProf = (k: keyof typeof prof) => (e: { target: { value: string } }) => setP({ ...prof, [k]: e.target.value });
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const problem = passwordProblem(a);
    if (problem) return setErr(problem);
    if (a !== b) return setErr("Las contraseñas no coinciden.");
    const r = await changePassword(me!.id, a);
    if (!r.ok) return setErr(r.error ?? "No se pudo cambiar.");
    setA(""); setB(""); setErr("");
    toast.success("Contraseña actualizada");
  }
  return (
    <div className="mx-auto grid max-w-xl gap-6">
      <PageHead title="Mi perfil" sub={`${roleLabel(me)}${me.orgId ? ` en ${db.orgs.find((o) => o.id === me.orgId)?.name}` : ""} · ${me.email}`} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (prof.name.trim().length < 3) return toast.error("Escribe tu nombre completo.");
          updateUser(me, me.id, { name: prof.name.trim(), phone: prof.phone.trim(), mobile: prof.mobile.trim(), title: prof.title.trim(), company: prof.company.trim() || undefined, bio: prof.bio.trim() || undefined });
          setP(null);
          toast.success("Perfil actualizado");
        }}
        className="grid gap-4 rounded-[14px] border border-line bg-card p-6"
      >
        <div className="flex items-center gap-3"><Avatar name={prof.name} size={48} /><h2 className="font-display text-lg font-semibold">Datos de contacto</h2></div>
        {me.role === "asesor" && <p className="text-sm text-ink-2">Estos datos aparecen en las cotizaciones que generas para tus clientes.</p>}
        <Field label="Nombre completo" htmlFor="pf-n"><Input id="pf-n" autoComplete="name" value={prof.name} onChange={setProf("name")} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Teléfono" htmlFor="pf-t"><Input id="pf-t" type="tel" value={prof.phone} onChange={setProf("phone")} /></Field>
          <Field label="Celular" htmlFor="pf-c"><Input id="pf-c" type="tel" value={prof.mobile} onChange={setProf("mobile")} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Puesto" htmlFor="pf-p"><Input id="pf-p" value={prof.title} onChange={setProf("title")} /></Field>
          {me.role === "asesor" && <Field label="Empresa (opcional)" htmlFor="pf-e"><Input id="pf-e" value={prof.company} onChange={setProf("company")} /></Field>}
        </div>
        {me.role === "asesor" && <Field label="Presentación breve (opcional)" htmlFor="pf-b"><Textarea id="pf-b" rows={3} value={prof.bio} onChange={setProf("bio")} maxLength={400} /></Field>}
        <Button type="submit">Guardar perfil</Button>
      </form>
      <form onSubmit={submit} className="grid gap-4 rounded-[14px] border border-line bg-card p-6">
        <h2 className="font-display text-lg font-semibold">Cambiar contraseña</h2>
        <Field label="Nueva contraseña" htmlFor="pw-a"><Input id="pw-a" type="password" autoComplete="new-password" value={a} onChange={(e) => setA(e.target.value)} /></Field>
        <Field label="Confírmala" htmlFor="pw-b" error={err}><Input id="pw-b" type="password" autoComplete="new-password" value={b} onChange={(e) => setB(e.target.value)} aria-invalid={!!err} /></Field>
        <Button type="submit">Guardar</Button>
      </form>
      {REMOTE && <DosPasos admin={me.role === "superadmin"} />}
    </div>
  );
}

function DosPasos({ admin }: { admin: boolean }) {
  const [st, setSt] = useState<{ enabled: boolean; factorId?: string } | null>(null);
  const [alta, setAlta] = useState<{ factorId: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { mfaStatus().then(setSt); }, []);
  if (!st) return null;
  async function empezar() {
    setBusy(true); setErr("");
    const r = await mfaEnroll();
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    setAlta(r);
  }
  async function confirmar(e: React.FormEvent) {
    e.preventDefault();
    if (!alta) return;
    setBusy(true);
    const r = await mfaConfirm(alta.factorId, code);
    setBusy(false);
    if (!r.ok) return setErr(r.error ?? "");
    setAlta(null); setCode(""); setErr("");
    setSt(await mfaStatus());
    toast.success("Verificación en dos pasos activada");
  }
  async function quitar() {
    if (!st?.factorId || !confirm("¿Desactivar la verificación en dos pasos? Tu cuenta quedará protegida solo con la contraseña.")) return;
    const r = await mfaDisable(st.factorId);
    if (!r.ok) return toast.error(r.error ?? "No se pudo desactivar.");
    setSt(await mfaStatus());
    toast.success("Verificación en dos pasos desactivada");
  }
  return (
    <section className="grid gap-4 rounded-[14px] border border-line bg-card p-6">
      <h2 className="font-display text-lg font-semibold">Verificación en dos pasos</h2>
      {st.enabled ? (
        <>
          <p className="text-sm text-ok">Activada. Al entrar se te pedirá el código de 6 dígitos de tu app.</p>
          <Button variant="outline" onClick={quitar}>Desactivar</Button>
        </>
      ) : alta ? (
        <form onSubmit={confirmar} className="grid gap-4">
          <ol className="grid list-decimal gap-1 pl-5 text-sm text-ink-2">
            <li>Abre Google Authenticator, 1Password o Authy en tu celular.</li>
            <li>Agrega una cuenta y escanea este código.</li>
            <li>Escribe aquí el código de 6 dígitos que te muestra.</li>
          </ol>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={alta.qr} alt="Código QR para tu app de autenticación" width={200} height={200} className="justify-self-center rounded-[10px] bg-white p-2" />
          <p className="text-center text-xs text-ink-3">¿No puedes escanear? Escribe esta clave en la app: <code className="select-all break-all rounded bg-sunk px-1.5 py-0.5 font-semibold text-ink">{alta.secret}</code></p>
          <Field label="Código de 6 dígitos" htmlFor="mfa-c" error={err}>
            <Input id="mfa-c" inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} aria-invalid={!!err} className="text-center font-semibold tracking-[0.4em] tabular" />
          </Field>
          <Button type="submit" disabled={busy}>{busy ? "Verificando…" : "Activar"}</Button>
        </form>
      ) : (
        <>
          <p className="text-sm text-ink-2">
            Además de tu contraseña, al entrar se te pedirá un código de tu celular. Así, aunque alguien conozca tu contraseña, no puede entrar.
            {admin && <strong className="text-ink"> Muy recomendado para administradores.</strong>}
          </p>
          {err && <p className="text-sm text-bad">{err}</p>}
          <Button onClick={empezar} disabled={busy}>Activar verificación en dos pasos</Button>
        </>
      )}
    </section>
  );
}
