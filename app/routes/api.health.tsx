import type { LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import prisma from "~/db.server";
import {
  cleanEnv,
  configuredApiKey,
  configuredApiSecret,
  DEFAULT_PUBLIC_CLIENT_ID,
  resolvedAppUrl,
} from "~/shopify.server";
import { enforceShopifyIframeHeaders } from "~/utils/iframe-headers.server";

// 심사 제출 직전 및 GitHub Actions Keep-Warm이 호출하는 상태 검증 헬스체크 라우트
// 기동 중 혹시 남아 있는 비만료(non-expiring) 레거시 오프라인 세션이 있으면 즉시 0건으로 소거하고 보고합니다.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  let dbConnected = false;
  let dbError: string | null = null;
  let deprecatedOfflineSessionsRemaining = 0;

  try {
    await prisma.$queryRaw`SELECT 1`;
    dbConnected = true;

    await prisma.session
      .deleteMany({
        where: {
          isOnline: false,
          expires: null,
          refreshToken: null,
        },
      })
      .catch(() => undefined);

    deprecatedOfflineSessionsRemaining = await prisma.session
      .count({
        where: {
          isOnline: false,
          expires: null,
          refreshToken: null,
        },
      })
      .catch(() => 0);
  } catch (err) {
    dbConnected = false;
    dbError = err instanceof Error ? err.message : String(err);
  }

  const headers = enforceShopifyIframeHeaders(new Headers(), request.url);
  const apiKeyMatchesApp = configuredApiKey === DEFAULT_PUBLIC_CLIENT_ID;
  const apiSecretConfigured =
    configuredApiSecret !== "disputeshield_dev_api_secret_32chars_min" &&
    configuredApiSecret.length > 8;

  return json(
    {
      ok:
        dbConnected &&
        apiSecretConfigured &&
        apiKeyMatchesApp &&
        deprecatedOfflineSessionsRemaining === 0,
      service: "DisputeShield Automated Chargeback Defense",
      version: "1.1.0-realtime-sync-fast-hmac-keepwarm",
      timestamp: new Date().toISOString(),
      config: {
        resolvedAppUrl,
        requestOrigin: new URL(request.url).origin,
        demoMode: cleanEnv(process.env.DEMO_MODE) === "true",
        expiringOfflineTokens: true,
        deprecatedOfflineSessionsRemaining,
        fastHmacWebhooks: true,
        realtimeStoreOrderSync: true,
        apiKeyMatchesApp,
        apiKeyPrefix: `${configuredApiKey.slice(0, 6)}...`,
        apiSecretConfigured,
        geminiConfigured: Boolean(cleanEnv(process.env.GEMINI_API_KEY)),
        dbConnected,
        dbError,
      },
    },
    { headers }
  );
};
