import type { HeadersFunction, LoaderFunctionArgs } from "@remix-run/node";
import { redirect } from "@remix-run/node";
import { cleanEnv } from "~/shopify.server";
import {
  buildShopifyCspHeader,
  SHOPIFY_FRAME_ANCESTORS_DEFAULT,
} from "~/utils/iframe-headers.server";

/**
 * 루트(/) 진입 라우트
 * Shopify Admin이 전달하는 모든 쿼리 파라미터(shop, host, embedded, id_token, hmac 등)를
 * 100% 보존하여 /app 임베디드 대시보드로 리다이렉트합니다.
 */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);
  const rawSearch = url.searchParams.toString();

  const responseHeaders = new Headers({
    "Content-Security-Policy": buildShopifyCspHeader(request.url),
  });

  const hasShopifyContext =
    url.searchParams.has("shop") ||
    url.searchParams.has("host") ||
    url.searchParams.has("embedded") ||
    url.searchParams.has("id_token") ||
    url.searchParams.has("hmac") ||
    url.searchParams.has("session");

  if (cleanEnv(process.env.DEMO_MODE) !== "true" && !hasShopifyContext) {
    return redirect("/auth/login", { headers: responseHeaders });
  }

  const destination = rawSearch ? `/app?${rawSearch}` : "/app";
  return redirect(destination, { headers: responseHeaders });
};

export const headers: HeadersFunction = () => ({
  "Content-Security-Policy": SHOPIFY_FRAME_ANCESTORS_DEFAULT,
});
