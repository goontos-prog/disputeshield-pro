import type { ActionFunctionArgs } from "@remix-run/node";
import { processOrderWebhookForRisk } from "~/services/risk-engine.server";
import { handleShopifyWebhook } from "~/services/webhook-auth.server";

export const loader = async () =>
  new Response("Method Not Allowed", { status: 405 });

export const action = async ({ request }: ActionFunctionArgs) => {
  return handleShopifyWebhook(request, async ({ shop, payload }) => {
    if (shop && payload && typeof payload === "object") {
      await processOrderWebhookForRisk(
        shop,
        payload as Record<string, unknown>
      );
    }
  });
};
