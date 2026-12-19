import { createHmac, timingSafeEqual } from "node:crypto";
import { configuredApiSecret } from "~/shopify.server";

export interface VerifiedShopifyWebhook<TPayload = Record<string, unknown>> {
  topic: string;
  shop: string;
  webhookId: string;
  apiVersion: string;
  payload: TPayload;
}

/**
 * Shopify 웹훅 초고속(<2ms) 순수 암호화 HMAC-SHA256 서명 검증기
 *
 * 기존 authenticate.webhook()이 expiringOfflineAccessTokens 활성화 환경에서
 * 웹훅 수신 시마다 DB 오프라인 세션을 조회하고 만료/제거된 스토어에 대해 OAuth 토큰 갱신 HTTP 요청을
 * 동기 실행하다가 500 오류 또는 5~6초 타임아웃(6,000ms)을 유발하는 문제를 원천 차단합니다.
 */
export async function verifyShopifyWebhook<TPayload = Record<string, unknown>>(
  request: Request,
  secretOverride?: string
): Promise<VerifiedShopifyWebhook<TPayload>> {
  if (request.method.toUpperCase() !== "POST") {
    throw new Response("Method Not Allowed", {
      status: 405,
      statusText: "Method Not Allowed",
    });
  }

  const hmacHeader =
    request.headers.get("X-Shopify-Hmac-Sha256") ??
    request.headers.get("x-shopify-hmac-sha256");

  if (!hmacHeader || !hmacHeader.trim()) {
    throw new Response("Unauthorized: Missing X-Shopify-Hmac-Sha256", {
      status: 401,
      statusText: "Unauthorized",
    });
  }

  const secret = (secretOverride ?? configuredApiSecret).trim();
  if (!secret) {
    throw new Response("Server Misconfigured: Missing SHOPIFY_API_SECRET", {
      status: 500,
    });
  }

  const rawBuffer = Buffer.from(await request.arrayBuffer());
  const expectedHmac = createHmac("sha256", secret)
    .update(rawBuffer)
    .digest("base64");

  const providedBuf = Buffer.from(hmacHeader.trim(), "utf8");
  const expectedBuf = Buffer.from(expectedHmac, "utf8");

  if (
    providedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(providedBuf, expectedBuf)
  ) {
    throw new Response("Unauthorized: Invalid HMAC signature", {
      status: 401,
      statusText: "Unauthorized",
    });
  }

  const rawTopic =
    request.headers.get("X-Shopify-Topic") ??
    request.headers.get("x-shopify-topic") ??
    "unknown";
  const rawShop =
    request.headers.get("X-Shopify-Shop-Domain") ??
    request.headers.get("x-shopify-shop-domain") ??
    "";
  const webhookId =
    request.headers.get("X-Shopify-Webhook-Id") ??
    request.headers.get("x-shopify-webhook-id") ??
    "";
  const apiVersion =
    request.headers.get("X-Shopify-API-Version") ??
    request.headers.get("x-shopify-api-version") ??
    "2026-10";

  let payload = {} as TPayload;
  if (rawBuffer.length > 0) {
    try {
      payload = JSON.parse(rawBuffer.toString("utf8")) as TPayload;
    } catch {
      throw new Response("Bad Request: Invalid JSON body", {
        status: 400,
        statusText: "Bad Request",
      });
    }
  }

  return {
    topic: rawTopic.trim().toLowerCase(),
    shop: rawShop.trim().toLowerCase(),
    webhookId: webhookId.trim(),
    apiVersion: apiVersion.trim(),
    payload,
  };
}

/**
 * DB 후속 작업을 Node 이벤트 루프 백그라운드에서 비동기 실행하여
 * Shopify의 엄격한 5초 웹훅 응답 제한(6,000ms 타임아웃) 전에 즉시 200 OK를 반환합니다.
 */
export function enqueueWebhookTask(
  label: string,
  task: () => Promise<unknown>
): void {
  setImmediate(() => {
    Promise.resolve()
      .then(task)
      .catch((err) => {
        console.error(`[DisputeShield Webhook Async Error] ${label}:`, err);
      });
  });
}

/**
 * 모든 Shopify 웹훅 라우트 공통 실행 래퍼:
 * - 위조/누락 HMAC -> 즉시 401 Unauthorized 반환
 * - 비-POST 메서드 -> 즉시 405 Method Not Allowed 반환
 * - 정상 HMAC -> 백그라운드 DB 처리 예약 후 즉시(<5ms) 200 OK 반환
 */
export async function handleShopifyWebhook<TPayload = Record<string, unknown>>(
  request: Request,
  onVerified?: (ctx: VerifiedShopifyWebhook<TPayload>) => Promise<void> | void
): Promise<Response> {
  let verified: VerifiedShopifyWebhook<TPayload>;
  try {
    verified = await verifyShopifyWebhook<TPayload>(request);
  } catch (responseOrErr) {
    if (responseOrErr instanceof Response) {
      return responseOrErr;
    }
    console.error("[DisputeShield Webhook Auth] 예외 발생:", responseOrErr);
    return new Response("Unauthorized", { status: 401 });
  }

  console.log(
    `[DisputeShield Fast Webhook] ${verified.topic} 검증 완료 (${verified.shop || "no-shop"})`
  );

  if (onVerified) {
    enqueueWebhookTask(`${verified.topic}:${verified.shop}`, async () => {
      await onVerified(verified);
    });
  }

  return new Response(null, { status: 200 });
}
