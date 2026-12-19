import type { ActionFunctionArgs } from "@remix-run/node";
import prisma from "~/db.server";
import { handleShopifyWebhook } from "~/services/webhook-auth.server";

export const loader = async () =>
  new Response("Method Not Allowed", { status: 405 });

// GDPR 필수 웹훅: shop/redact (무효 HMAC 시 즉시 401 반환, 정상 HMAC 시 스토어 데이터 전체 영구 삭제 후 200 반환)
export const action = async ({ request }: ActionFunctionArgs) => {
  return handleShopifyWebhook(request, async ({ shop }) => {
    if (!shop) return;
    await prisma.$transaction([
      prisma.syncedStoreOrder.deleteMany({ where: { shop } }),
      prisma.disputeCase.deleteMany({ where: { shop } }),
      prisma.riskCustomer.deleteMany({ where: { shop } }),
      prisma.shopPolicy.deleteMany({ where: { shop } }),
      prisma.session.deleteMany({ where: { shop } }),
    ]);
  });
};
