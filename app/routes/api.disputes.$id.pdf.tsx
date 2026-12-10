import type { LoaderFunctionArgs } from "@remix-run/node";
import prisma from "~/db.server";
import {
  requireActiveSubscription,
  withDetailedLoaderError,
} from "~/services/auth.server";
import { generateDisputeEvidencePackage } from "~/services/evidence-generator.server";
import { buildDisputeEvidencePdfBytes } from "~/services/pdf-builder.server";
import { ensureShopPolicy } from "~/services/policy.server";

/**
 * 카드사 제출용 공식 영문 반박 서류 및 증빙 패키지 PDF 바이너리 다운로드 라우트
 * 아직 AI 반박문이 생성되지 않은 케이스라도 클릭 한 번에 즉시 생성 후 PDF로 반환합니다.
 */
export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  return withDetailedLoaderError("DisputePdfDownload", async () => {
    const auth = await requireActiveSubscription(request);
    const disputeId = params.id || "";

    let dispute = await prisma.disputeCase.findFirst({
      where: { id: disputeId, shop: auth.shop },
    });

    if (!dispute) {
      return new Response("Dispute case not found", { status: 404 });
    }

    if (!dispute.rebuttalLetterText) {
      const generated = await generateDisputeEvidencePackage(
        auth.shop,
        dispute.id
      );
      dispute = generated.dispute;
    }

    const policy = await ensureShopPolicy(auth.shop);
    let checklist: string[] = [];
    try {
      checklist = JSON.parse(dispute.evidenceChecklistJson || "[]");
    } catch {
      checklist = [];
    }

    const pdfBytes = await buildDisputeEvidencePdfBytes(
      dispute,
      policy,
      dispute.rebuttalLetterText || "",
      checklist
    );

    const safeOrderTag = dispute.orderNumber.replace(/[^a-zA-Z0-9_-]/g, "");
    const url = new URL(request.url);
    const dispositionMode =
      url.searchParams.get("inline") === "1" ? "inline" : "attachment";
    const fileName = `DisputeShield-Evidence-Order-${safeOrderTag || dispute.id.slice(-6)}.pdf`;

    return new Response(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${dispositionMode}; filename="${fileName}"`,
        "Cache-Control": "no-store",
      },
    });
  });
};
