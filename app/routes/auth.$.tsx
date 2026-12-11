import type { LoaderFunctionArgs } from "@remix-run/node";
import {
  ensureEmbeddedHostParam,
  withDetailedLoaderError,
} from "~/services/auth.server";
import {
  authenticate,
  configuredApiKey,
  resolvedAppUrl,
} from "~/shopify.server";
import { enforceShopifyIframeHeaders } from "~/utils/iframe-headers.server";

// shopify-reload 파라미터나 현재 요청 URL에서 shop 및 host 값을 추출하는 헬퍼
function extractShopAndHostForBounce(requestUrl: string): {
  shop: string;
  host: string;
} {
  const url = new URL(requestUrl);
  let shop = url.searchParams.get("shop") || "";
  let host = url.searchParams.get("host") || "";

  const reloadTarget = url.searchParams.get("shopify-reload") || "";
  if ((!shop || !host) && reloadTarget) {
    try {
      const reloadUrl = new URL(reloadTarget, url.origin);
      shop = shop || reloadUrl.searchParams.get("shop") || "";
      host = host || reloadUrl.searchParams.get("host") || "";
    } catch {
      // 잘못된 shopify-reload URL 무시
    }
  }

  if (shop && !host) {
    host = Buffer.from(`${shop}/admin`, "utf8").toString("base64");
  }

  return { shop, host };
}

function buildVisibleAppBridgeHtml(
  rawScriptFragment: string,
  requestUrl: string
): string {
  const url = new URL(requestUrl);
  const exitDestination = url.searchParams.get("exitIframe") || "";
  const reloadTarget = url.searchParams.get("shopify-reload") || "";
  const { shop: extractedShop, host: extractedHost } =
    extractShopAndHostForBounce(requestUrl);
  const displayShop = extractedShop || "store";

  const safeExitUrl = exitDestination.startsWith("/")
    ? `${resolvedAppUrl}${exitDestination}`
    : exitDestination;

  const escapedExitHref = safeExitUrl.replace(/"/g, "&quot;");
  const escapedReload = reloadTarget.replace(/"/g, "&quot;");
  const jsSafeShop = JSON.stringify(extractedShop);
  const jsSafeHost = JSON.stringify(extractedHost);

  // App Bridge v4 스크립트가 실행되기 직전에 window.location.search에 shop과 host가 반드시 존재하도록 동기 복원하여
  // "App Bridge Next: missing required configuration fields: shop" 에러를 원천 차단합니다.
  const preAppBridgeConfigFixScript = `<script>
    (function() {
      try {
        var u = new URL(window.location.href);
        var s = u.searchParams.get("shop") || "";
        var h = u.searchParams.get("host") || "";
        var reloadParam = u.searchParams.get("shopify-reload") || "";
        if ((!s || !h) && reloadParam) {
          try {
            var ru = new URL(reloadParam, window.location.origin);
            s = s || ru.searchParams.get("shop") || "";
            h = h || ru.searchParams.get("host") || "";
          } catch (e) {}
        }
        s = s || ${jsSafeShop} || "";
        h = h || ${jsSafeHost} || "";
        var changed = false;
        if (s && !u.searchParams.get("shop")) {
          u.searchParams.set("shop", s);
          changed = true;
        }
        if (h && !u.searchParams.get("host")) {
          u.searchParams.set("host", h);
          changed = true;
        }
        if (changed) {
          window.history.replaceState(null, "", u.pathname + "?" + u.searchParams.toString());
        }
      } catch (err) {}
    })();
  </script>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="shopify-api-key" content="${configuredApiKey}" />
  <title>DisputeShield — Authenticating Embedded Session</title>
  ${preAppBridgeConfigFixScript}
  ${rawScriptFragment}
  <style>
    body {
      margin: 0;
      padding: 32px 16px;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #f1f2f4;
      color: #202223;
    }
    .card {
      max-width: 560px;
      margin: 24px auto;
      background: #ffffff;
      border: 1px solid #e1e3e5;
      border-radius: 12px;
      padding: 24px;
      box-shadow: 0 1px 3px rgba(0,0,0,0.06);
    }
    .title { font-size: 16px; font-weight: 700; margin: 0 0 8px; }
    .sub { font-size: 14px; color: #5c5f62; margin: 0 0 16px; line-height: 1.5; }
    .btn {
      display: inline-block;
      background: #008060;
      color: #ffffff;
      text-decoration: none;
      padding: 9px 16px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
    }
    .diag {
      display: none;
      margin-top: 16px;
      padding: 12px;
      background: #fff5ea;
      border: 1px solid #ffd79d;
      border-radius: 8px;
      font-size: 12px;
      line-height: 1.6;
    }
    code { background: #f6f6f7; padding: 2px 5px; border-radius: 4px; }
  </style>
</head>
<body>
  <div class="card">
    <h1 class="title">Connecting DisputeShield to Admin...</h1>
    <p class="sub">Verifying Managed Installation session token for <strong>${displayShop}</strong>.</p>
    ${
      escapedExitHref
        ? `<p><a class="btn" href="${escapedExitHref}" target="_top">Continue to Confirmation &rarr;</a></p>`
        : ""
    }
    <div id="ds-diag" class="diag">
      <strong>App Bridge Session Diagnostics:</strong>
      <ul style="margin: 6px 0 0 18px; padding: 0;">
        <li>Resolved App URL: <code>${resolvedAppUrl}</code></li>
        <li>API Key prefix: <code>${configuredApiKey.slice(0, 8)}...</code></li>
        ${
          escapedReload
            ? `<li>Reload target: <code>${escapedReload.slice(0, 90)}...</code></li>`
            : ""
        }
      </ul>
    </div>
  </div>
  <script>
    setTimeout(function() {
      var el = document.getElementById("ds-diag");
      if (el) el.style.display = "block";
    }, 2500);
  </script>
</body>
</html>`;
}

// 순수 리소스 라우트: default 컴포넌트와 ErrorBoundary를 선언하지 않아 App Bridge 스크립트와 React 하이드레이션 충돌 방지
export const loader = async ({ request }: LoaderFunctionArgs) => {
  return withDetailedLoaderError("AuthRoute", async () => {
    const { shop: bounceShop } = extractShopAndHostForBounce(request.url);
    const normalizedRequest = ensureEmbeddedHostParam(
      request,
      bounceShop || undefined
    );

    try {
      await authenticate.admin(normalizedRequest);
      return null;
    } catch (errOrResponse) {
      if (errOrResponse instanceof Response) {
        const headers = new Headers(errOrResponse.headers);
        enforceShopifyIframeHeaders(headers, normalizedRequest.url);

        const contentType = headers.get("content-type") || "";
        if (errOrResponse.status === 200 && contentType.includes("text/html")) {
          const rawHtml = await errOrResponse.text();
          headers.set("Content-Type", "text/html; charset=utf-8");
          return new Response(
            buildVisibleAppBridgeHtml(rawHtml, normalizedRequest.url),
            {
              status: 200,
              headers,
            }
          );
        }

        return new Response(errOrResponse.body, {
          status: errOrResponse.status,
          statusText: errOrResponse.statusText,
          headers,
        });
      }
      throw errOrResponse;
    }
  });
};
