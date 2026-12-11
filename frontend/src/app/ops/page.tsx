import type { Metadata } from "next";
import { Suspense } from "react";
import { OpsControlTowerClient } from "@/components/dashboard/OpsControlTowerClient";

export const metadata: Metadata = {
  title: "Operations Control Tower | PULSE",
  description:
    "PULSE South-East Bengaluru operations control tower featuring an interactive 3D digital twin, fleet exception management, dark store monitoring, and Simulation Lab.",
};

interface OpsPageProps {
  searchParams: Promise<{ tab?: string }>;
}

async function OpsContent({ searchParams }: OpsPageProps) {
  const resolved = await searchParams;
  return <OpsControlTowerClient initialTab={resolved.tab} />;
}

export default function OpsPage(props: OpsPageProps) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-graphite text-xs text-soft-dark">
          Loading PULSE Operations Control Tower...
        </div>
      }
    >
      <OpsContent {...props} />
    </Suspense>
  );
}
