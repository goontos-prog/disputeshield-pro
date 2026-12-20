import { useEffect } from "react";
import type { HeadersFunction, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import {
  Link,
  Outlet,
  useLoaderData,
  useLocation,
  useNavigate,
  useRouteError,
} from "@remix-run/react";
import { AppProvider } from "@shopify/shopify-app-remix/react";
import { NavMenu } from "@shopify/app-bridge-react";
import { Badge, Box, InlineStack, Tabs, Text } from "@shopify/polaris";
import enTranslations from "@shopify/polaris/locales/en.json";
import { ShopifyRouteErrorBoundary } from "~/components/ShopifyErrorBoundary";
import {
  authenticateMerchant,
  buildEmbeddedContextCookie,
  withDetailedLoaderError,
} from "~/services/auth.server";
import { ensureShopPolicy } from "~/services/policy.server";
import { configuredApiKey } from "~/shopify.server";
import { mergeShopifyBoundaryHeaders } from "~/utils/iframe-headers.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  return withDetailedLoaderError("AppLayoutLoader", async () => {
    const auth = await authenticateMerchant(request);
    const policy = await ensureShopPolicy(auth.shop);
    const reqUrl = new URL(request.url);
    const resolvedHost =
      reqUrl.searchParams.get("host") ||
      Buffer.from(`${auth.shop}/admin`, "utf8").toString("base64");

    const headers = new Headers();
    if (auth.isEmbedded && auth.shop) {
      headers.append(
        "Set-Cookie",
        buildEmbeddedContextCookie(auth.shop, resolvedHost)
      );
    }

    return json(
      {
        apiKey: configuredApiKey,
        isEmbedded: auth.isEmbedded,
        isDemoMode: auth.isDemoMode,
        shop: auth.shop,
        host: resolvedHost,
        subscriptionStatus: policy.subscriptionStatus,
        planName: policy.planName,
        polarisTranslations: enTranslations,
      },
      { headers }
    );
  });
};

