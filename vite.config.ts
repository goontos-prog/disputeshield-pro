import { vitePlugin as remix } from "@remix-run/dev";
import { installGlobals } from "@remix-run/node";
import { defineConfig, type UserConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

// Remix 글로벌 Fetch API 설치
installGlobals({ nativeFetch: true });

// Shopify CLI가 전달하는 HOST 환경변수를 SHOPIFY_APP_URL로 정규화
if (
  process.env.HOST &&
  (!process.env.SHOPIFY_APP_URL ||
    process.env.SHOPIFY_APP_URL === process.env.HOST)
) {
  process.env.SHOPIFY_APP_URL = process.env.HOST;
  delete process.env.HOST;
}

const host = new URL(process.env.SHOPIFY_APP_URL || "http://localhost:3000")
  .hostname;

let hmrConfig;
if (host === "localhost") {
  hmrConfig = {
    protocol: "ws",
    host: "localhost",
    port: 64999,
    clientPort: 64999,
  };
} else {
  hmrConfig = {
    protocol: "wss",
    host,
    port: parseInt(process.env.FRONTEND_PORT!) || 8002,
    clientPort: 443,
  };
}

export default defineConfig({
  resolve: {
    // React 중복 인스턴스 로드를 원천 방지
    dedupe: ["react", "react-dom"],
  },
  optimizeDeps: {
    // 콜드 스타트 시 Polaris 및 App Bridge 의존성 하이드레이션 경합 방지
    include: [
      "react",
      "react-dom",
      "react/jsx-runtime",
      "@shopify/polaris",
      "@shopify/polaris-icons",
      "@shopify/app-bridge-react",
    ],
  },
  css: {
    // 상위 워크스페이스 루트의 postcss.config.mjs 간섭 차단 (Polaris 순수 스타일 보존)
    postcss: {
      plugins: [],
    },
  },
  server: {
    port: Number(process.env.PORT || 3000),
    hmr: hmrConfig,
    fs: {
      allow: ["app", "node_modules"],
    },
  },
  plugins: [
    remix({
      ignoredRouteFiles: ["**/.*", "**/*.test.ts", "**/*.test.tsx"],
      future: {
        v3_fetcherPersist: true,
        v3_relativeSplatPath: true,
        v3_throwAbortReason: true,
        v3_lazyRouteDiscovery: true,
        v3_singleFetch: false,
      },
    }),
    tsconfigPaths(),
  ],
  build: {
    assetsInlineLimit: 0,
  },
  esbuild: {
    // 프로덕션 번들링 시 Remix ErrorResponseImpl 클래스명이 압축되어 Shopify 바운더리가 깨지는 현상 방지
    keepNames: true,
  },
}) satisfies UserConfig;
