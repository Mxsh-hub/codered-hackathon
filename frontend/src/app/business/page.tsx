import { redirect } from "next/navigation";
import { orders } from "./mango-market/orders";
import { demoName, demoKey, demoURL } from "./mango-market/config";
import { BusinessImport } from "./BusinessImport";

export default async function BusinessPage({
  searchParams,
}: {
  searchParams: Promise<{ store?: string }>;
}) {
  const { store } = await searchParams;
  if (store) redirect("/business/demo?store=" + encodeURIComponent(store));
  return (
    <BusinessImport
      demoURL={demoURL}
      demoKey={demoKey}
      sample={{
        name: demoName,
        orders: orders.length,
        areas: new Set(orders.map((o) => o.area)).size,
        total: "₹" + orders.reduce((sum, o) => sum + o.totalInr, 0).toLocaleString("en-IN"),
      }}
    />
  );
}
