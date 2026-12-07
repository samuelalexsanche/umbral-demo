"use client";
import Link from "next/link";
import { safeUrl } from "@/lib/sanitize";
import { useEffect, useState } from "react";
import { formatIndicator, useIndicators } from "@/lib/indicadores";
import { ArrowUpRight, CurrencyDollar } from "@phosphor-icons/react";
import type { Article, ArticleCategory } from "@/lib/types";
import { useDB, useHydrated } from "@/lib/db";
import { asset } from "@/lib/format";
import { orgOf, devHref, orgHref } from "@/lib/queries";
import { Badge, Button, Empty, cx } from "../ui";

export const CATEGORY: Record<ArticleCategory, string> = {
  mercado: "Mercado inmobiliario",
  financieras: "Noticias financieras",
  proyectos: "Nuevos proyectos",
  global: "Mercado global",
  entrevista: "Entrevistas",
  avance: "Avance de obra",
  lanzamiento: "Lanzamiento",
};

export const articleHref = (a: Pick<Article, "id">) => `/noticias/ver/?id=${a.id}`;

const longDate = (iso: string) => new Date(iso).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" });

export function ArticleCard({ a }: { a: Article }) {
  const db = useDB();
  const org = orgOf(db, a.orgId);
  return (
    <Link href={articleHref(a)} className="lift zoom-img grid content-start overflow-hidden rounded-[16px] border border-line bg-card">
      {a.image && (
        <div className="aspect-[16/10] overflow-hidden bg-sunk">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={asset(a.image)} alt="" loading="lazy" className="h-full w-full object-cover" />
        </div>
      )}
      <div className="grid gap-2 p-5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
          <Badge tone={a.category === "avance" || a.category === "lanzamiento" ? "brick" : "neutral"}>{CATEGORY[a.category]}</Badge>
          <span>{longDate(a.date)}</span>
        </div>
        <p className="font-display text-lg font-semibold leading-snug text-balance">{a.title}</p>
        <p className="line-clamp-3 text-sm text-ink-2">{a.summary}</p>
        {org && <p className="text-xs font-semibold text-ink-3">{org.name}</p>}
      </div>
    </Link>
  );
}

/** Divisas e indicadores en vivo: se actualizan solos cada 30 segundos y marcan si subieron o bajaron. */
export function FxTicker({ className }: { className?: string }) {
  const { items, at, failed } = useIndicators();
  return (
    <section id="divisas" className={cx("grid scroll-mt-24 gap-3 rounded-[18px] border border-line bg-card p-5", className)} aria-label="Divisas e indicadores">
      <p className="flex items-center gap-2 font-semibold">
        <CurrencyDollar size={19} /> Divisas e indicadores
        {items.length > 0 && <span className="ml-auto flex items-center gap-1.5 text-xs font-medium text-ok"><span className="size-2 animate-pulse rounded-full bg-ok" /> En vivo</span>}
      </p>
      {failed && !items.length ? (
        <p className="text-sm text-ink-3">No se pudieron cargar las divisas en este momento.</p>
      ) : !items.length ? (
        <div className="h-20 animate-pulse rounded-[10px] bg-sunk" />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-1">
            {items.map((i) => {
              const d = i.prev !== undefined ? i.value - i.prev : 0;
              return (
                <div key={i.id}>
                  <dt className="text-xs text-ink-3">{i.label}</dt>
                  <dd className="flex items-baseline gap-2 font-display text-xl font-semibold tabular">
                    {formatIndicator(i)}
                    {Math.abs(d) >= 0.00005 && i.kind === "mxn" && <span className={cx("text-xs font-semibold", d > 0 ? "text-bad" : "text-ok")}>{d > 0 ? "▲" : "▼"} {Math.abs(d).toFixed(d > 1 ? 2 : 4)}</span>}
                  </dd>
                </div>
              );
            })}
          </dl>
          <p className="text-xs text-ink-3" aria-live="polite">Pesos por unidad (oro y plata por onza; CETES, tasa anual). Actualizado a las {new Date(at).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}; se refresca solo cada 30 segundos. Los bancos aplican su propio tipo de cambio.</p>
        </>
      )}
    </section>
  );
}

