import { isRouteErrorResponse } from "@remix-run/react";

interface DetailedDsErrorPayload {
  __dsError?: boolean;
  scope?: string;
  name?: string;
  message?: string;
  stack?: string;
}

/**
 * Shopify App Bridge 바운스/exit-iframe 스크립트 응답은 그대로 실행하고,
 * 모든 서버/클라이언트 예외의 실제 error.message 및 error.stack을 숨김 없이 즉시 출력하는 ErrorBoundary입니다.
 */
export function ShopifyRouteErrorBoundary({
  error,
  scope = "Application",
}: {
  error: unknown;
  scope?: string;
}) {
  // 1. Shopify App Bridge가 던진 HTML/스크립트 ErrorResponse(바운스 페이지, exit-iframe 등) 처리
  const isRemixErrorResponse =
    isRouteErrorResponse(error) ||
    (typeof error === "object" &&
      error !== null &&
      ((error as { constructor?: { name?: string } }).constructor?.name ===
        "ErrorResponse" ||
        (error as { constructor?: { name?: string } }).constructor?.name ===
          "ErrorResponseImpl"));

  if (isRemixErrorResponse) {
    const errResp = error as {
      status?: number;
      statusText?: string;
      data?: unknown;
    };
    if (
      typeof errResp.data === "string" &&
      (errResp.data.includes("<script") ||
        errResp.data.includes("app-bridge.js") ||
        errResp.status === 200)
    ) {
      return <div dangerouslySetInnerHTML={{ __html: errResp.data }} />;
    }
  }

  // 2. 실제 error.message 및 error.stack 추출 (프로덕션에서도 마스킹되지 않도록 구조화된 __dsError 지원)
  let statusLabel = "Runtime Error";
  let message = "Unknown error";
  let stackTrace = "";

  if (isRouteErrorResponse(error)) {
    statusLabel = `HTTP ${error.status} ${error.statusText || ""}`.trim();
    const payload = error.data as DetailedDsErrorPayload | string | null;

    if (
      payload &&
      typeof payload === "object" &&
      ("message" in payload || "__dsError" in payload)
    ) {
      statusLabel = `${statusLabel}${payload.name ? ` • ${payload.name}` : ""}`;
      message = payload.message || "Unhandled server error";
      stackTrace = payload.stack || "";
    } else if (typeof payload === "string" && payload.trim().length > 0) {
      message = payload;
    } else {
      message = JSON.stringify(payload ?? error);
    }
  } else if (error instanceof Error) {
    statusLabel = error.name || "Error";
    message = error.message || String(error);
    stackTrace = error.stack || "";
  } else if (typeof error === "string") {
    message = error;
  } else {
    try {
      message = JSON.stringify(error, null, 2);
    } catch {
      message = String(error);
    }
  }

  return (
    <div
      style={{
        fontFamily:
          "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
        backgroundColor: "#f1f2f4",
        minHeight: "100vh",
        padding: "28px 16px",
        boxSizing: "border-box",
      }}
    >
      <div
        style={{
          maxWidth: "820px",
          margin: "0 auto",
          backgroundColor: "#ffffff",
          border: "1px solid #e1e3e5",
          borderRadius: "12px",
          padding: "24px",
          boxShadow: "0 1px 3px rgba(0, 0, 0, 0.06)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
            marginBottom: "14px",
          }}
        >
          <span
            style={{
              fontSize: "16px",
              fontWeight: 700,
              color: "#202223",
            }}
          >
            DisputeShield — {scope} Error Diagnostic
          </span>
          <span
            style={{
              backgroundColor: "#fee9e8",
              color: "#8e1f0b",
              fontSize: "12px",
              fontWeight: 600,
              padding: "4px 10px",
              borderRadius: "999px",
            }}
          >
            {statusLabel}
          </span>
        </div>

        <div
          style={{
            backgroundColor: "#fff4f4",
            border: "1px solid #fdbdbd",
            borderRadius: "8px",
            padding: "12px 14px",
            marginBottom: "16px",
          }}
        >
          <div
            style={{
              fontSize: "12px",
              fontWeight: 700,
              color: "#8e1f0b",
              marginBottom: "4px",
            }}
          >
            error.message:
          </div>
          <pre
            style={{
              margin: 0,
              fontSize: "13px",
              lineHeight: 1.5,
              color: "#202223",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              fontFamily:
                "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
            }}
          >
            {message}
          </pre>
        </div>

        <div style={{ marginBottom: "16px" }}>
          <div
            style={{
              fontSize: "12px",
              fontWeight: 700,
              color: "#5c5f62",
              marginBottom: "6px",
            }}
          >
            error.stack:
          </div>
          <pre
            style={{
              margin: 0,
              padding: "12px",
              backgroundColor: "#1f2124",
              color: "#f1f2f4",
              borderRadius: "8px",
              fontSize: "11.5px",
              lineHeight: 1.5,
              overflowX: "auto",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              fontFamily:
                "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
            }}
          >
            {stackTrace || "(No stack trace available)"}
          </pre>
        </div>

        <div style={{ display: "flex", gap: "10px" }}>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              backgroundColor: "#008060",
              color: "#ffffff",
              border: "none",
              borderRadius: "8px",
              padding: "8px 16px",
              fontSize: "13px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Reload App
          </button>
        </div>
      </div>
    </div>
  );
}
