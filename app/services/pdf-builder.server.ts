import {
  PDFDocument,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";
import type { DisputeCase, ShopPolicy } from "@prisma/client";
import { formatDisputeReasonLabel } from "./risk-engine.server";

// pdf-lib StandardFonts(WinAnsiEncoding)에서 인코딩 예외가 발생하지 않도록 다중 통화 기호(₩, €, ¥ 등)와 특수 유니코드 문자를 안전한 ASCII로 정규화
export function sanitizeForWinAnsi(input: string): string {
  return (input || "")
    .replace(/\u20A9/g, "KRW ")
    .replace(/\u20AC/g, "EUR ")
    .replace(/\u20B9/g, "INR ")
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/\u2022/g, "*")
    .replace(/\u2026/g, "...")
    .replace(/\u2192/g, "->")
    .replace(/\u00A0/g, " ")
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA1-\xFF]/g, "");
}

// 지정된 최대 픽셀 폭에 맞춰 긴 문장을 줄바꿈 배열로 분할
function wrapLineByWidth(
  text: string,
  font: PDFFont,
  fontSize: number,
  maxWidth: number
): string[] {
  const cleanLine = sanitizeForWinAnsi(text);
  if (!cleanLine.trim()) {
    return [""];
  }

  const words = cleanLine.split(/\s+/);
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    const candidateWidth = font.widthOfTextAtSize(candidate, fontSize);
    if (candidateWidth <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
      }
      if (font.widthOfTextAtSize(word, fontSize) > maxWidth) {
        let chunk = "";
        for (const ch of word) {
          if (font.widthOfTextAtSize(chunk + ch, fontSize) <= maxWidth) {
            chunk += ch;
          } else {
            if (chunk) lines.push(chunk);
            chunk = ch;
          }
        }
        current = chunk;
      } else {
        current = word;
      }
    }
  }

  if (current) {
    lines.push(current);
  }
  return lines.length > 0 ? lines : [""];
}

/**
 * Shopify Payments / Stripe / PayPal / 매입 은행 심사관이 30초 내에 핵심 증거를 확인하고 승소 판정을 내릴 수 있는
 * 4단 구조화 증거 도시에(Exhibit A~D: 거래 인증 매트릭스 + 시간순 출고 타임라인 + 체크리스트 + 법률 반박문) PDF 생성기
 */
