// 클라이언트/서버 공용: 차지백 사유 코드를 카드사 표준 영문 명칭 및 네트워크 규칙 코드로 변환
export function formatDisputeReasonLabel(reason: string): {
  label: string;
  networkCode: string;
  tone: "critical" | "warning" | "info" | "attention";
} {
  const normalized = (reason || "").toUpperCase().trim();
  switch (normalized) {
    case "FRAUDULENT":
      return {
        label: "Fraudulent (Unrecognized Transaction)",
        networkCode: "Visa 10.4 / MC 4837",
        tone: "critical",
      };
    case "PRODUCT_NOT_RECEIVED":
      return {
        label: "Product Not Received (INR)",
        networkCode: "Visa 13.1 / MC 4855",
        tone: "warning",
      };
    case "PRODUCT_UNACCEPTABLE":
      return {
        label: "Product Unacceptable / Not as Described",
        networkCode: "Visa 13.3 / MC 4853",
        tone: "attention",
      };
    case "SUBSCRIPTION_CANCELED":
      return {
        label: "Subscription / Recurring Canceled",
        networkCode: "Visa 13.2 / MC 4841",
        tone: "info",
      };
    case "CREDIT_NOT_PROCESSED":
      return {
        label: "Credit Not Processed",
        networkCode: "Visa 13.6 / MC 4860",
        tone: "attention",
      };
    case "DUPLICATE":
      return {
        label: "Duplicate Processing",
        networkCode: "Visa 12.6 / MC 4834",
        tone: "info",
      };
    default:
      return {
        label: reason || "General Cardholder Dispute",
        networkCode: "Visa 13.1 / General",
        tone: "warning",
      };
  }
}
