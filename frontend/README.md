This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Connected order demo

Start the gateway from the repository root with `python3 -m api.main` and the frontend from `frontend/` with `npm run dev`. The gateway runs the PULSE planner in process for this flow. If the gateway was already running before the update, restart it after saving any active simulations.

1. Open [checkout](http://localhost:3000/order?journey=1) and place the milk and bread basket.
2. In **Picker**, start picking and report a shortage for milk.
3. In **Customer**, check the replacement and total, then approve. Declining cancels the order and releases the remaining holds.
4. In **Picker**, confirm packing. PULSE assigns an available rider. If dispatch is deferred, use **Ops** to retry when a rider is free.
5. In **Rider**, confirm pickup and then delivery. **Ops** shows the elapsed time, original promise and recorded outcome.

Open role links in separate tabs or switch roles in one tab. Each link retains the session and order IDs. Views refresh every two seconds. **New order in session** shares the same stock and five demo riders. Start a fresh session from the checkout link above.

The gateway stores connected sessions in `db/local/journeys.sqlite3` by default. Set `PULSE_JOURNEY_DB` to override the path. Demo handoffs use wall time and stay separate from autonomous benchmark results. The operator can play all four roles. Use sample destinations only.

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
