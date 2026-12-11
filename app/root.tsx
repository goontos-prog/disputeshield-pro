import type {
  LinksFunction,
  LoaderFunctionArgs,
  MetaFunction,
} from "@remix-run/node";
import { json } from "@remix-run/node";
import {
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useLoaderData,
  useRouteError,
} from "@remix-run/react";
import polarisStyles from "@shopify/polaris/build/esm/styles.css?url";
import { ShopifyRouteErrorBoundary } from "~/components/ShopifyErrorBoundary";
import { configuredApiKey } from "~/shopify.server";

export const links: LinksFunction = () => [
  { rel: "stylesheet", href: polarisStyles },
  {
    rel: "preconnect",
    href: "https://cdn.shopify.com/",
  },
  {
    rel: "stylesheet",
    href: "https://cdn.shopify.com/static/fonts/inter/v4/styles.css",
  },
];

export const meta: MetaFunction = () => [
  { title: "DisputeShield — Automated Chargeback Defense & Evidence Generator" },
  {
    name: "description",
    content:
      "Automatically defend against credit card chargebacks, generate bank-ready rebuttal evidence PDFs, and flag repeat refunders.",
  },
];

// 임베디드 라우트(/app*, /auth*) 진입 시 <head> 최상단에 App Bridge v4 스크립트를 동기 로드하여
// Remix 클라이언트 번들이 초기화되기 전에 window.fetch 세션 토큰 인터셉터가 100% 활성화되도록 보장합니다.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const pathname = new URL(request.url).pathname;
  const shouldInjectHeadAppBridge =
    pathname === "/" ||
    pathname.startsWith("/app") ||
    pathname.startsWith("/auth/session-token") ||
    pathname.startsWith("/auth/exit-iframe");

  return json({
    apiKey: configuredApiKey,
    shouldInjectHeadAppBridge,
  });
};

const printStyles = `
@media print {
  .ds-no-print {
    display: none !important;
  }
  body {
    background: #ffffff !important;
  }
  .ds-print-packet {
    box-shadow: none !important;
    border: none !important;
    padding: 0 !important;
    margin: 0 !important;
  }
}
`;

export default function AppRoot() {
  const { apiKey, shouldInjectHeadAppBridge } = useLoaderData<typeof loader>();

  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        {shouldInjectHeadAppBridge && (
          <>
            <meta name="shopify-api-key" content={apiKey} />
            <script
              src="https://cdn.shopify.com/shopifycloud/app-bridge.js"
              data-api-key={apiKey}
            />
          </>
        )}
        <Meta />
        <Links />
        <style dangerouslySetInnerHTML={{ __html: printStyles }} />
      </head>
      <body>
        <Outlet />
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export function ErrorBoundary() {
  const error = useRouteError();

  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <title>DisputeShield — Application Notice</title>
        <Meta />
        <Links />
      </head>
      <body>
        <ShopifyRouteErrorBoundary error={error} scope="Root" />
        <Scripts />
      </body>
    </html>
  );
}
