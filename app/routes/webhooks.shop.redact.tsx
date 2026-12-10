import type { ActionFunctionArgs } from "@remix-run/node";
import prisma from "~/db.server";
import { authenticate } from "~/shopify.server";

// GDPR 필수 웹훅: shop/redact (스토어 관련 모든 테이블 영구 삭제, 무효 HMAC 시 401 반환)
export const action = async ({ request }: ActionFunctionArgs) => {
  const { topic, shop } = await authenticate.webhook(request);
  console.log(`[DisputeShield GDPR] ${topic} 처리 (${shop})`);

  await prisma.$transaction([
    prisma.disputeCase.deleteMany({ where: { shop } }),
    prisma.riskCustomer.deleteMany({ where: { shop } }),
    prisma.shopPolicy.deleteMany({ where: { shop } }),
    prisma.session.deleteMany({ where: { shop } }),
  ]);

  return new Response(null, { status: 200 });
};
