import { PrismaClient } from "@prisma/client";

// 개발 환경 HMR 및 프로덕션 연결 풀 싱글톤 유지용 전역 선언
// (Render 무료 월 750시간 및 Neon 무료 월 100 CU-hours 한도 보호를 위해 내부 자가 폴링 루프를 제거하여 유휴 시 자동 절전 허용)
declare global {
  // eslint-disable-next-line no-var
  var prismaGlobal: PrismaClient | undefined;
}

if (!global.prismaGlobal) {
  global.prismaGlobal = new PrismaClient();
}

const prisma: PrismaClient = global.prismaGlobal;

export default prisma;
