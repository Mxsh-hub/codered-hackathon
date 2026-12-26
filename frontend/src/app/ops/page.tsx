import type { Metadata } from "next";
import { JourneyRoute } from "@/components/order/ConnectedOrder";
import { Suspense } from "react";
import { OpsControlTowerClient } from "@/components/dashboard/OpsControlTowerClient";

export const metadata: Metadata = {
  title: "Operations Control Tower | Rapid Flow",
  description:
    "Rapid Flow South-East Bengaluru operations control tower featuring an interactive 3D digital twin, fleet exception management, dark store monitoring, and Simulation Lab.",
};

interface OpsPageProps {
  searchParams: Promise<{ tab?: string }>;
}

async function OpsContent({ searchParams }: OpsPageProps) {
  const resolved = await searchParams;
  return <JourneyRoute role="ops"><OpsControlTowerClient initialTab={resolved.tab} /></JourneyRoute>;
}

export default function OpsPage(props: OpsPageProps) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-graphite text-xs text-soft-dark">
          Loading Rapid Flow Operations Control Tower...
        </div>
      }
    >
      <OpsContent {...props} />
    </Suspense>
  );
}
