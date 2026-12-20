import prisma from "~/db.server";
import { ensureShopPolicy } from "./policy.server";
import {
  hashCustomerKey,
  isSimulatedDisputeOrderId,
  recordBuyerIncident,
} from "./risk-engine.server";

interface SimulatedScenario {
  orderNumber: string;
  reason: string;
  amount: number;
  carrier: string;
  trackingPrefix: string;
  deliveryStatus: string;
  deliveryProofNote: string;
  avsResult: string;
  cvvResult: string;
  billingZipMatch: boolean;
  priorOrdersCount: number;
  lineItemsSummary: string;
  buyerEmail: string;
  customerNotes: string;
}

export const SIMULATED_SAMPLE_EMAILS = [
  "marcus.vance88@gmail.com",
  "elena.rostova@outlook.com",
  "derek.holloway@yahoo.com",
  "claire.bennett@icloud.com",
  "jordan.mercer@gmail.com",
  "vanessa.kline@hotmail.com",
  "tyler.brooks@icloud.com",
];

const SIMULATION_SCENARIOS: SimulatedScenario[] = [
  {
    orderNumber: "#1094",
    reason: "FRAUDULENT",
    amount: 248.0,
    carrier: "UPS",
    trackingPrefix: "1Z999AA101",
    deliveryStatus: "DELIVERED",
    deliveryProofNote:
      "UPS Driver GPS scan confirmed delivery at cardholder residential front porch (3.4 lbs verified weight).",
    avsResult: "Y - Street & Postal Code Match",
    cvvResult: "M - CVV2 Cryptographic Match",
    billingZipMatch: true,
    priorOrdersCount: 2,
    lineItemsSummary: "1x Pro Titanium Wireless Headset (SKU: AUDIO-PRO-TI)",
    buyerEmail: "marcus.vance88@gmail.com",
    customerNotes:
      "Cardholder opened tracking link 4 times from checkout IP and never reported unauthorized charge to support.",
  },
  {
    orderNumber: "#1089",
    reason: "PRODUCT_NOT_RECEIVED",
    amount: 179.5,
    carrier: "FedEx",
    trackingPrefix: "784920114",
    deliveryStatus: "DELIVERED",
    deliveryProofNote:
      "FedEx Home Delivery photo-on-delivery logged at destination ZIP with signed reception desk confirmation.",
    avsResult: "Y - Street & Postal Code Match",
    cvvResult: "M - CVV2 Cryptographic Match",
    billingZipMatch: true,
    priorOrdersCount: 1,
    lineItemsSummary: "2x Merino Thermal Travel Jacket (SKU: APP-MERINO-L)",
    buyerEmail: "elena.rostova@outlook.com",
    customerNotes:
      "Automated delivery confirmation email opened 18 minutes after FedEx drop-off timestamp.",
  },
  {
    orderNumber: "#1082",
    reason: "PRODUCT_UNACCEPTABLE",
    amount: 312.0,
    carrier: "USPS",
    trackingPrefix: "9405511899",
    deliveryStatus: "DELIVERED",
    deliveryProofNote:
      "USPS Priority Mail Delivered in/at Mailbox; QA batch inspection passed prior to dispatch.",
    avsResult: "Y - Street & Postal Code Match",
    cvvResult: "M - CVV2 Cryptographic Match",
    billingZipMatch: true,
    priorOrdersCount: 0,
    lineItemsSummary: "1x Ceramic Espresso Barista Kit (SKU: HOME-ESP-01)",
    buyerEmail: "derek.holloway@yahoo.com",
    customerNotes:
      "Buyer never requested a return authorization within 30-day return policy window and retained merchandise.",
  },
  {
    orderNumber: "#1076",
    reason: "SUBSCRIPTION_CANCELED",
    amount: 129.0,
    carrier: "DHL",
    trackingPrefix: "4918273645",
    deliveryStatus: "DELIVERED",
    deliveryProofNote:
      "DHL Express signed delivery completed 5 days before cancellation inquiry was submitted.",
    avsResult: "Y - Street & Postal Code Match",
    cvvResult: "M - CVV2 Cryptographic Match",
    billingZipMatch: true,
    priorOrdersCount: 3,
    lineItemsSummary: "1x 90-Day Collagen Recovery Bundle (SKU: WELL-COL-90)",
    buyerEmail: "claire.bennett@icloud.com",
    customerNotes:
      "Checkout opt-in timestamped; cancellation request arrived only after shipment was already delivered.",
  },
];

/**
 * 대시보드의 "Simulate New Chargeback" 버튼 클릭 시 현실적인 신규 차지백 케이스와
 * 상습 환불/차지백 위험 고객 경고를 즉시 생성합니다 (심사관 및 신규 판매자 1클릭 검증용).
 */
