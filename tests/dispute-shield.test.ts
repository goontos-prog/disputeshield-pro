import { describe, expect, it } from "vitest";
import type { DisputeCase, ShopPolicy } from "@prisma/client";
import { ensureEmbeddedHostParam } from "~/services/auth.server";
import { buildStructuredRebuttalFallback } from "~/services/evidence-generator.server";
import {
  buildDisputeEvidencePdfBytes,
  sanitizeForWinAnsi,
} from "~/services/pdf-builder.server";
import {
  calculateDashboardKpis,
  evaluateBuyerRiskProfile,
  formatDisputeReasonLabel,
  hashCustomerKey,
  maskBuyerIdentifier,
} from "~/services/risk-engine.server";
import {
  cleanEnv,
  configuredApiKey,
  DEFAULT_PUBLIC_CLIENT_ID,
} from "~/shopify.server";
import { enforceShopifyIframeHeaders } from "~/utils/iframe-headers.server";

describe("DisputeShield Core Defense, PDF & Compliance Engine", () => {
  it("strips accidental quotes and whitespace from environment variables and defaults to public Client ID", () => {
    expect(cleanEnv('  "https://disputeshield-pro.onrender.com"  ')).toBe(
      "https://disputeshield-pro.onrender.com"
    );
    expect(cleanEnv(undefined, "read_orders")).toBe("read_orders");
    expect(DEFAULT_PUBLIC_CLIENT_ID).toBe("0f7d98abe66710c495be0ce56b4b0146");
    expect(configuredApiKey).toBe(DEFAULT_PUBLIC_CLIENT_ID);

    const navReq = new Request("https://disputeshield-pro.onrender.com/app/billing", {
      headers: {
        referer:
          "https://disputeshield-pro.onrender.com/app?embedded=1&shop=acme-gear.myshopify.com&host=YWNtZS1nZWFyLm15c2hvcGlmeS5jb20vYWRtaW4=",
      },
    });
    const recovered = new URL(ensureEmbeddedHostParam(navReq).url);
    expect(recovered.searchParams.get("shop")).toBe("acme-gear.myshopify.com");
    expect(recovered.searchParams.get("host")).toBe(
      "YWNtZS1nZWFyLm15c2hvcGlmeS5jb20vYWRtaW4="
    );
  });

  it("removes X-Frame-Options and enforces Shopify Admin iframe CSP header", () => {
    const headers = new Headers({
      "X-Frame-Options": "DENY",
    });
    enforceShopifyIframeHeaders(
      headers,
      "https://disputeshield-pro.onrender.com/app?shop=acme-gear.myshopify.com"
    );

    expect(headers.get("X-Frame-Options")).toBeNull();
    expect(headers.get("Content-Security-Policy")).toContain(
      "frame-ancestors https://acme-gear.myshopify.com https://*.myshopify.com https://admin.shopify.com;"
    );
  });

  it("hashes buyer identifiers with SHA-256 and masks raw emails for GDPR compliance", () => {
    const hashA = hashCustomerKey(
      "acme.myshopify.com",
      "Buyer@Domain.com "
    );
    const hashB = hashCustomerKey("acme.myshopify.com", "buyer@domain.com");
    expect(hashA).toBe(hashB);
    expect(hashA.startsWith("cust_")).toBe(true);
    expect(hashA).not.toContain("buyer");

    expect(maskBuyerIdentifier("marcus.vance@gmail.com")).toBe(
      "m***e@gmail.com"
    );
    expect(maskBuyerIdentifier("gid://shopify/Customer/918273645")).toBe(
      "Shopify Customer #***3645"
    );
  });

  it("evaluates repeat refunder and chargeback risk scores accurately", () => {
    const low = evaluateBuyerRiskProfile({
      totalOrders: 4,
      refundCount: 0,
      disputeCount: 0,
      totalRefundedAmount: 0,
      totalDisputedAmount: 0,
    });
    expect(low.riskLevel).toBe("LOW");
    expect(low.requireSignature).toBe(false);

    const high = evaluateBuyerRiskProfile({
      totalOrders: 3,
      refundCount: 2,
      disputeCount: 1,
      totalRefundedAmount: 180,
      totalDisputedAmount: 240,
      signatureThreshold: 150,
    });
    expect(high.riskLevel).toBe("HIGH");
    expect(high.riskScore).toBeGreaterThanOrEqual(65);
    expect(high.requireSignature).toBe(true);
    expect(high.recommendedAction).toContain("Signature");
  });

  it("aggregates dashboard KPIs for active disputes, protected dollars, and win rate", () => {
    const now = Date.now();
    const kpis = calculateDashboardKpis(
      [
        {
          status: "NEEDS_RESPONSE",
          amount: 150,
          dueDate: new Date(now + 24 * 60 * 60 * 1000),
          rebuttalLetterText: null,
        },
        {
          status: "EVIDENCE_READY",
          amount: 220,
          dueDate: new Date(now + 5 * 24 * 60 * 60 * 1000),
          rebuttalLetterText: "Formal letter...",
        },
        {
          status: "WON",
          amount: 310,
          dueDate: new Date(now - 5 * 24 * 60 * 60 * 1000),
          rebuttalLetterText: "Winning letter...",
        },
      ],
      2
    );

    expect(kpis.activeDisputesCount).toBe(2);
    expect(kpis.urgentDueCount).toBe(1);
    expect(kpis.totalProtectedAmount).toBe(530);
    expect(kpis.wonAmount).toBe(310);
    expect(kpis.winRatePercent).toBe(100);
    expect(kpis.highRiskCustomersCount).toBe(2);
  });

  it("maps dispute reason codes to Visa & Mastercard representment rules", () => {
    expect(formatDisputeReasonLabel("FRAUDULENT").networkCode).toBe(
      "Visa 10.4 / MC 4837"
    );
    expect(formatDisputeReasonLabel("PRODUCT_NOT_RECEIVED").networkCode).toBe(
      "Visa 13.1 / MC 4855"
    );
  });

  it("generates a formal English rebuttal letter and valid multi-page PDF binary", async () => {
    const now = new Date();
    const mockPolicy: ShopPolicy = {
      id: "pol_1",
      shop: "summit-gear.myshopify.com",
      storeDisplayName: "Summit Outdoor Gear",
      supportEmail: "support@summitgear.io",
      refundPolicyUrl: "https://summit-gear.myshopify.com/policies/refund-policy",
      termsPolicyUrl: "https://summit-gear.myshopify.com/policies/terms-of-service",
      returnWindowDays: 30,
      defaultCarrier: "UPS",
      signatureThreshold: 150,
      carrierProofTemplate:
        "All orders ship with UPS GPS scan and verified parcel weight.",
      currency: "USD",
      planName: "DisputeShield Pro",
      subscriptionStatus: "ACTIVE",
      chargeId: null,
      trialEndsAt: null,
      createdAt: now,
      updatedAt: now,
    };

    const mockDispute: DisputeCase = {
      id: "dsp_1",
      shop: "summit-gear.myshopify.com",
      shopifyOrderId: "gid://shopify/Order/9001",
      shopifyDisputeId: "gid://shopify/ShopifyPaymentsDispute/501",
      orderNumber: "#1094",
      reason: "FRAUDULENT",
      status: "NEEDS_RESPONSE",
      amount: 248.0,
      currency: "USD",
      dueDate: new Date(now.getTime() + 5 * 24 * 60 * 60 * 1000),
      carrier: "UPS",
      trackingNumber: "1Z999AA101849201",
      deliveryStatus: "DELIVERED",
      deliveredAt: now,
      deliveryProofNote: "UPS Driver GPS scan confirmed at front porch — “verified”",
      avsResult: "Y - Street & Postal Code Match",
      cvvResult: "M - CVV2 Cryptographic Match",
      billingZipMatch: true,
      priorOrdersCount: 2,
      lineItemsSummary: "1x Pro Titanium Wireless Headset",
      customerRef: "buyer@domain.com",
      customerNotes: "No prior support inquiry submitted before dispute.",
      rebuttalLetterText: null,
      evidenceChecklistJson: "[]",
      aiSource: null,
      evidenceGeneratedAt: null,
      orderCreatedAt: now,
      createdAt: now,
      updatedAt: now,
    };

    const fallback = buildStructuredRebuttalFallback(mockDispute, mockPolicy);
    expect(fallback.rebuttalLetterText).toContain("#1094");
    expect(fallback.rebuttalLetterText).toContain("1Z999AA101849201");
    expect(fallback.rebuttalLetterText).toContain("Visa 10.4 / MC 4837");
    expect(fallback.checklist.length).toBe(6);

    // 특수 인용부호/대시가 포함되어도 PDF 바이너리가 에러 없이 생성되는지 검증
    expect(sanitizeForWinAnsi("Order — “Verified” • → OK")).toBe(
      'Order - "Verified" * -> OK'
    );

    const pdfBytes = await buildDisputeEvidencePdfBytes(
      mockDispute,
      mockPolicy,
      fallback.rebuttalLetterText,
      fallback.checklist
    );

    expect(pdfBytes.byteLength).toBeGreaterThan(1500);
    const pdfHeader = Buffer.from(pdfBytes.slice(0, 5)).toString("ascii");
    expect(pdfHeader).toBe("%PDF-");
  });
});
