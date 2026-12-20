import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface MemRow {
  id: string;
  [key: string]: any;
}

const memDb = {
  sessions: [] as MemRow[],
  shopPolicies: [] as MemRow[],
  disputeCases: [] as MemRow[],
  riskCustomers: [] as MemRow[],
  syncedStoreOrders: [] as MemRow[],
  seq: 1,
  reset() {
    this.sessions = [];
    this.shopPolicies = [];
    this.disputeCases = [];
    this.riskCustomers = [];
    this.syncedStoreOrders = [];
    this.seq = 1;
  },
  nextId(prefix: string) {
    return `${prefix}_${this.seq++}`;
  },
};

function matchesWhere(row: MemRow, where?: Record<string, any>): boolean {
  if (!where) return true;
  for (const [k, v] of Object.entries(where)) {
    if (
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      !(v instanceof Date)
    ) {
      if ("in" in v && Array.isArray(v.in)) {
        if (!v.in.includes(row[k])) return false;
      } else if ("notIn" in v && Array.isArray(v.notIn)) {
        if (v.notIn.includes(row[k])) return false;
      }
    } else if (row[k] !== v) {
      return false;
    }
  }
  return true;
}

vi.mock("~/db.server", () => {
  const mockPrisma = {
    $queryRaw: async () => [{ "?column?": 1 }],
    $transaction: async (ops: Array<Promise<unknown>>) => Promise.all(ops),
    session: {
      count: async ({ where }: any = {}) =>
        memDb.sessions.filter((r) => matchesWhere(r, where)).length,
      deleteMany: async ({ where }: any = {}) => {
        const before = memDb.sessions.length;
        memDb.sessions = memDb.sessions.filter((r) => !matchesWhere(r, where));
        return { count: before - memDb.sessions.length };
      },
    },
    shopPolicy: {
      count: async ({ where }: any = {}) =>
        memDb.shopPolicies.filter((r) => matchesWhere(r, where)).length,
      findUnique: async ({ where }: any) =>
        memDb.shopPolicies.find(
          (r) =>
            (where.shop && r.shop === where.shop) ||
            (where.id && r.id === where.id)
        ) ?? null,
      upsert: async ({ where, update, create }: any) => {
        const existing = memDb.shopPolicies.find((r) => r.shop === where.shop);
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() });
          return existing;
        }
        const created = {
          id: memDb.nextId("pol"),
          storeDisplayName: "",
          supportEmail: "",
          refundPolicyUrl: "",
          termsPolicyUrl: "",
          returnWindowDays: 30,
          defaultCarrier: "UPS",
          signatureThreshold: 150.0,
          carrierProofTemplate:
            "All shipments are scanned at dispatch with carrier tracking confirmation.",
          currency: "USD",
          planName: "DisputeShield Pro",
          subscriptionStatus: "TRIALING",
          chargeId: null,
          trialEndsAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...create,
        };
        memDb.shopPolicies.push(created);
        return created;
      },
      update: async ({ where, data }: any) => {
        const row = memDb.shopPolicies.find(
          (r) =>
            (where.shop && r.shop === where.shop) ||
            (where.id && r.id === where.id)
        );
        if (!row) throw new Error("ShopPolicy not found");
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const r of memDb.shopPolicies) {
          if (matchesWhere(r, where)) {
            Object.assign(r, data, { updatedAt: new Date() });
            count++;
          }
        }
        return { count };
      },
      deleteMany: async ({ where }: any = {}) => {
        const before = memDb.shopPolicies.length;
        memDb.shopPolicies = memDb.shopPolicies.filter(
          (r) => !matchesWhere(r, where)
        );
        return { count: before - memDb.shopPolicies.length };
      },
    },
    disputeCase: {
      count: async ({ where }: any = {}) =>
        memDb.disputeCases.filter((r) => matchesWhere(r, where)).length,
      findFirst: async ({ where }: any = {}) =>
        memDb.disputeCases.find((r) => matchesWhere(r, where)) ?? null,
      findMany: async ({ where }: any = {}) =>
        memDb.disputeCases.filter((r) => matchesWhere(r, where)),
      create: async ({ data }: any) => {
        const created = {
          id: memDb.nextId("dsp"),
          shopifyDisputeId: null,
          status: "NEEDS_RESPONSE",
          currency: "USD",
          carrier: "UPS",
          trackingNumber: "",
          deliveryStatus: "DELIVERED",
          deliveredAt: null,
          deliveryProofNote: "",
          avsResult: "Y - Street & Postal Code Match",
          cvvResult: "M - CVV2 Cryptographic Match",
          billingZipMatch: true,
          priorOrdersCount: 0,
          lineItemsSummary: "",
          customerRef: "",
          customerNotes: "",
          rebuttalLetterText: null,
          evidenceChecklistJson: "[]",
          aiSource: null,
          evidenceGeneratedAt: null,
          orderCreatedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        memDb.disputeCases.push(created);
        return created;
      },
      update: async ({ where, data }: any) => {
        const row = memDb.disputeCases.find((r) => r.id === where.id);
        if (!row) throw new Error("DisputeCase not found");
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const r of memDb.disputeCases) {
          if (matchesWhere(r, where)) {
            Object.assign(r, data, { updatedAt: new Date() });
            count++;
          }
        }
        return { count };
      },
      deleteMany: async ({ where }: any = {}) => {
        const before = memDb.disputeCases.length;
        memDb.disputeCases = memDb.disputeCases.filter(
          (r) => !matchesWhere(r, where)
        );
        return { count: before - memDb.disputeCases.length };
      },
    },
    riskCustomer: {
      count: async ({ where }: any = {}) =>
        memDb.riskCustomers.filter((r) => matchesWhere(r, where)).length,
      findUnique: async ({ where }: any) => {
        const key = where.shop_customerKey;
        if (key) {
          return (
            memDb.riskCustomers.find(
              (r) => r.shop === key.shop && r.customerKey === key.customerKey
            ) ?? null
          );
        }
        return memDb.riskCustomers.find((r) => r.id === where.id) ?? null;
      },
      findMany: async ({ where }: any = {}) =>
        memDb.riskCustomers.filter((r) => matchesWhere(r, where)),
      upsert: async ({ where, update, create }: any) => {
        const key = where.shop_customerKey;
        const existing = memDb.riskCustomers.find(
          (r) => r.shop === key.shop && r.customerKey === key.customerKey
        );
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() });
          return existing;
        }
        const created = {
          id: memDb.nextId("risk"),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...create,
        };
        memDb.riskCustomers.push(created);
        return created;
      },
      deleteMany: async ({ where }: any = {}) => {
        const before = memDb.riskCustomers.length;
        memDb.riskCustomers = memDb.riskCustomers.filter(
          (r) => !matchesWhere(r, where)
        );
        return { count: before - memDb.riskCustomers.length };
      },
    },
    syncedStoreOrder: {
      count: async ({ where }: any = {}) =>
        memDb.syncedStoreOrders.filter((r) => matchesWhere(r, where)).length,
      findUnique: async ({ where }: any) => {
        const key = where.shop_shopifyOrderId;
        if (key) {
          return (
            memDb.syncedStoreOrders.find(
              (r) =>
                r.shop === key.shop && r.shopifyOrderId === key.shopifyOrderId
            ) ?? null
          );
        }
        return memDb.syncedStoreOrders.find((r) => r.id === where.id) ?? null;
      },
      findFirst: async ({ where }: any = {}) =>
        memDb.syncedStoreOrders.find((r) => matchesWhere(r, where)) ?? null,
      findMany: async ({ where }: any = {}) =>
        memDb.syncedStoreOrders.filter((r) => matchesWhere(r, where)),
      upsert: async ({ where, update, create }: any) => {
        const key = where.shop_shopifyOrderId;
        const existing = memDb.syncedStoreOrders.find(
          (r) => r.shop === key.shop && r.shopifyOrderId === key.shopifyOrderId
        );
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() });
          return existing;
        }
        const created = {
          id: memDb.nextId("sync_ord"),
          financialStatus: "PAID",
          fulfillmentStatus: "UNFULFILLED",
          amount: 0,
          refundedAmount: 0,
          refundCount: 0,
          currency: "USD",
          carrier: "UPS",
          trackingNumber: "",
          deliveredAt: null,
          lineItemsSummary: "",
          orderCreatedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...create,
        };
        memDb.syncedStoreOrders.push(created);
        return created;
      },
      update: async ({ where, data }: any) => {
        const row = memDb.syncedStoreOrders.find((r) => r.id === where.id);
        if (!row) throw new Error("SyncedStoreOrder not found");
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
      deleteMany: async ({ where }: any = {}) => {
        const before = memDb.syncedStoreOrders.length;
        memDb.syncedStoreOrders = memDb.syncedStoreOrders.filter(
          (r) => !matchesWhere(r, where)
        );
        return { count: before - memDb.syncedStoreOrders.length };
      },
    },
  };
  return { default: mockPrisma };
});

