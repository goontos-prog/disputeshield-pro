/**
 * 다중 통화 스토어(USD, EUR, GBP, CAD, AUD, CHF, KRW 등) 금액을 안전하게 포맷팅합니다.
 */
export function formatStoreCurrency(
  amount: number,
  currencyCode = "USD"
): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const code = (currencyCode || "USD").trim().toUpperCase();
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(safeAmount);
  } catch {
    return `${code} ${safeAmount.toFixed(2)}`;
  }
}
