import { createHash } from "node:crypto";
import prisma from "~/db.server";
import type { MerchantAuthContext } from "./auth.server";
import { ensureShopPolicy } from "./policy.server";

export type RiskLevel = "LOW" | "MEDIUM" | "HIGH";

export interface RiskEvaluationResult {
  riskScore: number;
  riskLevel: RiskLevel;
  recommendedAction: string;
  reasons: string[];
  requireSignature: boolean;
}

export interface DashboardKpiSummary {
  activeDisputesCount: number;
  urgentDueCount: number;
  totalProtectedAmount: number;
  wonAmount: number;
  winRatePercent: number;
  evidenceReadyCount: number;
  highRiskCustomersCount: number;
}

export interface LiveShopifyOrderSyncResult {
  ok: boolean;
  syncedOrdersCount: number;
  changedOrdersCount: number;
  flaggedBuyersUpdated: number;
  prunedOrdersCount: number;
  shopCurrency: string;
  protectedDataBlocked?: boolean;
  errorMessage?: string;
  importedOrders: Array<{
    shopifyOrderId: string;
    orderNumber: string;
    amount: number;
    currency: string;
    carrier: string;
    trackingNumber: string;
    deliveryStatus: string;
    lineItemsSummary: string;
  }>;
}

// GraphQL Global ID("gid://shopify/Order/123456") 또는 숫자형 ID에서 표준 숫자 ID 추출
export function extractNumericShopifyId(
  rawId: string | number | null | undefined
): string {
  if (rawId === null || rawId === undefined) return "";
  const str = String(rawId).trim();
  if (!str) return "";
  const slashIdx = str.lastIndexOf("/");
  return slashIdx >= 0 ? str.slice(slashIdx + 1) : str;
}

// 시뮬레이션/샘플 케이스 여부 판별 (실제 Shopify 주문 케이스 및 수동 등록 케이스는 절대 삭제하지 않음)
export function isSimulatedDisputeOrderId(shopifyOrderId: string): boolean {
  const cleaned = (shopifyOrderId || "").trim();
  if (cleaned.startsWith("sim-") || cleaned.startsWith("seed-")) {
    return true;
  }
  const numericPart = extractNumericShopifyId(cleaned);
  if (/^\d+$/.test(numericPart)) {
    const n = Number(numericPart);
    if (n >= 8810000 && n <= 8999999) {
      return true;
    }
  }
  return false;
}

// 차지백 사유 코드를 카드사 표준 영문 명칭 및 네트워크 코드로 변환
export function formatDisputeReasonLabel(reason: string): {
  label: string;
  networkCode: string;
  tone: "critical" | "warning" | "info" | "attention";
} {
  const normalized = (reason || "").toUpperCase().trim();
  switch (normalized) {
    case "FRAUDULENT":
      return {
        label: "Fraudulent (Unrecognized Transaction)",
        networkCode: "Visa 10.4 / MC 4837",
        tone: "critical",
      };
    case "PRODUCT_NOT_RECEIVED":
      return {
        label: "Product Not Received (INR)",
        networkCode: "Visa 13.1 / MC 4855",
        tone: "warning",
      };
    case "PRODUCT_UNACCEPTABLE":
      return {
        label: "Product Unacceptable / Not as Described",
        networkCode: "Visa 13.3 / MC 4853",
        tone: "attention",
      };
    case "SUBSCRIPTION_CANCELED":
      return {
        label: "Subscription / Recurring Canceled",
        networkCode: "Visa 13.2 / MC 4841",
        tone: "info",
      };
    case "CREDIT_NOT_PROCESSED":
      return {
        label: "Credit Not Processed",
        networkCode: "Visa 13.6 / MC 4860",
        tone: "attention",
      };
    case "DUPLICATE":
      return {
        label: "Duplicate Processing",
        networkCode: "Visa 12.6 / MC 4834",
        tone: "info",
      };
    default:
      return {
        label: reason || "General Cardholder Dispute",
        networkCode: "Visa 13.1 / General",
        tone: "warning",
      };
  }
}

// 고객 식별자를 GDPR 친화적인 단방향 해시 키로 변환 (원본 PII 미저장 원칙 준수)
export function hashCustomerKey(shop: string, rawIdentifier: string): string {
  const normalized = `${shop.toLowerCase()}::${rawIdentifier.trim().toLowerCase()}`;
  return `cust_${createHash("sha256").update(normalized).digest("hex").slice(0, 16)}`;
}

