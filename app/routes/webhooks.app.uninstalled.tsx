import type { ActionFunctionArgs } from "@remix-run/node";
import prisma from "~/db.server";
import { handleShopifyWebhook } from "~/services/webhook-auth.server";

export const loader = async () =>
  new Response("Method Not Allowed", { status: 405 });

// app/uninstalled 웹훅 핸들러: 초고속 HMAC 검증 후 OAuth 세션 전체 폐기 및 구독 해지 기록
export const action = async ({ request }: ActionFunctionArgs) => {
  return handleShopifyWebhook(request, async ({ shop }) => {
    if (!shop) return;
    await prisma.session.deleteMany({ where: { shop } });
    await prisma.shopPolicy.updateMany({
      where: { shop },
      data: {
        subscriptionStatus: "CANCELLED",
        chargeId: null,
      },
    });
  });
};
