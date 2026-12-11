import { useEffect } from "react";
import type { LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { useLoaderData } from "@remix-run/react";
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
    ${
      escapedReload
        ? `<p class="sub" style="font-size:12px;">Redirecting to requested page...</p>`
        : ""
    }
  </div>
</body>
</html>`;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  return withDetailedLoaderError("AuthRoute", async () => {
    const reqUrl = new URL(request.url);
    const isRemixClientDataFetch = reqUrl.searchParams.has("_data");
    const { shop: bounceShop, host: bounceHost } = extractShopAndHostForBounce(
      request.url
    );

    // Remix SPA 클라이언트 라우터가 X-Remix-Redirect를 통해 /auth/session-token?_data=routes%2Fauth.%24로 진입한 경우,
    // 빈 화면 없이 클라이언트 컴포넌트가 즉시 App Bridge idToken()을 받아 원래 경로로 복귀하도록 JSON 데이터를 반환합니다.
    if (isRemixClientDataFetch) {
      return json({
        apiKey: configuredApiKey,
        shop: bounceShop,
        host: bounceHost,
        reloadTarget: reqUrl.searchParams.get("shopify-reload") || "",
        exitTarget: reqUrl.searchParams.get("exitIframe") || "",
      });
    }

    const normalizedRequest = ensureEmbeddedHostParam(
      request,
      bounceShop || undefined
    );

    try {
      await authenticate.admin(normalizedRequest);
      return json({
        apiKey: configuredApiKey,
        shop: bounceShop,
        host: bounceHost,
        reloadTarget: "",
        exitTarget: "",
      });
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

// 클라이언트 SPA 전환으로 /auth/session-token에 도달했을 때 빈 화면을 원천 방지하고
// App Bridge idToken을 즉시 획득해 목표 페이지로 이동시키는 복구 컴포넌트
export default function AuthSessionBounceFallback() {
  const data = useLoaderData<typeof loader>();

  useEffect(() => {
    if (typeof window === "undefined") return;

    if (data.exitTarget) {
      window.open(data.exitTarget, "_top");
      return;
    }

    const currentUrl = new URL(window.location.href);
    const rawReload =
      data.reloadTarget || currentUrl.searchParams.get("shopify-reload") || "/app";

    const win = window as unknown as {
      shopify?: {
        idToken?: () => Promise<string>;
        config?: { shop?: string; host?: string };
      };
    };

    const resolveAndNavigate = async () => {
      const dest = new URL(rawReload, window.location.origin);
      const effectiveShop =
        dest.searchParams.get("shop") ||
        data.shop ||
        win.shopify?.config?.shop ||
        "";
      const effectiveHost =
        dest.searchParams.get("host") ||
        data.host ||
        win.shopify?.config?.host ||
        "";

      if (effectiveShop && !dest.searchParams.get("shop")) {
        dest.searchParams.set("shop", effectiveShop);
      }
      if (effectiveHost && !dest.searchParams.get("host")) {
        dest.searchParams.set("host", effectiveHost);
      }
      if (!dest.searchParams.get("embedded")) {
        dest.searchParams.set("embedded", "1");
      }

      if (typeof win.shopify?.idToken === "function") {
        try {
          const token = await Promise.race([
            win.shopify.idToken(),
            new Promise<string>((resolve) =>
              setTimeout(() => resolve(""), 2500)
            ),
          ]);
          if (token) {
            dest.searchParams.set("id_token", token);
            window.location.replace(`${dest.pathname}${dest.search}`);
            return;
          }
        } catch {
          // 폴백으로 전체 문서 새로고침 수행
        }
      }

      // 문서 전체 로드를 수행하여 서버의 App Bridge HTML 바운스 실행
      const bounceDocUrl = new URL("/auth/session-token", window.location.origin);
      if (effectiveShop) bounceDocUrl.searchParams.set("shop", effectiveShop);
      if (effectiveHost) bounceDocUrl.searchParams.set("host", effectiveHost);
      bounceDocUrl.searchParams.set("shopify-reload", dest.toString());
      window.location.replace(`${bounceDocUrl.pathname}${bounceDocUrl.search}`);
    };

    void resolveAndNavigate();
  }, [data]);

  return (
    <div
      style={{
        padding: "32px 16px",
        fontFamily:
          "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
        backgroundColor: "#f1f2f4",
        minHeight: "100vh",
      }}
    >
      <script
        src="https://cdn.shopify.com/shopifycloud/app-bridge.js"
        data-api-key={data.apiKey}
      />
      <div
        style={{
          maxWidth: "560px",
          margin: "24px auto",
          background: "#ffffff",
          border: "1px solid #e1e3e5",
          borderRadius: "12px",
          padding: "24px",
        }}
      >
        <div style={{ fontSize: "16px", fontWeight: 700, marginBottom: "8px" }}>
          Authenticating Embedded Session...
        </div>
        <div style={{ fontSize: "14px", color: "#5c5f62" }}>
          Refreshing Shopify Admin session token for{" "}
          <strong>{data.shop || "connected store"}</strong>.
        </div>
      </div>
    </div>
  );
}
