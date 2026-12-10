import type { ActionFunctionArgs } from "@remix-run/node";
import { processOrderWebhookForRisk } from "~/services/risk-engine.server";
import { authenticate } from "~/shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload, topic } = await authenticate.webhook(request);
  console.log(`[DisputeShield Webhook] ${topic} 수신 (${shop})`);

  if (payload && typeof payload === "object") {
    await processOrderWebhookForRisk(
      shop,
      payload as Record<string, unknown>
    ).catch((err) =>
      console.warn("[DisputeShield] orders/updated 처리 경고:", err)
    );
  }

  return new Response(null, { status: 200 });
};