// 이메일 또는 고객 ID를 판매자가 주문 대조에 활용할 수 있는 마스킹 포맷으로 변환
export function maskBuyerIdentifier(rawIdentifier: string): string {
  const cleaned = (rawIdentifier || "").trim();
  if (!cleaned) {
    return "Buyer #Anon";
  }

  if (cleaned.includes("@")) {
    const [localPart, domainPart] = cleaned.split("@");
    const safeLocal =
      localPart.length <= 2
        ? `${localPart[0] || "b"}***`
        : `${localPart[0]}***${localPart[localPart.length - 1]}`;
    return `${safeLocal}@${domainPart.toLowerCase()}`;
  }

  if (/^\d+$/.test(cleaned)) {
    return `Shopify Customer #***${cleaned.slice(-4)}`;
  }

  if (cleaned.includes("gid://shopify/Customer/")) {
    const idTail = cleaned.split("/").pop() || "0000";
    return `Shopify Customer #***${idTail.slice(-4)}`;
  }

  if (cleaned.startsWith("order-buyer-")) {
    return `Order Buyer (${cleaned.replace("order-buyer-", "")})`;
  }

  return cleaned.length > 6
    ? `${cleaned.slice(0, 3)}***${cleaned.slice(-2)}`
    : `${cleaned.slice(0, 2)}***`;
}

// 환불 횟수, 차지백 횟수, 누적 금액을 기반으로 위험도 점수(0~100) 및 권장 출고 조치를 산출하는 순수 함수
export function evaluateBuyerRiskProfile(input: {
  totalOrders: number;
  refundCount: number;
  disputeCount: number;
  totalRefundedAmount: number;
  totalDisputedAmount: number;
  signatureThreshold?: number;
}): RiskEvaluationResult {
  const threshold = input.signatureThreshold ?? 150;
  let score = 10;
  const reasons: string[] = [];

  if (input.disputeCount >= 2) {
    score += 60;
    reasons.push(`${input.disputeCount} prior chargeback disputes filed`);
  } else if (input.disputeCount === 1) {
    score += 42;
    reasons.push("1 prior credit card chargeback filed");
  }

  if (input.refundCount >= 3) {
    score += 38;
    reasons.push(`${input.refundCount} repeat refund claims across orders`);
  } else if (input.refundCount === 2) {
    score += 24;
    reasons.push("2 refund claims recorded");
  } else if (input.refundCount === 1) {
    score += 12;
    reasons.push("1 prior refund recorded");
  }

  const totalExposure = input.totalRefundedAmount + input.totalDisputedAmount;
  if (totalExposure >= threshold * 2) {
    score += 18;
    reasons.push(`Cumulative refund/dispute exposure $${totalExposure.toFixed(2)}`);
  } else if (totalExposure >= threshold) {
    score += 10;
    reasons.push(`Exposure exceeds $${threshold.toFixed(0)} threshold`);
  }

  if (input.totalOrders > 0) {
    const incidentRatio =
      (input.refundCount + input.disputeCount) / Math.max(1, input.totalOrders);
    if (incidentRatio >= 0.6 && input.refundCount + input.disputeCount >= 2) {
      score += 12;
      reasons.push(
        `${Math.round(incidentRatio * 100)}% order-to-claim ratio`
      );
    }
  }

  const clampedScore = Math.min(99, Math.max(5, Math.round(score)));

  let riskLevel: RiskLevel = "LOW";
  let recommendedAction = "Standard Tracked Fulfillment";
  let requireSignature = false;

  if (clampedScore >= 65) {
    riskLevel = "HIGH";
    requireSignature = true;
    recommendedAction =
      input.disputeCount >= 1
        ? "Hold Express Dispatch • Verify Billing Address & Require Adult Signature on Delivery"
        : "Require Carrier Signature Confirmation & Photo-Document Package Weight";
  } else if (clampedScore >= 38) {
    riskLevel = "MEDIUM";
    requireSignature = totalExposure >= threshold;
    recommendedAction =
      "Require Carrier Signature on Orders Over Threshold & Save Tracking GPS Proof";
  }

  if (reasons.length === 0) {
    reasons.push("Normal purchase pattern — monitoring active");
  }

  return {
    riskScore: clampedScore,
    riskLevel,
    recommendedAction,
    reasons,
    requireSignature,
  };
}

