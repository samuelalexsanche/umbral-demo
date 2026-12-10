import type { Metadata } from "next";
import { Suspense } from "react";
import AltaForm from "./AltaForm";

export const metadata: Metadata = {
  title: "Alta de desarrolladora",
  description: "Formulario privado para que las desarrolladoras manden su información a Umbral.",
  robots: { index: false, follow: false },
};

export default function Page() {
  return (
    <Suspense fallback={<p className="p-10 text-center text-ink-3">Cargando…</p>}>
      <AltaForm />
    </Suspense>
  );
}
