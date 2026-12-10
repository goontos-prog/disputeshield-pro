import { PrismaClient } from "@prisma/client";

// 개발 환경 HMR 시 Prisma 연결 풀 고갈을 방지하기 위한 글로벌 싱글톤 선언
declare global {
  // eslint-disable-next-line no-var
  var prismaGlobal: PrismaClient | undefined;
}

if (process.env.NODE_ENV !== "production") {
  if (!global.prismaGlobal) {
    global.prismaGlobal = new PrismaClient();
  }
}

const prisma: PrismaClient = global.prismaGlobal ?? new PrismaClient();

export default prisma;
