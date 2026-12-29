import { orders } from "../orders";
import { demoKey, demoName } from "../config";

export function GET(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (
    request.headers.get("X-API-Key") !== demoKey &&
    request.headers.get("Authorization") !== "Bearer " + demoKey
  ) {
    return Response.json({ error: "Enter the Mango Market demo API key." }, { status: 401, headers });
  }
  return Response.json(
    {
      business: demoName,
      city: "Bengaluru",
      demo: true,
      currency: "INR",
      orders,
    },
    { headers },
  );
}
