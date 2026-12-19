import "@shopify/shopify-app-remix/adapters/node";
import {
  ApiVersion,
  AppDistribution,
  BillingInterval,
  shopifyApp,
} from "@shopify/shopify-app-remix/server";
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import prisma from "./db.server";

// 환경변수 앞뒤 공백 및 실수로 포함된 따옴표 제거 유틸리티
export function cleanEnv(raw: string | undefined, fallback = ""): string {
  if (!raw) return fallback;
  return raw.trim().replace(/^["']+|["']+$/g, "").trim() || fallback;
}

// DisputeShield 월간 구독 플랜 상수 ($29.00/월, 7일 무료 체험)
export const MONTHLY_PLAN = "DisputeShield Pro";
export const DEMO_SHOP_DOMAIN = "demo-disputeshield.myshopify.com";
// shopify.app.toml의 공식 공개 Client ID를 기본값으로 내장하여 SHOPIFY_API_KEY 환경변수 누락/불일치 오류를 원천 차단
export const DEFAULT_PUBLIC_CLIENT_ID = "0f7d98abe66710c495be0ce56b4b0146";

// Render 배포 시 SHOPIFY_APP_URL 오타가 있어도 Render 플랫폼이 주입하는 실제 서비스 URL(RENDER_EXTERNAL_URL)을 최우선 적용
export function resolveProductionAppUrl(): string {
  const rawShopifyUrl = cleanEnv(process.env.SHOPIFY_APP_URL);
  const renderExternalUrl = cleanEnv(process.env.RENDER_EXTERNAL_URL);
  const renderHostname = cleanEnv(process.env.RENDER_EXTERNAL_HOSTNAME);

  const fallbackRenderUrl =
    renderExternalUrl || (renderHostname ? `https://${renderHostname}` : "");

  if (fallbackRenderUrl) {
    if (!rawShopifyUrl) {
      return fallbackRenderUrl.replace(/\/+$/, "");
    }
    try {
      const parsed = new URL(rawShopifyUrl);
      const host = parsed.hostname.toLowerCase();
      if (
        host.endsWith(".onrender.com") ||
        host === "onrender.com" ||
        host === "www.onrender.com" ||
        host === "localhost" ||
        host === "127.0.0.1" ||
        host.endsWith("example.com")
      ) {
        return fallbackRenderUrl.replace(/\/+$/, "");
      }
    } catch {
      return fallbackRenderUrl.replace(/\/+$/, "");
    }
  }

  let isInvalidOrPlaceholder = !rawShopifyUrl;
  if (rawShopifyUrl) {
    try {
      const parsed = new URL(rawShopifyUrl);
      const host = parsed.hostname.toLowerCase();
      if (
        host === "localhost" ||
        host === "127.0.0.1" ||
        host === "onrender.com" ||
        host === "www.onrender.com" ||
        host.endsWith("example.com") ||
        host.includes("your-app")
      ) {
        isInvalidOrPlaceholder = true;
      }
    } catch {
      isInvalidOrPlaceholder = true;
    }
  }

  const chosen = isInvalidOrPlaceholder
    ? fallbackRenderUrl ||
      (process.env.NODE_ENV === "production"
        ? "https://disputeshield-pro.onrender.com"
        : "http://localhost:3000")
    : rawShopifyUrl;

  return chosen.replace(/\/+$/, "");
}

export const resolvedAppUrl = resolveProductionAppUrl();
export const configuredApiKey = cleanEnv(
  process.env.SHOPIFY_API_KEY,
  DEFAULT_PUBLIC_CLIENT_ID
);
export const configuredApiSecret = cleanEnv(
  process.env.SHOPIFY_API_SECRET,
  "disputeshield_dev_api_secret_32chars_min"
);

const shopify = shopifyApp({
  apiKey: configuredApiKey,
  apiSecretKey: configuredApiSecret,
  apiVersion: ApiVersion.October26,
  scopes: cleanEnv(process.env.SCOPES, "read_orders")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  appUrl: resolvedAppUrl,
  authPathPrefix: "/auth",
  sessionStorage: new PrismaSessionStorage(prisma),
  distribution: AppDistribution.AppStore,
  isEmbeddedApp: true,
  billing: {
    [MONTHLY_PLAN]: {
      trialDays: 7,
      lineItems: [
        {
          amount: 29.0,
          currencyCode: "USD",
          interval: BillingInterval.Every30Days,
        },
      ],
    },
  },
  hooks: {
    afterAuth: async ({ session }) => {
      // 웹훅은 shopify.app.toml(앱 수준 선언형 웹훅)로 관리하여 설치 시 불필요한 GraphQL 호출 지연 및 에러 방지
      const cleanHandle = session.shop.replace(/\.myshopify\.com$/i, "");
      try {
        await prisma.shopPolicy.upsert({
          where: { shop: session.shop },
          update: {},
          create: {
            shop: session.shop,
            storeDisplayName: cleanHandle,
            supportEmail: `support@${cleanHandle}.com`,
            refundPolicyUrl: `https://${session.shop}/policies/refund-policy`,
            termsPolicyUrl: `https://${session.shop}/policies/terms-of-service`,
            planName: MONTHLY_PLAN,
            subscriptionStatus: "TRIALING",
            trialEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          },
        });
      } catch (dbErr) {
        console.warn(
          `[DisputeShield] 초기 ShopPolicy upsert 경고 (${session.shop}):`,
          dbErr
        );
      }
    },
  },
  // Shopify 2026 필수 규격: 지원 중단된 비만료 오프라인 토큰 차단을 막기 위해 expiringOfflineAccessTokens: true 활성화
  future: {
    unstable_newEmbeddedAuthStrategy: true,
    expiringOfflineAccessTokens: true,
  },
  ...(process.env.SHOP_CUSTOM_DOMAIN
    ? { customShopDomains: [cleanEnv(process.env.SHOP_CUSTOM_DOMAIN)] }
    : {}),
});

export default shopify;
export const apiVersion = ApiVersion.October26;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const authenticate = shopify.authenticate;
export const unauthenticated = shopify.unauthenticated;
export const login = shopify.login;
export const registerWebhooks = shopify.registerWebhooks;
export const sessionStorage = shopify.sessionStorage;

declare global {
  // eslint-disable-next-line no-var
  var __dsRuntimeInitialized: boolean | undefined;
}

// 프로덕션 서버 기동 즉시:
// 1) DB에 남아 있던 모든 구형 비만료(non-expiring) 오프라인 토큰을 전수 폐기하여
//    Shopify Dev Dashboard의 '지원 중단된 오프라인 토큰 / API 요청 차단됨' 경고를 원천 제거하고 만료형 토큰(refreshToken 포함)만 사용하도록 강제
// 2) Render 15분 비활성 슬립으로 인한 Shopify 5초 웹훅 타임아웃(6,000ms)을 방지하기 위해 4분 주기 Keep-Warm 하트비트 유지
if (
  process.env.NODE_ENV === "production" &&
  !process.env.VITEST &&
  !global.__dsRuntimeInitialized
) {
  global.__dsRuntimeInitialized = true;

  prisma.session
    .deleteMany({
      where: {
        isOnline: false,
        expires: null,
        refreshToken: null,
      },
    })
    .then((res) => {
      if (res.count > 0) {
        console.log(
          `[DisputeShield Startup] Purged ${res.count} deprecated non-expiring offline session(s) from database.`
        );
      }
    })
    .catch(() => undefined);

  const keepWarmTargets = Array.from(
    new Set([
      `${resolvedAppUrl}/api/health`,
      "https://disputeshield-pro.onrender.com/api/health",
    ])
  ).filter((u) => u.startsWith("https://"));

  const timer = setInterval(() => {
    for (const target of keepWarmTargets) {
      fetch(target, {
        method: "GET",
        headers: { "User-Agent": "DisputeShield-SelfWarm/1.0" },
      }).catch(() => undefined);
    }
  }, 4 * 60 * 1000);

  if (typeof timer.unref === "function") {
    timer.unref();
  }
}
