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

// 심사 제출 직전, Shopify 3.1.3 IP Allowlist 검증(?ip=1) 및 GitHub Actions Keep-Warm이 호출하는 상태 검증 라우트
export const loader = async ({ request }: LoaderFunctionArgs) => {
  let dbConnected = false;
  let allTablesReady = false;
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

    const [deprecatedCount] = await Promise.all([
      prisma.session.count({
        where: {
          isOnline: false,
          expires: null,
          refreshToken: null,
        },
      }),
      prisma.shopPolicy.count(),
      prisma.disputeCase.findFirst({
        select: { id: true, trackingUrl: true, cardCompany: true },
      }),
      prisma.riskCustomer.count(),
      prisma.syncedStoreOrder.findFirst({
        select: { id: true, trackingUrl: true, avsResultCode: true },
      }),
    ]);

    deprecatedOfflineSessionsRemaining = deprecatedCount;
    allTablesReady = true;
  } catch (err) {
    allTablesReady = false;
    dbError = err instanceof Error ? err.message : String(err);
  }

  const reqUrl = new URL(request.url);
  let outboundIp: string | null = null;
  if (reqUrl.searchParams.get("ip") === "1") {
    try {
      const ipResp = await fetch("https://api.ipify.org?format=json", {
        signal: AbortSignal.timeout(4000),
      });
      const ipJson = (await ipResp.json()) as { ip?: string };
      outboundIp = ipJson.ip || null;
    } catch {
      outboundIp = null;
    }
  }

  const headers = enforceShopifyIframeHeaders(new Headers(), request.url);
  const apiKeyValidFormat = /^[a-f0-9]{32}$/i.test(configuredApiKey);
  const apiKeyMatchesDefault = configuredApiKey === DEFAULT_PUBLIC_CLIENT_ID;
  const apiSecretConfigured =
    configuredApiSecret !== "disputeshield_dev_api_secret_32chars_min" &&
    configuredApiSecret.length > 8;

  return json(
    {
      ok:
        dbConnected &&
        allTablesReady &&
        apiSecretConfigured &&
        apiKeyValidFormat &&
        deprecatedOfflineSessionsRemaining === 0,
      service: "DisputeShield Automated Chargeback Defense",
      version: "2.0.0-evergreen-vamp-ip-allowlist-ready",
      timestamp: new Date().toISOString(),
      config: {
        resolvedAppUrl,
        requestOrigin: reqUrl.origin,
        renderRegion: cleanEnv(process.env.RENDER_REGION) || null,
        outboundIp,
        demoMode: cleanEnv(process.env.DEMO_MODE) === "true",
        expiringOfflineTokens: true,
        deprecatedOfflineSessionsRemaining,
        fastHmacWebhooks: true,
        realtimeStoreOrderSync: true,
        vampRadarAndOrderLookup: true,
        allTablesReady,
        apiKeyValidFormat,
        apiKeyMatchesApp: apiKeyMatchesDefault,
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
