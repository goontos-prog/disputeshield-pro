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

export interface ActiveShopifySubscriptionInfo {
  id: string;
  name: string;
  status: string;
  test?: boolean;
  trialDays?: number;
}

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
}

export interface ShopInstallationSnapshot {
  isPartnerDevStore: boolean;
  appHandle: string;
  managedPricingUrl: string;
  activeSubscriptions: ActiveShopifySubscriptionInfo[];
}

function buildManagedPricingUrl(shopDomain: string, appHandle: string): string {
  const storeSlug = shopDomain.replace(/\.myshopify\.com$/i, "");
  return `https://admin.shopify.com/store/${storeSlug}/charges/${appHandle}/pricing_plans`;
}

// 스토어별 설치/구독 스냅샷 45초 메모리 캐시 (탭 전환 및 자동 갱신 시 불필요한 GraphQL 중복 호출을 제거하여 LCP < 1.2s 달성)
const installationSnapshotCache = new Map<
  string,
  { expiresAt: number; snapshot: ShopInstallationSnapshot }
>();

export function invalidateShopInstallationSnapshot(shop: string): void {
  if (!shop) return;
  installationSnapshotCache.delete(shop.toLowerCase());
}

/**
 * Managed App Pricing과 100% 호환되는 읽기 전용 Admin GraphQL 설치/구독 스냅샷 조회
 * (Managed Pricing 앱에서 금지된 appSubscriptionCreate 뮤테이션을 절대 호출하지 않아 GraphQL 오류율 0% 유지)
 */
export async function fetchShopInstallationSnapshot(
  auth: MerchantAuthContext,
  options?: { bypassCache?: boolean }
): Promise<ShopInstallationSnapshot> {
  const defaultHandle = "disputeshield-9";
  const fallback: ShopInstallationSnapshot = {
    isPartnerDevStore: true,
    appHandle: defaultHandle,
    managedPricingUrl: buildManagedPricingUrl(auth.shop, defaultHandle),
    activeSubscriptions: [],
  };

  if (auth.isDemoMode || !auth.admin) {
    return fallback;
  }

  const cacheKey = auth.shop.toLowerCase();
  const now = Date.now();
  if (!options?.bypassCache) {
    const cached = installationSnapshotCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.snapshot;
    }
  }

  try {
    const resp = await auth.admin.graphql(
      `#graphql
      query DisputeShieldInstallationSnapshot {
        shop {
          plan {
            partnerDevelopment
          }
        }
        currentAppInstallation {
          app {
            handle
          }
          activeSubscriptions {
            id
            name
            status
            test
            trialDays
          }
        }
      }`
    );

    const body = (await resp.json()) as {
      data?: {
        shop?: { plan?: { partnerDevelopment?: boolean } };
        currentAppInstallation?: {
          app?: { handle?: string };
          activeSubscriptions?: ActiveShopifySubscriptionInfo[];
        };
      };
    };

    const isPartnerDevStore =
      typeof body?.data?.shop?.plan?.partnerDevelopment === "boolean"
        ? body.data.shop.plan.partnerDevelopment
        : true;
    const appHandle =
      body?.data?.currentAppInstallation?.app?.handle || defaultHandle;
    const activeSubscriptions =
      body?.data?.currentAppInstallation?.activeSubscriptions ?? [];

    const snapshot: ShopInstallationSnapshot = {
      isPartnerDevStore,
      appHandle,
      managedPricingUrl: buildManagedPricingUrl(auth.shop, appHandle),
      activeSubscriptions,
    };

    installationSnapshotCache.set(cacheKey, {
      expiresAt: Date.now() + 45_000,
      snapshot,
    });

    return snapshot;
  } catch (err) {
    console.warn("[DisputeShield] 설치 스냅샷 조회 경고:", err);
    return fallback;
  }
}

const EMBEDDED_CTX_COOKIE = "ds_embedded_ctx";

export function buildEmbeddedContextCookie(shop: string, host: string): string {
  const payload = encodeURIComponent(JSON.stringify({ shop, host }));
  return `${EMBEDDED_CTX_COOKIE}=${payload}; Path=/; Max-Age=86400; SameSite=None; Secure; Partitioned; HttpOnly`;
}