export function preserveEmbeddedSearch(
  targetPath: string,
  currentSearch: string,
  extraParams?: Record<string, string>
): string {
  const [basePath, inlineQuery] = targetPath.split("?");
  const current = new URLSearchParams(currentSearch);
  const next = new URLSearchParams(inlineQuery || "");

  // 만료성 토큰(id_token, hmac, timestamp)이나 Remix 내부(_data, _index)는 절대 복사하지 않고
  // 영속 임베디드 식별자(shop, host, embedded, locale)만 안전하게 유지
  for (const key of ["shop", "host", "embedded", "locale"]) {
    const value = current.get(key);
    if (value && !next.has(key)) {
      next.set(key, value);
    }
  }

  if (typeof window !== "undefined") {
    try {
      const savedShop = window.sessionStorage.getItem("ds_embedded_shop");
      const savedHost = window.sessionStorage.getItem("ds_embedded_host");
      if (savedShop && !next.has("shop")) {
        next.set("shop", savedShop);
      }
      if (savedHost && !next.has("host")) {
        next.set("host", savedHost);
      }
      if ((savedShop || savedHost) && !next.has("embedded")) {
        next.set("embedded", "1");
      }
    } catch {
      // 샌드박스 스토리지 제한 환경에서는 무시
    }
  }

  if (extraParams) {
    for (const [k, v] of Object.entries(extraParams)) {
      if (v) {
        next.set(k, v);
      }
    }
  }

  const qs = next.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

/**
 * App Bridge v4 최신 서명된 idToken을 명시적으로 첨부하여 공식 PDF 바이너리를 다운로드하고,
 * Content-Type이 application/pdf인지 검증하여 HTML 바운스 파일 오다운로드를 원천 차단합니다.
 */
export async function downloadAuthenticatedEvidencePdf(
  disputeId: string,
  orderNum: string,
  currentSearch: string
): Promise<void> {
  let freshToken = "";
  if (typeof window !== "undefined") {
    try {
      const win = window as unknown as {
        shopify?: { idToken?: () => Promise<string> };
      };
      if (typeof win.shopify?.idToken === "function") {
        freshToken = await Promise.race([
          win.shopify.idToken(),
          new Promise<string>((resolve) =>
            setTimeout(() => resolve(""), 2000)
          ),
        ]);
      }
    } catch {
      freshToken = "";
    }
  }

  const targetUrl = preserveEmbeddedSearch(
    `/api/disputes/${disputeId}/pdf`,
    currentSearch,
    freshToken ? { id_token: freshToken } : undefined
  );

  const reqHeaders: Record<string, string> = {
    Accept: "application/pdf",
  };
  if (freshToken) {
    reqHeaders.Authorization = `Bearer ${freshToken}`;
  }

  const resp = await fetch(targetUrl, {
    method: "GET",
    headers: reqHeaders,
  });

  if (!resp.ok) {
    throw new Error(`PDF generation failed (HTTP ${resp.status})`);
  }

  const contentType = (resp.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("application/pdf")) {
    throw new Error(
      "Session token refresh in progress — please click Download PDF once more."
    );
  }

  const blob = await resp.blob();
  if (blob.size < 500) {
    throw new Error("Generated PDF payload was unexpectedly empty.");
  }

  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const cleanOrder = orderNum.replace(/[^a-zA-Z0-9_-]/g, "");
  link.href = blobUrl;
  link.download = `DisputeShield-Evidence-Order-${cleanOrder || disputeId.slice(-6)}.pdf`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
}

export default function EmbeddedAppLayout() {
  const {
    apiKey,
    isEmbedded,
    isDemoMode,
    shop,
    host,
    subscriptionStatus,
    planName,
    polarisTranslations,
  } = useLoaderData<typeof loader>();
  const location = useLocation();
  const navigate = useNavigate();

  // 1) sessionStorage에 shop/host 저장
  // 2) Shopify Admin 좌측 NavMenu 클릭(shopify:navigate)으로 쿼리가 비워지거나 60초 후 만료되는 id_token이 URL에 남아 있을 때,
  //    리로드 없이 history.replaceState로 깨끗한 ?shop=...&host=...&embedded=1 상태를 항상 유지
  useEffect(() => {
    if (!isEmbedded || !shop || typeof window === "undefined") {
      return;
    }

    try {
      window.sessionStorage.setItem("ds_embedded_shop", shop);
      if (host) {
        window.sessionStorage.setItem("ds_embedded_host", host);
      }
    } catch {
      // 스토리지 비활성 환경 무시
    }

    try {
      const url = new URL(window.location.href);
      let changed = false;

      if (!url.searchParams.get("shop")) {
        url.searchParams.set("shop", shop);
        changed = true;
      }
      if (host && !url.searchParams.get("host")) {
        url.searchParams.set("host", host);
        changed = true;
      }
      if (!url.searchParams.get("embedded")) {
        url.searchParams.set("embedded", "1");
        changed = true;
      }
      // 초기 부팅 이후 URL에 남은 단기 id_token / hmac을 정리하여 60초 경과 후 F5 새로고침이나 revalidate 시 만료 토큰 충돌 방지
      for (const ephemeral of ["id_token", "hmac", "timestamp", "session"]) {
        if (url.searchParams.has(ephemeral)) {
          url.searchParams.delete(ephemeral);
          changed = true;
        }
      }

      if (changed) {
        window.history.replaceState(
          window.history.state,
          "",
          `${url.pathname}${url.search}${url.hash}`
        );
      }
    } catch {
      // URL 조작 예외 무시
    }
  }, [isEmbedded, shop, host, location.pathname, location.search]);

  const tabs = [
    {
      id: "dashboard",
      content: "Chargeback Defense",
      path: "/app",
    },
    {
      id: "risk",
      content: "Repeat Refunder Watchlist",
      path: "/app/risk",
    },
    {
      id: "settings",
      content: "Policy & Proof Settings",
      path: "/app/settings",
    },
    {
      id: "billing",
      content: "Plan & Billing",
      path: "/app/billing",
    },
  ];

  const selectedTabIndex = location.pathname.startsWith("/app/risk")
    ? 1
    : location.pathname.startsWith("/app/settings")
      ? 2
      : location.pathname.startsWith("/app/billing")
        ? 3
        : 0;

  const isSubscribed =
    subscriptionStatus === "ACTIVE" || subscriptionStatus === "TRIALING";

  return (
    <AppProvider
      isEmbeddedApp={isEmbedded}
      apiKey={apiKey}
      i18n={polarisTranslations}
    >
      {/* Shopify Admin 좌측 사이드바 공식 NavMenu (AppProvider의 shopify:navigate 이벤트와 100% 표준 연동) */}
      {isEmbedded && (
        <NavMenu>
          <Link to="/app" rel="home">
            Chargeback Defense
          </Link>
          <Link to="/app/risk">Repeat Refunder Watchlist</Link>
          <Link to="/app/settings">Policy &amp; Proof Settings</Link>
          <Link to="/app/billing">Plan &amp; Billing</Link>
        </NavMenu>
      )}

      {/* 상단 Polaris 앱 바 및 탭 네비게이션 */}
      <div className="ds-no-print">
        <Box
          background="bg-surface"
          borderBlockEndWidth="025"
          borderColor="border"
          paddingInline="400"
          paddingBlockStart="300"
        >
          <div style={{ maxWidth: "1280px", margin: "0 auto" }}>
            <InlineStack align="space-between" blockAlign="center" gap="300">
              <InlineStack gap="200" blockAlign="center">
                <Text as="span" variant="headingMd" fontWeight="bold">
                  DisputeShield
                </Text>
                <Badge tone={isSubscribed ? "success" : "attention"}>
                  {subscriptionStatus === "TRIALING"
                    ? `${planName} • Free Trial Active`
                    : subscriptionStatus === "ACTIVE"
                      ? `${planName} • Active`
                      : "Subscription Required"}
                </Badge>
                {isDemoMode && <Badge tone="info">Preview Workspace</Badge>}
              </InlineStack>
              <Text as="span" variant="bodySm" tone="subdued">
                {shop}
              </Text>
            </InlineStack>
            <Box paddingBlockStart="200">
              <Tabs
                tabs={tabs}
                selected={selectedTabIndex}
                onSelect={(idx) =>
                  navigate(
                    preserveEmbeddedSearch(tabs[idx].path, location.search, {
                      shop,
                      host,
                      ...(isEmbedded ? { embedded: "1" } : {}),
                    })
                  )
                }
              />
            </Box>
          </div>
        </Box>
      </div>

      <Outlet />
    </AppProvider>
  );
}

export function ErrorBoundary() {
  return (
    <ShopifyRouteErrorBoundary
      error={useRouteError()}
      scope="Embedded App"
    />
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return mergeShopifyBoundaryHeaders(headersArgs);
};