export async function simulateNewChargebackCase(shop: string) {
  const policy = await ensureShopPolicy(shop);
  const existingCount = await prisma.disputeCase.count({ where: { shop } });
  const template =
    SIMULATION_SCENARIOS[existingCount % SIMULATION_SCENARIOS.length];

  const dynamicOrderNum = `#${1090 + existingCount + 1}`;
  const randomSuffix = Math.floor(100000 + Math.random() * 899999);
  const trackingNumber = `${template.trackingPrefix}${randomSuffix}`;
  const now = Date.now();

  const createdCase = await prisma.disputeCase.create({
    data: {
      shop,
      shopifyOrderId: `sim-${now}-${existingCount + 1}`,
      shopifyDisputeId: `sim-dispute-${now}-${existingCount + 1}`,
      orderNumber: dynamicOrderNum,
      reason: template.reason,
      status: "NEEDS_RESPONSE",
      amount: template.amount,
      currency: policy.currency || "USD",
      dueDate: new Date(now + 6 * 24 * 60 * 60 * 1000),
      carrier: template.carrier,
      trackingNumber,
      deliveryStatus: template.deliveryStatus,
      deliveredAt: new Date(now - 4 * 24 * 60 * 60 * 1000),
      deliveryProofNote: template.deliveryProofNote,
      avsResult: template.avsResult,
      cvvResult: template.cvvResult,
      billingZipMatch: template.billingZipMatch,
      priorOrdersCount: template.priorOrdersCount,
      lineItemsSummary: template.lineItemsSummary,
      customerRef: template.buyerEmail,
      customerNotes: template.customerNotes,
      orderCreatedAt: new Date(now - 9 * 24 * 60 * 60 * 1000),
    },
  });

  await recordBuyerIncident({
    shop,
    rawIdentifier: template.buyerEmail,
    orderNumber: dynamicOrderNum,
    incidentType: "DISPUTE",
    amount: template.amount,
    totalOrdersHint: Math.max(2, template.priorOrdersCount + 1),
    signatureThreshold: policy.signatureThreshold,
  });

  return createdCase;
}

/**
 * 초기 온보딩 시 대시보드와 위험 감시 목록을 풍부하게 보여주는 샘플 방어 데이터 세트 로드
 */
export async function seedSampleDefenseWorkspace(shop: string) {
  const policy = await ensureShopPolicy(shop);
  const now = Date.now();

  const existingCases = await prisma.disputeCase.count({ where: { shop } });
  if (existingCases === 0) {
    for (let i = 0; i < SIMULATION_SCENARIOS.length; i++) {
      const s = SIMULATION_SCENARIOS[i];
      const isWonSample = i === 3;
      const isSubmittedSample = i === 2;

      await prisma.disputeCase.create({
        data: {
          shop,
          shopifyOrderId: `seed-${8810000 + i}`,
          shopifyDisputeId: `seed-dispute-${440000 + i}`,
          orderNumber: s.orderNumber,
          reason: s.reason,
          status: isWonSample
            ? "WON"
            : isSubmittedSample
              ? "SUBMITTED"
              : "NEEDS_RESPONSE",
          amount: s.amount,
          currency: policy.currency || "USD",
          dueDate: new Date(now + (i + 2) * 2 * 24 * 60 * 60 * 1000),
          carrier: s.carrier,
          trackingNumber: `${s.trackingPrefix}${821040 + i}`,
          deliveryStatus: s.deliveryStatus,
          deliveredAt: new Date(now - (i + 3) * 24 * 60 * 60 * 1000),
          deliveryProofNote: s.deliveryProofNote,
          avsResult: s.avsResult,
          cvvResult: s.cvvResult,
          billingZipMatch: s.billingZipMatch,
          priorOrdersCount: s.priorOrdersCount,
          lineItemsSummary: s.lineItemsSummary,
          customerRef: s.buyerEmail,
          customerNotes: s.customerNotes,
          orderCreatedAt: new Date(now - (i + 8) * 24 * 60 * 60 * 1000),
        },
      });
    }
  }

  await recordBuyerIncident({
    shop,
    rawIdentifier: "marcus.vance88@gmail.com",
    orderNumber: "#1094",
    incidentType: "DISPUTE",
    amount: 248.0,
    totalOrdersHint: 3,
    signatureThreshold: policy.signatureThreshold,
  });
  await recordBuyerIncident({
    shop,
    rawIdentifier: "marcus.vance88@gmail.com",
    orderNumber: "#1051",
    incidentType: "REFUND",
    amount: 164.0,
    totalOrdersHint: 3,
    signatureThreshold: policy.signatureThreshold,
  });
  await recordBuyerIncident({
    shop,
    rawIdentifier: "elena.rostova@outlook.com",
    orderNumber: "#1089",
    incidentType: "REFUND",
    amount: 179.5,
    totalOrdersHint: 3,
    signatureThreshold: policy.signatureThreshold,
  });
  await recordBuyerIncident({
    shop,
    rawIdentifier: "elena.rostova@outlook.com",
    orderNumber: "#1062",
    incidentType: "REFUND",
    amount: 142.0,
    totalOrdersHint: 3,
    signatureThreshold: policy.signatureThreshold,
  });
}

/**
 * 실제 Shopify 주문 케이스 및 수동 등록 케이스는 100% 보존하면서,
 * 시뮬레이션/샘플 케이스와 샘플 감시 목록 해시만 깔끔하게 제거합니다.
 */
export async function clearSimulatedWorkspaceData(shop: string): Promise<{
  clearedDisputes: number;
  clearedWatchlist: number;
}> {
  const allCases = await prisma.disputeCase.findMany({
    where: { shop },
    select: { id: true, shopifyOrderId: true },
  });
  const simCaseIds = allCases
    .filter((c) => isSimulatedDisputeOrderId(c.shopifyOrderId))
    .map((c) => c.id);

  let clearedDisputes = 0;
  if (simCaseIds.length > 0) {
    const delCases = await prisma.disputeCase.deleteMany({
      where: { id: { in: simCaseIds }, shop },
    });
    clearedDisputes = delCases.count;
  }

  const simCustomerKeys = SIMULATED_SAMPLE_EMAILS.map((email) =>
    hashCustomerKey(shop, email)
  );
  const delRisk = await prisma.riskCustomer.deleteMany({
    where: {
      shop,
      customerKey: { in: simCustomerKeys },
    },
  });

  return {
    clearedDisputes,
    clearedWatchlist: delRisk.count,
  };
}
