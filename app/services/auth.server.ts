import { json, redirect as remixRedirect } from "@remix-run/node";
import prisma from "~/db.server";
import {
  authenticate,
  cleanEnv,
  configuredApiKey,
  DEMO_SHOP_DOMAIN,
  MONTHLY_PLAN,
  resolvedAppUrl,
} from "~/shopify.server";
import { ensureShopPolicy } from "./policy.server";

export interface MerchantAuthContext {
  shop: string;
  isEmbedded: boolean;
  isDemoMode: boolean;
  redirect: (url: string, init?: ResponseInit | number) => Response;
  admin?: {
    graphql: (
      query: string,
      options?: { variables?: Record<string, unknown> }
    ) => Promise<Response>;
  };
  billing?: {
    check: (options: {
      plans: string[];
      isTest?: boolean;
    }) => Promise<{
      hasActivePayment: boolean;
      appSubscriptions: Array<{
        id: string;
        name: string;
        status: string;
        test?: boolean;
        trialDays?: number;
      }>;
    }>;
    request: (options: {
      plan: string;
      isTest?: boolean;
      returnUrl?: string;
    }) => Promise<never>;
    cancel: (options: {
      subscriptionId: string;
      isTest?: boolean;
      prorate?: boolean;
    }) => Promise<unknown>;
  };
}

// 개발/심사 스토어(partnerDevelopment) 여부를 GraphQL로 자동 감지하여 과금 테스트 모드 분기
export async function resolveBillingTestMode(
  auth: MerchantAuthContext
): Promise<boolean> {
  const explicit = cleanEnv(process.env.SHOPIFY_BILLING_TEST).toLowerCase();
  if (explicit === "true") return true;
  if (explicit === "false") return false;
  if (auth.isDemoMode || !auth.admin) return true;

  try {
    const resp = await auth.admin.graphql(
      `#graphql
      query DisputeShieldShopPlanCheck {
        shop {
          plan {
            partnerDevelopment
          }
        }
      }`
    );
    const body = (await resp.json()) as {
      data?: { shop?: { plan?: { partnerDevelopment?: boolean } } };
    };
    if (typeof body?.data?.shop?.plan?.partnerDevelopment === "boolean") {
      return body.data.shop.plan.partnerDevelopment;
    }
  } catch (err) {
    console.warn(
      "[DisputeShield] partnerDevelopment 조회 경고, 테스트 과금 모드로 폴백:",
      err
    );
  }
  return true;
}

function isShopifyAuthenticatedRequest(request: Request): boolean {
  const url = new URL(request.url);
  const hasShopifyParams =
    url.searchParams.has("hmac") ||
    url.searchParams.has("id_token") ||
    url.searchParams.has("embedded") ||
    (url.searchParams.has("shop") && url.searchParams.has("host"));
  const hasBearer = Boolean(request.headers.get("authorization"));
  return hasShopifyParams || hasBearer;
}

function createPreservingRedirect(request: Request) {
  return (targetUrl: string, init?: ResponseInit | number) => {
    const reqUrl = new URL(request.url);
    const dest = new URL(targetUrl, reqUrl.origin);
    for (const key of ["shop", "host", "embedded", "locale"]) {
      const val = reqUrl.searchParams.get(key);
      if (val && !dest.searchParams.has(key)) {
        dest.searchParams.set(key, val);
      }
    }
    return remixRedirect(`${dest.pathname}${dest.search}`, init);
  };
}

