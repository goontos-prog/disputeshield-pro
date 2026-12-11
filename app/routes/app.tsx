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
  withDetailedLoaderError,
} from "~/services/auth.server";
import { ensureShopPolicy } from "~/services/policy.server";
import { configuredApiKey } from "~/shopify.server";
import { mergeShopifyBoundaryHeaders } from "~/utils/iframe-headers.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  return withDetailedLoaderError("AppLayoutLoader", async () => {
    const auth = await authenticateMerchant(request);
    const policy = await ensureShopPolicy(auth.shop);

    return json({
      apiKey: configuredApiKey,
      isEmbedded: auth.isEmbedded,
      isDemoMode: auth.isDemoMode,
      shop: auth.shop,
      subscriptionStatus: policy.subscriptionStatus,
      planName: policy.planName,
      polarisTranslations: enTranslations,
    });
  });
};

// 클라이언트 라우팅 시 Shopify 임베디드 쿼리 파라미터(shop, host, embedded, locale)를 유지하는 헬퍼
export function preserveEmbeddedSearch(
  targetPath: string,
  currentSearch: string,
  extraParams?: Record<string, string>
): string {
  const current = new URLSearchParams(currentSearch);
  const next = new URLSearchParams();

  for (const key of ["shop", "host", "embedded", "locale"]) {
    const value = current.get(key);
    if (value) {
      next.set(key, value);
    }
  }

  if (extraParams) {
    for (const [k, v] of Object.entries(extraParams)) {
      next.set(k, v);
    }
  }

  const qs = next.toString();
  return qs ? `${targetPath}?${qs}` : targetPath;
}

export default function EmbeddedAppLayout() {
  const {
    apiKey,
    isEmbedded,
    isDemoMode,
    shop,
    subscriptionStatus,
    planName,
    polarisTranslations,
  } = useLoaderData<typeof loader>();
  const location = useLocation();
  const navigate = useNavigate();

  // Shopify Admin 좌측 사이드바 NavMenu 클릭 시 shop/host/embedded 쿼리 파라미터를 보존하여 /auth/login 튕김 원천 차단
  useEffect(() => {
    const handleShopifyNav = (event: Event) => {
      const rawHref = (event.target as HTMLElement | null)?.getAttribute("href");
      if (rawHref && rawHref.startsWith("/")) {
        event.stopImmediatePropagation();
        navigate(preserveEmbeddedSearch(rawHref, location.search));
      }
    };

    window.addEventListener("shopify:navigate", handleShopifyNav, true);
    return () => {
      window.removeEventListener("shopify:navigate", handleShopifyNav, true);
    };
  }, [navigate, location.search]);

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
      {/* Shopify Admin 사이드바 네비게이션 메뉴 */}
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

      {/* 상단 Polaris 앱 바 및 탭 네비게이션 (인쇄 시 ds-no-print로 자동 숨김) */}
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
                    preserveEmbeddedSearch(tabs[idx].path, location.search)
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