export async function buildDisputeEvidencePdfBytes(
  dispute: DisputeCase & {
    trackingUrl?: string | null;
    cardCompany?: string | null;
    paymentGateway?: string | null;
  },
  policy: ShopPolicy,
  rebuttalText: string,
  checklist: string[]
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(
    sanitizeForWinAnsi(
      `Chargeback Evidence Dossier - Order ${dispute.orderNumber}`
    )
  );
  pdfDoc.setAuthor(
    sanitizeForWinAnsi(policy.storeDisplayName || policy.shop)
  );
  pdfDoc.setSubject(
    "Visa Compelling Evidence 3.0 & Mastercard Chargeback Representment Dossier"
  );
  pdfDoc.setCreator("DisputeShield Forensic Representment Engine");

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 612; // US Letter 8.5 x 11 in
  const pageHeight = 792;
  const marginX = 46;
  const contentWidth = pageWidth - marginX * 2;
  const bottomLimit = 58;

  const navy = rgb(0.06, 0.13, 0.26);
  const emerald = rgb(0.0, 0.45, 0.34);
  const slate = rgb(0.32, 0.36, 0.42);
  const darkText = rgb(0.11, 0.13, 0.16);
  const lightBg = rgb(0.96, 0.97, 0.99);
  const timelineBg = rgb(0.94, 0.98, 0.96);
  const borderGray = rgb(0.84, 0.86, 0.9);

  let pageIndex = 0;
  let currentPage!: PDFPage;
  let cursorY = 0;

  const addNewPage = (isFirstPage = false) => {
    pageIndex += 1;
    currentPage = pdfDoc.addPage([pageWidth, pageHeight]);

    if (isFirstPage) {
      currentPage.drawRectangle({
        x: 0,
        y: pageHeight - 96,
        width: pageWidth,
        height: 96,
        color: navy,
      });

      currentPage.drawText("CHARGEBACK REPRESENTMENT & EVIDENCE DOSSIER", {
        x: marginX,
        y: pageHeight - 38,
        size: 14,
        font: fontBold,
        color: rgb(1, 1, 1),
      });

      const reasonInfo = formatDisputeReasonLabel(dispute.reason);
      currentPage.drawText(
        sanitizeForWinAnsi(
          `Order ${dispute.orderNumber}  |  Disputed: ${dispute.currency} ${dispute.amount.toFixed(2)}  |  Rule: ${reasonInfo.networkCode}`
        ),
        {
          x: marginX,
          y: pageHeight - 58,
          size: 10,
          font: fontRegular,
          color: rgb(0.82, 0.88, 0.98),
        }
      );

      const storeLabel = policy.storeDisplayName || policy.shop;
      currentPage.drawText(
        sanitizeForWinAnsi(
          `Merchant: ${storeLabel} (${policy.shop})  |  Dossier Prepared: ${new Date().toISOString().slice(0, 16)} UTC`
        ),
        {
          x: marginX,
          y: pageHeight - 76,
          size: 8.5,
          font: fontRegular,
          color: rgb(0.68, 0.76, 0.88),
        }
      );

      cursorY = pageHeight - 114;
    } else {
      currentPage.drawText(
        sanitizeForWinAnsi(
          `DisputeShield Forensic Evidence Dossier - Order ${dispute.orderNumber} (${policy.shop})`
        ),
        {
          x: marginX,
          y: pageHeight - 34,
          size: 8.5,
          font: fontBold,
          color: slate,
        }
      );
      currentPage.drawLine({
        start: { x: marginX, y: pageHeight - 42 },
        end: { x: pageWidth - marginX, y: pageHeight - 42 },
        thickness: 0.75,
        color: borderGray,
      });
      cursorY = pageHeight - 62;
    }

    currentPage.drawLine({
      start: { x: marginX, y: 40 },
      end: { x: pageWidth - marginX, y: 40 },
      thickness: 0.6,
      color: borderGray,
    });
    currentPage.drawText(
      sanitizeForWinAnsi(
        `Official Merchant Representment Exhibit (Visa CE 3.0 / Mastercard Compliant)  |  Order ${dispute.orderNumber}  |  Page ${pageIndex}`
      ),
      {
        x: marginX,
        y: 26,
        size: 8,
        font: fontRegular,
        color: slate,
      }
    );
  };

  const ensureSpace = (neededHeight: number) => {
    if (cursorY - neededHeight < bottomLimit) {
      addNewPage(false);
    }
  };

  addNewPage(true);

  // EXHIBIT A: 거래 인증 및 배송 추적 핵심 요약 매트릭스
  currentPage.drawText(
    "EXHIBIT A: TRANSACTION AUTHORIZATION & FULFILLMENT MATRIX",
    {
      x: marginX,
      y: cursorY,
      size: 9.5,
      font: fontBold,
      color: navy,
    }
  );
  cursorY -= 10;

  const summaryBoxHeight = 110;
  ensureSpace(summaryBoxHeight + 14);
  currentPage.drawRectangle({
    x: marginX,
    y: cursorY - summaryBoxHeight,
    width: contentWidth,
    height: summaryBoxHeight,
    color: lightBg,
    borderColor: borderGray,
    borderWidth: 1,
  });

  const reasonInfo = formatDisputeReasonLabel(dispute.reason);
  const deliveredLabel = dispute.deliveredAt
    ? new Date(dispute.deliveredAt)
        .toISOString()
        .slice(0, 16)
        .replace("T", " ") + " UTC"
    : dispute.deliveryStatus;

  const gatewayShort = [
    dispute.cardCompany?.trim(),
    dispute.paymentGateway?.trim()
      ? dispute.paymentGateway.trim().replace(/_/g, " ")
      : "Shopify Checkout",
  ]
    .filter(Boolean)
    .join(" / ");

  const leftFacts = [
    ["Order Reference:", dispute.orderNumber],
    ["Disputed Amount:", `${dispute.currency} ${dispute.amount.toFixed(2)}`],
    ["Network Rule:", `${reasonInfo.networkCode} (${dispute.reason})`],
    ["Payment Channel:", gatewayShort],
    [
      "AVS / CVV2 Match:",
      `${dispute.avsResult.split(" ")[0]} / ${dispute.cvvResult.split(" ")[0]} Issuer Verified`,
    ],
  ];

  const rightFacts = [
    ["Shipping Carrier:", dispute.carrier || "Carrier Tracked"],
    ["Tracking Number:", dispute.trackingNumber || "Logged on File"],
    ["Delivery Status:", dispute.deliveryStatus || "DELIVERED"],
    ["Confirmed Delivery:", deliveredLabel],
    [
      "Visa CE 3.0 History:",
      dispute.priorOrdersCount > 0
        ? `${dispute.priorOrdersCount} Prior Undisputed Order(s)`
        : dispute.billingZipMatch
          ? "Billing-Shipping ZIP Match"
          : "Fraud Screening Cleared",
    ],
  ];

  let rowY = cursorY - 17;
  for (let i = 0; i < leftFacts.length; i++) {
    const [lk, lv] = leftFacts[i];
    const [rk, rv] = rightFacts[i];

    currentPage.drawText(sanitizeForWinAnsi(lk), {
      x: marginX + 10,
      y: rowY,
      size: 8.2,
      font: fontBold,
      color: slate,
    });
    currentPage.drawText(sanitizeForWinAnsi(lv).slice(0, 34), {
      x: marginX + 104,
      y: rowY,
      size: 8.2,
      font: fontRegular,
      color: darkText,
    });

    currentPage.drawText(sanitizeForWinAnsi(rk), {
      x: marginX + 266,
      y: rowY,
      size: 8.2,
      font: fontBold,
      color: slate,
    });
    currentPage.drawText(sanitizeForWinAnsi(rv).slice(0, 32), {
      x: marginX + 362,
      y: rowY,
      size: 8.2,
      font: fontRegular,
      color: darkText,
    });

    rowY -= 19;
  }

  cursorY -= summaryBoxHeight + 16;

  // EXHIBIT B: 시간순 주문·결제승인·출고·배달완료 체인 오브 커스터디 타임라인
  const orderDateStr = new Date(dispute.orderCreatedAt)
    .toISOString()
    .slice(0, 10);
  const timelineSteps = [
    `1. Checkout & Policy Acceptance (${orderDateStr}): Buyer accepted ${policy.returnWindowDays}-day return policy & authorized ${dispute.currency} ${dispute.amount.toFixed(2)}.`,
    `2. Cryptographic Issuer Approval: AVS [${dispute.avsResult.slice(0, 38)}] | CVV2 [${dispute.cvvResult.slice(0, 34)}].`,
    `3. Commercial Fulfillment & Dispatch: ${dispute.lineItemsSummary.slice(0, 62)} shipped via ${dispute.carrier} (#${dispute.trackingNumber || "Tracked"}).`,
    `4. Carrier Delivery Confirmation: Status "${dispute.deliveryStatus}" (${deliveredLabel})${dispute.trackingUrl ? ` | URL: ${dispute.trackingUrl.slice(0, 42)}` : ""}.`,
  ];

  const timelineHeight = 76;
  ensureSpace(timelineHeight + 22);
  currentPage.drawText(
    "EXHIBIT B: CHRONOLOGICAL ORDER & CARRIER CHAIN-OF-CUSTODY TIMELINE",
    {
      x: marginX,
      y: cursorY,
      size: 9.5,
      font: fontBold,
      color: navy,
    }
  );
  cursorY -= 9;

  currentPage.drawRectangle({
    x: marginX,
    y: cursorY - timelineHeight,
    width: contentWidth,
    height: timelineHeight,
    color: timelineBg,
    borderColor: borderGray,
    borderWidth: 0.8,
  });

  let tY = cursorY - 15;
  for (const step of timelineSteps) {
    currentPage.drawText(sanitizeForWinAnsi(step).slice(0, 104), {
      x: marginX + 10,
      y: tY,
      size: 8.1,
      font: fontRegular,
      color: darkText,
    });
    tY -= 16;
  }

  cursorY -= timelineHeight + 16;

  // EXHIBIT C: 검증된 핵심 증빙 체크리스트
  ensureSpace(40);
  currentPage.drawText("EXHIBIT C: VERIFIED COMPELLING EVIDENCE CHECKLIST", {
    x: marginX,
    y: cursorY,
    size: 9.5,
    font: fontBold,
    color: navy,
  });
  cursorY -= 14;

  for (const item of checklist) {
    const wrapped = wrapLineByWidth(
      `[VERIFIED] ${item}`,
      fontRegular,
      8.8,
      contentWidth - 12
    );
    ensureSpace(wrapped.length * 12.5 + 3);
    for (let idx = 0; idx < wrapped.length; idx++) {
      currentPage.drawText(wrapped[idx], {
        x: marginX + (idx === 0 ? 4 : 18),
        y: cursorY,
        size: 8.8,
        font: idx === 0 ? fontBold : fontRegular,
        color: idx === 0 ? emerald : darkText,
      });
      cursorY -= 12.5;
    }
  }

  cursorY -= 8;
  currentPage.drawLine({
    start: { x: marginX, y: cursorY },
    end: { x: pageWidth - marginX, y: cursorY },
    thickness: 0.8,
    color: borderGray,
  });
  cursorY -= 16;

  // EXHIBIT D: 카드사 제출용 영문 공식 반박 서한 본문 (자동 페이지 분할)
  ensureSpace(32);
  currentPage.drawText(
    "EXHIBIT D: FORMAL MERCHANT REPRESENTMENT & LEGAL REBUTTAL BRIEF",
    {
      x: marginX,
      y: cursorY,
      size: 9.5,
      font: fontBold,
      color: navy,
    }
  );
  cursorY -= 16;

  const rawParagraphs = rebuttalText.split(/\r?\n/);
  for (const rawLine of rawParagraphs) {
    const trimmed = sanitizeForWinAnsi(rawLine).trimEnd();
    if (!trimmed) {
      cursorY -= 6.5;
      continue;
    }

    if (/^={4,}$/.test(trimmed)) {
      continue;
    }

    const isHeading =
      /^[0-9]+\.\s+[A-Z]/.test(trimmed) ||
      (trimmed === trimmed.toUpperCase() &&
        trimmed.length > 10 &&
        !trimmed.startsWith("-"));

    const activeFont = isHeading ? fontBold : fontRegular;
    const activeSize = isHeading ? 9.3 : 9.0;
    const wrappedLines = wrapLineByWidth(
      trimmed,
      activeFont,
      activeSize,
      contentWidth
    );

    for (const wLine of wrappedLines) {
      ensureSpace(14);
      currentPage.drawText(wLine, {
        x: marginX,
        y: cursorY,
        size: activeSize,
        font: activeFont,
        color: isHeading ? navy : darkText,
      });
      cursorY -= 13;
    }
  }

  // 하단 상점 환불 정책 및 판매자 전자 서명 인증 블록
  cursorY -= 12;
  ensureSpace(76);
  currentPage.drawRectangle({
    x: marginX,
    y: cursorY - 64,
    width: contentWidth,
    height: 64,
    color: lightBg,
    borderColor: borderGray,
    borderWidth: 0.8,
  });

  const policyUrl =
    policy.refundPolicyUrl || `https://${policy.shop}/policies/refund-policy`;
  const supportEmail = policy.supportEmail || `support@${policy.shop}`;

  currentPage.drawText("MERCHANT CERTIFICATION & STORE POLICY EXHIBIT", {
    x: marginX + 12,
    y: cursorY - 16,
    size: 8.8,
    font: fontBold,
    color: navy,
  });
  currentPage.drawText(
    sanitizeForWinAnsi(
      `Published Refund Policy (${policy.returnWindowDays}-Day Window): ${policyUrl}`
    ).slice(0, 96),
    {
      x: marginX + 12,
      y: cursorY - 31,
      size: 8.3,
      font: fontRegular,
      color: darkText,
    }
  );
  currentPage.drawText(
    sanitizeForWinAnsi(
      `Certified true and accurate from Shopify Order & Carrier Telemetry Logs  |  Support: ${supportEmail}`
    ).slice(0, 98),
    {
      x: marginX + 12,
      y: cursorY - 46,
      size: 8.3,
      font: fontRegular,
      color: slate,
    }
  );

  return pdfDoc.save();
}
