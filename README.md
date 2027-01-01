# DisputeShield — Automated Chargeback Defense, Visa VAMP Monitor & 4-Exhibit PDF Generator

Production-ready embedded Shopify App built with **Remix, TypeScript, Vite, Shopify Polaris, App Bridge v4, Prisma (PostgreSQL), `pdf-lib`, and Visa CE 3.0 / Mastercard Legal Engine (+ Gemini AI)**.

## Key Commercial Features ($29/mo Unlimited — 0% Commission)
1. **Forensic Chargeback Defense & Historical Order `#` Lookup (`/app`)**:
   - Real-time Shopify Admin GraphQL + `<2ms` HMAC Webhook sync extracting live order items, payment gateway, card brand, **AVS / CVV2 verification codes**, and **carrier tracking numbers + tracking URLs**.
   - On-demand **Historical Order `#` Search** (pull 30–120 day old orders instantaneously) with per-order **6-Reason Network Selector** (`Visa 10.4 / MC 4837`, `Visa 13.1 / MC 4855`, `Visa 13.3 / MC 4853`, `Visa 13.2 / MC 4841`, `Visa 13.6 / MC 4860`, `Visa 12.6 / MC 4834`).
2. **2027 Visa VAMP (0.65% / 0.90%) Radar & Pre-Dispute INR Prevention**:
   - Live dispute-to-order ratio monitoring against Visa Acquirer Monitoring Program thresholds + `$15/case` network fee savings ROI tracker.
   - Automatic **Pre-Dispute Prevention Scanner** flagging aging unfulfilled / untracked paid orders before buyers file INR chargebacks, with 1-click proactive buyer email templates.
3. **4-Exhibit Bank-Ready Evidence Dossier PDF (`/app/disputes/:id` & `/api/disputes/:id/pdf`)**:
   - Generates multi-page US-Letter `.pdf` dossiers structured for 30-second bank-analyst review: **Exhibit A (Transaction & AVS/CVV Matrix)**, **Exhibit B (Chronological Chain-of-Custody Timeline)**, **Exhibit C (Verified Evidence Checklist)**, and **Exhibit D (Formal Legal Representment Brief & Policy Certification)**, plus 1-click CSV export.
4. **Repeat Refunder & 3PL Signature Watchlist (`/app/risk`)**:
   - Privacy-safe SHA-256 hashed buyer monitoring with automated Low / Medium / High risk scoring, Signature-on-Delivery hold toggles, and 3PL CSV export.
5. **Store Policy, Managed App Pricing & Compliance (`/app/settings`, `/app/billing`, `/api/health?ip=1`)**:
   - Shopify Managed App Pricing read-only integration, expiring offline access tokens, mandatory GDPR compliance webhooks, and outbound IP diagnostic support (`3.1.3 IP allowlist` — Render Oregon `74.220.48.0/20` enforced).
