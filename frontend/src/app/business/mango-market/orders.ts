import { BENGALURU_DARK_STORES, SKU_CATALOG } from "@/services/simulation/scenarios";

function order(id: number, store: number, status: string, ...basket: string[]) {
  const lines = basket.map((product) => {
    const sku = SKU_CATALOG.find((s) => s.id === "sku-" + product)!;
    return { sku: sku.id, name: sku.name, unitPriceInr: sku.priceInr };
  });
  const totalInr = lines.reduce((sum, item) => sum + item.unitPriceInr, 0);
  const branch = BENGALURU_DARK_STORES[store];
  return {
    order: "MM-" + id,
    area: branch.zone,
    basket: basket.join(", "),
    total: "₹" + totalInr,
    status,
    storeId: branch.code,
    totalInr,
    lines,
  };
}

export const orders = [
  order(1012, 0, "Received", "milk", "bread", "eggs"),
  order(1011, 1, "Packing", "coffee", "milk"),
  order(1010, 2, "Rider assigned", "rice", "tomatoes", "eggs"),
  order(1009, 3, "Out for delivery", "bread", "coffee"),
  order(1008, 4, "Delivered", "tomatoes", "rice"),
  order(1007, 1, "Out for delivery", "eggs", "bread"),
  order(1006, 0, "Delivered", "milk", "rice", "coffee"),
  order(1005, 4, "Delivered", "eggs", "tomatoes"),
  order(1004, 2, "Delivered", "milk", "coffee", "bread"),
  order(1003, 3, "Delivered", "rice", "eggs"),
  order(1002, 0, "Delivered", "bread", "tomatoes"),
  order(1001, 1, "Delivered", "coffee", "eggs", "milk"),
];
