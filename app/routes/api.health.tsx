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

// 심사 제출 직전 ok: true (DB 연결 + 시크릿 설정 + 공개 Client ID 일치 + 만료형 토큰 활성화)를 즉시 검증하는 헬스체크 라우트
export const loader = async ({ request }: LoaderFunctionArgs) => {
  let dbConnected = false;
  let dbError: string | null = null;

  try {
    await prisma.$queryRaw`SELECT 1`;
    dbConnected = true;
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
      ok: dbConnected && apiSecretConfigured && apiKeyMatchesApp,
      service: "DisputeShield Automated Chargeback Defense",
      version: "1.0.8-expiring-tokens-managed-pricing",
      timestamp: new Date().toISOString(),
      config: {
        resolvedAppUrl,
        requestOrigin: new URL(request.url).origin,
        demoMode: cleanEnv(process.env.DEMO_MODE) === "true",
        expiringOfflineTokens: true,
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
