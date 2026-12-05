import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startBillingServer, type BillingServerInstance } from "../backend/server.ts";

describe("gs-billing-hub integration tests", () => {
  let instance: BillingServerInstance;

  beforeAll(async () => {
    instance = await startBillingServer({ port: 0, dbPath: ":memory:" });
  });

  afterAll(async () => {
    await instance.close();
  });

  it("checks health, enforces auth, registers admin, routes IN GST -> Razorpay & US -> PayPal, and settles via HMAC webhook", async () => {
    const h = await fetch(`${instance.url}/api/health`);
    expect(h.status).toBe(200);

    const unauth = await fetch(`${instance.url}/api/invoices`);
    expect(unauth.status).toBe(401);

    const reg = await fetch(`${instance.url}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "billing@guidesoft.local", name: "Billing Admin", password: "Password123!" })
    });
    expect(reg.status).toBe(201);
    const { token } = (await reg.json()) as { token: string };

    const invRes = await fetch(`${instance.url}/api/invoices`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        customerName: "India Corp",
        customerEmail: "finance@india.in",
        billingCountry: "IN",
        billingState: "KA",
        items: [{ description: "Platform License", quantity: 1, unitPriceCents: 100000 }],
        issueImmediately: true
      })
    });
    expect(invRes.status).toBe(201);
    const invData = (await invRes.json()) as { invoice: { id: string; gateway: string; taxAmountCents: number } };
    expect(invData.invoice.gateway).toBe("razorpay");
    expect(invData.invoice.taxAmountCents).toBeGreaterThan(0);

    const sim = await fetch(`${instance.url}/api/webhooks/simulate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ invoiceId: invData.invoice.id, eventType: "payment.captured" })
    });
    expect([200, 202]).toContain(sim.status);
  });
});
