import type { LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import prisma from "~/db.server";
import {
  cleanEnv,
  configuredApiKey,
  configuredApiSecret,
  resolvedAppUrl,
} from "~/shopify.server";
import { enforceShopifyIframeHeaders } from "~/utils/iframe-headers.server";

// 민감 시크릿 노출 없이 Render 배포 상태, DB 연결, API Key/Gemini 설정 여부를 확인하는 공개 진단 엔드포인트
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

  return json(
    {
      ok: dbConnected,
      service: "DisputeShield Automated Chargeback Defense",
      version: "1.0.0-production",
      timestamp: new Date().toISOString(),
      config: {
        resolvedAppUrl,
        requestOrigin: new URL(request.url).origin,
        demoMode: cleanEnv(process.env.DEMO_MODE) === "true",
        apiKeyConfigured:
          configuredApiKey !== "disputeshield_dev_api_key" &&
          configuredApiKey.length > 8,
        apiKeyPrefix: `${configuredApiKey.slice(0, 6)}...`,
        apiSecretConfigured:
          configuredApiSecret !== "disputeshield_dev_api_secret_32chars_min" &&
          configuredApiSecret.length > 8,
        geminiConfigured: Boolean(cleanEnv(process.env.GEMINI_API_KEY)),
        dbConnected,
        dbError,
      },
    },
    { headers }
  );
};
