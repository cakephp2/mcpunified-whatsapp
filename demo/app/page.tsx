import { Suspense } from "react";
import { Demo } from "./Demo";

export default async function Page({ searchParams }: { searchParams: Promise<{ lang?: string }> }) {
  const { lang } = await searchParams;
  return <Suspense><Demo locale={lang === "ar" ? "ar" : "en"} /></Suspense>;
}
