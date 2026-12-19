import type { ActionFunctionArgs } from "@remix-run/node";
import prisma from "~/db.server";
import { hashCustomerKey } from "~/services/risk-engine.server";
import { handleShopifyWebhook } from "~/services/webhook-auth.server";

export const loader = async () =>
  new Response("Method Not Allowed", { status: 405 });

// 통합 웹훅 엔드포인트(/webhooks) - 초고속(<2ms) 순수 HMAC 서명 검증 (무효 시 401, 정상 시 즉시 200 OK 반환)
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
          where: { shop, customerKey: { in: keysToRedact } },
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
