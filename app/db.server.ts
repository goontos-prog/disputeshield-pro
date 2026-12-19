import { PrismaClient } from "@prisma/client";

// 개발 환경 HMR 및 프로덕션 연결 풀 싱글톤 유지용 전역 선언
declare global {
  // eslint-disable-next-line no-var
  var prismaGlobal: PrismaClient | undefined;
  // eslint-disable-next-line no-var
  var __disputeShieldKeepWarmStarted: boolean | undefined;
}

if (!global.prismaGlobal) {
  global.prismaGlobal = new PrismaClient();
}

const prisma: PrismaClient = global.prismaGlobal;

// 프로덕션(Render) 환경에서 PostgreSQL 유휴 소켓 끊김 및 인스턴스 콜드 스타트로 인한
// Shopify 웹훅 5초 타임아웃(6,000ms)을 방지하기 위한 경량 Keep-Warm 루프 (.unref()로 종료 블로킹 방지)
if (
  process.env.NODE_ENV === "production" &&
  !process.env.VITEST &&
  !global.__disputeShieldKeepWarmStarted
) {
  global.__disputeShieldKeepWarmStarted = true;
  const externalUrl = (
    process.env.RENDER_EXTERNAL_URL ||
    process.env.SHOPIFY_APP_URL ||
    "https://disputeshield-pro.onrender.com"
  )
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replace(/\/+$/, "");

  const timer = setInterval(async () => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      if (externalUrl.startsWith("https://")) {
        await fetch(`${externalUrl}/api/health`, {
          method: "GET",
          headers: { "User-Agent": "DisputeShield-KeepWarm/1.0" },
          signal: AbortSignal.timeout(8000),
        }).catch(() => undefined);
      }
    } catch {
      // 일시적 네트워크/DB 유휴 복구 중 오류는 무시
    }
  }, 8 * 60 * 1000);

  if (typeof timer.unref === "function") {
    timer.unref();
  }
}

export default prisma;
