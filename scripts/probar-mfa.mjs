// Prueba de la verificación en dos pasos: un admin con TOTP solo es admin tras el código.
import { createClient } from "@supabase/supabase-js";
import { createHmac } from "node:crypto";
const { SUPABASE_URL: url, ANON: anon, SERVICE: service } = process.env;
const svc = createClient(url, service, { auth: { persistSession: false } });
const b32 = (s) => { const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = ""; for (const c of s.replace(/=+$/, "")) bits += a.indexOf(c).toString(2).padStart(5, "0"); return Buffer.from(bits.match(/.{8}/g).map((x) => parseInt(x, 2))); };
const totp = (secret, off = 0) => { const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + off)); const h = createHmac("sha1", b32(secret)).update(c).digest(); const o = h[19] & 15; return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0"); };
let ok = 0, n = 0;
const check = (name, cond) => { n++; if (cond) ok++; console.log(`${cond ? "✓" : "✗"} ${name}`); };
const email = `t-mfa-${Date.now()}@umbral.test`, password = "prueba12345";
const { data: cu } = await svc.auth.admin.createUser({ email, password, email_confirm: true });
const uid = cu.user.id;
await svc.from("profiles").insert({ id: uid, data: { id: uid, name: "Prueba MFA", email, role: "superadmin", phone: "", title: "x", active: true, createdAt: new Date().toISOString(), mustChangePassword: false } });
try {
  const c1 = createClient(url, anon, { auth: { persistSession: false } });
  await c1.auth.signInWithPassword({ email, password });
  check("sin dos pasos, la contraseña basta para ser admin", (await c1.rpc("is_admin")).data === true);
  const { data: en } = await c1.auth.mfa.enroll({ factorType: "totp" });
  const v = await c1.auth.mfa.challengeAndVerify({ factorId: en.id, code: totp(en.totp.secret) });
  check("activación con el primer código", !v.error);
  const c2 = createClient(url, anon, { auth: { persistSession: false } });
  await c2.auth.signInWithPassword({ email, password });
  const aal = (await c2.auth.mfa.getAuthenticatorAssuranceLevel()).data;
  check("al entrar con contraseña pide el segundo paso", aal.currentLevel === "aal1" && aal.nextLevel === "aal2");
  check("solo con contraseña NO es admin", (await c2.rpc("is_admin")).data === false);
  const leads = await c2.from("leads").select("id");
  check("solo con contraseña no ve prospectos", !leads.error && leads.data.length === 0);
  const bad = await c2.auth.mfa.challengeAndVerify({ factorId: en.id, code: "000000" === totp(en.totp.secret) ? "111111" : "000000" });
  check("un código incorrecto se rechaza", !!bad.error);
  const good = await c2.auth.mfa.challengeAndVerify({ factorId: en.id, code: totp(en.totp.secret) });
  check("con el código correcto pasa", !good.error);
  check("después del código SÍ es admin", (await c2.rpc("is_admin")).data === true);
} finally {
  await svc.from("profiles").delete().eq("id", uid);
  await svc.auth.admin.deleteUser(uid);
}
console.log(`${ok} de ${n} pruebas pasaron`);
process.exit(ok === n ? 0 : 1);