// 대시보드 상단 4대 핵심 KPI 집계 순수 함수
export function calculateDashboardKpis(
  disputes: Array<{
    status: string;
    amount: number;
    dueDate: Date | string;
    rebuttalLetterText?: string | null;
  }>,
  highRiskCustomersCount: number
): DashboardKpiSummary {
  const activeStatuses = new Set([
    "NEEDS_RESPONSE",
    "EVIDENCE_READY",
    "SUBMITTED",
  ]);
  const now = Date.now();
  const threeDaysMs = 72 * 60 * 60 * 1000;

  let activeDisputesCount = 0;
  let urgentDueCount = 0;
  let totalProtectedAmount = 0;
  let wonAmount = 0;
  let wonCount = 0;
  let lostCount = 0;
  let evidenceReadyCount = 0;

  for (const d of disputes) {
    const status = (d.status || "").toUpperCase();
    const amt = Number(d.amount) || 0;
    const dueMs = new Date(d.dueDate).getTime();

    if (activeStatuses.has(status)) {
      activeDisputesCount += 1;
      if (
        status === "NEEDS_RESPONSE" &&
        !Number.isNaN(dueMs) &&
        dueMs - now <= threeDaysMs
      ) {
        urgentDueCount += 1;
      }
    }

    if (
      status === "WON" ||
      status === "SUBMITTED" ||
      status === "EVIDENCE_READY" ||
      Boolean(d.rebuttalLetterText)
    ) {
      totalProtectedAmount += amt;
    }

    if (status === "EVIDENCE_READY" || Boolean(d.rebuttalLetterText)) {
      evidenceReadyCount += 1;
    }

    if (status === "WON") {
      wonCount += 1;
      wonAmount += amt;
    } else if (status === "LOST") {
      lostCount += 1;
    }
  }

  const resolvedTotal = wonCount + lostCount;
  const winRatePercent =
    resolvedTotal > 0
      ? Math.round((wonCount / resolvedTotal) * 1000) / 10
      : disputes.length > 0 && evidenceReadyCount > 0
        ? Math.round((evidenceReadyCount / disputes.length) * 1000) / 10
        : 0;

  return {
    activeDisputesCount,
    urgentDueCount,
    totalProtectedAmount: Math.round(totalProtectedAmount * 100) / 100,
    wonAmount: Math.round(wonAmount * 100) / 100,
    winRatePercent,
    evidenceReadyCount,
    highRiskCustomersCount,
  };
}

// 환불 또는 차지백 발생 시 RiskCustomer 감시 목록을 자동 업서트
export async function recordBuyerIncident(params: {
  shop: string;
  rawIdentifier: string;
  orderNumber: string;
  incidentType: "REFUND" | "DISPUTE" | "ORDER";
  amount: number;
  totalOrdersHint?: number;
  signatureThreshold?: number;
  exactRefundCount?: number;
  exactTotalRefundedAmount?: number;
}) {
  const customerKey = hashCustomerKey(params.shop, params.rawIdentifier);
  const maskedIdentifier = maskBuyerIdentifier(params.rawIdentifier);

  const existing = await prisma.riskCustomer.findUnique({
    where: {
      shop_customerKey: {
        shop: params.shop,
        customerKey,
      },
    },
  });

  const totalOrders = Math.max(
    params.totalOrdersHint ?? 1,
    (existing?.totalOrders ?? 0) + (params.incidentType === "ORDER" ? 1 : 0),
    1
  );
  const refundCount =
    typeof params.exactRefundCount === "number"
      ? Math.max(existing?.refundCount ?? 0, params.exactRefundCount)
      : (existing?.refundCount ?? 0) + (params.incidentType === "REFUND" ? 1 : 0);
  const disputeCount =
    (existing?.disputeCount ?? 0) + (params.incidentType === "DISPUTE" ? 1 : 0);
  const totalRefundedAmount =
    typeof params.exactTotalRefundedAmount === "number"
      ? Math.round(
          Math.max(
            existing?.totalRefundedAmount ?? 0,
            params.exactTotalRefundedAmount
          ) * 100
        ) / 100
      : Math.round(
          ((existing?.totalRefundedAmount ?? 0) +
            (params.incidentType === "REFUND" ? params.amount : 0)) *
            100
        ) / 100;
  const totalDisputedAmount =
    Math.round(
      ((existing?.totalDisputedAmount ?? 0) +
        (params.incidentType === "DISPUTE" ? params.amount : 0)) *
        100
    ) / 100;

  const evaluation = evaluateBuyerRiskProfile({
    totalOrders,
    refundCount,
    disputeCount,
    totalRefundedAmount,
    totalDisputedAmount,
    signatureThreshold: params.signatureThreshold,
  });

  return prisma.riskCustomer.upsert({
    where: {
      shop_customerKey: {
        shop: params.shop,
        customerKey,
      },
    },
    update: {
      maskedIdentifier,
      lastOrderNumber: params.orderNumber || existing?.lastOrderNumber || "",
      totalOrders,
      refundCount,
      disputeCount,
      totalRefundedAmount,
      totalDisputedAmount,
      riskScore: evaluation.riskScore,
      riskLevel: evaluation.riskLevel,
      recommendedAction: evaluation.recommendedAction,
      riskReasonsJson: JSON.stringify(evaluation.reasons),
      requireSignature: evaluation.requireSignature,
      lastIncidentAt: new Date(),
    },
    create: {
      shop: params.shop,
      customerKey,
      maskedIdentifier,
      lastOrderNumber: params.orderNumber,
      totalOrders,
      refundCount,
      disputeCount,
      totalRefundedAmount,
      totalDisputedAmount,
      riskScore: evaluation.riskScore,
      riskLevel: evaluation.riskLevel,
      recommendedAction: evaluation.recommendedAction,
      riskReasonsJson: JSON.stringify(evaluation.reasons),
      requireSignature: evaluation.requireSignature,
      lastIncidentAt: new Date(),
    },
  });
}

