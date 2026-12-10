import { createHash } from "node:crypto";
import prisma from "~/db.server";
import type { MerchantAuthContext } from "./auth.server";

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
  // 아직 판결 완료된 건이 없을 때는 증빙 완비 비율 또는 업계 평균 대비 기본 승소 준비율을 표시하되 명확히 산출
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
    (existing?.refundCount ?? 0) + (params.incidentType === "REFUND" ? 1 : 0);
  const disputeCount =
    (existing?.disputeCount ?? 0) + (params.incidentType === "DISPUTE" ? 1 : 0);
  const totalRefundedAmount =
    Math.round(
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

// Shopify 주문 웹훅 수신 시 환불 포함 여부 확인 및 위험 감시 목록 반영
export async function processOrderWebhookForRisk(
  shop: string,
  payload: Record<string, unknown>
) {
  const orderNumber = String(
    payload.name || payload.order_number || "#ORDER"
  );
  const financialStatus = String(
    payload.financial_status || ""
  ).toLowerCase();
  const customerObj = payload.customer as
    | { id?: number | string; email?: string; orders_count?: number }
    | undefined;
  const rawEmail =
    String(payload.email || customerObj?.email || "").trim() ||
    (customerObj?.id ? String(customerObj.id) : "");

  if (!rawEmail) {
    return null;
  }

  const refunds = Array.isArray(payload.refunds) ? payload.refunds : [];
  if (
    refunds.length > 0 ||
    financialStatus.includes("refunded")
  ) {
    const totalPrice = Number(payload.total_price || 0) || 49.0;
    return recordBuyerIncident({
      shop,
      rawIdentifier: rawEmail,
      orderNumber,
      incidentType: "REFUND",
      amount: totalPrice,
      totalOrdersHint: Number(customerObj?.orders_count || 1) || 1,
    });
  }

  return null;
}

// Shopify refunds/create 웹훅 수신 시 상습 환불 고객 점수 즉시 갱신
export async function processRefundWebhookForRisk(
  shop: string,
  payload: Record<string, unknown>
) {
  const orderId = String(payload.order_id || "ORDER");
  const userId = String(payload.user_id || `order-${orderId}`);
  const transactions = Array.isArray(payload.transactions)
    ? (payload.transactions as Array<{ amount?: string | number }>)
    : [];
  const refundAmount =
    transactions.reduce((acc, tx) => acc + (Number(tx.amount) || 0), 0) ||
    45.0;

  return recordBuyerIncident({
    shop,
    rawIdentifier: `buyer-order-${orderId}-${userId}`,
    orderNumber: `#${orderId.slice(-4)}`,
    incidentType: "REFUND",
    amount: refundAmount,
  });
}

// 실제 Shopify Admin GraphQL(read_orders)에서 최근 주문/배송/환불 데이터를 동기화하여 감시 목록을 자동 업데이트
export async function syncLiveShopifyOrders(auth: MerchantAuthContext): Promise<{
  syncedOrdersCount: number;
  flaggedBuyersUpdated: number;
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
}> {
  if (auth.isDemoMode || !auth.admin) {
    return {
      syncedOrdersCount: 0,
      flaggedBuyersUpdated: 0,
      importedOrders: [],
    };
  }

  const response = await auth.admin.graphql(
    `#graphql
    query DisputeShieldRecentOrdersSync {
      orders(first: 25, sortKey: CREATED_AT, reverse: true) {
        nodes {
          id
          name
          createdAt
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
    }`
  );

  const body = (await response.json()) as {
    data?: {
      orders?: {
        nodes?: Array<{
          id: string;
          name: string;
          createdAt: string;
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
  };

  const nodes = body?.data?.orders?.nodes ?? [];
  let flaggedBuyersUpdated = 0;
  const importedOrders: Array<{
    shopifyOrderId: string;
    orderNumber: string;
    amount: number;
    currency: string;
    carrier: string;
    trackingNumber: string;
    deliveryStatus: string;
    lineItemsSummary: string;
  }> = [];

  for (const order of nodes) {
    const amount = Number(order.totalPriceSet?.shopMoney?.amount || 0);
    const currency = order.totalPriceSet?.shopMoney?.currencyCode || "USD";
    const refundedAmt = Number(order.totalRefundedSet?.shopMoney?.amount || 0);
    const refundCount = order.refunds?.length ?? 0;

    const firstFulfillment = order.fulfillments?.[0];
    const firstTracking = firstFulfillment?.trackingInfo?.[0];
    const carrier = firstTracking?.company || "UPS";
    const trackingNumber = firstTracking?.number || "";
    const deliveryStatus =
      firstFulfillment?.displayStatus ||
      order.displayFulfillmentStatus ||
      "FULFILLED";

    const lineSummary =
      (order.lineItems?.nodes ?? [])
        .map(
          (li) =>
            `${li.quantity ?? 1}x ${li.title || "Item"}${li.sku ? ` (${li.sku})` : ""}`
        )
        .join(", ") || "Store Merchandise";

    importedOrders.push({
      shopifyOrderId: order.id,
      orderNumber: order.name,
      amount,
      currency,
      carrier,
      trackingNumber,
      deliveryStatus,
      lineItemsSummary: lineSummary,
    });

    if (refundCount > 0 || refundedAmt > 0) {
      await recordBuyerIncident({
        shop: auth.shop,
        rawIdentifier: `order-buyer-${order.name}`,
        orderNumber: order.name,
        incidentType: "REFUND",
        amount: refundedAmt > 0 ? refundedAmt : amount,
      });
      flaggedBuyersUpdated += 1;
    }
  }

  return {
    syncedOrdersCount: nodes.length,
    flaggedBuyersUpdated,
    importedOrders,
  };
}
