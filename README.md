# DisputeShield — Automated Chargeback Defense & AI Evidence PDF Generator

Production-ready embedded e-commerce application built with **Remix, TypeScript, Vite, Shopify Polaris, Prisma (PostgreSQL), `pdf-lib`, and Google Gemini API**.

## Key Features
1. **Chargeback Defense Center (`/app`)**:
   - Real-time KPI tracking: Active Disputes, Total Amount Protected ($), Win & Readiness Rate (%), and Flagged Repeat Refunders.
   - Live Shopify Admin GraphQL order/tracking sync, manual Stripe/PayPal/Shopify Payments dispute case entry, and 1-click **Simulate New Chargeback** demo workflow.
2. **1-Click Gemini AI Rebuttal & Official PDF Generator (`/app/disputes/:id` & `/api/disputes/:id/pdf`)**:
   - Assembles anonymized order authorization facts (AVS/CVV match, billing postal match, Visa CE 3.0 prior orders), carrier tracking & delivery confirmation, and published store refund policy links.
   - Generates a formal English Chargeback Representment Letter and downloadable multi-page `.pdf` dossier ready for Shopify Payments, Stripe, or acquiring banks.
3. **Repeat Refunder & Fraud Risk Watchlist (`/app/risk`)**:
   - Privacy-safe SHA-256 hashed buyer monitoring with automated Low / Medium / High risk scoring and Signature-on-Delivery hold recommendations.
4. **Store Policy & Billing (`/app/settings`, `/app/billing`)**:
   - Customizable Store Refund Policy URL, Support Email, and Carrier Chain-of-Custody statement.
   - Shopify Billing API integration (`DisputeShield Pro` — $29.00/month with 7-day free trial and automatic development store test-mode fallback).

## Scripts
- `npm run typecheck` — TypeScript strict validation
- `npm test` — Vitest automated test suite
- `npm run build` — `prisma generate && remix vite:build`
- `npm start` — `prisma migrate deploy && remix-serve ./build/server/index.js`