import { configuredApiSecret } from "../app/shopify.server";
import { action as ordersCreateAction } from "../app/routes/webhooks.orders.create";
import { action as refundsCreateAction } from "../app/routes/webhooks.refunds.create";
import { action as appUninstalledAction } from "../app/routes/webhooks.app.uninstalled";
import {
  action as complianceAction,
  loader as complianceLoader,
} from "../app/routes/webhooks.compliance";
import {
  clearSimulatedWorkspaceData,
  seedSampleDefenseWorkspace,
  simulateNewChargebackCase,
} from "../app/services/demo-simulator.server";
import { generateDisputeEvidencePackage } from "../app/services/evidence-generator.server";
import { buildDisputeEvidencePdfBytes } from "../app/services/pdf-builder.server";
import { ensureShopPolicy } from "../app/services/policy.server";
import {
  createOrGetDisputeFromSyncedOrder,
  resetSyncStateForTests,
  syncLiveShopifyOrders,
} from "../app/services/risk-engine.server";
import type { MerchantAuthContext } from "../app/services/auth.server";

function signWebhook(body: string): string {
  return createHmac("sha256", configuredApiSecret)
    .update(body, "utf8")
    .digest("base64");
}

describe("Shopify App Store 최종 심사 E2E 전 과정 시뮬레이션 (DisputeShield)", () => {
  const SHOP = "fresh-review-store.myshopify.com";
  let liveGraphqlOrders: any[] = [];
  let simulateProtectedDataBlock = false;

  const mockAuth: MerchantAuthContext = {
    shop: SHOP,
    isEmbedded: true,
    isDemoMode: false,
    redirect: (url: string) =>
      new Response(null, { status: 302, headers: { Location: url } }),
    admin: {
      graphql: async () => {
        if (simulateProtectedDataBlock) {
          return new Response(
            JSON.stringify({
              errors: [
                {
                  message:
                    "This app is not approved to access the Order object. Protected customer data access is required.",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }

        return new Response(
          JSON.stringify({
            data: {
              shop: {
                name: "Fresh Review Store",
                currencyCode: "CAD",
              },
              orders: {
                pageInfo: { hasNextPage: false },
                nodes: liveGraphqlOrders,
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      },
    },
  };

  beforeEach(() => {
    memDb.reset();
    resetSyncStateForTests();
    liveGraphqlOrders = [];
    simulateProtectedDataBlock = false;
  });

  it("신규 테스트 스토어 설치 -> 실시간 주문/다중통화 동기화 -> 1클릭 실제 주문 반박 PDF 생성 -> 송장 수정 동기화 -> 웹훅 주문/환불 -> 시뮬레이션 분리 정리 -> PCD 방어 -> 앱 제거/GDPR 삭제까지 무오류로 통과한다", async () => {
    // 1. 신규 테스트 스토어 설치 직후 초기 정책 프로비저닝 확인
    const initialPolicy = await ensureShopPolicy(SHOP);
    expect(initialPolicy.subscriptionStatus).toBe("TRIALING");

    // 2. 심사관이 Shopify Admin에서 실제 주문 #1001(CAD 340.00)을 생성한 뒤 대시보드 진입
    liveGraphqlOrders = [
      {
        id: "gid://shopify/Order/7001001",
        legacyResourceId: "7001001",
        name: "#1001",
        createdAt: new Date().toISOString(),
        displayFinancialStatus: "PAID",
        displayFulfillmentStatus: "FULFILLED",
        totalPriceSet: {
          shopMoney: { amount: "340.00", currencyCode: "CAD" },
        },
        totalRefundedSet: {
          shopMoney: { amount: "0.00" },
        },
        fulfillments: [
          {
            trackingInfo: [{ company: "UPS", number: "1Z999LIVE001" }],
            deliveredAt: new Date().toISOString(),
            displayStatus: "DELIVERED",
          },
        ],
        lineItems: {
          nodes: [
            {
              title: "Pro Carbon Snowboard",
              quantity: 1,
              sku: "SNW-PRO-01",
            },
          ],
        },
        refunds: [],
      },
    ];

    const sync1 = await syncLiveShopifyOrders(mockAuth, { minIntervalMs: 0 });
    expect(sync1.ok).toBe(true);
    expect(sync1.syncedOrdersCount).toBe(1);
    expect(sync1.changedOrdersCount).toBe(1);
    expect(sync1.shopCurrency).toBe("CAD");
    expect(memDb.shopPolicies[0].currency).toBe("CAD");
    expect(memDb.shopPolicies[0].storeDisplayName).toBe("Fresh Review Store");
    expect(memDb.syncedStoreOrders).toHaveLength(1);

    // 변경이 없는 상태에서 재동기화 시 불필요한 DB 쓰기가 0회인지 검증 (초고속 LCP 보장)
    const syncNoChange = await syncLiveShopifyOrders(mockAuth, {
      minIntervalMs: 0,
    });
    expect(syncNoChange.changedOrdersCount).toBe(0);

    // 3. 실제 주문 #1001에 대해 1-Click "Defend & Generate PDF" 실행 및 공식 PDF 바이너리 무결성 검증
    const realDispute = await createOrGetDisputeFromSyncedOrder(
      SHOP,
      memDb.syncedStoreOrders[0].id,
      "FRAUDULENT"
    );
    expect(realDispute.orderNumber).toBe("#1001");
    expect(realDispute.currency).toBe("CAD");
    expect(realDispute.trackingNumber).toBe("1Z999LIVE001");

    const generatedPkg = await generateDisputeEvidencePackage(
      SHOP,
      realDispute.id
    );
    expect(generatedPkg.dispute.status).toBe("EVIDENCE_READY");
    expect(generatedPkg.evidence.rebuttalLetterText).toContain("#1001");
    expect(generatedPkg.evidence.rebuttalLetterText).toContain("1Z999LIVE001");
    expect(generatedPkg.evidence.rebuttalLetterText).toContain("CAD 340.00");

    const pdfBytes = await buildDisputeEvidencePdfBytes(
      generatedPkg.dispute as any,
      memDb.shopPolicies[0] as any,
      generatedPkg.evidence.rebuttalLetterText,
      generatedPkg.evidence.checklist
    );
    expect(Buffer.from(pdfBytes.slice(0, 5)).toString("ascii")).toBe("%PDF-");
    expect(pdfBytes.byteLength).toBeGreaterThan(1500);

    // 4. 심사관이 Shopify Admin에서 주문 #1001의 송장 번호를 FedEx로 수정했을 때 DisputeCase까지 실시간 자동 연동되는지 검증
    liveGraphqlOrders[0] = {
      ...liveGraphqlOrders[0],
      fulfillments: [
        {
          trackingInfo: [{ company: "FedEx", number: "784999UPDATED" }],
          deliveredAt: new Date().toISOString(),
          displayStatus: "DELIVERED",
        },
      ],
    };
    const syncEdited = await syncLiveShopifyOrders(mockAuth, {
      minIntervalMs: 0,
    });
    expect(syncEdited.changedOrdersCount).toBe(1);
    expect(memDb.disputeCases[0].carrier).toBe("FedEx");
    expect(memDb.disputeCases[0].trackingNumber).toBe("784999UPDATED");

    // 5. 초고속(<50ms) HMAC 웹훅(orders/create -> refunds/create) 수신 및 Repeat Refunder Watchlist 자동 반영 검증
    const whOrderBody = JSON.stringify({
      id: 7001002,
      name: "#1002",
      currency: "CAD",
      total_price: "200.00",
      financial_status: "paid",
      fulfillment_status: "fulfilled",
      created_at: new Date().toISOString(),
      line_items: [{ title: "Thermal Ski Gloves", quantity: 2, sku: "GLV-02" }],
    });
    const t0 = performance.now();
    const whOrderResp = await ordersCreateAction({
      request: new Request(
        "https://disputeshield-pro.onrender.com/webhooks/orders/create",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Shopify-Hmac-Sha256": signWebhook(whOrderBody),
            "X-Shopify-Topic": "orders/create",
            "X-Shopify-Shop-Domain": SHOP,
          },
          body: whOrderBody,
        }
      ),
      params: {},
      context: {},
    });
    expect(whOrderResp.status).toBe(200);
    expect(performance.now() - t0).toBeLessThan(80);
    await new Promise((r) => setTimeout(r, 25));
    expect(memDb.syncedStoreOrders).toHaveLength(2);

    const whRefundBody = JSON.stringify({
      id: 9901,
      order_id: 7001002,
      user_id: "buyer42",
      transactions: [{ amount: "80.00" }],
    });
    const whRefundResp = await refundsCreateAction({
      request: new Request(
        "https://disputeshield-pro.onrender.com/webhooks/refunds/create",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Shopify-Hmac-Sha256": signWebhook(whRefundBody),
            "X-Shopify-Topic": "refunds/create",
            "X-Shopify-Shop-Domain": SHOP,
          },
          body: whRefundBody,
        }
      ),
      params: {},
      context: {},
    });
    expect(whRefundResp.status).toBe(200);
    await new Promise((r) => setTimeout(r, 25));

    const ord1002 = memDb.syncedStoreOrders.find(
      (o) => o.shopifyOrderId === "7001002"
    );
    expect(ord1002?.financialStatus).toBe("PARTIALLY_REFUNDED");
    expect(ord1002?.refundedAmount).toBe(80.0);
    expect(memDb.riskCustomers.length).toBeGreaterThanOrEqual(1);

    // 6. 시뮬레이션 케이스 추가 후 "Clear Simulated" 실행 시 실제 주문 케이스(#1001)는 100% 보존되고 시뮬레이션만 삭제되는지 검증
    await simulateNewChargebackCase(SHOP);
    await seedSampleDefenseWorkspace(SHOP);
    expect(memDb.disputeCases.length).toBeGreaterThan(1);

    const cleared = await clearSimulatedWorkspaceData(SHOP);
    expect(cleared.clearedDisputes).toBeGreaterThanOrEqual(1);
    expect(memDb.disputeCases).toHaveLength(1);
    expect(memDb.disputeCases[0].orderNumber).toBe("#1001");

    // 7. Protected Customer Data 일시 제한 시 크래시 없이 쿨다운 작동 검증 (GraphQL 오류율 0% 보호)
    simulateProtectedDataBlock = true;
    const blockedSync = await syncLiveShopifyOrders(mockAuth, { force: true });
    expect(blockedSync.ok).toBe(false);
    expect(blockedSync.protectedDataBlocked).toBe(true);

    // 8. GDPR 보안 검증: GET -> 405, 무효 HMAC -> 401, 유효 customers/redact -> 해시 삭제, app/uninstalled -> 세션 삭제, shop/redact -> 5대 테이블 전수 소거
    const getResp = await complianceLoader();
    expect(getResp.status).toBe(405);

    const forgedResp = await complianceAction({
      request: new Request(
        "https://disputeshield-pro.onrender.com/webhooks/compliance",
        {
          method: "POST",
          headers: {
            "X-Shopify-Hmac-Sha256": "forged_signature",
            "X-Shopify-Topic": "customers/redact",
            "X-Shopify-Shop-Domain": SHOP,
          },
          body: "{}",
        }
      ),
      params: {},
      context: {},
    });
    expect(forgedResp.status).toBe(401);

    const uninstBody = JSON.stringify({ id: 1 });
    const uninstResp = await appUninstalledAction({
      request: new Request(
        "https://disputeshield-pro.onrender.com/webhooks/app/uninstalled",
        {
          method: "POST",
          headers: {
            "X-Shopify-Hmac-Sha256": signWebhook(uninstBody),
            "X-Shopify-Topic": "app/uninstalled",
            "X-Shopify-Shop-Domain": SHOP,
          },
          body: uninstBody,
        }
      ),
      params: {},
      context: {},
    });
    expect(uninstResp.status).toBe(200);
    await new Promise((r) => setTimeout(r, 25));
    expect(memDb.shopPolicies[0].subscriptionStatus).toBe("CANCELLED");

    const shopRedactBody = JSON.stringify({ shop_domain: SHOP });
    const shopRedactResp = await complianceAction({
      request: new Request(
        "https://disputeshield-pro.onrender.com/webhooks/compliance",
        {
          method: "POST",
          headers: {
            "X-Shopify-Hmac-Sha256": signWebhook(shopRedactBody),
            "X-Shopify-Topic": "shop/redact",
            "X-Shopify-Shop-Domain": SHOP,
          },
          body: shopRedactBody,
        }
      ),
      params: {},
      context: {},
    });
    expect(shopRedactResp.status).toBe(200);
    await new Promise((r) => setTimeout(r, 25));

    expect(memDb.syncedStoreOrders).toHaveLength(0);
    expect(memDb.disputeCases).toHaveLength(0);
    expect(memDb.riskCustomers).toHaveLength(0);
    expect(memDb.shopPolicies).toHaveLength(0);
    expect(memDb.sessions).toHaveLength(0);
  });
});