/** Carrusel compacto para la barra del menú: un indicador a la vez; al darle clic lleva a noticias y divisas. */
export function FxCarousel({ className }: { className?: string }) {
  const { items } = useIndicators();
  const [k, setK] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setK((x) => x + 1), 3200);
    return () => clearInterval(t);
  }, []);
  if (!items.length) return <span className={cx("inline-block h-8 w-44 animate-pulse rounded-full bg-sunk", className)} />;
  const i = items[k % items.length];
  const d = i.prev !== undefined ? i.value - i.prev : 0;
  return (
    <Link href="/noticias/#divisas" aria-label="Ver divisas e indicadores" className={cx("press inline-flex h-9 min-w-44 items-center gap-2 overflow-hidden rounded-full border border-line bg-card px-3.5 text-sm hover:border-ink-3", className)}>
      <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-ok" />
      <span key={i.id} className="fx-in flex items-baseline gap-1.5 whitespace-nowrap">
        <span className="font-semibold text-ink-2">{i.short}</span>
        <span className="font-semibold tabular">{formatIndicator(i)}</span>
        {Math.abs(d) >= 0.00005 && <span className={cx("text-[11px] font-semibold", d > 0 ? "text-bad" : "text-ok")}>{d > 0 ? "▲" : "▼"}</span>}
      </span>
    </Link>
  );
}

const FILTERS: (ArticleCategory | "")[] = ["", "mercado", "financieras", "proyectos", "global", "entrevista", "avance", "lanzamiento"];

export function NewsIndex() {
  const db = useDB();
  const [cat, setCat] = useState<ArticleCategory | "">("");
  const all = db.articles.filter((a) => a.published).sort((a, b) => b.date.localeCompare(a.date));
  const list = all.filter((a) => !cat || a.category === cat);
  return (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="grid content-start gap-6">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Categoría">
          {FILTERS.map((c) => (
            <button key={c || "todas"} onClick={() => setCat(c)} aria-pressed={cat === c} className={cx("press h-9 rounded-full px-3.5 text-sm font-semibold", cat === c ? "bg-ink text-paper" : "border border-line bg-card text-ink-2")}>
              {c ? CATEGORY[c] : "Todas"}
            </button>
          ))}
        </div>
        {list.length ? (
          <div className="grid gap-5 sm:grid-cols-2">{list.map((a) => <ArticleCard key={a.id} a={a} />)}</div>
        ) : (
          <Empty title="Aún no hay publicaciones en esta categoría" />
        )}
      </div>
      <aside className="grid content-start gap-5 lg:sticky lg:top-24 lg:self-start">
        <FxTicker />
        <div className="grid gap-2 rounded-[18px] border border-line bg-card p-5 text-sm text-ink-2">
          <p className="font-semibold text-ink">Contenido de fuentes fiables</p>
          <p>Cada nota indica su fuente. Los avances y lanzamientos los publica la propia desarrolladora.</p>
        </div>
      </aside>
    </div>
  );
}

export function ArticleView({ id }: { id: string }) {
  const db = useDB();
  const a = db.articles.find((x) => x.id === id && x.published);
  const ready = useHydrated();
  if (!ready) return <div className="mx-auto h-[60dvh] max-w-[1400px] animate-pulse px-4 py-8"><div className="h-full rounded-[18px] bg-sunk" /></div>;
  if (!a) return <div className="mx-auto max-w-3xl px-4 py-24"><Empty title="Esta nota no está disponible" action={<Button href="/noticias/">Ver noticias</Button>} /></div>;
  const org = orgOf(db, a.orgId);
  const dev = a.developmentId ? db.developments.find((d) => d.id === a.developmentId) : undefined;
  return (
    <article className="mx-auto grid max-w-3xl gap-6 px-4 pt-10 sm:px-6">
      <nav aria-label="Ruta" className="text-sm text-ink-3"><Link href="/noticias/" className="hover:text-ink">Noticias</Link> / {CATEGORY[a.category]}</nav>
      <h1 className="font-display text-4xl font-semibold leading-tight tracking-tight text-balance sm:text-5xl">{a.title}</h1>
      <p className="text-lg text-ink-2 text-pretty">{a.summary}</p>
      <p className="text-sm text-ink-3">{longDate(a.date)}{a.author ? ` · ${a.author}` : ""}{org ? ` · ${org.name}` : ""}</p>
      {a.image && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={asset(a.image)} alt="" className="w-full rounded-[18px]" />
      )}
      <div className="grid gap-4 text-[17px] leading-relaxed text-ink-2">
        {a.body.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}
      </div>
      {(a.source || a.sourceUrl) && (
        <p className="border-t border-line pt-4 text-sm text-ink-3">
          Fuente: {a.sourceUrl ? <a href={safeUrl(a.sourceUrl) || undefined} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-ink hover:underline">{a.source || a.sourceUrl} <ArrowUpRight size={13} /></a> : a.source}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {dev && <Button href={devHref(dev)} variant="outline">Ver {dev.name}</Button>}
        {org && <Button href={orgHref(org)} variant="ghost">Perfil de {org.name}</Button>}
      </div>
    </article>
  );
}