export function parseEmbeddedContextCookie(request: Request): {
  shop?: string;
  host?: string;
} {
  const rawCookie = request.headers.get("cookie") || "";
  if (!rawCookie.includes(`${EMBEDDED_CTX_COOKIE}=`)) {
    return {};
  }
  for (const part of rawCookie.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${EMBEDDED_CTX_COOKIE}=`)) {
      const rawVal = trimmed.slice(EMBEDDED_CTX_COOKIE.length + 1);
      try {
        const parsed = JSON.parse(decodeURIComponent(rawVal)) as {
          shop?: string;
          host?: string;
        };
        return parsed;
      } catch {
        return {};
      }
    }
  }
  return {};
}

function isShopifyAuthenticatedRequest(request: Request): boolean {
  const url = new URL(request.url);
  const hasShopifyParams =
    url.searchParams.has("hmac") ||
    url.searchParams.has("id_token") ||
    url.searchParams.has("embedded") ||
    (url.searchParams.has("shop") && url.searchParams.has("host"));
  const hasBearer = Boolean(request.headers.get("authorization"));

  let hasEmbeddedReferer = false;
  const referer = request.headers.get("referer") || "";
  if (referer) {
    try {
      const refUrl = new URL(referer);
      if (refUrl.origin === url.origin && refUrl.searchParams.has("shop")) {
        hasEmbeddedReferer = true;
      }
    } catch {
      hasEmbeddedReferer = false;
    }
  }

  const cookieCtx = parseEmbeddedContextCookie(request);
  const hasEmbeddedCookie = Boolean(cookieCtx.shop);

  return (
    hasShopifyParams || hasBearer || hasEmbeddedReferer || hasEmbeddedCookie
  );
}

// Remix 내부 파라미터(_data, _index, 만료된 id_token 등)를 절대 복사하지 않고
// 오직 안전한 임베디드 컨텍스트(shop, host, embedded, locale)만 보존하는 상대 경로 리다이렉트 생성기
function createPreservingRedirect(request: Request, fallbackShop?: string) {
  return (targetUrl: string, init?: ResponseInit | number) => {
    const reqUrl = new URL(request.url);
    const dest = new URL(targetUrl, reqUrl.origin);
    const cookieCtx = parseEmbeddedContextCookie(request);

    for (const key of ["shop", "host", "embedded", "locale"]) {
      const val = reqUrl.searchParams.get(key);
      if (val && !dest.searchParams.has(key)) {
        dest.searchParams.set(key, val);
      }
    }

    const effectiveShop =
      dest.searchParams.get("shop") || fallbackShop || cookieCtx.shop || "";
    if (effectiveShop && !dest.searchParams.has("shop")) {
      dest.searchParams.set("shop", effectiveShop);
    }
    if (effectiveShop && !dest.searchParams.has("host")) {
      const effectiveHost =
        cookieCtx.host ||
        Buffer.from(`${effectiveShop}/admin`, "utf8").toString("base64");
      dest.searchParams.set("host", effectiveHost);
    }
    if (effectiveShop && !dest.searchParams.has("embedded")) {
      dest.searchParams.set("embedded", "1");
    }

    return remixRedirect(`${dest.pathname}${dest.search}`, init);
  };
}

// JWT 세션 토큰 페이로드 점검 (민감 시크릿 노출 없음)
function inspectIncomingSessionToken(request: Request): {
  hasToken: boolean;
  aud?: string;
  destShop?: string;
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
    };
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
            message: `Shopify authenticate.admin() returned HTTP 500 during Token Exchange (resolvedAppUrl="${resolvedAppUrl}", apiKeyPrefix="${configuredApiKey.slice(0, 6)}..."). Verify SHOPIFY_API_SECRET on Render matches your Shopify Dev Dashboard Client Secret.`,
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
        : new Error(typeof err === "string" ? err : JSON.stringify(err));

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

// 임베디드 요청(사이드바 NavMenu 이동 포함)에 shop/host가 누락된 경우 동일 출처 Referer, 쿠키 또는 base64 host로 자동 복원하여 /auth/login 튕김 원천 방지
export function ensureEmbeddedHostParam(
  request: Request,
  fallbackShop?: string
): Request {
  const url = new URL(request.url);
  let refererShop = "";
  let refererHost = "";

  const referer = request.headers.get("referer") || "";
  if (referer) {
    try {
      const refUrl = new URL(referer);
      if (refUrl.origin === url.origin) {
        refererShop = refUrl.searchParams.get("shop") || "";
        refererHost = refUrl.searchParams.get("host") || "";
      }
    } catch {
      // 잘못된 Referer 형식 무시
    }
  }

  const cookieCtx = parseEmbeddedContextCookie(request);
  const shop =
    url.searchParams.get("shop") ||
    fallbackShop ||
    refererShop ||
    cookieCtx.shop ||
    "";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/i.test(shop)) {
    return request;
  }

  let mutated = false;
  if (!url.searchParams.get("shop")) {
    url.searchParams.set("shop", shop);
    mutated = true;
  }

  if (!url.searchParams.get("host")) {
    const encodedHost =
      refererHost ||
      cookieCtx.host ||
      Buffer.from(`${shop}/admin`, "utf8").toString("base64");
    url.searchParams.set("host", encodedHost);
    mutated = true;
  }

  // iframe 내부 문서 요청(Sec-Fetch-Dest: iframe 또는 쿠키/Referer 복원)인 경우 embedded=1을 함께 보장하여 /auth/session-token 바운스로 연결
  const secFetchDest = (
    request.headers.get("sec-fetch-dest") || ""
  ).toLowerCase();
  const isRemixDataFetch = url.searchParams.has("_data");
  if (
    !isRemixDataFetch &&
    !url.searchParams.get("embedded") &&
    (secFetchDest === "iframe" || Boolean(cookieCtx.shop) || Boolean(refererShop))
  ) {
    url.searchParams.set("embedded", "1");
    mutated = true;
  }

  if (!mutated) {
    return request;
  }

  return new Request(url.toString(), request);
}

/**
 * 지원 중단된 구형 비만료(non-expiring) 오프라인 토큰이 DB에 남아 API 호출이 차단되는 현상을 막기 위해,
 * refreshToken과 expires가 모두 비어 있는 레거시 오프라인 세션을 자동 정리하여 최신 만료형 토큰으로 즉시 재교환되게 합니다.
 */
export async function purgeDeprecatedLegacyOfflineSessions(shop: string) {
  if (!shop || !shop.endsWith(".myshopify.com")) return;
  try {
    await prisma.session.deleteMany({
      where: {
        shop,
        isOnline: false,
        expires: null,
        refreshToken: null,
      },
    });
  } catch (err) {
    console.warn("[DisputeShield] 레거시 오프라인 세션 정리 경고:", err);
  }
}

export async function authenticateMerchant(
  request: Request
): Promise<MerchantAuthContext> {
  const demoModeEnabled = cleanEnv(process.env.DEMO_MODE) === "true";

  if (!demoModeEnabled || isShopifyAuthenticatedRequest(request)) {
    const tokenInfo = inspectIncomingSessionToken(request);
    const normalizedRequest = ensureEmbeddedHostParam(
      request,
      tokenInfo.destShop
    );
    const normalizedUrl = new URL(normalizedRequest.url);
    const shopLockKey =
      tokenInfo.destShop ||
      normalizedUrl.searchParams.get("shop") ||
      "default-shop";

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
      await purgeDeprecatedLegacyOfflineSessions(shopLockKey);

      try {
        return await authenticate.admin(normalizedRequest);
      } catch (firstErr) {
        // Shopify App Bridge의 정상적인 세션 토큰 갱신 바운스(302 /auth/session-token, 200 HTML, 401 Reauth 헤더 등)는 절대 가로채지 않고 그대로 전달
        if (firstErr instanceof Response) {
          throw firstErr;
        }
        return await authenticate.admin(normalizedRequest);
      }
    });

    const { session, admin } = adminContext;
    await ensureShopPolicy(session.shop);

    return {
      shop: session.shop,
      isEmbedded: true,
      isDemoMode: false,
      redirect: createPreservingRedirect(request, session.shop),
      admin: admin as unknown as MerchantAuthContext["admin"],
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
    redirect: createPreservingRedirect(request, shop),
  };
}

/**
 * Managed App Pricing 읽기 전용 구독 확인, 취소 동기화 및 개발/심사 스토어 안전 폴백
 * (심사 요건 2.3.3: 설치 직후 에러 없이 대시보드 UI로 즉시 리다이렉트 보장)
 */
export async function requireActiveSubscription(
  request: Request
): Promise<MerchantAuthContext> {
  const auth = await authenticateMerchant(request);
  const policy = await ensureShopPolicy(auth.shop);
  const activeStatuses = new Set(["ACTIVE", "TRIALING"]);
  const reqUrl = new URL(request.url);
  const bypassBillingCache =
    reqUrl.searchParams.has("billing") || reqUrl.searchParams.has("charge_id");

  if (!auth.isDemoMode && auth.admin) {
    const snapshot = await fetchShopInstallationSnapshot(auth, {
      bypassCache: bypassBillingCache,
    });
    const activeSub = snapshot.activeSubscriptions[0];

    if (activeSub) {
      if (
        policy.subscriptionStatus !== "ACTIVE" ||
        policy.chargeId !== activeSub.id
      ) {
        await prisma.shopPolicy
          .update({
            where: { shop: auth.shop },
            data: {
              planName: activeSub.name || MONTHLY_PLAN,
              subscriptionStatus: "ACTIVE",
              chargeId: activeSub.id,
            },
          })
          .catch(() => undefined);
      }
      return auth;
    }

    // 실제 Shopify Managed Pricing 구독(chargeId가 로컬 trial-이 아닌 경우)이 Shopify 측에서 취소된 경우 즉시 동기화
    if (policy.chargeId && !policy.chargeId.includes("/trial-")) {
      invalidateShopInstallationSnapshot(auth.shop);
      await prisma.shopPolicy
        .update({
          where: { shop: auth.shop },
          data: {
            subscriptionStatus: "CANCELLED",
            chargeId: null,
          },
        })
        .catch(() => undefined);
      throw auth.redirect("/app/billing?paywall=required");
    }

    if (
      snapshot.isPartnerDevStore &&
      activeStatuses.has(policy.subscriptionStatus)
    ) {
      return auth;
    }
  }

  if (activeStatuses.has(policy.subscriptionStatus)) {
    return auth;
  }

  throw auth.redirect("/app/billing?paywall=required");
}