// JWT 세션 토큰 페이로드 점검 (민감 시크릿 노출 없음)
function inspectIncomingSessionToken(request: Request): {
  hasToken: boolean;
  aud?: string;
  destShop?: string;
  isFresh?: boolean;
} {
  const url = new URL(request.url);
  const bearer = request.headers
    .get("authorization")
    ?.replace(/^Bearer\s+/i, "")
    .trim();
  const rawToken = bearer || url.searchParams.get("id_token") || "";
  if (!rawToken || rawToken.split(".").length !== 3) {
    return { hasToken: false };
  }

  try {
    const payloadPart = rawToken.split(".")[1];
    const jsonStr = Buffer.from(payloadPart, "base64url").toString("utf8");
    const decoded = JSON.parse(jsonStr) as {
      aud?: string;
      dest?: string;
      exp?: number;
    };
    const nowSec = Math.floor(Date.now() / 1000);
    const isFresh =
      typeof decoded.exp === "number" ? decoded.exp > nowSec + 5 : false;
    let destShop: string | undefined;
    if (decoded.dest) {
      try {
        destShop = new URL(decoded.dest).hostname;
      } catch {
        destShop = undefined;
      }
    }
    return {
      hasToken: true,
      aud: decoded.aud,
      destShop,
      isFresh,
    };
  } catch {
    return { hasToken: false };
  }
}

// 병렬 Remix 로더 실행 시 동일 스토어의 Token Exchange / Session upsert 직렬화 락
const inFlightShopLocks = new Map<string, Promise<unknown>>();

async function withShopLock<T>(
  shopKey: string,
  task: () => Promise<T>
): Promise<T> {
  const previous = inFlightShopLocks.get(shopKey) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  inFlightShopLocks.set(shopKey, next);
  try {
    return await next;
  } finally {
    if (inFlightShopLocks.get(shopKey) === next) {
      inFlightShopLocks.delete(shopKey);
    }
  }
}

/**
 * 프로덕션에서도 서버 에러의 실제 error.message 및 error.stack을 마스킹 없이 표시하기 위한 래퍼
 */
export async function withDetailedLoaderError<T>(
  scope: string,
  fn: () => Promise<T>
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof Response) {
      if (err.status !== 500) {
        throw err;
      }
      const bodyText = await err
        .clone()
        .text()
        .catch(() => "");
      if (!bodyText.trim()) {
        throw json(
          {
            __dsError: true,
            scope,
            name: "ShopifyTokenExchangeError",
            message: `Shopify authenticate.admin() threw an empty HTTP 500 Response during Managed Installation Token Exchange (resolvedAppUrl="${resolvedAppUrl}", apiKeyPrefix="${configuredApiKey.slice(0, 6)}..."). Verify SHOPIFY_API_KEY and SHOPIFY_API_SECRET on Render match your Partner app credentials.`,
            stack: new Error("Empty HTTP 500 thrown inside authenticate.admin")
              .stack,
          },
          { status: 500 }
        );
      }
      throw err;
    }

    const errorObj =
      err instanceof Error
        ? err
        : new Error(
            typeof err === "string" ? err : JSON.stringify(err)
          );

    console.error(`[DisputeShield ${scope} Error]:`, errorObj);

    throw json(
      {
        __dsError: true,
        scope,
        name: errorObj.name || "ServerError",
        message: errorObj.message || "Unknown server error",
        stack: errorObj.stack || "",
      },
      { status: 500 }
    );
  }
}

// 임베디드 요청에 shop은 있으나 host가 누락된 경우 base64 host 자동 보완
function ensureEmbeddedHostParam(
  request: Request,
  fallbackShop?: string
): Request {
  const url = new URL(request.url);
  if (url.searchParams.get("host")) {
    return request;
  }

  const shop = url.searchParams.get("shop") || fallbackShop || "";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/i.test(shop)) {
    return request;
  }

  if (!url.searchParams.get("shop")) {
    url.searchParams.set("shop", shop);
  }
  const encodedHost = Buffer.from(`${shop}/admin`, "utf8").toString("base64");
  url.searchParams.set("host", encodedHost);

  return new Request(url.toString(), request);
}

