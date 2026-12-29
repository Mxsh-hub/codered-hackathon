"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeft, BriefcaseBusiness, LayoutDashboard, Plug, ShoppingBag } from "lucide-react";
import "./business.css";

export default function BusinessLayout({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const Title = path === "/business" ? "h1" : "p";
  const isDemo = path === "/business/demo";
  return (
    <div className="rf-workspace biz min-h-screen bg-graphite px-4 py-5 text-surface sm:px-6 sm:py-8">
      <header className="biz-wrap rounded-[18px] bg-forest p-4 text-sidebar-ink shadow-[0_8px_24px_rgba(25,44,38,0.12)] sm:p-5">
        <nav aria-label="Quick navigation" className="flex flex-wrap items-center gap-1.5">
          <Link href="/" className="biz-nav-link">
            <ArrowLeft size={14} /> Home
          </Link>
          <Link href="/ops" className="biz-nav-link">
            <LayoutDashboard size={14} className="text-pulse" /> Control Tower
          </Link>
        </nav>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <span className="grid size-12 shrink-0 place-items-center rounded-[13px] bg-pulse text-ink">
              <BriefcaseBusiness size={21} />
            </span>
            <div>
              <Title className="font-display text-[22px] font-semibold leading-tight sm:text-[26px]">
                Rapid Flow Business
              </Title>
              <p className="text-[12px] text-sidebar-ink/80 sm:text-[13px]">
                {isDemo
                  ? "Simulate checkout, rider assignment and delivery."
                  : "Import orders from your store or try a sample business."}
              </p>
            </div>
          </div>
          <nav aria-label="Business" className="biz-tabs">
            <Link href="/business" aria-current={path === "/business" ? "page" : undefined}>
              <Plug size={16} /> Connect API
            </Link>
            <Link href="/business/demo" aria-current={isDemo ? "page" : undefined}>
              <ShoppingBag size={15} /> Store demo
            </Link>
          </nav>
        </div>
      </header>
      {children}
    </div>
  );
}
