import type { ActionFunctionArgs } from "@remix-run/node";
import prisma from "~/db.server";
import { hashCustomerKey } from "~/services/risk-engine.server";
import { handleShopifyWebhook } from "~/services/webhook-auth.server";

export const loader = async () =>
  new Response("Method Not Allowed", { status: 405 });

// GDPR 필수 웹훅: customers/redact (무효 HMAC 시 즉시 401 반환, 정상 HMAC 시 즉시 200 반환 및 해시 레코드 영구 삭제)
export const action = async ({ request }: ActionFunctionArgs) => {
  return handleShopifyWebhook(request, async ({ shop, payload }) => {
    if (!shop) return;
    const body = (payload ?? {}) as {
      customer?: { id?: number | string; email?: string };
    };
    const keys: string[] = [];
    if (body.customer?.email) {
      keys.push(hashCustomerKey(shop, body.customer.email));
    }
    if (body.customer?.id) {
      keys.push(hashCustomerKey(shop, String(body.customer.id)));
    }

    if (keys.length > 0) {
      await prisma.riskCustomer.deleteMany({
        where: { shop, customerKey: { in: keys } },
      });
    }
    if (body.customer?.email) {
      await prisma.disputeCase.updateMany({
        where: { shop, customerRef: body.customer.email },
        data: { customerRef: "" },
      });
    }
  });
};
