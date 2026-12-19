import type { ActionFunctionArgs } from "@remix-run/node";
import { handleShopifyWebhook } from "~/services/webhook-auth.server";

export const loader = async () =>
  new Response("Method Not Allowed", { status: 405 });

// GDPR 필수 웹훅: customers/data_request (원본 고객 PII 미저장, 무효 HMAC 시 즉시 401 반환)
export const action = async ({ request }: ActionFunctionArgs) => {
  return handleShopifyWebhook(request);
};
