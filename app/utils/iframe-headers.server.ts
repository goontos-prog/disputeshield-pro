import type { HeadersArgs } from "@remix-run/node";
import { boundary } from "@shopify/shopify-app-remix/server";

// Shopify Admin 임베디드 iframe 허용 기본 CSP 상수
export const SHOPIFY_FRAME_ANCESTORS_DEFAULT =
  "frame-ancestors https://*.myshopify.com https://admin.shopify.com;";

/**
 * 요청 URL에서 유효한 *.myshopify.com 도메인을 추출해 CSP frame-ancestors 값을 생성합니다.
 */
export function buildShopifyCspHeader(requestUrl?: string): string {
  if (requestUrl) {
    try {
      const url = new URL(requestUrl);
      const rawShop = (url.searchParams.get("shop") || "").trim();
      if (/^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/i.test(rawShop)) {
        return `frame-ancestors https://${rawShop} https://*.myshopify.com https://admin.shopify.com;`;
      }
    } catch {
      // URL 파싱 실패 시 기본 와일드카드 frame-ancestors 사용
    }
  }
  return SHOPIFY_FRAME_ANCESTORS_DEFAULT;
}

/**
 * 응답 헤더에서 X-Frame-Options(DENY/SAMEORIGIN)를 제거하고 Shopify iframe 허용 CSP를 강제 설정합니다.
 */
export function enforceShopifyIframeHeaders(
  headers: Headers,
  requestUrl?: string
): Headers {
  headers.delete("X-Frame-Options");
  headers.delete("x-frame-options");
  headers.set("Content-Security-Policy", buildShopifyCspHeader(requestUrl));
  return headers;
}

/**
 * Remix headers() export에서 Shopify boundary 헤더와 iframe 허용 CSP를 안전하게 병합합니다.
 */
export function mergeShopifyBoundaryHeaders(headersArgs: HeadersArgs): Headers {
  const merged = new Headers(boundary.headers(headersArgs));
  merged.delete("X-Frame-Options");
  merged.delete("x-frame-options");

  const existingCsp = merged.get("Content-Security-Policy") || "";
  if (
    !existingCsp ||
    existingCsp.includes("frame-ancestors 'none'") ||
    !existingCsp.includes("admin.shopify.com")
  ) {
    merged.set("Content-Security-Policy", SHOPIFY_FRAME_ANCESTORS_DEFAULT);
  }
  return merged;
}
