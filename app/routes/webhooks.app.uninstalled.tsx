import type { ActionFunctionArgs } from "@remix-run/node";
import prisma from "~/db.server";
import { authenticate } from "~/shopify.server";

// app/uninstalled 웹훅 핸들러: 앱 제거 시 OAuth 세션 전체 폐기 및 구독 해지 기록 (웹훅 실패율 0% 보장)
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic } = await authenticate.webhook(request);
  console.log(`[DisputeShield Webhook] ${topic} 수신 (${shop})`);

  try {
    await prisma.session.deleteMany({ where: { shop } });
    await prisma.shopPolicy.updateMany({
      where: { shop },
      data: {
        subscriptionStatus: "CANCELLED",
        chargeId: null,
      },
    });
  } catch (err) {
    console.error(`[DisputeShield Webhook] ${topic} 정리 경고 (${shop}):`, err);
  }

  return new Response(null, { status: 200 });
};
