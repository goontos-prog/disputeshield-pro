import type { ActionFunctionArgs } from "@remix-run/node";
import { authenticate } from "~/shopify.server";

// GDPR 필수 웹훅: customers/data_request (원본 고객 PII 미저장, 무효 HMAC 시 401 반환)
export const action = async ({ request }: ActionFunctionArgs) => {
  const { topic, shop } = await authenticate.webhook(request);
  console.log(`[DisputeShield GDPR] ${topic} 처리 완료 (${shop})`);
  return new Response(null, { status: 200 });
};
