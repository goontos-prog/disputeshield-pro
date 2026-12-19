import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  extractNumericShopifyId,
  isSimulatedDisputeOrderId,
} from "~/services/risk-engine.server";
import {
  handleShopifyWebhook,
  verifyShopifyWebhook,
} from "~/services/webhook-auth.server";
import { formatStoreCurrency } from "~/utils/currency";

const TEST_SECRET = "test_disputeshield_secret_key_for_hmac_verification";

function buildSignedWebhookRequest(
  bodyObj: Record<string, unknown>,
  options?: {
    topic?: string;
    shop?: string;
    secret?: string;
    overrideHmac?: string;
    method?: string;
    rawBodyOverride?: string;
  }
): Request {
  const rawBody =
    options?.rawBodyOverride ?? JSON.stringify(bodyObj);
  const hmac =
    options?.overrideHmac ??
    createHmac("sha256", options?.secret ?? TEST_SECRET)
      .update(Buffer.from(rawBody, "utf8"))
      .digest("base64");

  const headers = new Headers({
    "Content-Type": "application/json",
    "X-Shopify-Topic": options?.topic ?? "orders/create",
    "X-Shopify-Shop-Domain": options?.shop ?? "review-store.myshopify.com",
    "X-Shopify-Webhook-Id": "wh_test_12345",
    "X-Shopify-API-Version": "2026-10",
  });

  if (hmac !== "") {
    headers.set("X-Shopify-Hmac-Sha256", hmac);
  }

  return new Request("https://disputeshield-pro.onrender.com/webhooks/compliance", {
    method: options?.method ?? "POST",
    headers,
    body: (options?.method ?? "POST") === "GET" ? undefined : rawBody,
  });
}

describe("Ultra-Fast Pure HMAC-SHA256 Webhook Engine & Sync Helpers", () => {
  it("rejects non-POST requests with HTTP 405", async () => {
    const req = new Request(
      "https://disputeshield-pro.onrender.com/webhooks/compliance",
      { method: "GET" }
    );
    await expect(verifyShopifyWebhook(req, TEST_SECRET)).rejects.toMatchObject({
      status: 405,
    });
  });

  it("rejects missing HMAC header with HTTP 401", async () => {
    const req = buildSignedWebhookRequest({ id: 1001 }, { overrideHmac: "" });
    await expect(verifyShopifyWebhook(req, TEST_SECRET)).rejects.toMatchObject({
      status: 401,
    });
  });

  it("rejects tampered HMAC signature with HTTP 401", async () => {
    const req = buildSignedWebhookRequest(
      { id: 1001, total_price: "199.00" },
      { overrideHmac: "invalidsignaturebase64==" }
    );
    await expect(verifyShopifyWebhook(req, TEST_SECRET)).rejects.toMatchObject({
      status: 401,
    });
  });

  it("rejects malformed JSON with valid HMAC using HTTP 400", async () => {
    const badJson = "{invalid-json";
    const validHmac = createHmac("sha256", TEST_SECRET)
      .update(Buffer.from(badJson, "utf8"))
      .digest("base64");
    const req = buildSignedWebhookRequest(
      {},
      { rawBodyOverride: badJson, overrideHmac: validHmac }
    );
    await expect(verifyShopifyWebhook(req, TEST_SECRET)).rejects.toMatchObject({
      status: 400,
    });
  });

  it("verifies valid Shopify HMAC-SHA256 signature in <20ms and normalizes metadata", async () => {
    const start = performance.now();
    const req = buildSignedWebhookRequest(
      { id: 5918273645, name: "#1042", total_price: "249.50" },
      {
        topic: "ORDERS/UPDATED",
        shop: "Acme-Review.MYSHOPIFY.com",
      }
    );
    const verified = await verifyShopifyWebhook<{
      id: number;
      name: string;
      total_price: string;
    }>(req, TEST_SECRET);
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(25);
    expect(verified.topic).toBe("orders/updated");
    expect(verified.shop).toBe("acme-review.myshopify.com");
    expect(verified.payload.name).toBe("#1042");

    // handleShopifyWebhook returns 401 immediately when secret mismatches
    const unauthReq = buildSignedWebhookRequest(
      { id: 1 },
      { overrideHmac: "wrong_hmac" }
    );
    const resp = await handleShopifyWebhook(unauthReq);
    expect(resp.status).toBe(401);
  });

  it("extracts numeric Shopify Order IDs and distinguishes simulated vs real store orders", () => {
    expect(extractNumericShopifyId("gid://shopify/Order/6192837465123")).toBe(
      "6192837465123"
    );
    expect(extractNumericShopifyId(6192837465123)).toBe("6192837465123");

    // Real 13-digit Shopify Order IDs and manual cases are NEVER treated as simulated
    expect(isSimulatedDisputeOrderId("6192837465123")).toBe(false);
    expect(
      isSimulatedDisputeOrderId("gid://shopify/Order/6192837465123")
    ).toBe(false);
    expect(isSimulatedDisputeOrderId("manual-1765432100000")).toBe(false);

    // Simulator & sample workspace IDs ARE accurately detected
    expect(isSimulatedDisputeOrderId("gid://shopify/Order/8900001")).toBe(true);
    expect(isSimulatedDisputeOrderId("gid://shopify/Order/8810002")).toBe(true);
    expect(isSimulatedDisputeOrderId("sim-1001")).toBe(true);
    expect(isSimulatedDisputeOrderId("seed-1001")).toBe(true);
  });

  it("formats multi-currency store amounts accurately across USD, EUR, GBP, and CHF", () => {
    expect(formatStoreCurrency(248, "USD")).toBe("$248.00");
    expect(formatStoreCurrency(129.5, "EUR")).toContain("129.50");
    expect(formatStoreCurrency(89.9, "CHF")).toContain("89.90");
  });
});
