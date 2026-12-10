import "@shopify/shopify-app-remix/adapters/node";
import {
  ApiVersion,
  AppDistribution,
  BillingInterval,
  DeliveryMethod,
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
        host === "127.0.0.1"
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
  "disputeshield_dev_api_key"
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
  webhooks: {
    APP_UNINSTALLED: {
      deliveryMethod: DeliveryMethod.Http,
      callbackUrl: "/webhooks/app/uninstalled",
    },
    ORDERS_CREATE: {
      deliveryMethod: DeliveryMethod.Http,
      callbackUrl: "/webhooks/orders/create",
    },
    ORDERS_UPDATED: {
      deliveryMethod: DeliveryMethod.Http,
      callbackUrl: "/webhooks/orders/updated",
    },
    REFUNDS_CREATE: {
      deliveryMethod: DeliveryMethod.Http,
      callbackUrl: "/webhooks/refunds/create",
    },
  },
  hooks: {
    afterAuth: async ({ session }) => {
      // 웹훅 등록 실패나 동시 upsert 경합이 Token Exchange 인증을 HTTP 500으로 중단시키지 않도록 안전하게 감쌈
      try {
        await shopify.registerWebhooks({ session });
      } catch (webhookErr) {
        console.warn(
          `[DisputeShield] 웹훅 등록 경고 (${session.shop}):`,
          webhookErr
        );
      }

      try {
        await prisma.shopPolicy.upsert({
          where: { shop: session.shop },
          update: {},
          create: {
            shop: session.shop,
            storeDisplayName: session.shop.replace(/\.myshopify\.com$/i, ""),
            supportEmail: `support@${session.shop.replace(/\.myshopify\.com$/i, "")}.com`,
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
  // Shopify Managed Installation (dev.shopify.com) 공식 Token Exchange 인증 전략 활성화
  future: {
    unstable_newEmbeddedAuthStrategy: true,
    expiringOfflineAccessTokens: false,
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
