import type { Metadata } from "next";
import { OpsControlTowerClient } from "@/components/dashboard/OpsControlTowerClient";

export const metadata: Metadata = {
  title: "Operations Control Tower | PULSE",
  description:
    "PULSE logistics operations control tower interface with illustrative dispatch schematic, order pipeline, rider fleet status, alerts, and simulated analytics.",
};

export default function OpsPage() {
  return <OpsControlTowerClient />;
}