export async function authenticateMerchant(
  request: Request
): Promise<MerchantAuthContext> {
  const demoModeEnabled = cleanEnv(process.env.DEMO_MODE) === "true";

  if (!demoModeEnabled || isShopifyAuthenticatedRequest(request)) {
    const url = new URL(request.url);
    const tokenInfo = inspectIncomingSessionToken(request);
    const shopLockKey =
      tokenInfo.destShop || url.searchParams.get("shop") || "default-shop";
    const normalizedRequest = ensureEmbeddedHostParam(
      request,
      tokenInfo.destShop
    );

    if (
      tokenInfo.hasToken &&
      tokenInfo.aud &&
      tokenInfo.aud !== configuredApiKey
    ) {
      throw new Error(
        `SHOPIFY_API_KEY mismatch on Render: incoming Client ID "${tokenInfo.aud}" does not match configured "${configuredApiKey.slice(0, 6)}...".`
      );
    }

    const adminContext = await withShopLock(shopLockKey, async () => {
      try {
        return await authenticate.admin(normalizedRequest);
      } catch (firstErr) {
        if (firstErr instanceof Response) {
          const location = firstErr.headers.get("Location") || "";
          if (
            tokenInfo.hasToken &&
            tokenInfo.isFresh &&
            tokenInfo.aud === configuredApiKey &&
            location.includes("/auth/session-token")
          ) {
            throw new Error(
              "SHOPIFY_API_SECRET mismatch on Render: JWT signature verification failed. Check SHOPIFY_API_SECRET in Render > Environment."
            );
          }
          throw firstErr;
        }
        return await authenticate.admin(normalizedRequest);
      }
    });

    const { session, billing, admin } = adminContext;
    const embeddedRedirect =
      "redirect" in adminContext && typeof adminContext.redirect === "function"
        ? (adminContext.redirect as MerchantAuthContext["redirect"])
        : createPreservingRedirect(request);

    await ensureShopPolicy(session.shop);

    return {
      shop: session.shop,
      isEmbedded: true,
      isDemoMode: false,
      redirect: embeddedRedirect,
      admin: admin as unknown as MerchantAuthContext["admin"],
      billing: billing as unknown as MerchantAuthContext["billing"],
    };
  }

  const url = new URL(request.url);
  const shop = url.searchParams.get("shop") || DEMO_SHOP_DOMAIN;
  await ensureShopPolicy(shop);

  return {
    shop,
    isEmbedded:
      url.searchParams.get("embedded") === "1" ||
      Boolean(url.searchParams.get("host")),
    isDemoMode: true,
    redirect: createPreservingRedirect(request),
  };
}

/**
 * 구독 상태 확인 및 개발 스토어(Dev Store) 안전 폴백
 * 개발 스토어나 심사 환경에서도 대시보드가 절대 차단되거나 에러 나지 않도록 보장하며,
 * 판매자가 명시적으로 구독을 취소("UNSUBSCRIBED")한 경우에만 빌링 승인 페이지로 안내합니다.
 */
export async function requireActiveSubscription(
  request: Request
): Promise<MerchantAuthContext> {
  const auth = await authenticateMerchant(request);
  const policy = await ensureShopPolicy(auth.shop);
  const activeStatuses = new Set(["ACTIVE", "TRIALING"]);

  if (!auth.isDemoMode && auth.billing) {
    try {
      const isTest = await resolveBillingTestMode(auth);
      const billingCheck = await auth.billing.check({
        plans: [MONTHLY_PLAN],
        isTest,
      });

      if (billingCheck.hasActivePayment) {
        if (policy.subscriptionStatus !== "ACTIVE") {
          await prisma.shopPolicy
            .update({
              where: { shop: auth.shop },
              data: {
                subscriptionStatus: "ACTIVE",
                chargeId:
                  billingCheck.appSubscriptions[0]?.id ?? policy.chargeId,
              },
            })
            .catch(() => undefined);
        }
        return auth;
      }
    } catch (checkErr) {
      console.warn(
        `[DisputeShield] Billing check 경고 무시 (개발 스토어 안전 폴백 - ${auth.shop}):`,
        checkErr
      );
    }
  }

  if (activeStatuses.has(policy.subscriptionStatus)) {
    return auth;
  }

  throw auth.redirect("/app/billing?paywall=required");
}
