import type { ActionFunctionArgs } from "@remix-run/node";
import { processRefundWebhookForRisk } from "~/services/risk-engine.server";
import { authenticate } from "~/shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload, topic } = await authenticate.webhook(request);
  console.log(`[DisputeShield Webhook] ${topic} 수신 (${shop})`);

  try {
    if (payload && typeof payload === "object") {
      await processRefundWebhookForRisk(
        shop,
        payload as Record<string, unknown>
      );
    }
  } catch (err) {
    console.error(`[DisputeShield Webhook] ${topic} 처리 경고 (${shop}):`, err);
  }

  return new Response(null, { status: 200 });
};