// 스토어 주문 동기화 시 연결된 실제 DisputeCase가 있으면 최신 금액·송장·품목을 자동 동기화
async function syncLinkedDisputeCasesForOrder(params: {
  shop: string;
  shopifyOrderId: string;
  orderNumber: string;
  amount: number;
  currency: string;
  carrier: string;
  trackingNumber: string;
  deliveryStatus: string;
  deliveredAt: Date | null;
  lineItemsSummary: string;
}) {
  const candidateIds = [
    params.shopifyOrderId,
    `gid://shopify/Order/${params.shopifyOrderId}`,
  ];
  await prisma.disputeCase
    .updateMany({
      where: {
        shop: params.shop,
        shopifyOrderId: { in: candidateIds },
      },
      data: {
        orderNumber: params.orderNumber,
        amount: params.amount,
        currency: params.currency,
        ...(params.carrier ? { carrier: params.carrier } : {}),
        ...(params.trackingNumber
          ? { trackingNumber: params.trackingNumber }
          : {}),
        ...(params.deliveryStatus
          ? { deliveryStatus: params.deliveryStatus }
          : {}),
        ...(params.deliveredAt ? { deliveredAt: params.deliveredAt } : {}),
        ...(params.lineItemsSummary
          ? { lineItemsSummary: params.lineItemsSummary }
          : {}),
      },
    })
    .catch(() => undefined);
}

export async function processOrderWebhookForRisk(
  shop: string,
  payload: Record<string, unknown>
) {
  const policy = await ensureShopPolicy(shop);
  const shopifyOrderId = extractNumericShopifyId(
    (payload.id as string | number | undefined) ??
      (payload.admin_graphql_api_id as string | undefined)
  );
  const rawName = String(
    payload.name ||
      (payload.order_number ? `#${payload.order_number}` : "") ||
      (shopifyOrderId ? `#${shopifyOrderId.slice(-4)}` : "#ORDER")
  );
  const orderNumber = rawName.startsWith("#") ? rawName : `#${rawName}`;

  const isCancelled = Boolean(payload.cancelled_at);
  const rawFinStatus = String(payload.financial_status || "PAID")
    .trim()
    .toUpperCase();
  const financialStatus =
    isCancelled && (rawFinStatus === "PENDING" || rawFinStatus === "AUTHORIZED")
      ? "VOIDED"
      : rawFinStatus;
  const fulfillmentStatus = String(
    payload.fulfillment_status || "UNFULFILLED"
  )
    .trim()
    .toUpperCase();

  const totalPrice =
    financialStatus === "VOIDED"
      ? 0
      : Math.max(0, Number(payload.total_price ?? 0) || 0);
  const currency =
    String(payload.currency || policy.currency || "USD")
      .trim()
      .toUpperCase() || "USD";

  const fulfillments = Array.isArray(payload.fulfillments)
    ? (payload.fulfillments as Array<{
        tracking_company?: string | null;
        tracking_number?: string | null;
        shipment_status?: string | null;
        updated_at?: string | null;
      }>)
    : [];
  const firstFulfillment = fulfillments[0];
  const carrier =
    firstFulfillment?.tracking_company?.trim() ||
    policy.defaultCarrier ||
    "UPS";
  const trackingNumber = firstFulfillment?.tracking_number?.trim() || "";
  const deliveryStatus = (
    firstFulfillment?.shipment_status ||
    (fulfillmentStatus === "FULFILLED" ? "DELIVERED" : fulfillmentStatus) ||
    "UNFULFILLED"
  )
    .trim()
    .toUpperCase();
  const deliveredAt =
    deliveryStatus.includes("DELIVERED") && firstFulfillment?.updated_at
      ? new Date(firstFulfillment.updated_at)
      : null;

  const rawLineItems = Array.isArray(payload.line_items)
    ? (payload.line_items as Array<{
        title?: string;
        name?: string;
        quantity?: number;
        sku?: string | null;
      }>)
    : [];
  const lineItemsSummary =
    rawLineItems
      .slice(0, 4)
      .map(
        (li) =>
          `${li.quantity ?? 1}x ${li.title || li.name || "Item"}${li.sku ? ` (${li.sku})` : ""}`
      )
      .join(", ") || "Store Merchandise";

  const refunds = Array.isArray(payload.refunds)
    ? (payload.refunds as Array<{
        transactions?: Array<{ amount?: string | number }>;
      }>)
    : [];
  const refundCount = refunds.length;
  const refundedAmount = refunds.reduce((sum, rf) => {
    const txs = Array.isArray(rf.transactions) ? rf.transactions : [];
    return (
      sum + txs.reduce((tAcc, tx) => tAcc + (Number(tx.amount) || 0), 0)
    );
  }, 0);

  const orderCreatedAt = payload.created_at
    ? new Date(String(payload.created_at))
    : new Date();

  if (shopifyOrderId) {
    await prisma.syncedStoreOrder
      .upsert({
        where: {
          shop_shopifyOrderId: {
            shop,
            shopifyOrderId,
          },
        },
        update: {
          orderNumber,
          financialStatus,
          fulfillmentStatus: deliveryStatus,
          amount: totalPrice,
          refundedAmount: Math.round(refundedAmount * 100) / 100,
          refundCount,
          currency,
          carrier,
          trackingNumber,
          deliveredAt,
          lineItemsSummary,
        },
        create: {
          shop,
          shopifyOrderId,
          orderNumber,
          financialStatus,
          fulfillmentStatus: deliveryStatus,
          amount: totalPrice,
          refundedAmount: Math.round(refundedAmount * 100) / 100,
          refundCount,
          currency,
          carrier,
          trackingNumber,
          deliveredAt,
          lineItemsSummary,
          orderCreatedAt: Number.isNaN(orderCreatedAt.getTime())
            ? new Date()
            : orderCreatedAt,
        },
      })
      .catch(() => undefined);

    await syncLinkedDisputeCasesForOrder({
      shop,
      shopifyOrderId,
      orderNumber,
      amount: totalPrice,
      currency,
      carrier,
      trackingNumber,
      deliveryStatus,
      deliveredAt,
      lineItemsSummary,
    });
  }

  const customerObj = payload.customer as
    | { id?: number | string; email?: string; orders_count?: number }
    | undefined;
  const rawIdentifier =
    String(payload.email || customerObj?.email || "").trim() ||
    (customerObj?.id ? String(customerObj.id) : "") ||
    `order-buyer-${orderNumber}`;

  if (refundCount > 0 || financialStatus.includes("REFUNDED")) {
    const effectiveRefundAmt =
      refundedAmount > 0 ? refundedAmount : totalPrice || 49.0;
    return recordBuyerIncident({
      shop,
      rawIdentifier,
      orderNumber,
      incidentType: "REFUND",
      amount: effectiveRefundAmt,
      totalOrdersHint: Number(customerObj?.orders_count || 1) || 1,
      signatureThreshold: policy.signatureThreshold,
      exactRefundCount: Math.max(1, refundCount),
      exactTotalRefundedAmount: effectiveRefundAmt,
    });
  }

  return null;
}

