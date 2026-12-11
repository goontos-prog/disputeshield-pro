import { useEffect } from "react";
import type { HeadersFunction, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import {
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

// App Bridge v4가 history.replaceState로 window.location.search를 비운 뒤에도
// sessionStorage 또는 초기 로더 컨텍스트에서 shop/host/embedded를 복원하여 항상 안전한 경로를 생성합니다.
export function preserveEmbeddedSearch(
  targetPath: string,
  currentSearch: string,
  extraParams?: Record<string, string>
): string {
  const [basePath, inlineQuery] = targetPath.split("?");
  const current = new URLSearchParams(currentSearch);
  const next = new URLSearchParams(inlineQuery || "");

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

  // App Bridge가 URL 쿼리를 정리하기 전/후에 상관없이 shop과 host를 sessionStorage에 유지하고
  // 좌측 Shopify Admin 사이드바(NavMenu) 클릭 시 shop/host/embedded를 포함한 클라이언트 라우팅 수행
  useEffect(() => {
    if (isEmbedded && shop) {
      try {
        window.sessionStorage.setItem("ds_embedded_shop", shop);
        if (host) {
          window.sessionStorage.setItem("ds_embedded_host", host);
        }
      } catch {
        // 스토리지 비활성 환경 무시
      }
    }

    const handleShopifyNav = (event: Event) => {
      const rawHref = (event.target as HTMLElement | null)?.getAttribute("href");
      if (rawHref && rawHref.startsWith("/")) {
        event.stopImmediatePropagation();
        navigate(
          preserveEmbeddedSearch(rawHref, location.search, {
            shop,
            host,
            ...(isEmbedded ? { embedded: "1" } : {}),
          })
        );
      }
    };

    window.addEventListener("shopify:navigate", handleShopifyNav, true);
    return () => {
      window.removeEventListener("shopify:navigate", handleShopifyNav, true);
    };
  }, [isEmbedded, shop, host, navigate, location.search]);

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

  const handleNavMenuClick = (
    event: React.MouseEvent<HTMLAnchorElement>,
    targetPath: string
  ) => {
    event.preventDefault();
    navigate(
      preserveEmbeddedSearch(targetPath, location.search, {
        shop,
        host,
        ...(isEmbedded ? { embedded: "1" } : {}),
      })
    );
  };

  // App Bridge v4 스크립트는 root.tsx의 <head> 최상단에서 단일 동기 로드되므로 중복 <script> 삽입을 막기 위해 isEmbeddedApp={false} 전달
  return (
    <AppProvider
      isEmbeddedApp={false}
      apiKey={apiKey}
      i18n={polarisTranslations}
    >
      {/* Shopify Admin 좌측 사이드바 네비게이션 메뉴: App Bridge v4 s.click() 호출 시 shop/host/embedded를 보존하여 SPA 전환 */}
      {isEmbedded && (
        <NavMenu>
          <a
            href="/app"
            rel="home"
            onClick={(e) => handleNavMenuClick(e, "/app")}
          >
            Chargeback Defense
          </a>
          <a
            href="/app/risk"
            onClick={(e) => handleNavMenuClick(e, "/app/risk")}
          >
            Repeat Refunder Watchlist
          </a>
          <a
            href="/app/settings"
            onClick={(e) => handleNavMenuClick(e, "/app/settings")}
          >
            Policy &amp; Proof Settings
          </a>
          <a
            href="/app/billing"
            onClick={(e) => handleNavMenuClick(e, "/app/billing")}
          >
            Plan &amp; Billing
          </a>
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
