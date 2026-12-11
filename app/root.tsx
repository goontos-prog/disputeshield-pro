import type { LinksFunction, MetaFunction } from "@remix-run/node";
import {
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useRouteError,
} from "@remix-run/react";
import polarisStyles from "@shopify/polaris/build/esm/styles.css?url";
import { ShopifyRouteErrorBoundary } from "~/components/ShopifyErrorBoundary";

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
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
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
