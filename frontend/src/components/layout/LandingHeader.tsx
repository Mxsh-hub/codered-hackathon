import Link from "next/link";
import { APP_FULL_NAME, APP_NAME } from "@/constants";

export function LandingHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-rule-dark bg-void/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
        <div className="flex items-center gap-3.5">
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full bg-pulse"
            aria-hidden="true"
          />
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <span className="font-display text-lg font-bold tracking-tight text-surface">
              {APP_NAME}
            </span>
            <span
              className="hidden h-3.5 w-px bg-rule-dark sm:inline-block"
              aria-hidden="true"
            />
            <span className="text-xs font-medium text-soft-dark">
              {APP_FULL_NAME}
            </span>
          </div>
        </div>

        <nav
          aria-label="Landing navigation"
          className="flex flex-wrap items-center gap-2 sm:gap-6"
        >
          <a
            href="#network-stage"
            className="hidden font-mono text-[11px] tracking-wider text-soft-dark transition-colors hover:text-surface sm:inline"
          >
            01 // NETWORK
          </a>
          <a
            href="#benchmarks"
            className="hidden font-mono text-[11px] tracking-wider text-soft-dark transition-colors hover:text-surface sm:inline"
          >
            02 // BENCHMARKS
          </a>
          <a
            href="#capabilities"
            className="hidden font-mono text-[11px] tracking-wider text-soft-dark transition-colors hover:text-surface sm:inline"
          >
            03 // ARCHITECTURE
          </a>

          <Link
            href="/ops"
            className="inline-flex h-9 items-center gap-2 rounded-[4px] bg-pulse px-4 text-xs font-semibold text-void transition-colors hover:bg-amber-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pulse"
          >
            <span>Enter control tower</span>
            <span aria-hidden="true">→</span>
          </Link>
        </nav>
      </div>
    </header>
  );
}
