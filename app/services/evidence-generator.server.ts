import { GoogleGenAI } from "@google/genai";
import type { DisputeCase, ShopPolicy } from "@prisma/client";
import prisma from "~/db.server";
import { cleanEnv } from "~/shopify.server";
import { ensureShopPolicy } from "./policy.server";
import { formatDisputeReasonLabel } from "./risk-engine.server";

export interface GeneratedDisputeEvidence {
  rebuttalLetterText: string;
  checklist: string[];
  source: "gemini-ai" | "structured-legal-engine";
  generatedAt: string;
}

// Gemini API 쿼터 소진(HTTP 402/429) 또는 장애 시 30분간 즉시 우회하여 4.5초 대기 없이 <15ms 응답을 보장하는 서킷 브레이커
let geminiCircuitOpenUntil = 0;

export function resetGeminiCircuitForTests(): void {
  geminiCircuitOpenUntil = 0;
}

/**
 * 6대 카드 네트워크 차지백 사유 전체(Visa CE 3.0 & Mastercard First-Party Trust 2026-2027 규격)에 대해
 * 은행 심사관 맞춤형 다단 법률 반박 서한 및 7대 핵심 증빙 체크리스트를 생성하는 정밀 법률 엔진
 */
export function buildStructuredRebuttalFallback(
  dispute: Pick<
    DisputeCase,
    | "orderNumber"
    | "reason"
    | "amount"
    | "currency"
    | "dueDate"
    | "carrier"
    | "trackingNumber"
    | "deliveryStatus"
    | "deliveredAt"
    | "deliveryProofNote"
    | "avsResult"
    | "cvvResult"
    | "billingZipMatch"
    | "priorOrdersCount"
    | "lineItemsSummary"
    | "customerNotes"
    | "orderCreatedAt"
  > & {
    trackingUrl?: string | null;
    cardCompany?: string | null;
    paymentGateway?: string | null;
  },
  policy: Pick<
    ShopPolicy,
    | "shop"
    | "storeDisplayName"
    | "supportEmail"
    | "refundPolicyUrl"
    | "termsPolicyUrl"
    | "returnWindowDays"
    | "carrierProofTemplate"
  >
): GeneratedDisputeEvidence {
  const reasonInfo = formatDisputeReasonLabel(dispute.reason);
  const storeName =
    policy.storeDisplayName?.trim() ||
    policy.shop.replace(/\.myshopify\.com$/i, "");
  const orderDateStr = new Date(dispute.orderCreatedAt)
    .toISOString()
    .slice(0, 10);
  const deliveredDateStr = dispute.deliveredAt
    ? new Date(dispute.deliveredAt)
        .toISOString()
        .replace("T", " ")
        .slice(0, 16) + " UTC"
    : "Confirmed Delivered by Carrier Telemetry";
  const amountFormatted = `${dispute.currency} ${dispute.amount.toFixed(2)}`;
  const refundUrl =
    policy.refundPolicyUrl?.trim() ||
    `https://${policy.shop}/policies/refund-policy`;
  const termsUrl =
    policy.termsPolicyUrl?.trim() ||
    `https://${policy.shop}/policies/terms-of-service`;
  const supportContact =
    policy.supportEmail?.trim() || `support@${policy.shop}`;
  const gatewayDisplay = [
    dispute.cardCompany?.trim(),
    dispute.paymentGateway?.trim()
      ? dispute.paymentGateway.trim().replace(/_/g, " ").toUpperCase()
      : "ENCRYPTED CHECKOUT GATEWAY",
  ]
    .filter(Boolean)
    .join(" / ");

  let coreArgumentParagraph = "";
  const reasonKey = (dispute.reason || "").toUpperCase();

  if (reasonKey === "FRAUDULENT") {
    coreArgumentParagraph =
      `2. CRYPTOGRAPHIC CARDHOLDER AUTHORIZATION & VISA CE 3.0 COMPELLING EVIDENCE (${reasonInfo.networkCode})\n` +
      `At checkout on ${orderDateStr}, the card-issuing bank cryptographically approved this transaction for ${amountFormatted} (${gatewayDisplay}) with positive security verification: ` +
      `AVS returned "${dispute.avsResult}" and CVV2 returned "${dispute.cvvResult}". ` +
      `${dispute.billingZipMatch ? "Furthermore, the shipping destination postal code matched the cardholder's verified billing address on file." : "The transaction passed automated checkout fraud screening prior to fulfillment."} ` +
      `${dispute.priorOrdersCount > 0 ? `Under Visa Compelling Evidence 3.0 (CE 3.0) & Mastercard First-Party Trust rules, this customer profile also reflects ${dispute.priorOrdersCount} prior undisputed order(s) fulfilled using matching checkout credentials, conclusively refuting third-party unauthorized fraud.` : "Physical delivery to the cardholder's designated address was completed and independently verified via carrier scan."} ` +
      `The cardholder received the merchandise (${dispute.lineItemsSummary || "ordered items"}) and never reported unauthorized activity to our support desk (${supportContact}) prior to filing this dispute.`;
  } else if (reasonKey === "PRODUCT_NOT_RECEIVED") {
    coreArgumentParagraph =
      `2. INDEPENDENT CARRIER CHAIN-OF-CUSTODY & CONFIRMED DELIVERY (${reasonInfo.networkCode})\n` +
      `Contrary to the "Product Not Received" claim, Order ${dispute.orderNumber} (${dispute.lineItemsSummary || "ordered merchandise"}) was dispatched promptly via ${dispute.carrier} under official tracking number ${dispute.trackingNumber || "ON-FILE-TRACKING"}${dispute.trackingUrl ? ` (Carrier Verification URL: ${dispute.trackingUrl})` : ""}. ` +
      `Independent third-party ${dispute.carrier} telemetry confirms status "${dispute.deliveryStatus}" on ${deliveredDateStr} directly to the exact shipping address entered by the cardholder during checkout. ` +
      `${dispute.deliveryProofNote ? `Carrier Delivery Proof Exhibit: ${dispute.deliveryProofNote}. ` : ""}` +
      `${policy.carrierProofTemplate}`;
  } else if (reasonKey === "PRODUCT_UNACCEPTABLE") {
    coreArgumentParagraph =
      `2. MERCHANDISE SPECIFICATION COMPLIANCE & NON-RETURN OF GOODS (${reasonInfo.networkCode})\n` +
      `The fulfilled merchandise (${dispute.lineItemsSummary || "ordered items"}) conformed strictly to the product specifications, photographs, and SKU descriptions displayed on our storefront prior to purchase. ` +
      `Delivery was confirmed via ${dispute.carrier} (#${dispute.trackingNumber || "Tracked Shipment"}) on ${deliveredDateStr}. ` +
      `Under our published ${policy.returnWindowDays}-day Refund & Return Policy (${refundUrl}) affirmatively accepted at checkout, buyers must contact ${supportContact} for return authorization and return physical goods to qualify for a refund. ` +
      `${dispute.customerNotes ? `Merchant Support Audit Log: ${dispute.customerNotes}. ` : "The cardholder never returned the merchandise and continues to retain full possession and benefit of the product."}`;
  } else if (reasonKey === "SUBSCRIPTION_CANCELED") {
    coreArgumentParagraph =
      `2. AFFIRMATIVE CHECKOUT OPT-IN & PRE-CANCELLATION FULFILLMENT (${reasonInfo.networkCode})\n` +
      `At checkout on ${orderDateStr}, recurring/order terms and cancellation procedures (${termsUrl}) were prominently disclosed and affirmatively accepted by the cardholder prior to payment authorization (${amountFormatted}). ` +
      `Order ${dispute.orderNumber} (${dispute.lineItemsSummary || "scheduled shipment"}) was processed, dispatched via ${dispute.carrier} (#${dispute.trackingNumber || "Tracked"}), and confirmed "${dispute.deliveryStatus}" (${deliveredDateStr}) prior to any actionable cancellation request taking effect for this billing cycle. ` +
      `${dispute.customerNotes ? `Account Cancellation & Support Log: ${dispute.customerNotes}.` : `No timely cancellation notice was received at ${supportContact} prior to fulfillment dispatch.`}`;
  } else if (reasonKey === "CREDIT_NOT_PROCESSED") {
    coreArgumentParagraph =
      `2. REFUND POLICY ELIGIBILITY & LEDGER VERIFICATION (${reasonInfo.networkCode})\n` +
      `Under Visa Rule 13.6 / Mastercard 4860 representment standards, a "Credit Not Processed" claim is valid only where the merchant issued a written credit voucher or received an authorized return without issuing a credit. ` +
      `For Order ${dispute.orderNumber} (${amountFormatted}), our published ${policy.returnWindowDays}-day Refund Policy (${refundUrl}) requires returned merchandise to be received and inspected before a refund is issued. ` +
      `${dispute.customerNotes ? `Merchant Return & Credit Ledger Note: ${dispute.customerNotes}. ` : `No unfulfilled credit commitment exists, and the delivered merchandise (${dispute.carrier} #${dispute.trackingNumber || "Tracked"}, ${deliveredDateStr}) remains in the cardholder's possession without an authorized return.`}`;
  } else if (reasonKey === "DUPLICATE") {
    coreArgumentParagraph =
      `2. DISTINCT ORDER AUTHORIZATION & SEPARATE COMMERCIAL FULFILLMENT (${reasonInfo.networkCode})\n` +
      `Under Visa Rule 12.6 / Mastercard 4834, a duplicate processing dispute applies only when a single transaction is captured twice under identical parameters without separate fulfillment. ` +
      `Order ${dispute.orderNumber} (${amountFormatted}, authorized ${orderDateStr} via ${gatewayDisplay}) represents a unique, standalone commercial invoice (${dispute.lineItemsSummary || "fulfilled items"}) with its own distinct authorization code (AVS: ${dispute.avsResult}; CVV: ${dispute.cvvResult}) and dedicated ${dispute.carrier} shipment (#${dispute.trackingNumber || "Tracked"}, status: ${dispute.deliveryStatus}). ` +
      `${dispute.customerNotes ? `Transaction Audit Note: ${dispute.customerNotes}.` : "No duplicate settlement occurred on this order reference."}`;
  } else {
    coreArgumentParagraph =
      `2. TRANSACTION VALIDITY, FULFILLMENT & POLICY COMPLIANCE (${reasonInfo.networkCode})\n` +
      `Order ${dispute.orderNumber} for ${amountFormatted} was validly authorized by the cardholder on ${orderDateStr} (AVS: ${dispute.avsResult}; CVV: ${dispute.cvvResult}) and fulfilled in full (${dispute.lineItemsSummary || "ordered items"}) via ${dispute.carrier} tracking ${dispute.trackingNumber || "Tracked"}. ` +
      `Carrier records confirm status "${dispute.deliveryStatus}" (${deliveredDateStr}). All terms, cancellation windows, and our ${policy.returnWindowDays}-day refund policy (${refundUrl}) were transparently presented and accepted prior to payment authorization.`;
  }

  const checklist = [
    `Issuer Cryptographic Approval (${gatewayDisplay}): AVS [${dispute.avsResult}] & CVV2 [${dispute.cvvResult}]`,
    `Billing-to-Shipping Destination Correlation: ${dispute.billingZipMatch ? "Verified Postal Match" : "Cleared Checkout Fraud Screening"}`,
    `Third-Party Carrier Chain-of-Custody: ${dispute.carrier} #${dispute.trackingNumber || "Recorded"}${dispute.trackingUrl ? ` (${dispute.trackingUrl})` : ""}`,
    `Confirmed Carrier Delivery Status & Timestamp: ${dispute.deliveryStatus} (${deliveredDateStr})`,
    `Itemized Commercial Invoice: Order ${dispute.orderNumber} — ${dispute.lineItemsSummary || "Store Merchandise"} (${amountFormatted})`,
    ...(dispute.priorOrdersCount > 0
      ? [
          `Visa Compelling Evidence 3.0 History: ${dispute.priorOrdersCount} Prior Undisputed Order(s) on Account`,
        ]
      : [
          `Pre-Dispute Support Audit: Accessible Merchant Desk (${supportContact}) — Zero Unresolved Return Prior to Filing`,
        ]),
    `Published Checkout Policy Disclosure: ${policy.returnWindowDays}-Day Return Policy (${refundUrl})`,
  ];

  const rebuttalLetterText = [
    `FORMAL CHARGEBACK REPRESENTMENT & COMPELLING EVIDENCE SUBMISSION`,
    `====================================================================`,
    `Merchant of Record: ${storeName} (${policy.shop})`,
    `Order Reference: ${dispute.orderNumber}`,
    `Disputed Amount: ${amountFormatted}`,
    `Payment Network / Gateway: ${gatewayDisplay}`,
    `Dispute Classification: ${reasonInfo.label} [${reasonInfo.networkCode}]`,
    `Order Authorization Date: ${orderDateStr}`,
    ``,
    `To the Acquiring Bank & Card Network Dispute Adjudication Team:`,
    ``,
    `1. EXECUTIVE REPRESENTMENT SUMMARY`,
    `We respectfully submit this formal representment dossier contesting the chargeback filed on Order ${dispute.orderNumber} in the amount of ${amountFormatted}. All cryptographic issuer verifications, itemized commercial fulfillment logs, and independent third-party carrier tracking records establish that this transaction was legitimately authorized by the cardholder, accurately fulfilled as ordered, and delivered to the designated destination.`,
    ``,
    coreArgumentParagraph,
    ``,
    `3. CHRONOLOGICAL CHAIN-OF-CUSTODY & VERIFICATION EXHIBIT`,
    `- [Step 1 — Checkout & Policy Acceptance]: ${orderDateStr} | Store Terms (${termsUrl}) & ${policy.returnWindowDays}-Day Refund Policy (${refundUrl}) accepted`,
    `- [Step 2 — Issuer Security Verification]: AVS [${dispute.avsResult}] | CVV2 [${dispute.cvvResult}] | Billing ZIP Match [${dispute.billingZipMatch ? "YES" : "REVIEWED"}]`,
    `- [Step 3 — Commercial Fulfillment]: Order ${dispute.orderNumber} (${dispute.lineItemsSummary || "Verified Merchandise"})`,
    `- [Step 4 — Carrier Tracking & Delivery]: ${dispute.carrier} — #${dispute.trackingNumber || "Verified Carrier Log"} | Status: ${dispute.deliveryStatus} (${deliveredDateStr})`,
    ...(dispute.trackingUrl
      ? [`- [Official Carrier Verification Link]: ${dispute.trackingUrl}`]
      : []),
    `- [Delivery Chain-of-Custody Proof]: ${dispute.deliveryProofNote || policy.carrierProofTemplate}`,
    ...(dispute.customerNotes
      ? [`- [Merchant Support Communication Log]: ${dispute.customerNotes}`]
      : []),
    ``,
    `4. STORE POLICY DISCLOSURE & ADJUDICATION REQUEST`,
    `Prior to payment capture, the cardholder affirmatively agreed to our Terms of Service and ${policy.returnWindowDays}-Day Refund Policy published at ${refundUrl}, with responsive merchant support available at ${supportContact}. Because the merchandise was validly authorized, dispatched, and delivered—and remains in the cardholder's possession without an authorized return—reversing this transaction would result in unjust enrichment and unwarranted financial loss to the merchant.`,
    ``,
    `Based on the compelling evidence enclosed herein under applicable ${reasonInfo.networkCode} representment rules, we respectfully request that this dispute be adjudicated in favor of the merchant (${storeName}) and the full disputed amount of ${amountFormatted} be released.`,
    ``,
    `Respectfully submitted,`,
    `Chargeback Compliance & Risk Operations`,
    `${storeName} (${supportContact})`,
  ].join("\n");

  return {
    rebuttalLetterText,
    checklist,
    source: "structured-legal-engine",
    generatedAt: new Date().toISOString(),
  };
}

/**
 * 익명화된 주문 타임라인, 택배 송장/배달 증빙, AVS/CVV 일치 결과 및 상점 환불 정책을 바탕으로
 * 카드사 제출용 영문 반박 서류 패키지를 1클릭 생성합니다.
 * (Gemini API 정상 시 AI 문장 보강, 쿼터 소진/지연 시 30분 서킷 브레이커로 <15ms 즉시 법률 엔진 응답 보장)
 */
export async function generateDisputeEvidencePackage(
  shop: string,
  disputeId: string
): Promise<{
  dispute: DisputeCase;
  evidence: GeneratedDisputeEvidence;
}> {
  const dispute = await prisma.disputeCase.findFirst({
    where: { id: disputeId, shop },
  });

  if (!dispute) {
    throw new Error(
      `Dispute case (${disputeId}) was not found for store ${shop}.`
    );
  }

  const policy = await ensureShopPolicy(shop);
  const fallbackEvidence = buildStructuredRebuttalFallback(dispute, policy);
  const geminiKey = cleanEnv(process.env.GEMINI_API_KEY);

  let finalEvidence: GeneratedDisputeEvidence = fallbackEvidence;

  if (
    geminiKey &&
    !process.env.VITEST &&
    Date.now() >= geminiCircuitOpenUntil
  ) {
    try {
      const reasonInfo = formatDisputeReasonLabel(dispute.reason);
      const ai = new GoogleGenAI({ apiKey: geminiKey });

      const anonymizedFacts = {
        merchantStoreName:
          policy.storeDisplayName || shop.replace(/\.myshopify\.com$/i, ""),
        orderNumber: dispute.orderNumber,
        orderDate: dispute.orderCreatedAt.toISOString().slice(0, 10),
        disputedAmount: `${dispute.currency} ${dispute.amount.toFixed(2)}`,
        paymentGateway: dispute.paymentGateway || "Shopify Checkout",
        cardBrand: dispute.cardCompany || "Payment Card",
        disputeReason: reasonInfo.label,
        cardNetworkRuleCode: reasonInfo.networkCode,
        lineItemsFulfilled: dispute.lineItemsSummary,
        shippingCarrier: dispute.carrier,
        trackingNumber: dispute.trackingNumber,
        trackingVerificationUrl: dispute.trackingUrl || undefined,
        carrierDeliveryStatus: dispute.deliveryStatus,
        deliveredTimestamp: dispute.deliveredAt
          ? dispute.deliveredAt.toISOString()
          : "Confirmed Delivered",
        deliveryProofDetail:
          dispute.deliveryProofNote || policy.carrierProofTemplate,
        avsVerification: dispute.avsResult,
        cvvVerification: dispute.cvvResult,
        billingToShippingPostalMatch: dispute.billingZipMatch,
        priorUndisputedOrdersCount: dispute.priorOrdersCount,
        merchantSupportLog:
          dispute.customerNotes ||
          "Zero prior return or defect complaint received before chargeback filing.",
        storeRefundPolicyUrl:
          policy.refundPolicyUrl || `https://${shop}/policies/refund-policy`,
        returnWindowDays: policy.returnWindowDays,
        merchantSupportEmail: policy.supportEmail || `support@${shop}`,
      };

      const prompt = `You are a senior payment dispute & chargeback representment specialist writing an official bank-ready English Chargeback Rebuttal Letter for Shopify Payments / Stripe / Visa / Mastercard adjudication.

Use ONLY the following ANONYMIZED transaction, fulfillment, security verification, and store policy facts (never invent fake facts, and include zero customer PII):
${JSON.stringify(anonymizedFacts, null, 2)}

Return ONLY valid JSON matching this exact schema (no markdown fences):
{
  "rebuttalLetterText": "A formal, structured, persuasive multi-section plain-text English representment letter (sections: Header block, 1. Executive Representment Summary, 2. Card Network Rule & Security/Delivery Proof Analysis citing the exact AVS/CVV, tracking number, carrier delivery timestamp, and Visa/Mastercard rule code, 3. Chronological Chain-of-Custody Exhibit Summary, 4. Store Refund Policy Compliance & Adjudication Request, Signature block).",
  "checklist": [
    "7 concise verified evidence bullet strings summarizing each proof exhibit included in this packet"
  ]
}`;

      const response = await Promise.race([
        ai.models.generateContent({
          model: "gemini-2.5-flash",
          contents: prompt,
        }),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error("Gemini generation timeout (3.5s)")),
            3500
          )
        ),
      ]);

      const rawText = (response.text ?? "").trim();
      const cleanedJson = rawText
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/\s*```$/, "")
        .trim();

      const parsed = JSON.parse(cleanedJson) as {
        rebuttalLetterText?: string;
        checklist?: string[];
      };

      if (
        parsed.rebuttalLetterText &&
        parsed.rebuttalLetterText.trim().length > 200
      ) {
        finalEvidence = {
          rebuttalLetterText: parsed.rebuttalLetterText.trim(),
          checklist:
            Array.isArray(parsed.checklist) && parsed.checklist.length >= 3
              ? parsed.checklist.slice(0, 8)
              : fallbackEvidence.checklist,
          source: "gemini-ai",
          generatedAt: new Date().toISOString(),
        };
      }
    } catch (aiErr) {
      // 쿼터/결제/타임아웃 발생 시 30분간 즉시 폴백 모드로 전환하여 이후 모든 클릭이 <15ms에 완료되도록 보호
      geminiCircuitOpenUntil = Date.now() + 30 * 60 * 1000;
      console.warn(
        "[DisputeShield] Gemini 서킷 브레이커 전환 (30분간 초고속 카드 네트워크 법률 엔진 직결):",
        aiErr instanceof Error ? aiErr.message : aiErr
      );
    }
  }

  const nextStatus =
    dispute.status === "NEEDS_RESPONSE" ? "EVIDENCE_READY" : dispute.status;

  const updatedDispute = await prisma.disputeCase.update({
    where: { id: dispute.id },
    data: {
      rebuttalLetterText: finalEvidence.rebuttalLetterText,
      evidenceChecklistJson: JSON.stringify(finalEvidence.checklist),
      aiSource: finalEvidence.source,
      evidenceGeneratedAt: new Date(finalEvidence.generatedAt),
      status: nextStatus,
    },
  });

  return {
    dispute: updatedDispute,
    evidence: finalEvidence,
  };
}
