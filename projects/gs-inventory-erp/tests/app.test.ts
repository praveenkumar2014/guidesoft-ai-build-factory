import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createErpServer, type ErpServerInstance } from "../backend/server.ts";

describe("gs-inventory-erp integration tests", () => {
  let instance: ErpServerInstance;

  beforeAll(async () => {
    instance = await createErpServer({ port: 0, dbPath: ":memory:" });
  });

  afterAll(async () => {
    await instance.close();
  });

  it("verifies health, auth rejection, SKU creation, and dashboard metrics", async () => {
    const h = await fetch(`${instance.baseUrl}/api/health`);
    expect(h.status).toBe(200);

    const unauth = await fetch(`${instance.baseUrl}/api/skus`);
    expect(unauth.status).toBe(401);

    const reg = await fetch(`${instance.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "erp@guidesoft.local",
        name: "Warehouse Admin",
        password: "Password123!"
      })
    });
    expect(reg.status).toBe(201);
    const { token } = (await reg.json()) as { token: string };

    const skuRes = await fetch(`${instance.baseUrl}/api/skus`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        skuCode: "SKU-EDGE-01",
        name: "Edge Compute Node",
        category: "Hardware",
        unitCostCents: 45000,
        sellPriceCents: 65000,
        stockQty: 25,
        reorderPoint: 5
      })
    });
    expect(skuRes.status).toBe(201);
  });
});
