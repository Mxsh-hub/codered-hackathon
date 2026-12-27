This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Automatic customer delivery

From the repository root start the core service with `python3 -m engine.core.service` on port 8001 and the API gateway with `python3 -m api.main` on port 8000. Start the frontend from `frontend/` with `npm run dev`. Restart older gateway processes only after saving any active simulations.

1. Open [checkout](http://localhost:3000/order). Check the basket and approve any suggested substitutions or remove the missing item.
2. Place the order. The server reserves stock once and advances the HYBRID simulation through picking, assignment, collection and delivery. The customer view follows the accelerated simulation clock and shows a schematic of simulated positions.
3. Use **View this simulation in Ops** to inspect that same session or inject a disruption. The original promise stays fixed. The standalone picker and rider consoles are optional.

A fresh checkout uses the latest available HYBRID world for the tenant or creates one. Use **Place another order** to stay in the current world. The gateway keeps active sessions in memory. Refreshing a tracking link works while the gateway session exists. A gateway restart clears the simulation. Old manual demo records are separate and are not imported into simulation metrics.

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
