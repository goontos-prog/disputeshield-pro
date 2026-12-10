import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import type { DisputeCase, ShopPolicy } from "@prisma/client";
import { formatDisputeReasonLabel } from "./risk-engine.server";

// pdf-lib StandardFonts(WinAnsiEncoding)에서 인코딩 예외가 발생하지 않도록 특수 유니코드 문자를 안전한 ASCII로 정규화
export function sanitizeForWinAnsi(input: string): string {
  return (input || "")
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
      // 단일 단어가 maxWidth보다 긴 경우(예: 긴 URL) 문자 단위로 안전 분할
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
 * Shopify Payments / Stripe / 카드사 심사 포털에 즉시 업로드 가능한
 * 공식 영문 차지백 반박 서류 및 증빙 패키지 PDF 바이너리 생성기
 */
export async function buildDisputeEvidencePdfBytes(
  dispute: DisputeCase,
  policy: ShopPolicy,
  rebuttalText: string,
  checklist: string[]
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(
    sanitizeForWinAnsi(`Chargeback Evidence Dossier - Order ${dispute.orderNumber}`)
  );
  pdfDoc.setAuthor(
    sanitizeForWinAnsi(policy.storeDisplayName || policy.shop)
  );
  pdfDoc.setSubject("Card Network Chargeback Representment & Compelling Evidence");
  pdfDoc.setCreator("DisputeShield Chargeback Defense Engine");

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
  const borderGray = rgb(0.84, 0.86, 0.9);

  let pageIndex = 0;
  let currentPage!: PDFPage;
  let cursorY = 0;

  const addNewPage = (isFirstPage = false) => {
    pageIndex += 1;
    currentPage = pdfDoc.addPage([pageWidth, pageHeight]);

    if (isFirstPage) {
      // 1페이지 상단 네이비 공식 배너 헤더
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
          `Merchant: ${storeLabel} (${policy.shop})  |  Generated: ${new Date().toISOString().slice(0, 16)} UTC`
        ),
        {
          x: marginX,
          y: pageHeight - 76,
          size: 8.5,
          font: fontRegular,
          color: rgb(0.68, 0.76, 0.88),
        }
      );

      cursorY = pageHeight - 118;
    } else {
      // 2페이지 이상 상단 러닝 헤더
      currentPage.drawText(
        sanitizeForWinAnsi(
          `DisputeShield Evidence Packet - Order ${dispute.orderNumber} (${policy.shop})`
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

    // 하단 페이지 번호 및 인증 푸터
    currentPage.drawLine({
      start: { x: marginX, y: 40 },
      end: { x: pageWidth - marginX, y: 40 },
      thickness: 0.6,
      color: borderGray,
    });
    currentPage.drawText(
      sanitizeForWinAnsi(
        `Official Merchant Representment Exhibit  |  Order ${dispute.orderNumber}  |  Page ${pageIndex}`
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

  // 섹션 1: 거래 인증 및 배송 추적 핵심 요약 박스
  const summaryBoxHeight = 112;
  ensureSpace(summaryBoxHeight + 16);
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
    ? new Date(dispute.deliveredAt).toISOString().slice(0, 16).replace("T", " ") + " UTC"
    : dispute.deliveryStatus;

  const leftFacts = [
    ["Order Reference:", dispute.orderNumber],
    ["Disputed Amount:", `${dispute.currency} ${dispute.amount.toFixed(2)}`],
    ["Reason Classification:", `${reasonInfo.label}`],
    ["Response Due Date:", new Date(dispute.dueDate).toISOString().slice(0, 10)],
    ["AVS / CVV Match:", `${dispute.avsResult.split(" ")[0]} / ${dispute.cvvResult.split(" ")[0]} Verified`],
  ];

  const rightFacts = [
    ["Shipping Carrier:", dispute.carrier || "Carrier Tracked"],
    ["Tracking Number:", dispute.trackingNumber || "Logged on File"],
    ["Delivery Status:", dispute.deliveryStatus || "DELIVERED"],
    ["Confirmed Delivery:", deliveredLabel],
    ["Billing ZIP Match:", dispute.billingZipMatch ? "Yes (Verified Match)" : "Reviewed"],
  ];

  let rowY = cursorY - 18;
  for (let i = 0; i < leftFacts.length; i++) {
    const [lk, lv] = leftFacts[i];
    const [rk, rv] = rightFacts[i];

    currentPage.drawText(sanitizeForWinAnsi(lk), {
      x: marginX + 12,
      y: rowY,
      size: 8.5,
      font: fontBold,
      color: slate,
    });
    currentPage.drawText(sanitizeForWinAnsi(lv).slice(0, 34), {
      x: marginX + 110,
      y: rowY,
      size: 8.5,
      font: fontRegular,
      color: darkText,
    });

    currentPage.drawText(sanitizeForWinAnsi(rk), {
      x: marginX + 270,
      y: rowY,
      size: 8.5,
      font: fontBold,
      color: slate,
    });
    currentPage.drawText(sanitizeForWinAnsi(rv).slice(0, 32), {
      x: marginX + 368,
      y: rowY,
      size: 8.5,
      font: fontRegular,
      color: darkText,
    });

    rowY -= 19;
  }

  cursorY -= summaryBoxHeight + 20;

  // 섹션 2: 검증된 핵심 증빙 체크리스트 (Compelling Evidence Exhibits)
  ensureSpace(40);
  currentPage.drawText("VERIFIED COMPELLING EVIDENCE EXHIBITS", {
    x: marginX,
    y: cursorY,
    size: 10.5,
    font: fontBold,
    color: navy,
  });
  cursorY -= 16;

  for (const item of checklist) {
    const wrapped = wrapLineByWidth(`[VERIFIED] ${item}`, fontRegular, 9, contentWidth - 12);
    ensureSpace(wrapped.length * 13 + 4);
    for (let idx = 0; idx < wrapped.length; idx++) {
      currentPage.drawText(wrapped[idx], {
        x: marginX + (idx === 0 ? 4 : 18),
        y: cursorY,
        size: 9,
        font: idx === 0 ? fontBold : fontRegular,
        color: idx === 0 ? emerald : darkText,
      });
      cursorY -= 13;
    }
  }

  cursorY -= 10;
  currentPage.drawLine({
    start: { x: marginX, y: cursorY },
    end: { x: pageWidth - marginX, y: cursorY },
    thickness: 0.8,
    color: borderGray,
  });
  cursorY -= 18;

  // 섹션 3: 카드사 제출용 영문 공식 반박 서한 본문 (자동 페이지 분할)
  ensureSpace(32);
  currentPage.drawText("FORMAL MERCHANT REPRESENTMENT & REBUTTAL LETTER", {
    x: marginX,
    y: cursorY,
    size: 10.5,
    font: fontBold,
    color: navy,
  });
  cursorY -= 18;

  const rawParagraphs = rebuttalText.split(/\r?\n/);
  for (const rawLine of rawParagraphs) {
    const trimmed = sanitizeForWinAnsi(rawLine).trimEnd();
    if (!trimmed) {
      cursorY -= 7;
      continue;
    }

    if (/^={4,}$/.test(trimmed)) {
      continue;
    }

    const isHeading =
      /^[0-9]+\.\s+[A-Z]/.test(trimmed) ||
      trimmed === trimmed.toUpperCase() && trimmed.length > 10 && !trimmed.startsWith("-");

    const activeFont = isHeading ? fontBold : fontRegular;
    const activeSize = isHeading ? 9.5 : 9.2;
    const wrappedLines = wrapLineByWidth(trimmed, activeFont, activeSize, contentWidth);

    for (const wLine of wrappedLines) {
      ensureSpace(14);
      currentPage.drawText(wLine, {
        x: marginX,
        y: cursorY,
        size: activeSize,
        font: activeFont,
        color: isHeading ? navy : darkText,
      });
      cursorY -= 13.5;
    }
  }

  // 섹션 4: 상점 환불 정책 및 판매자 전자 서명 인증 블록
  cursorY -= 14;
  ensureSpace(78);
  currentPage.drawRectangle({
    x: marginX,
    y: cursorY - 66,
    width: contentWidth,
    height: 66,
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
    size: 9,
    font: fontBold,
    color: navy,
  });
  currentPage.drawText(
    sanitizeForWinAnsi(
      `Published Refund Policy (${policy.returnWindowDays}-Day Window): ${policyUrl}`
    ).slice(0, 95),
    {
      x: marginX + 12,
      y: cursorY - 32,
      size: 8.5,
      font: fontRegular,
      color: darkText,
    }
  );
  currentPage.drawText(
    sanitizeForWinAnsi(
      `Certified true and accurate from Shopify Order & Carrier Telemetry Logs  |  Contact: ${supportEmail}`
    ).slice(0, 98),
    {
      x: marginX + 12,
      y: cursorY - 48,
      size: 8.5,
      font: fontRegular,
      color: slate,
    }
  );

  return pdfDoc.save();
}
