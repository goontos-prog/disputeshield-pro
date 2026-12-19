import type { ActionFunctionArgs } from "@remix-run/node";
import prisma from "~/db.server";
import { hashCustomerKey } from "~/services/risk-engine.server";
import { handleShopifyWebhook } from "~/services/webhook-auth.server";

export const loader = async () =>
  new Response("Method Not Allowed", { status: 405 });

// Shopify 필수 GDPR 개인정보 보호 통합 웹훅 핸들러 (customers/data_request, customers/redact, shop/redact)
// 위조/누락 HMAC 서명 요청 시 <2ms 내에 정확히 HTTP 401 Unauthorized를 반환하고,
// 정상 HMAC 통과 시 즉시 HTTP 200 OK를 반환한 뒤 비동기 DB 정리를 수행합니다.
export const action = async ({ request }: ActionFunctionArgs) => {
  return handleShopifyWebhook(request, async ({ topic, shop, payload }) => {
    if (!shop) return;

    if (topic === "customers/redact" || topic === "customers_redact") {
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
      if (body.customer?.email) {
        await prisma.disputeCase.updateMany({
          where: { shop, customerRef: body.customer.email },
          data: { customerRef: "" },
        });
      }
    }

    if (topic === "shop/redact" || topic === "shop_redact") {
      await prisma.$transaction([
        prisma.syncedStoreOrder.deleteMany({ where: { shop } }),
        prisma.disputeCase.deleteMany({ where: { shop } }),
        prisma.riskCustomer.deleteMany({ where: { shop } }),
        prisma.shopPolicy.deleteMany({ where: { shop } }),
        prisma.session.deleteMany({ where: { shop } }),
      ]);
    }
  });
};
