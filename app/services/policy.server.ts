import prisma from "~/db.server";
import { MONTHLY_PLAN } from "~/shopify.server";

// 스토어 기본 환불 정책 및 구독 설정 조회/자동 생성 (병렬 Remix 로더 실행 시 P2002 유니크 충돌 방어)
export async function ensureShopPolicy(shop: string) {
  const existing = await prisma.shopPolicy.findUnique({
    where: { shop },
  });
  if (existing) {
    return existing;
  }

  const cleanHandle = shop.replace(/\.myshopify\.com$/i, "") || "merchant-store";

  try {
    return await prisma.shopPolicy.upsert({
      where: { shop },
      update: {},
      create: {
        shop,
        storeDisplayName: cleanHandle,
        supportEmail: `support@${cleanHandle}.com`,
        refundPolicyUrl: `https://${shop}/policies/refund-policy`,
        termsPolicyUrl: `https://${shop}/policies/terms-of-service`,
        returnWindowDays: 30,
        defaultCarrier: "UPS",
        signatureThreshold: 150.0,
        currency: "USD",
        planName: MONTHLY_PLAN,
        subscriptionStatus: "TRIALING",
        trialEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      },
    });
  } catch (upsertErr) {
    // 병렬 요청이 먼저 행을 생성한 경우 재조회하여 안전하게 반환
    const createdByPeer = await prisma.shopPolicy.findUnique({
      where: { shop },
    });
    if (createdByPeer) {
      return createdByPeer;
    }
    throw upsertErr;
  }
}
