import Link from "next/link";
import { APP_FULL_NAME, APP_NAME } from "@/constants";

export function LandingHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-white/10 bg-forest text-sidebar-ink">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
        <div className="flex items-center gap-2.5">
          <span
            className="h-3 w-3 shrink-0 rounded-full bg-pulse"
            aria-hidden="true"
          />
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <span className="font-display text-[18px] font-bold tracking-tight text-sidebar-ink">
              {APP_NAME}
            </span>
            <span
              className="hidden h-3.5 w-px bg-white/20 sm:inline-block"
              aria-hidden="true"
            />
            <span className="text-[13px] text-sidebar-ink/75">
              {APP_FULL_NAME}
            </span>
          </div>
        </div>

        <nav
          aria-label="Landing navigation"
          className="flex flex-wrap items-center gap-2 sm:gap-2.5"
        >
          <a
            href="#challenges"
            className="hidden rounded-[9px] px-3 py-1.5 text-[13px] font-medium text-sidebar-ink/85 transition-colors hover:bg-white/10 hover:text-sidebar-ink sm:inline-flex"
          >
            Challenges
          </a>
          <a
            href="#capabilities"
            className="hidden rounded-[9px] px-3 py-1.5 text-[13px] font-medium text-sidebar-ink/85 transition-colors hover:bg-white/10 hover:text-sidebar-ink sm:inline-flex"
          >
            Capabilities
          </a>
          <Link
            href="/ops?tab=simulation-lab"
            className="hidden rounded-[9px] px-3 py-1.5 text-[13px] font-medium text-sidebar-ink/85 transition-colors hover:bg-white/10 hover:text-sidebar-ink sm:inline-flex"
          >
            Simulation lab
          </Link>

          <Link
            href="/ops"
            className="inline-flex h-10 items-center gap-2 rounded-[10px] bg-pulse px-4 text-[14px] font-semibold text-ink transition-colors hover:bg-pulse-deep hover:text-[#F4F5F0]"
          >
            <span>Enter control tower</span>
            <span aria-hidden="true">→</span>
          </Link>
        </nav>
      </div>
    </header>
  );
}
