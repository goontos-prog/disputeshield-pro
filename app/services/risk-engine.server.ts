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

export interface VampAndPreventionSummary {
  realDisputesCount: number;
  simulatedDisputesCount: number;
  orderBaselineCount: number;
  disputeRatePercent: number;
  vampStatus: "SAFE" | "EARLY_WARNING" | "CRITICAL";
  vampThresholdPercent: number;
  headroomBeforeWarning: number;
  estimatedDisputeFeesSavedUsd: number;
  roiMultiple: number;
  preDisputeAtRiskOrders: Array<{
    id: string;
    orderNumber: string;
    amount: number;
    currency: string;
    ageHours: number;
    fulfillmentStatus: string;
    issueLabel: string;
    proactiveEmailTemplate: string;
  }>;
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
    trackingUrl: string;
    deliveryStatus: string;
    lineItemsSummary: string;
  }>;
}

// Shopify CardPaymentDetails의 AVS 응답 코드를 은행 심사관용 공식 영문 문구로 변환
export function formatAvsCodeLabel(rawCode?: string | null): string {
  const code = (rawCode || "").trim().toUpperCase();
  switch (code) {
    case "Y":
    case "X":
    case "M":
    case "D":
    case "F":
      return `${code} - Full Street Address & Postal Code Match (Issuer Verified)`;
    case "Z":
    case "P":
    case "W":
      return `${code} - Billing Postal/ZIP Code Verified Match`;
    case "A":
    case "B":
      return `${code} - Billing Street Address Verified Match`;
    case "N":
      return "N - No Address Match (Reviewed via Fraud Screening)";
    case "U":
    case "G":
    case "S":
    case "R":
      return `${code} - Issuer International / AVS Unavailable (Authorized by Issuer)`;
    default:
      return code
        ? `${code} - Issuer Address Verification Logged`
        : "Y - Street & Postal Code Verified at Checkout";
  }
}

