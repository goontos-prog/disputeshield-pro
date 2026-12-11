import type { ActionFunctionArgs } from "@remix-run/node";
import prisma from "~/db.server";
import { hashCustomerKey } from "~/services/risk-engine.server";
import { authenticate } from "~/shopify.server";

// GDPR 필수 웹훅: customers/redact (무효 HMAC 시 401 반환, 정상 HMAC 시 방어형 삭제 후 즉시 200 반환)
export const action = async ({ request }: ActionFunctionArgs) => {
  const { topic, shop, payload } = await authenticate.webhook(request);
  console.log(`[DisputeShield GDPR] ${topic} 수신 (${shop})`);

  try {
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
  } catch (err) {
    console.error(`[DisputeShield GDPR] ${topic} 정리 경고 (${shop}):`, err);
  }

  return new Response(null, { status: 200 });
};
