# GS Dual-Gateway Billing Hub

Dual-Gateway Invoicing & Subscription Hub with GST/tax routing (Razorpay/PayPal), HMAC settlement webhooks, and RBAC.

## Stack
- Encore.ts + TypeScript + PostgreSQL + React 19 + Vite + Tailwind CSS

## Local Verification & Run
```bash
npm install
npx tsc --noEmit
npx vitest run
npm run build
PORT=4103 npm run dev
```