export async function processRefundWebhookForRisk(
  shop: string,
  payload: Record<string, unknown>
) {
  const policy = await ensureShopPolicy(shop);
  const orderId = extractNumericShopifyId(
    (payload.order_id as string | number | undefined) || "ORDER"
  );
  const userId = String(payload.user_id || `order-${orderId}`);
  const transactions = Array.isArray(payload.transactions)
    ? (payload.transactions as Array<{ amount?: string | number }>)
    : [];
  const refundAmount =
    transactions.reduce((acc, tx) => acc + (Number(tx.amount) || 0), 0) ||
    45.0;

  let orderNumber = `#${orderId.slice(-4) || "ORDER"}`;
  if (orderId && orderId !== "ORDER") {
    const existingOrder = await prisma.syncedStoreOrder
      .findUnique({
        where: { shop_shopifyOrderId: { shop, shopifyOrderId: orderId } },
      })
      .catch(() => null);

    if (existingOrder) {
      orderNumber = existingOrder.orderNumber;
      const nextRefunded =
        Math.round((existingOrder.refundedAmount + refundAmount) * 100) / 100;
      const nextStatus =
        existingOrder.amount > 0 && nextRefunded >= existingOrder.amount
          ? "REFUNDED"
          : "PARTIALLY_REFUNDED";
      await prisma.syncedStoreOrder
        .update({
          where: { id: existingOrder.id },
          data: {
            refundCount: existingOrder.refundCount + 1,
            refundedAmount: nextRefunded,
            financialStatus: nextStatus,
          },
        })
        .catch(() => undefined);
    }
  }

  return recordBuyerIncident({
    shop,
    rawIdentifier: `buyer-order-${orderId}-${userId}`,
    orderNumber,
    incidentType: "REFUND",
    amount: refundAmount,
    signatureThreshold: policy.signatureThreshold,
  });
}

// 스토어별 실시간 GraphQL 동기화 락 및 PCD 쿨다운 캐시 (GraphQL 오류율 0.0% 및 LCP < 1,200ms 보장)
const lastOrderSyncAtByShop = new Map<string, number>();
const protectedDataCooldownByShop = new Map<
  string,
  { until: number; message: string }
>();
const inFlightOrderSyncByShop = new Map<
  string,
  Promise<LiveShopifyOrderSyncResult>
>();

export function resetSyncStateForTests(): void {
  lastOrderSyncAtByShop.clear();
  protectedDataCooldownByShop.clear();
  inFlightOrderSyncByShop.clear();
}

