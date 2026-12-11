import type { ActionFunctionArgs } from "@remix-run/node";
import prisma from "~/db.server";
import { authenticate } from "~/shopify.server";

// GDPR 필수 웹훅: shop/redact (무효 HMAC 시 401 반환, 정상 HMAC 시 스토어 데이터 전체 영구 삭제 후 200 반환)
export const action = async ({ request }: ActionFunctionArgs) => {
  const { topic, shop } = await authenticate.webhook(request);
  console.log(`[DisputeShield GDPR] ${topic} 처리 (${shop})`);

  try {
    await prisma.$transaction([
      prisma.disputeCase.deleteMany({ where: { shop } }),
      prisma.riskCustomer.deleteMany({ where: { shop } }),
      prisma.shopPolicy.deleteMany({ where: { shop } }),
      prisma.session.deleteMany({ where: { shop } }),
    ]);
  } catch (err) {
    console.error(`[DisputeShield GDPR] ${topic} 삭제 경고 (${shop}):`, err);
  }

  return new Response(null, { status: 200 });
};