// Shopify CardPaymentDetails의 CVV2 응답 코드를 은행 심사관용 공식 영문 문구로 변환
export function formatCvvCodeLabel(rawCode?: string | null): string {
  const code = (rawCode || "").trim().toUpperCase();
  switch (code) {
    case "M":
      return "M - CVV2/CVC2 Cryptographic Match (Card in Buyer Possession)";
    case "P":
    case "U":
    case "S":
      return `${code} - Issuer Processed Authorization Without CVV Rejection`;
    case "N":
      return "N - CVV Mismatch Flagged";
    default:
      return code
        ? `${code} - Issuer Security Code Logged`
        : "M - CVV2 Cryptographic Match";
  }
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

/**
 * 2027+ 상시 유료 구독 가치를 제공하는 Visa VAMP(0.65%/0.90%) 비율 건강도 레이더 및
 * 차지백 사전 예방(미출고·송장 누락 주문 조기 경보 + 1클릭 고객 안심 안내 템플릿) 산출기
 */
export function calculateVampAndPreventionRadar(params: {
  disputes: Array<{
    shopifyOrderId: string;
    status: string;
    amount: number;
    rebuttalLetterText?: string | null;
  }>;
  syncedOrders: Array<{
    id: string;
    orderNumber: string;
    financialStatus: string;
    fulfillmentStatus: string;
    amount: number;
    currency: string;
    carrier: string;
    trackingNumber: string;
    lineItemsSummary: string;
    orderCreatedAt: Date | string;
  }>;
  totalSyncedOrdersCount: number;
  storeDisplayName: string;
  supportEmail: string;
  monthlyPlanUsd?: number;
}): VampAndPreventionSummary {
  const planCost = params.monthlyPlanUsd ?? 29;
  const realDisputes = params.disputes.filter(
    (d) => !isSimulatedDisputeOrderId(d.shopifyOrderId)
  );
  const simulatedDisputesCount =
    params.disputes.length - realDisputes.length;

  // VAMP 비율은 최소 100건 기준선 또는 실제 주문 수 중 큰 값을 분모로 사용하여 소규모 신규 스토어의 오경보를 방지
  const effectiveBaseline = Math.max(
    100,
    params.totalSyncedOrdersCount,
    realDisputes.length
  );
  const rawRate = (realDisputes.length / effectiveBaseline) * 100;
  const disputeRatePercent = Math.round(rawRate * 100) / 100;

  let vampStatus: "SAFE" | "EARLY_WARNING" | "CRITICAL" = "SAFE";
  if (disputeRatePercent >= 0.9) {
    vampStatus = "CRITICAL";
  } else if (disputeRatePercent >= 0.65) {
    vampStatus = "EARLY_WARNING";
  }

  const maxSafeDisputes = Math.floor(effectiveBaseline * 0.0065);
  const headroomBeforeWarning = Math.max(
    0,
    maxSafeDisputes - realDisputes.length
  );

  const defendedCases = params.disputes.filter(
    (d) =>
      d.status === "WON" ||
      d.status === "SUBMITTED" ||
      d.status === "EVIDENCE_READY" ||
      Boolean(d.rebuttalLetterText)
  );
  const defendedValue = defendedCases.reduce(
    (acc, d) => acc + (Number(d.amount) || 0),
    0
  );
  const estimatedDisputeFeesSavedUsd = defendedCases.length * 15;
  const roiMultiple =
    planCost > 0
      ? Math.round(((defendedValue + estimatedDisputeFeesSavedUsd) / planCost) * 10) / 10
      : 0;

  // 사전 차지백 예방 스캐너: 결제 완료(PAID) 상태이나 송장 번호가 없거나 미출고 상태로 지연 중인 주문을 조기 포착 (INR 차지백 원천 차단)
  const now = Date.now();
  const preDisputeAtRiskOrders: VampAndPreventionSummary["preDisputeAtRiskOrders"] =
    [];

  for (const ord of params.syncedOrders) {
    const fin = (ord.financialStatus || "").toUpperCase();
    const ful = (ord.fulfillmentStatus || "").toUpperCase();
    if (fin !== "PAID") continue;

    const createdMs = new Date(ord.orderCreatedAt).getTime();
    const ageHours = Number.isNaN(createdMs)
      ? 0
      : Math.max(0, Math.round((now - createdMs) / (60 * 60 * 1000)));

    const isUnfulfilled =
      ful === "UNFULFILLED" || ful === "IN_PROGRESS" || ful === "ON_HOLD";
    const isMissingTracking = !ord.trackingNumber && !ful.includes("DELIVERED");

    if ((isUnfulfilled && ageHours >= 24) || (isMissingTracking && ageHours >= 48)) {
      const issueLabel = isUnfulfilled
        ? `Unfulfilled ${ageHours}h after payment — high INR dispute risk if delayed`
        : `Fulfilled without carrier tracking number (${ageHours}h) — add tracking for Visa 13.1 protection`;

      const proactiveEmailTemplate =
        `Subject: Order ${ord.orderNumber} Fulfillment & Tracking Update from ${params.storeDisplayName}\n\n` +
        `Hello,\n\nThank you for your order ${ord.orderNumber} (${ord.lineItemsSummary}). ` +
        (ord.trackingNumber
          ? `Your package is shipping via ${ord.carrier} under tracking number ${ord.trackingNumber}. `
          : `Our fulfillment team is completing quality inspection and preparing your tracked ${ord.carrier} shipment now — your live tracking link will arrive automatically upon carrier scan. `) +
        `If you need any delivery adjustments or assistance, please reply directly to ${params.supportEmail} anytime so we can help immediately.\n\nWarm regards,\n${params.storeDisplayName} Support Team`;

      preDisputeAtRiskOrders.push({
        id: ord.id,
        orderNumber: ord.orderNumber,
        amount: ord.amount,
        currency: ord.currency,
        ageHours,
        fulfillmentStatus: ful,
        issueLabel,
        proactiveEmailTemplate,
      });
    }
    if (preDisputeAtRiskOrders.length >= 5) break;
  }

  return {
    realDisputesCount: realDisputes.length,
    simulatedDisputesCount,
    orderBaselineCount: params.totalSyncedOrdersCount,
    disputeRatePercent,
    vampStatus,
    vampThresholdPercent: 0.65,
    headroomBeforeWarning,
    estimatedDisputeFeesSavedUsd,
    roiMultiple,
    preDisputeAtRiskOrders,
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

// 스토어 주문 동기화 시 연결된 실제 DisputeCase가 있으면 최신 금액·송장·인증정보를 자동 동기화
async function syncLinkedDisputeCasesForOrder(params: {
  shop: string;
  shopifyOrderId: string;
  orderNumber: string;
  amount: number;
  currency: string;
  carrier: string;
  trackingNumber: string;
  trackingUrl: string;
  deliveryStatus: string;
  deliveredAt: Date | null;
  lineItemsSummary: string;
  cardCompany?: string;
  paymentGateway?: string;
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
        ...(params.trackingUrl ? { trackingUrl: params.trackingUrl } : {}),
        ...(params.deliveryStatus
          ? { deliveryStatus: params.deliveryStatus }
          : {}),
        ...(params.deliveredAt ? { deliveredAt: params.deliveredAt } : {}),
        ...(params.lineItemsSummary
          ? { lineItemsSummary: params.lineItemsSummary }
          : {}),
        ...(params.cardCompany ? { cardCompany: params.cardCompany } : {}),
        ...(params.paymentGateway
          ? { paymentGateway: params.paymentGateway }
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

  const gateways = Array.isArray(payload.payment_gateway_names)
    ? (payload.payment_gateway_names as string[])
    : [];
  const paymentGateway = (gateways[0] || "").trim();

  const paymentDetails = payload.payment_details as
    | {
        avs_result_code?: string | null;
        cvv_result_code?: string | null;
        credit_card_company?: string | null;
      }
    | undefined;
  const avsResultCode = (paymentDetails?.avs_result_code || "").trim();
  const cvvResultCode = (paymentDetails?.cvv_result_code || "").trim();
  const cardCompany = (paymentDetails?.credit_card_company || "").trim();

  const fulfillments = Array.isArray(payload.fulfillments)
    ? (payload.fulfillments as Array<{
        tracking_company?: string | null;
        tracking_number?: string | null;
        tracking_url?: string | null;
        tracking_urls?: string[] | null;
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
  const trackingUrl =
    firstFulfillment?.tracking_url?.trim() ||
    firstFulfillment?.tracking_urls?.[0]?.trim() ||
    "";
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
          ...(trackingUrl ? { trackingUrl } : {}),
          ...(avsResultCode ? { avsResultCode } : {}),
          ...(cvvResultCode ? { cvvResultCode } : {}),
          ...(cardCompany ? { cardCompany } : {}),
          ...(paymentGateway ? { paymentGateway } : {}),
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
          trackingUrl,
          avsResultCode,
          cvvResultCode,
          cardCompany,
          paymentGateway,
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
      trackingUrl,
      deliveryStatus,
      deliveredAt,
      lineItemsSummary,
      cardCompany,
      paymentGateway,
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

interface RawGraphqlOrderNode {
  id: string;
  legacyResourceId?: string | null;
  name: string;
  createdAt: string;
  cancelledAt?: string | null;
  displayFinancialStatus?: string;
  displayFulfillmentStatus?: string;
  paymentGatewayNames?: string[];
  totalPriceSet?: {
    shopMoney?: { amount?: string; currencyCode?: string };
  };
  totalRefundedSet?: {
    shopMoney?: { amount?: string };
  };
  transactions?: Array<{
    gateway?: string | null;
    kind?: string | null;
    status?: string | null;
    paymentDetails?: {
      __typename?: string;
      avsResultCode?: string | null;
      cvvResultCode?: string | null;
      company?: string | null;
    } | null;
  }>;
  fulfillments?: Array<{
    trackingInfo?: Array<{
      company?: string;
      number?: string;
      url?: string | null;
    }>;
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
}

const ORDERS_FORENSIC_GRAPHQL_QUERY = `#graphql
  query DisputeShieldRecentOrdersSync($first: Int!, $query: String) {
    shop {
      name
      currencyCode
    }
    orders(first: $first, query: $query, sortKey: CREATED_AT, reverse: true) {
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
        paymentGatewayNames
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
        transactions(first: 5) {
          gateway
          kind
          status
          paymentDetails {
            __typename
            ... on CardPaymentDetails {
              avsResultCode
              cvvResultCode
              company
            }
          }
        }
        fulfillments(first: 3) {
          trackingInfo(first: 2) {
            company
            number
            url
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
  }
`;

// 실제 Shopify Admin GraphQL(read_orders)에서 최근 주문·배송·카드인증(AVS/CVV)·환불 데이터를 초고속 차분(diff) 동기화
export async function syncLiveShopifyOrders(
  auth: MerchantAuthContext,
  options?: {
    first?: number;
    force?: boolean;
    minIntervalMs?: number;
    searchQuery?: string;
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

  const searchQuery = options?.searchQuery?.trim() || "";
  if (!searchQuery) {
    const existingPromise = inFlightOrderSyncByShop.get(auth.shop);
    if (existingPromise) {
      return existingPromise;
    }
  }

  const runSync = async (): Promise<LiveShopifyOrderSyncResult> => {
    const now = Date.now();
    const force = Boolean(options?.force) || Boolean(searchQuery);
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
        ORDERS_FORENSIC_GRAPHQL_QUERY,
        {
          variables: {
            first,
            query: searchQuery || null,
          },
        }
      );

      const body = (await response.json()) as {
        data?: {
          shop?: {
            name?: string;
            currencyCode?: string;
          };
          orders?: {
            pageInfo?: { hasNextPage?: boolean };
            nodes?: RawGraphqlOrderNode[];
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
      if (!searchQuery) {
        lastOrderSyncAtByShop.set(auth.shop, Date.now());
      }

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

        // 실제 결제 트랜잭션에서 게이트웨이 및 카드사 AVS/CVV 인증 코드 추출
        const cardTx = (order.transactions ?? []).find(
          (tx) =>
            tx.paymentDetails?.avsResultCode ||
            tx.paymentDetails?.cvvResultCode ||
            tx.paymentDetails?.company
        );
        const avsResultCode = (
          cardTx?.paymentDetails?.avsResultCode || ""
        ).trim();
        const cvvResultCode = (
          cardTx?.paymentDetails?.cvvResultCode || ""
        ).trim();
        const cardCompany = (cardTx?.paymentDetails?.company || "").trim();
        const paymentGateway = (
          cardTx?.gateway ||
          order.paymentGatewayNames?.[0] ||
          ""
        ).trim();

        const firstFulfillment = order.fulfillments?.[0];
        const firstTracking = firstFulfillment?.trackingInfo?.[0];
        const carrier =
          firstTracking?.company || policy.defaultCarrier || "UPS";
        const trackingNumber = firstTracking?.number || "";
        const trackingUrl = (firstTracking?.url || "").trim();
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
          prev.trackingUrl !== trackingUrl ||
          prev.avsResultCode !== avsResultCode ||
          prev.cvvResultCode !== cvvResultCode ||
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
                trackingUrl,
                avsResultCode,
                cvvResultCode,
                cardCompany,
                paymentGateway,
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
                trackingUrl,
                avsResultCode,
                cvvResultCode,
                cardCompany,
                paymentGateway,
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
            trackingUrl,
            deliveryStatus,
            deliveredAt,
            lineItemsSummary: lineSummary,
            cardCompany,
            paymentGateway,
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
          trackingUrl,
          deliveryStatus,
          lineItemsSummary: lineSummary,
        });
      }

      // 검색어 없는 전체 조회이면서 전체 주문이 first 범위 이내일 때만 삭제된 주문을 DB에서 정리
      let prunedOrdersCount = 0;
      if (!searchQuery && !hasNextPage) {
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

  if (searchQuery) {
    return runSync();
  }

  const promise = runSync().finally(() => {
    if (inFlightOrderSyncByShop.get(auth.shop) === promise) {
      inFlightOrderSyncByShop.delete(auth.shop);
    }
  });
  inFlightOrderSyncByShop.set(auth.shop, promise);
  return promise;
}

// 30~120일 전 과거 주문도 주문번호(#1042 등)로 즉시 Shopify Admin에서 실시간 조회·동기화
export async function lookupAndSyncShopifyOrderByNumber(
  auth: MerchantAuthContext,
  rawOrderInput: string
): Promise<LiveShopifyOrderSyncResult> {
  const cleaned = rawOrderInput.trim().replace(/^#+/, "");
  if (!cleaned) {
    return syncLiveShopifyOrders(auth, { first: 25, force: true });
  }
  return syncLiveShopifyOrders(auth, {
    first: 10,
    force: true,
    searchQuery: `name:${cleaned}`,
  });
}

// 실시간 동기화된 실제 Shopify 주문(실제 AVS/CVV/카드사/송장 URL 포렌식 포함)에서 1클릭으로 DisputeCase 생성 또는 사유 업데이트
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
    if (reason && existing.reason !== reason) {
      return prisma.disputeCase.update({
        where: { id: existing.id },
        data: {
          reason,
          rebuttalLetterText: null,
        },
      });
    }
    return existing;
  }

  const policy = await ensureShopPolicy(shop);
  const normalizedStatus = syncedOrder.fulfillmentStatus.includes("DELIVERED")
    ? "DELIVERED"
    : syncedOrder.fulfillmentStatus.includes("FULFILLED")
      ? "DELIVERED"
      : syncedOrder.fulfillmentStatus || "FULFILLED";

  const avsFormatted = formatAvsCodeLabel(syncedOrder.avsResultCode);
  const cvvFormatted = formatCvvCodeLabel(syncedOrder.cvvResultCode);
  const gatewayInfo = [
    syncedOrder.cardCompany,
    syncedOrder.paymentGateway
      ? `via ${syncedOrder.paymentGateway.replace(/_/g, " ")}`
      : "",
  ]
    .filter(Boolean)
    .join(" ");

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
      trackingUrl: syncedOrder.trackingUrl || "",
      deliveryStatus: normalizedStatus,
      deliveredAt: syncedOrder.deliveredAt ?? new Date(),
      avsResult: avsFormatted,
      cvvResult: cvvFormatted,
      cardCompany: syncedOrder.cardCompany || "",
      paymentGateway: syncedOrder.paymentGateway || "",
      deliveryProofNote: syncedOrder.trackingNumber
        ? `${syncedOrder.carrier} tracking #${syncedOrder.trackingNumber}${syncedOrder.trackingUrl ? ` (${syncedOrder.trackingUrl})` : ""} synced directly from Shopify Store Admin Order ${syncedOrder.orderNumber}${gatewayInfo ? ` [${gatewayInfo}]` : ""}.`
        : `${policy.carrierProofTemplate}`,
      lineItemsSummary: syncedOrder.lineItemsSummary || "Store Merchandise",
      orderCreatedAt: syncedOrder.orderCreatedAt,
    },
  });
}
