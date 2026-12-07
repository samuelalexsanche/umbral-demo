"use client";
import Link from "next/link";
import { SealCheck } from "@phosphor-icons/react";
import { useDB } from "@/lib/db";
import { available, devHref, isSeededListing, orgHref, orgOf, orgStats } from "@/lib/queries";
import { asset, deliveryLabel, moneyShort } from "@/lib/format";
import { OrgLogo } from "../ui";
import ListingCard from "./ListingCard";
import { ArticleCard } from "./News";

export function Featured() {
  const db = useDB();
  const list = available(db).filter((l) => l.featured).slice(0, 6);
  return (
    <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
      {list.map((l) => (
        <ListingCard key={l.id} l={l} org={orgOf(db, l.orgId)} seeded={isSeededListing(l.id)} />
      ))}
    </div>
  );
}

export function Developments() {
  const db = useDB();
  const devs = db.developments.filter((d) => orgOf(db, d.orgId)?.status === "activa");
  return (
    <div className="-mx-4 flex snap-x snap-mandatory scroll-px-4 gap-4 overflow-x-auto px-4 pb-2 sm:-mx-6 sm:scroll-px-6 sm:px-6 [scrollbar-width:none]">
      {devs.map((d) => {
        const org = orgOf(db, d.orgId)!;
        const prices = d.priceFrom ? [d.priceFrom] : available(db).filter((l) => l.developmentId === d.id).map((l) => l.price);
        return (
          <Link key={d.id} href={devHref(d)} className="lift zoom-img group relative w-[min(78vw,340px)] shrink-0 snap-start overflow-hidden rounded-[16px] bg-ink text-paper">
            <div className="aspect-[4/5] overflow-hidden">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={asset(d.images[0])} alt={`${d.name}, ${d.colonia}, ${d.municipio}`} loading="lazy" className="h-full w-full object-cover opacity-90" />
            </div>
            <div className="absolute inset-x-0 bottom-0 grid gap-1 bg-gradient-to-t from-ink via-ink/80 to-transparent p-5 pt-16">
              <p className="text-xs font-semibold uppercase tracking-wide text-paper/70">{deliveryLabel(d.delivery, d.deliveryDate)}</p>
              <p className="font-display text-2xl font-semibold tracking-tight">{d.name}</p>
              <p className="text-sm text-paper/80">{d.colonia}, {d.municipio}</p>
              <p className="mt-2 flex items-center gap-2 text-sm text-paper/90">
                <OrgLogo org={org} size={22} className="rounded-md" /> {org.name}
                {prices.length > 0 && <span className="ml-auto font-semibold tabular">desde {moneyShort(Math.min(...prices))}</span>}
              </p>
            </div>
          </Link>
        );
      })}
    </div>
  );
}

/** Quién publica: solo el logotipo de cada desarrolladora y su sello verde (pedido del cliente, 7-dic). */
export function OrgsRow() {
  const db = useDB();
  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
      {db.orgs.filter((o) => o.status === "activa").map((o) => (
        <Link key={o.id} href={orgHref(o)} aria-label={`${o.name}${o.seal ? ", sello verde" : ""}`} title={o.name} className="press lift relative grid aspect-[4/3] place-items-center rounded-[16px] border border-line bg-card p-6 hover:border-ink-3">
          {o.logoWide ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={asset(o.logoWide)} alt="" className="max-h-16 w-auto max-w-full object-contain" />
          ) : (
            <OrgLogo org={o} size={72} />
          )}
          {o.seal && (
            <span className="absolute right-3 top-3 inline-flex items-center gap-1 rounded-full bg-ok/10 px-2 py-1 text-[11px] font-semibold text-ok">
              <SealCheck size={14} weight="fill" /> Sello verde
            </span>
          )}
        </Link>
      ))}
    </div>
  );
}

export function LatestNews() {
  const db = useDB();
  const list = db.articles.filter((a) => a.published).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
  return <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">{list.map((a) => <ArticleCard key={a.id} a={a} />)}</div>;
}