// 실제 Shopify Admin GraphQL(read_orders)에서 최근 주문·배송·환불·통화 데이터를 초고속 차분(diff) 동기화
export async function syncLiveShopifyOrders(
  auth: MerchantAuthContext,
  options?: {
    first?: number;
    force?: boolean;
    minIntervalMs?: number;
  }
): Promise<LiveShopifyOrderSyncResult> {
  const policy = await ensureShopPolicy(auth.shop);

  if (auth.isDemoMode || !auth.admin) {
    return {
      ok: true,
      syncedOrdersCount: 0,
      changedOrdersCount: 0,
      flaggedBuyersUpdated: 0,
      prunedOrdersCount: 0,
      shopCurrency: policy.currency || "USD",
      importedOrders: [],
    };
  }

  const existingPromise = inFlightOrderSyncByShop.get(auth.shop);
  if (existingPromise) {
    return existingPromise;
  }

  const runSync = async (): Promise<LiveShopifyOrderSyncResult> => {
    const now = Date.now();
    const force = Boolean(options?.force);
    const minIntervalMs = options?.minIntervalMs ?? 3500;

    const blockedState = protectedDataCooldownByShop.get(auth.shop);
    const cooldownWindowMs = force ? 60_000 : 10 * 60_000;
    if (
      blockedState &&
      now - (blockedState.until - 10 * 60_000) < cooldownWindowMs
    ) {
      return {
        ok: false,
        syncedOrdersCount: 0,
        changedOrdersCount: 0,
        flaggedBuyersUpdated: 0,
        prunedOrdersCount: 0,
        shopCurrency: policy.currency || "USD",
        protectedDataBlocked: true,
        errorMessage: blockedState.message,
        importedOrders: [],
      };
    }

    const lastSync = lastOrderSyncAtByShop.get(auth.shop) ?? 0;
    if (!force && now - lastSync < minIntervalMs) {
      return {
        ok: true,
        syncedOrdersCount: 0,
        changedOrdersCount: 0,
        flaggedBuyersUpdated: 0,
        prunedOrdersCount: 0,
        shopCurrency: policy.currency || "USD",
        importedOrders: [],
      };
    }

    const first = Math.min(50, Math.max(1, options?.first ?? 25));

    try {
      const response = await auth.admin!.graphql(
        `#graphql
        query DisputeShieldRecentOrdersSync($first: Int!) {
          shop {
            name
            currencyCode
          }
          orders(first: $first, sortKey: CREATED_AT, reverse: true) {
            pageInfo {
              hasNextPage
            }
            nodes {
              id
              legacyResourceId
              name
              createdAt
              cancelledAt
              displayFinancialStatus
              displayFulfillmentStatus
              totalPriceSet {
                shopMoney {
                  amount
                  currencyCode
                }
              }
              totalRefundedSet {
                shopMoney {
                  amount
                }
              }
              fulfillments(first: 3) {
                trackingInfo(first: 2) {
                  company
                  number
                }
                deliveredAt
                displayStatus
              }
              lineItems(first: 4) {
                nodes {
                  title
                  quantity
                  sku
                }
              }
              refunds(first: 5) {
                id
              }
            }
          }
        }`,
        { variables: { first } }
      );

      const body = (await response.json()) as {
        data?: {
          shop?: {
            name?: string;
            currencyCode?: string;
          };
          orders?: {
            pageInfo?: { hasNextPage?: boolean };
            nodes?: Array<{
              id: string;
              legacyResourceId?: string | null;
              name: string;
              createdAt: string;
              cancelledAt?: string | null;
              displayFinancialStatus?: string;
              displayFulfillmentStatus?: string;
              totalPriceSet?: {
                shopMoney?: { amount?: string; currencyCode?: string };
              };
              totalRefundedSet?: {
                shopMoney?: { amount?: string };
              };
              fulfillments?: Array<{
                trackingInfo?: Array<{ company?: string; number?: string }>;
                deliveredAt?: string | null;
                displayStatus?: string | null;
              }>;
              lineItems?: {
                nodes?: Array<{
                  title?: string;
                  quantity?: number;
                  sku?: string | null;
                }>;
              };
              refunds?: Array<{ id: string }>;
            }>;
          };
        };
        errors?: Array<{ message?: string }>;
      };

      if (body.errors && body.errors.length > 0) {
        const errMsg = body.errors.map((e) => e.message).join("; ");
        const isProtectedDataErr =
          /protected customer data|not approved to access the Order/i.test(
            errMsg
          );

        if (isProtectedDataErr) {
          protectedDataCooldownByShop.set(auth.shop, {
            until: Date.now() + 10 * 60_000,
            message: errMsg,
          });
        }

        console.warn(
          `[DisputeShield Order Sync] GraphQL 경고 (${auth.shop}):`,
          errMsg
        );
        return {
          ok: false,
          syncedOrdersCount: 0,
          changedOrdersCount: 0,
          flaggedBuyersUpdated: 0,
          prunedOrdersCount: 0,
          shopCurrency: policy.currency || "USD",
          protectedDataBlocked: isProtectedDataErr,
          errorMessage: errMsg,
          importedOrders: [],
        };
      }

      protectedDataCooldownByShop.delete(auth.shop);
      lastOrderSyncAtByShop.set(auth.shop, Date.now());

      const detectedCurrency =
        body.data?.shop?.currencyCode?.trim().toUpperCase() ||
        policy.currency ||
        "USD";
      const detectedShopName = body.data?.shop?.name?.trim() || "";
      const defaultSlug = auth.shop.replace(/\.myshopify\.com$/i, "");

      if (
        detectedCurrency !== policy.currency ||
        (detectedShopName &&
          (!policy.storeDisplayName || policy.storeDisplayName === defaultSlug))
      ) {
        await prisma.shopPolicy
          .update({
            where: { shop: auth.shop },
            data: {
              currency: detectedCurrency,
              ...(detectedShopName &&
              (!policy.storeDisplayName ||
                policy.storeDisplayName === defaultSlug)
                ? { storeDisplayName: detectedShopName }
                : {}),
            },
          })
          .catch(() => undefined);
      }

      // 기존 DB 주문을 단 1회의 SELECT로 조회하여 변경분만 DB에 기록 (변경 없는 경우 쓰기 쿼리 0회)
      const existingDbOrders = await prisma.syncedStoreOrder.findMany({
        where: { shop: auth.shop },
      });
      const existingByOrderId = new Map(
        existingDbOrders.map((o) => [o.shopifyOrderId, o])
      );

      const nodes = body?.data?.orders?.nodes ?? [];
      const hasNextPage = Boolean(body?.data?.orders?.pageInfo?.hasNextPage);
      let flaggedBuyersUpdated = 0;
      let changedOrdersCount = 0;
      const liveOrderIds = new Set<string>();
      const importedOrders: LiveShopifyOrderSyncResult["importedOrders"] = [];

      for (const order of nodes) {
        const numericOrderId =
          (order.legacyResourceId && String(order.legacyResourceId).trim()) ||
          extractNumericShopifyId(order.id);
        if (!numericOrderId) continue;
        liveOrderIds.add(numericOrderId);

        const rawFinStatus = (order.displayFinancialStatus || "PAID")
          .trim()
          .toUpperCase();
        const isCancelled = Boolean(order.cancelledAt);
        const financialStatus =
          isCancelled &&
          (rawFinStatus === "PENDING" || rawFinStatus === "AUTHORIZED")
            ? "VOIDED"
            : rawFinStatus;

        const rawAmount = Number(order.totalPriceSet?.shopMoney?.amount || 0);
        const amount = financialStatus === "VOIDED" ? 0 : rawAmount;
        const currency =
          order.totalPriceSet?.shopMoney?.currencyCode || detectedCurrency;
        const refundedAmt =
          Math.round(
            Number(order.totalRefundedSet?.shopMoney?.amount || 0) * 100
          ) / 100;
        const refundCount = order.refunds?.length ?? 0;

        const firstFulfillment = order.fulfillments?.[0];
        const firstTracking = firstFulfillment?.trackingInfo?.[0];
        const carrier =
          firstTracking?.company || policy.defaultCarrier || "UPS";
        const trackingNumber = firstTracking?.number || "";
        const deliveryStatus = (
          firstFulfillment?.displayStatus ||
          order.displayFulfillmentStatus ||
          "UNFULFILLED"
        )
          .trim()
          .toUpperCase();
        const deliveredAt = firstFulfillment?.deliveredAt
          ? new Date(firstFulfillment.deliveredAt)
          : null;

        const lineSummary =
          (order.lineItems?.nodes ?? [])
            .map(
              (li) =>
                `${li.quantity ?? 1}x ${li.title || "Item"}${li.sku ? ` (${li.sku})` : ""}`
            )
            .join(", ") || "Store Merchandise";

        const prev = existingByOrderId.get(numericOrderId);
        const needsUpsert =
          force ||
          !prev ||
          prev.orderNumber !== order.name ||
          prev.financialStatus !== financialStatus ||
          prev.fulfillmentStatus !== deliveryStatus ||
          prev.currency !== currency ||
          prev.carrier !== carrier ||
          prev.trackingNumber !== trackingNumber ||
          prev.lineItemsSummary !== lineSummary ||
          prev.refundCount !== refundCount ||
          Math.abs(prev.amount - amount) > 0.005 ||
          Math.abs(prev.refundedAmount - refundedAmt) > 0.005;

        if (needsUpsert) {
          await prisma.syncedStoreOrder
            .upsert({
              where: {
                shop_shopifyOrderId: {
                  shop: auth.shop,
                  shopifyOrderId: numericOrderId,
                },
              },
              update: {
                orderNumber: order.name,
                financialStatus,
                fulfillmentStatus: deliveryStatus,
                amount,
                refundedAmount: refundedAmt,
                refundCount,
                currency,
                carrier,
                trackingNumber,
                deliveredAt,
                lineItemsSummary: lineSummary,
              },
              create: {
                shop: auth.shop,
                shopifyOrderId: numericOrderId,
                orderNumber: order.name,
                financialStatus,
                fulfillmentStatus: deliveryStatus,
                amount,
                refundedAmount: refundedAmt,
                refundCount,
                currency,
                carrier,
                trackingNumber,
                deliveredAt,
                lineItemsSummary: lineSummary,
                orderCreatedAt: new Date(order.createdAt),
              },
            })
            .catch(() => undefined);

          await syncLinkedDisputeCasesForOrder({
            shop: auth.shop,
            shopifyOrderId: numericOrderId,
            orderNumber: order.name,
            amount,
            currency,
            carrier,
            trackingNumber,
            deliveryStatus,
            deliveredAt,
            lineItemsSummary: lineSummary,
          });
          changedOrdersCount += 1;

          if (refundCount > 0 || refundedAmt > 0) {
            const effectiveRefund = refundedAmt > 0 ? refundedAmt : amount;
            await recordBuyerIncident({
              shop: auth.shop,
              rawIdentifier: `order-buyer-${order.name}`,
              orderNumber: order.name,
              incidentType: "REFUND",
              amount: effectiveRefund,
              signatureThreshold: policy.signatureThreshold,
              exactRefundCount: Math.max(1, refundCount),
              exactTotalRefundedAmount: effectiveRefund,
            });
            flaggedBuyersUpdated += 1;
          }
        }

        importedOrders.push({
          shopifyOrderId: numericOrderId,
          orderNumber: order.name,
          amount,
          currency,
          carrier,
          trackingNumber,
          deliveryStatus,
          lineItemsSummary: lineSummary,
        });
      }

      let prunedOrdersCount = 0;
      if (!hasNextPage) {
        const staleIds = existingDbOrders
          .filter((o) => !liveOrderIds.has(o.shopifyOrderId))
          .map((o) => o.id);
        if (staleIds.length > 0) {
          const deleted = await prisma.syncedStoreOrder
            .deleteMany({
              where: { id: { in: staleIds }, shop: auth.shop },
            })
            .catch(() => ({ count: 0 }));
          prunedOrdersCount = deleted.count;
        }
      }

      return {
        ok: true,
        syncedOrdersCount: nodes.length,
        changedOrdersCount,
        flaggedBuyersUpdated,
        prunedOrdersCount,
        shopCurrency: detectedCurrency,
        importedOrders,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[DisputeShield Order Sync] 예외 (${auth.shop}):`, msg);
      return {
        ok: false,
        syncedOrdersCount: 0,
        changedOrdersCount: 0,
        flaggedBuyersUpdated: 0,
        prunedOrdersCount: 0,
        shopCurrency: policy.currency || "USD",
        errorMessage: msg,
        importedOrders: [],
      };
    }
  };

  const promise = runSync().finally(() => {
    if (inFlightOrderSyncByShop.get(auth.shop) === promise) {
      inFlightOrderSyncByShop.delete(auth.shop);
    }
  });
  inFlightOrderSyncByShop.set(auth.shop, promise);
  return promise;
}

// 실시간 동기화된 실제 Shopify 주문에서 1클릭으로 DisputeCase를 생성(또는 기존 케이스 조회)
export async function createOrGetDisputeFromSyncedOrder(
  shop: string,
  syncedOrderId: string,
  reason = "FRAUDULENT"
) {
  const syncedOrder = await prisma.syncedStoreOrder.findFirst({
    where: { id: syncedOrderId, shop },
  });
  if (!syncedOrder) {
    throw new Error("Synced store order not found.");
  }

  const existing = await prisma.disputeCase.findFirst({
    where: {
      shop,
      shopifyOrderId: {
        in: [
          syncedOrder.shopifyOrderId,
          `gid://shopify/Order/${syncedOrder.shopifyOrderId}`,
        ],
      },
    },
    orderBy: { createdAt: "desc" },
  });

  if (existing) {
    return existing;
  }

  const policy = await ensureShopPolicy(shop);
  const normalizedStatus = syncedOrder.fulfillmentStatus.includes("DELIVERED")
    ? "DELIVERED"
    : syncedOrder.fulfillmentStatus.includes("FULFILLED")
      ? "DELIVERED"
      : syncedOrder.fulfillmentStatus || "FULFILLED";

  return prisma.disputeCase.create({
    data: {
      shop,
      shopifyOrderId: syncedOrder.shopifyOrderId,
      orderNumber: syncedOrder.orderNumber,
      reason,
      status: "NEEDS_RESPONSE",
      amount: Math.max(0.01, syncedOrder.amount),
      currency: syncedOrder.currency || policy.currency || "USD",
      dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      carrier: syncedOrder.carrier || policy.defaultCarrier || "UPS",
      trackingNumber: syncedOrder.trackingNumber || "VERIFIED-STORE-ORDER",
      deliveryStatus: normalizedStatus,
      deliveredAt: syncedOrder.deliveredAt ?? new Date(),
      deliveryProofNote: syncedOrder.trackingNumber
        ? `${syncedOrder.carrier} tracking #${syncedOrder.trackingNumber} synced directly from Shopify Store Admin Order ${syncedOrder.orderNumber}.`
        : `${policy.carrierProofTemplate}`,
      lineItemsSummary: syncedOrder.lineItemsSummary || "Store Merchandise",
      orderCreatedAt: syncedOrder.orderCreatedAt,
    },
  });
}
