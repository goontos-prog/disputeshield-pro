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

let bootDbVerified = false;
let bootAllTablesReady = false;
let lastVerifiedAt: string | null = null;

// 부팅 최초 1회 또는 ?db=1 / ?ip=1 호출 시에만 실제 Neon DB 쿼리를 수행하여 일상 헬스체크 시 Neon Scale-to-Zero(100 CU-h 무료 한도) 보호
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const reqUrl = new URL(request.url);
  const forceDbCheck =
    !bootDbVerified ||
    reqUrl.searchParams.get("db") === "1" ||
    reqUrl.searchParams.get("ip") === "1";

  let dbConnected = bootDbVerified && Boolean(cleanEnv(process.env.DATABASE_URL));
  let allTablesReady = bootAllTablesReady;
  let dbError: string | null = null;
  let deprecatedOfflineSessionsRemaining = 0;

  if (forceDbCheck) {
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
      bootDbVerified = true;
      bootAllTablesReady = true;
      lastVerifiedAt = new Date().toISOString();
    } catch (err) {
      allTablesReady = false;
      dbError = err instanceof Error ? err.message : String(err);
    }
  }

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
      version: "2.0.1-neon-scale-to-zero-ready",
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
        neonScaleToZeroProtected: !forceDbCheck,
        lastDbVerifiedAt: lastVerifiedAt,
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
