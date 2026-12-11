import Link from "next/link";
import { APP_FULL_NAME, APP_NAME } from "@/constants";

export function LandingHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-rule-dark bg-void/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
        <div className="flex items-center gap-2.5">
          <span
            className="h-3 w-3 shrink-0 rounded-full bg-pulse"
            aria-hidden="true"
          />
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <span className="font-display text-[18px] font-bold tracking-tight text-surface">
              {APP_NAME}
            </span>
            <span
              className="hidden h-3.5 w-px bg-rule-dark sm:inline-block"
              aria-hidden="true"
            />
            <span className="text-[13px] text-soft-dark">{APP_FULL_NAME}</span>
          </div>
        </div>

        <nav
          aria-label="Landing navigation"
          className="flex flex-wrap items-center gap-2 sm:gap-2.5"
        >
          <a
            href="#challenges"
            className="hidden rounded-full border border-rule-dark bg-panel-dark px-3 py-1 text-[13px] font-medium text-soft-dark transition-colors hover:border-surface hover:text-surface sm:inline-flex"
          >
            Challenges
          </a>
          <a
            href="#capabilities"
            className="hidden rounded-full border border-rule-dark bg-panel-dark px-3 py-1 text-[13px] font-medium text-soft-dark transition-colors hover:border-surface hover:text-surface sm:inline-flex"
          >
            Capabilities
          </a>
          <Link
            href="/ops?tab=simulation-lab"
            className="hidden rounded-full border border-rule-dark bg-panel-dark px-3 py-1 text-[13px] font-medium text-soft-dark transition-colors hover:border-surface hover:text-surface sm:inline-flex"
          >
            Simulation lab
          </Link>

          <Link
            href="/ops"
            className="inline-flex h-10 items-center gap-2 rounded-[6px] bg-pulse px-4 text-[14px] font-medium text-ink transition-colors hover:bg-pulse-deep hover:text-[#F7F9F8]"
          >
            <span>Enter control tower</span>
            <span aria-hidden="true">→</span>
          </Link>
        </nav>
      </div>
    </header>
  );
}
