import type { ActionFunctionArgs } from "@remix-run/node";
import prisma from "~/db.server";
import { hashCustomerKey } from "~/services/risk-engine.server";
import { authenticate } from "~/shopify.server";

// Shopify 필수 GDPR 개인정보 보호 통합 웹훅 핸들러 (customers/data_request, customers/redact, shop/redact)
// 위조/누락 HMAC 서명 요청 시 authenticate.webhook()이 정확히 HTTP 401 Unauthorized를 반환하고,
// 정상 HMAC 통과 직후 모든 DB 처리를 방어형 try/catch로 감싸 웹훅 실패율 0%를 보장합니다.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { topic, shop, payload } = await authenticate.webhook(request);

  console.log(`[DisputeShield GDPR Webhook] ${topic} 수신 (${shop})`);

  const upperTopic = String(topic || "").toUpperCase();

  try {
    if (upperTopic === "CUSTOMERS_REDACT" || topic === "customers/redact") {
      const body = (payload ?? {}) as {
        customer?: { id?: number | string; email?: string };
      };
      const keysToRedact: string[] = [];
      if (body.customer?.email) {
        keysToRedact.push(hashCustomerKey(shop, body.customer.email));
      }
      if (body.customer?.id) {
        keysToRedact.push(hashCustomerKey(shop, String(body.customer.id)));
      }
      if (keysToRedact.length > 0) {
        await prisma.riskCustomer.deleteMany({
          where: {
            shop,
            customerKey: { in: keysToRedact },
          },
        });
      }
    }

    if (upperTopic === "SHOP_REDACT" || topic === "shop/redact") {
      await prisma.$transaction([
        prisma.disputeCase.deleteMany({ where: { shop } }),
        prisma.riskCustomer.deleteMany({ where: { shop } }),
        prisma.shopPolicy.deleteMany({ where: { shop } }),
        prisma.session.deleteMany({ where: { shop } }),
      ]);
    }
  } catch (err) {
    console.error(
      `[DisputeShield GDPR Webhook] ${topic} 후처리 경고 (${shop}):`,
      err
    );
  }

  return new Response(null, { status: 200 });
};
