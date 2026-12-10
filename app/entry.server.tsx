import { PassThrough } from "node:stream";
import { renderToPipeableStream } from "react-dom/server";
import { RemixServer } from "@remix-run/react";
import {
  createReadableStreamFromReadable,
  type EntryContext,
} from "@remix-run/node";
import { isbot } from "isbot";
import { addDocumentResponseHeaders } from "./shopify.server";
import { enforceShopifyIframeHeaders } from "./utils/iframe-headers.server";

export const streamTimeout = 5000;

export default async function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  remixContext: EntryContext
) {
  // 1. Shopify 공식 응답 헤더 적용 (App Bridge preload 등)
  try {
    addDocumentResponseHeaders(request, responseHeaders);
  } catch (headerError) {
    console.warn("[DisputeShield] addDocumentResponseHeaders 경고:", headerError);
  }

  // 2. X-Frame-Options 제거 및 Shopify Admin iframe 허용 CSP 강제 보장
  enforceShopifyIframeHeaders(responseHeaders, request.url);

  const userAgent = request.headers.get("user-agent");
  const callbackName = isbot(userAgent ?? "") ? "onAllReady" : "onShellReady";

  return new Promise((resolve, reject) => {
    const { pipe, abort } = renderToPipeableStream(
      <RemixServer context={remixContext} url={request.url} />,
      {
        [callbackName]: () => {
          const body = new PassThrough();
          const stream = createReadableStreamFromReadable(body);

          responseHeaders.set("Content-Type", "text/html; charset=utf-8");
          enforceShopifyIframeHeaders(responseHeaders, request.url);

          resolve(
            new Response(stream, {
              headers: responseHeaders,
              status: responseStatusCode,
            })
          );
          pipe(body);
        },
        onShellError(error) {
          reject(error);
        },
        onError(error) {
          responseStatusCode = 500;
          console.error("[DisputeShield SSR Error]:", error);
        },
      }
    );

    setTimeout(abort, streamTimeout + 1000);
  });
}
