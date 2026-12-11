import { useCallback, useEffect } from "react";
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
  }, [isEmbedded, shop, host]);

  // App Bridge v4에서 최신 서명된 id_token을 즉시 발급받아 클라이언트 라우팅 쿼리에 첨부함으로써
  // /auth/session-token 바운스 리다이렉트 없이 모든 서브 라우트(/app/risk, /app/settings, /app/billing)를 단번에 로드합니다.
  const navigateWithSessionToken = useCallback(
    async (targetPath: string) => {
      let freshToken = "";
      if (isEmbedded && typeof window !== "undefined") {
        try {
          const win = window as unknown as {
            shopify?: { idToken?: () => Promise<string> };
          };
          if (typeof win.shopify?.idToken === "function") {
            freshToken = await Promise.race([
              win.shopify.idToken(),
              new Promise<string>((resolve) =>
                setTimeout(() => resolve(""), 1200)
              ),
            ]);
          }
        } catch {
          freshToken = "";
        }
      }

      navigate(
        preserveEmbeddedSearch(targetPath, location.search, {
          shop,
          host,
          ...(isEmbedded ? { embedded: "1" } : {}),
          ...(freshToken ? { id_token: freshToken } : {}),
        })
      );
    },
    [isEmbedded, shop, host, location.search, navigate]
  );

  const handleNavMenuClick = (
    event: React.MouseEvent<HTMLAnchorElement>,
    targetPath: string
  ) => {
    event.preventDefault();
    void navigateWithSessionToken(targetPath);
  };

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
      {/* Shopify Admin 좌측 사이드바 네비게이션 메뉴 */}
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
                onSelect={(idx) => {
                  void navigateWithSessionToken(tabs[idx].path);
                }}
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
