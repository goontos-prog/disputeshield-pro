import { useEffect, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import {
  Form,
  useActionData,
  useLoaderData,
  useLocation,
  useNavigate,
  useNavigation,
  useRevalidator,
  useRouteError,
} from "@remix-run/react";
import {
  Badge,
  Banner,
  BlockStack,
  Box,
  Button,
  ButtonGroup,
  Card,
  Divider,
  EmptyState,
  FormLayout,
  IndexTable,
  InlineGrid,
  InlineStack,
  Page,
  Select,
  Tabs,
  Text,
  TextField,
} from "@shopify/polaris";
import { ShopifyRouteErrorBoundary } from "~/components/ShopifyErrorBoundary";
import prisma from "~/db.server";
import {
  requireActiveSubscription,
  withDetailedLoaderError,
} from "~/services/auth.server";
import {
  clearSimulatedWorkspaceData,
  seedSampleDefenseWorkspace,
  simulateNewChargebackCase,
} from "~/services/demo-simulator.server";
import { generateDisputeEvidencePackage } from "~/services/evidence-generator.server";
import { ensureShopPolicy } from "~/services/policy.server";
import {
  calculateDashboardKpis,
  calculateVampAndPreventionRadar,
  createOrGetDisputeFromSyncedOrder,
  extractNumericShopifyId,
  isSimulatedDisputeOrderId,
  lookupAndSyncShopifyOrderByNumber,
  recordBuyerIncident,
  syncLiveShopifyOrders,
} from "~/services/risk-engine.server";
import { formatStoreCurrency } from "~/utils/currency";
import { formatDisputeReasonLabel } from "~/utils/dispute-reasons";
import {
  downloadAuthenticatedEvidencePdf,
  preserveEmbeddedSearch,
} from "./app";

const DISPUTE_REASON_OPTIONS = [
  {
    label: "Fraudulent (Visa 10.4 / MC 4837)",
    value: "FRAUDULENT",
  },
  {
    label: "Product Not Received (Visa 13.1 / MC 4855)",
    value: "PRODUCT_NOT_RECEIVED",
  },
  {
    label: "Product Unacceptable (Visa 13.3 / MC 4853)",
    value: "PRODUCT_UNACCEPTABLE",
  },
  {
    label: "Subscription Canceled (Visa 13.2 / MC 4841)",
    value: "SUBSCRIPTION_CANCELED",
  },
  {
    label: "Credit Not Processed (Visa 13.6 / MC 4860)",
    value: "CREDIT_NOT_PROCESSED",
  },
  {
    label: "Duplicate Processing (Visa 12.6 / MC 4834)",
    value: "DUPLICATE",
  },
];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  return withDetailedLoaderError("DashboardLoader", async () => {
    const auth = await requireActiveSubscription(request);

    // 대시보드 진입/갱신 시 실제 Shopify 스토어의 주문·송장·AVS/CVV·환불·통화를 실시간 초고속 diff 동기화
    const syncResult = await syncLiveShopifyOrders(auth, {
      first: 25,
      minIntervalMs: 3500,
    });
    const policy = await ensureShopPolicy(auth.shop);
    const url = new URL(request.url);
    const billingApproved = url.searchParams.get("billing") === "approved";

    const [
      disputes,
      highRiskCustomersCount,
      syncedOrders,
      totalSyncedOrdersCount,
    ] = await Promise.all([
      prisma.disputeCase.findMany({
        where: { shop: auth.shop },
        orderBy: [{ createdAt: "desc" }],
      }),
      prisma.riskCustomer.count({
        where: {
          shop: auth.shop,
          riskLevel: { in: ["HIGH", "MEDIUM"] },
        },
      }),
      prisma.syncedStoreOrder.findMany({
        where: { shop: auth.shop },
        orderBy: [{ orderCreatedAt: "desc" }],
        take: 20,
      }),
      prisma.syncedStoreOrder.count({
        where: { shop: auth.shop },
      }),
    ]);

    const kpis = calculateDashboardKpis(disputes, highRiskCustomersCount);
    const vampRadar = calculateVampAndPreventionRadar({
      disputes,
      syncedOrders,
      totalSyncedOrdersCount,
      storeDisplayName:
        policy.storeDisplayName || auth.shop.replace(/\.myshopify\.com$/i, ""),
      supportEmail: policy.supportEmail || `support@${auth.shop}`,
      monthlyPlanUsd: 29,
    });

    const disputeByOrderNumericId = new Map<string, string>();
    for (const d of disputes) {
      const numId = extractNumericShopifyId(d.shopifyOrderId);
      if (numId && !disputeByOrderNumericId.has(numId)) {
        disputeByOrderNumericId.set(numId, d.id);
      }
    }

    const currency = policy.currency || syncResult.shopCurrency || "USD";
    const simulatedDisputesCount = disputes.filter((d) =>
      isSimulatedDisputeOrderId(d.shopifyOrderId)
    ).length;

    return json({
      shop: auth.shop,
      currency,
      defaultCarrier: policy.defaultCarrier || "UPS",
      billingApproved,
      simulatedDisputesCount,
      kpis,
      vampRadar,
      syncedOrders: syncedOrders.map((o) => ({
        id: o.id,
        shopifyOrderId: o.shopifyOrderId,
        orderNumber: o.orderNumber,
        financialStatus: o.financialStatus,
        fulfillmentStatus: o.fulfillmentStatus,
        amount: o.amount,
        refundedAmount: o.refundedAmount,
        refundCount: o.refundCount,
        currency: o.currency || currency,
        carrier: o.carrier,
        trackingNumber: o.trackingNumber,
        trackingUrl: o.trackingUrl,
        avsResultCode: o.avsResultCode,
        cvvResultCode: o.cvvResultCode,
        cardCompany: o.cardCompany,
        lineItemsSummary: o.lineItemsSummary,
        orderCreatedAt: o.orderCreatedAt.toISOString(),
        linkedDisputeId: disputeByOrderNumericId.get(o.shopifyOrderId) ?? null,
      })),
      disputes: disputes.map((d) => ({
        id: d.id,
        shopifyOrderId: d.shopifyOrderId,
        isSimulated: isSimulatedDisputeOrderId(d.shopifyOrderId),
        orderNumber: d.orderNumber,
        reason: d.reason,
        status: d.status,
        amount: d.amount,
        currency: d.currency || currency,
        dueDate: d.dueDate.toISOString(),
        carrier: d.carrier,
        trackingNumber: d.trackingNumber,
        deliveryStatus: d.deliveryStatus,
        lineItemsSummary: d.lineItemsSummary,
        hasEvidence: Boolean(d.rebuttalLetterText),
        aiSource: d.aiSource,
      })),
    });
  });
};

interface DashboardActionResult {
  ok: boolean;
  notice?: string;
  navigateToDisputeId?: string;
}

export const action = async ({ request }: ActionFunctionArgs) => {
  return withDetailedLoaderError("DashboardAction", async () => {
    const auth = await requireActiveSubscription(request);
    const formData = await request.formData();
    const intent = String(formData.get("intent") || "");

    // 1) 심사 및 온보딩 테스트용 현실적인 신규 차지백 시뮬레이션
    if (intent === "simulate_chargeback") {
      const created = await simulateNewChargebackCase(auth.shop);
      return json<DashboardActionResult>({
        ok: true,
        notice: `Simulated new chargeback on Order ${created.orderNumber} (${formatStoreCurrency(created.amount, created.currency)} — ${created.reason}) with ${created.carrier} tracking #${created.trackingNumber}. Click "Generate Evidence PDF" to draft the rebuttal packet.`,
      });
    }

    // 2) 샘플 방어 케이스 일괄 로드
    if (intent === "seed_sample_cases") {
      await seedSampleDefenseWorkspace(auth.shop);
      return json<DashboardActionResult>({
        ok: true,
        notice:
          "Loaded sample chargeback cases and flagged repeat-refunder watchlist profiles.",
      });
    }

    // 2-b) 시뮬레이션/샘플 케이스 및 샘플 감시 목록 해시만 깔끔히 정리 (실제 스토어 주문 100% 보존)
    if (intent === "clear_simulated_cases") {
      const cleared = await clearSimulatedWorkspaceData(auth.shop);
      return json<DashboardActionResult>({
        ok: true,
        notice: `Cleared ${cleared.clearedDisputes} simulated test case(s) and ${cleared.clearedWatchlist} sample watchlist profile(s). Real store orders remain intact.`,
      });
    }

    // 3) 실제 Shopify 주문/배송/환불 GraphQL 강제 동기화
    if (intent === "sync_live_orders") {
      const syncResult = await syncLiveShopifyOrders(auth, {
        first: 50,
        force: true,
      });
      const totalDbOrders = await prisma.syncedStoreOrder.count({
        where: { shop: auth.shop },
      });
      if (syncResult.syncedOrdersCount === 0 && totalDbOrders === 0) {
        return json<DashboardActionResult>({
          ok: true,
          notice:
            "Connected to Store Admin Orders — 0 store orders placed yet. Place an order in Shopify Admin (auto-syncs in real time) or click 'Simulate New Chargeback' to test immediately.",
        });
      }
      return json<DashboardActionResult>({
        ok: true,
        notice: `Synced ${Math.max(syncResult.syncedOrdersCount, totalDbOrders)} real store order(s) from Shopify Admin and updated ${syncResult.flaggedBuyersUpdated} repeat-refund watchlist profile(s).`,
      });
    }

    // 3-a) 30~120일 전 과거 Shopify 주문도 주문번호(#1042 등)로 즉시 검색·동기화 (실전 셀러 핵심 기능)
    if (intent === "lookup_shopify_order") {
      const orderQuery = String(formData.get("orderQuery") || "").trim();
      if (!orderQuery) {
        return json<DashboardActionResult>({
          ok: false,
          notice: "Enter an Order # (e.g. #1001) to fetch from Shopify Admin.",
        });
      }
      const res = await lookupAndSyncShopifyOrderByNumber(auth, orderQuery);
      if (res.syncedOrdersCount === 0) {
        return json<DashboardActionResult>({
          ok: false,
          notice: `No Shopify order matching "${orderQuery}" was found in Store Admin. You can also register external Stripe/PayPal orders via "Add Custom Dispute Case".`,
        });
      }
      return json<DashboardActionResult>({
        ok: true,
        notice: `Fetched ${res.syncedOrdersCount} matching order(s) for "${orderQuery}" with live carrier & payment telemetry. Select a dispute reason below and click "Defend & Generate PDF".`,
      });
    }

    // 3-b) 실시간 동기화된 실제 Shopify 주문에서 선택한 사유 코드로 차지백 방어 케이스 + 영문 반박 PDF 즉시 생성
    if (intent === "defend_store_order") {
      const syncedOrderId = String(formData.get("syncedOrderId") || "");
      const reason = String(formData.get("reason") || "FRAUDULENT");
      const dispute = await createOrGetDisputeFromSyncedOrder(
        auth.shop,
        syncedOrderId,
        reason
      );
      if (!dispute.rebuttalLetterText) {
        await generateDisputeEvidencePackage(auth.shop, dispute.id);
      }
      return json<DashboardActionResult>({
        ok: true,
        navigateToDisputeId: dispute.id,
      });
    }

    // 4) 실제 셀러가 외부 결제사(Stripe, PayPal, Shopify Payments) 분쟁 건을 직접 등록
    if (intent === "create_custom_dispute") {
      const rawOrder =
        String(formData.get("orderNumber") || "").trim() || "#1101";
      const orderNumber = rawOrder.startsWith("#") ? rawOrder : `#${rawOrder}`;
      const reason = String(formData.get("reason") || "FRAUDULENT");
      const amount = Math.max(1, Number(formData.get("amount") || 125));
      const carrier = String(formData.get("carrier") || "UPS").trim() || "UPS";
      const trackingNumber = String(
        formData.get("trackingNumber") || ""
      ).trim();
      const trackingUrl = String(formData.get("trackingUrl") || "").trim();
      const lineItemsSummary =
        String(formData.get("lineItemsSummary") || "").trim() ||
        "Fulfilled Store Merchandise";
      const buyerEmail = String(formData.get("buyerEmail") || "").trim();
      const deliveryProofNote = String(
        formData.get("deliveryProofNote") || ""
      ).trim();
      const dueInDays = Math.max(1, Number(formData.get("dueInDays") || 7));

      const policy = await ensureShopPolicy(auth.shop);
      const created = await prisma.disputeCase.create({
        data: {
          shop: auth.shop,
          shopifyOrderId: `manual-${Date.now()}`,
          orderNumber,
          reason,
          status: "NEEDS_RESPONSE",
          amount,
          currency: policy.currency || "USD",
          dueDate: new Date(Date.now() + dueInDays * 24 * 60 * 60 * 1000),
          carrier,
          trackingNumber: trackingNumber || "TRACKED-ON-FILE",
          trackingUrl,
          deliveryStatus: "DELIVERED",
          deliveredAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
          deliveryProofNote:
            deliveryProofNote ||
            `${carrier} tracking confirmed delivery to checkout shipping address.`,
          lineItemsSummary,
          customerRef: buyerEmail,
        },
      });

      if (buyerEmail) {
        await recordBuyerIncident({
          shop: auth.shop,
          rawIdentifier: buyerEmail,
          orderNumber,
          incidentType: "DISPUTE",
          amount,
          signatureThreshold: policy.signatureThreshold,
        });
      }

      return json<DashboardActionResult>({
        ok: true,
        notice: `Created dispute defense case for Order ${created.orderNumber} (${formatStoreCurrency(created.amount, created.currency)}). Click "Generate Evidence PDF" to build your bank-ready rebuttal.`,
      });
    }

    // 5) 1-Click 영문 반박 리포트 생성 후 상세 PDF/인쇄 뷰로 SPA 즉시 전환
    if (intent === "generate_evidence") {
      const disputeId = String(formData.get("disputeId") || "");
      const { dispute } = await generateDisputeEvidencePackage(
        auth.shop,
        disputeId
      );
      return json<DashboardActionResult>({
        ok: true,
        navigateToDisputeId: dispute.id,
      });
    }

    // 6) 분쟁 상태 빠른 업데이트 (WON / SUBMITTED)
    if (intent === "update_status") {
      const disputeId = String(formData.get("disputeId") || "");
      const nextStatus = String(formData.get("nextStatus") || "SUBMITTED");
      await prisma.disputeCase.updateMany({
        where: { id: disputeId, shop: auth.shop },
        data: { status: nextStatus },
      });
      return json<DashboardActionResult>({
        ok: true,
        notice: `Updated dispute status to ${nextStatus}.`,
      });
    }

    return json<DashboardActionResult>({
      ok: false,
      notice: "Unknown dashboard action.",
    });
  });
};

function renderStatusBadge(status: string) {
  switch (status.toUpperCase()) {
    case "NEEDS_RESPONSE":
      return <Badge tone="critical">Needs Evidence</Badge>;
    case "EVIDENCE_READY":
      return <Badge tone="info">Evidence PDF Ready</Badge>;
    case "SUBMITTED":
      return <Badge tone="attention">Submitted to Bank</Badge>;
    case "WON":
      return <Badge tone="success">Won — Protected</Badge>;
    case "LOST":
      return <Badge>Closed (Lost)</Badge>;
    default:
      return <Badge>{status}</Badge>;
  }
}

function renderOrderFinancialBadge(status: string) {
  const upper = (status || "PAID").toUpperCase();
  if (upper.includes("PARTIALLY_REFUNDED")) {
    return <Badge tone="warning">Partially Refunded</Badge>;
  }
  if (upper.includes("REFUNDED") || upper === "VOIDED") {
    return (
      <Badge tone="critical">
        {upper === "VOIDED" ? "Voided" : "Refunded"}
      </Badge>
    );
  }
  if (upper === "PAID") {
    return <Badge tone="success">Paid</Badge>;
  }
  return <Badge tone="info">{upper}</Badge>;
}

export default function ChargebackDefenseDashboard() {
  const {
    currency,
    defaultCarrier,
    billingApproved,
    simulatedDisputesCount,
    kpis,
    vampRadar,
    syncedOrders,
    disputes,
  } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const revalidator = useRevalidator();
  const navigate = useNavigate();
  const location = useLocation();

  const [filterTab, setFilterTab] = useState(0);
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [orderSearchQuery, setOrderSearchQuery] = useState("");
  const [selectedReasonByOrder, setSelectedReasonByOrder] = useState<
    Record<string, string>
  >({});
  const [copiedPreventionId, setCopiedPreventionId] = useState<string | null>(
    null
  );

  // 수동 케이스 추가 폼 상태
  const [orderNumber, setOrderNumber] = useState("#1105");
  const [reason, setReason] = useState("FRAUDULENT");
  const [amount, setAmount] = useState("189.00");
  const [carrier, setCarrier] = useState(defaultCarrier);
  const [trackingNumber, setTrackingNumber] = useState("1Z999AA101948271");
  const [trackingUrl, setTrackingUrl] = useState("");
  const [lineItemsSummary, setLineItemsSummary] = useState(
    "1x Signature Leather Weekender Bag"
  );
  const [buyerEmail, setBuyerEmail] = useState("");
  const [deliveryProofNote, setDeliveryProofNote] = useState(
    "Carrier GPS delivery scan confirmed at buyer front door."
  );

  const isBusy = navigation.state !== "idle";

  useEffect(() => {
    if (actionData?.navigateToDisputeId) {
      navigate(
        preserveEmbeddedSearch(
          `/app/disputes/${actionData.navigateToDisputeId}`,
          location.search,
          { generated: "1" }
        )
      );
    }
  }, [actionData, location.search, navigate]);

  // 사용자가 검색창이나 모달에 입력 중이 아닐 때만 4.5초 주기로 조용히 백그라운드 동기화
  useEffect(() => {
    if (typeof window === "undefined") return;
    const interval = window.setInterval(() => {
      if (
        document.visibilityState === "visible" &&
        navigation.state === "idle" &&
        revalidator.state === "idle" &&
        !showCustomModal &&
        !downloadingId &&
        !orderSearchQuery.trim()
      ) {
        revalidator.revalidate();
      }
    }, 4500);
    return () => window.clearInterval(interval);
  }, [
    navigation.state,
    revalidator,
    showCustomModal,
    downloadingId,
    orderSearchQuery,
  ]);

  async function handleDirectPdfDownload(disputeId: string, orderNum: string) {
    try {
      setDownloadingId(disputeId);
      setDownloadError(null);
      await downloadAuthenticatedEvidencePdf(
        disputeId,
        orderNum,
        location.search
      );
    } catch (err) {
      setDownloadError(
        err instanceof Error ? err.message : "Could not download PDF."
      );
    } finally {
      setDownloadingId(null);
    }
  }

  function handleExportDisputesCsv() {
    if (typeof window === "undefined" || disputes.length === 0) return;
    const esc = (v: string | number | boolean) =>
      `"${String(v ?? "").replace(/"/g, '""')}"`;
    const header = [
      "Order Number",
      "Dispute Reason",
      "Network Rule",
      "Currency",
      "Amount",
      "Status",
      "Carrier",
      "Tracking Number",
      "Delivery Status",
      "Response Due Date",
      "Evidence PDF Ready",
      "Case Type",
    ].join(",");
    const rows = disputes.map((d) => {
      const meta = formatDisputeReasonLabel(d.reason);
      return [
        esc(d.orderNumber),
        esc(d.reason),
        esc(meta.networkCode),
        esc(d.currency),
        esc(d.amount.toFixed(2)),
        esc(d.status),
        esc(d.carrier),
        esc(d.trackingNumber),
        esc(d.deliveryStatus),
        esc(d.dueDate.slice(0, 10)),
        esc(d.hasEvidence ? "YES" : "NO"),
        esc(d.isSimulated ? "SIMULATED" : "LIVE"),
      ].join(",");
    });
    const csvContent = "\uFEFF" + [header, ...rows].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `DisputeShield-Cases-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function handleCopyPreventionEmail(id: string, template: string) {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      await navigator.clipboard.writeText(template);
      setCopiedPreventionId(id);
      setTimeout(() => setCopiedPreventionId(null), 3000);
    }
  }

  const filterTabs = [
    { id: "all", content: `All Disputes (${disputes.length})` },
    {
      id: "needs",
      content: `Needs Evidence (${disputes.filter((d) => d.status === "NEEDS_RESPONSE").length})`,
    },
    {
      id: "ready",
      content: `PDF Ready (${disputes.filter((d) => d.status === "EVIDENCE_READY").length})`,
    },
    {
      id: "resolved",
      content: `Submitted & Won (${disputes.filter((d) => d.status === "SUBMITTED" || d.status === "WON").length})`,
    },
  ];

  const filteredDisputes = disputes.filter((d) => {
    if (filterTab === 1) return d.status === "NEEDS_RESPONSE";
    if (filterTab === 2) return d.status === "EVIDENCE_READY";
    if (filterTab === 3) return d.status === "SUBMITTED" || d.status === "WON";
    return true;
  });

  const latestSyncedOrder = syncedOrders[0] ?? null;

  return (
    <Page
      title="Chargeback Defense & Pre-Dispute Prevention Center"
      subtitle="Visa Compelling Evidence 3.0 & Mastercard multi-exhibit PDF generator, VAMP 0.65% threshold monitor, and INR prevention alerts"
      primaryAction={
        <Form method="post">
          <input type="hidden" name="intent" value="simulate_chargeback" />
          <Button submit variant="primary" loading={isBusy}>
            Simulate New Chargeback
          </Button>
        </Form>
      }
      secondaryActions={[
        {
          content: showCustomModal ? "Hide Case Form" : "Add Custom Dispute Case",
          onAction: () => setShowCustomModal((v) => !v),
        },
        ...(disputes.length > 0
          ? [
              {
                content: "Export Disputes CSV",
                onAction: handleExportDisputesCsv,
              },
            ]
          : []),
        {
          content: "Watchlist",
          onAction: () =>
            navigate(preserveEmbeddedSearch("/app/risk", location.search)),
        },
      ]}
    >
      <BlockStack gap="500">
        {billingApproved && (
          <Banner
            title="DisputeShield Pro Subscription Activated"
            tone="success"
          >
            <p>
              Your 7-day free trial is active. Forensic order extraction,
              4-exhibit bank-ready English Rebuttal PDFs, Visa VAMP compliance
              monitoring, and repeat refunder alerts are unlocked.
            </p>
          </Banner>
        )}

        {actionData?.notice && (
          <Banner
            title={actionData.ok ? "DisputeShield Updated" : "Action Notice"}
            tone={actionData.ok ? "success" : "warning"}
          >
            <p>{actionData.notice}</p>
          </Banner>
        )}

        {downloadError && (
          <Banner title="PDF Download Notice" tone="critical">
            <p>{downloadError}</p>
          </Banner>
        )}

        {/* 상단 4대 핵심 KPI 카드 */}
        <InlineGrid columns={{ xs: 1, sm: 2, lg: 4 }} gap="400">
          <Card>
            <BlockStack gap="150">
              <InlineStack align="space-between" blockAlign="center">
                <Text as="span" variant="bodySm" tone="subdued">
                  Active Disputes
                </Text>
                {kpis.urgentDueCount > 0 && (
                  <Badge tone="critical">{`${kpis.urgentDueCount} Due Soon`}</Badge>
                )}
              </InlineStack>
              <Text as="p" variant="headingXl" fontWeight="bold">
                {kpis.activeDisputesCount}
              </Text>
              <Text as="span" variant="bodySm" tone="subdued">
                Open chargebacks requiring or awaiting bank decision
              </Text>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="150">
              <InlineStack align="space-between" blockAlign="center">
                <Text as="span" variant="bodySm" tone="subdued">
                  Total Amount Protected
                </Text>
                <Badge tone="success">{currency}</Badge>
              </InlineStack>
              <Text as="p" variant="headingXl" fontWeight="bold">
                {formatStoreCurrency(kpis.totalProtectedAmount, currency)}
              </Text>
              <Text as="span" variant="bodySm" tone="subdued">
                Defended with bank-ready evidence (
                {formatStoreCurrency(kpis.wonAmount, currency)} won)
              </Text>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="150">
              <InlineStack align="space-between" blockAlign="center">
                <Text as="span" variant="bodySm" tone="subdued">
                  Win &amp; Readiness Rate
                </Text>
                <Badge tone="info">{`${kpis.evidenceReadyCount} PDFs Ready`}</Badge>
              </InlineStack>
              <Text as="p" variant="headingXl" fontWeight="bold">
                {kpis.winRatePercent}%
              </Text>
              <Text as="span" variant="bodySm" tone="subdued">
                Adjudicated dispute win / evidence completion ratio
              </Text>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="150">
              <InlineStack align="space-between" blockAlign="center">
                <Text as="span" variant="bodySm" tone="subdued">
                  High-Risk Flagged Customers
                </Text>
                <Badge
                  tone={kpis.highRiskCustomersCount > 0 ? "warning" : "success"}
                >
                  Watchlist
                </Badge>
              </InlineStack>
              <Text as="p" variant="headingXl" fontWeight="bold">
                {kpis.highRiskCustomersCount}
              </Text>
              <InlineStack align="start">
                <Button
                  variant="plain"
                  onClick={() =>
                    navigate(preserveEmbeddedSearch("/app/risk", location.search))
                  }
                >
                  View Repeat Refunder Watchlist &rarr;
                </Button>
              </InlineStack>
            </BlockStack>
          </Card>
        </InlineGrid>

        {/* 2027 Visa VAMP 비율 건강도 & 플랜 ROI 보호 레이더 (분쟁이 없는 날에도 셀러에게 상시 경영 지표 제공) */}
        <Card>
          <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
            <BlockStack gap="150">
              <InlineStack gap="200" blockAlign="center">
                <Text as="h2" variant="headingSm">
                  Visa VAMP Acquirer Threshold Monitor (0.65% Rule)
                </Text>
                <Badge
                  tone={
                    vampRadar.vampStatus === "SAFE"
                      ? "success"
                      : vampRadar.vampStatus === "EARLY_WARNING"
                        ? "warning"
                        : "critical"
                  }
                >
                  {vampRadar.vampStatus === "SAFE"
                    ? `Safe Zone (${vampRadar.disputeRatePercent.toFixed(2)}%)`
                    : vampRadar.vampStatus === "EARLY_WARNING"
                      ? `Early Warning (${vampRadar.disputeRatePercent.toFixed(2)}%)`
                      : `Critical >0.90% (${vampRadar.disputeRatePercent.toFixed(2)}%)`}
                </Badge>
              </InlineStack>
              <Text as="p" variant="bodySm" tone="subdued">
                Live store dispute rate across{" "}
                <strong>{vampRadar.realDisputesCount}</strong> real dispute(s)
                ({vampRadar.orderBaselineCount} synced store orders; simulated
                test cases excluded).{" "}
                {vampRadar.vampStatus === "SAFE"
                  ? `Payout account is healthy below Visa's 0.65% VAMP monitoring threshold.`
                  : `Submit compelling evidence PDFs promptly and resolve unfulfilled orders below to protect gateway payouts.`}
              </Text>
            </BlockStack>

            <BlockStack gap="150">
              <InlineStack gap="200" blockAlign="center">
                <Text as="h2" variant="headingSm">
                  Representment &amp; Fee Savings ROI
                </Text>
                <Badge tone="info">
                  {kpis.evidenceReadyCount > 0
                    ? `+$${vampRadar.estimatedDisputeFeesSavedUsd} Network Fees Defended`
                    : "Unlimited $0 Commission"}
                </Badge>
              </InlineStack>
              <Text as="p" variant="bodySm" tone="subdued">
                Unlike 25%-commission recovery agencies, DisputeShield charges
                0% commission on won disputes—defending{" "}
                <strong>
                  {formatStoreCurrency(kpis.totalProtectedAmount, currency)}
                </strong>{" "}
                in order revenue plus{" "}
                <strong>${vampRadar.estimatedDisputeFeesSavedUsd}</strong> in
                card-network dispute fee exposure.
              </Text>
            </BlockStack>
          </InlineGrid>
        </Card>

        {/* 사전 차지백 예방 레이더: 결제 완료 후 미출고/송장 누락 주문 조기 경보 + 1클릭 고객 안심 이메일 복사 */}
        {vampRadar.preDisputeAtRiskOrders.length > 0 && (
          <Card>
            <BlockStack gap="300">
              <InlineStack align="space-between" blockAlign="center">
                <InlineStack gap="200" blockAlign="center">
                  <Text as="h2" variant="headingSm">
                    Pre-Dispute Prevention Alerts — Stop INR Chargebacks Before
                    Filing
                  </Text>
                  <Badge tone="warning">
                    {`${vampRadar.preDisputeAtRiskOrders.length} Order(s) Need Tracking`}
                  </Badge>
                </InlineStack>
              </InlineStack>
              <Text as="p" variant="bodySm" tone="subdued">
                Over 40% of friendly-fraud chargebacks (&ldquo;Product Not
                Received&rdquo; — Visa 13.1) occur when paid orders wait 24–48h+
                without a tracking update. Send a proactive tracking update or
                attach carrier tracking in Shopify Admin:
              </Text>
              <BlockStack gap="200">
                {vampRadar.preDisputeAtRiskOrders.map((riskOrd) => (
                  <Box
                    key={riskOrd.id}
                    background="bg-surface-secondary"
                    padding="300"
                    borderRadius="200"
                  >
                    <InlineStack
                      align="space-between"
                      blockAlign="center"
                      gap="300"
                    >
                      <BlockStack gap="050">
                        <InlineStack gap="200" blockAlign="center">
                          <Text as="span" variant="bodyMd" fontWeight="bold">
                            {riskOrd.orderNumber} (
                            {formatStoreCurrency(
                              riskOrd.amount,
                              riskOrd.currency
                            )}
                            )
                          </Text>
                          <Badge tone="attention">
                            {riskOrd.fulfillmentStatus}
                          </Badge>
                        </InlineStack>
                        <Text as="span" variant="bodySm" tone="subdued">
                          {riskOrd.issueLabel}
                        </Text>
                      </BlockStack>
                      <Button
                        size="slim"
                        onClick={() =>
                          handleCopyPreventionEmail(
                            riskOrd.id,
                            riskOrd.proactiveEmailTemplate
                          )
                        }
                      >
                        {copiedPreventionId === riskOrd.id
                          ? "Copied Buyer Update!"
                          : "Copy Proactive Buyer Email"}
                      </Button>
                    </InlineStack>
                  </Box>
                ))}
              </BlockStack>
            </BlockStack>
          </Card>
        )}

        {/* 실시간 주문 동기화, 과거 주문 번호(#) 직접 검색 및 데모 툴바 */}
        <Card>
          <BlockStack gap="300">
            <InlineStack align="space-between" blockAlign="center" gap="300">
              <BlockStack gap="050">
                <InlineStack gap="200" blockAlign="center">
                  <Text as="h2" variant="headingSm">
                    Real-Time Store Order Sync &amp; Historical Order Lookup
                  </Text>
                  <Badge tone="success">
                    {syncedOrders.length > 0
                      ? `Live Synced • Latest ${latestSyncedOrder?.orderNumber}`
                      : "Real-Time Webhook + GraphQL Active"}
                  </Badge>
                </InlineStack>
                <Text as="p" variant="bodySm" tone="subdued">
                  Pull any recent or 30–120 day historical Shopify order by
                  Order # (extracts live AVS/CVV, card brand, items, and carrier
                  tracking URL automatically), or test with 1-click simulation.
                </Text>
              </BlockStack>
              <ButtonGroup>
                <Form method="post">
                  <input type="hidden" name="intent" value="sync_live_orders" />
                  <Button submit loading={isBusy}>
                    Sync Store Orders
                  </Button>
                </Form>
                {simulatedDisputesCount > 0 ? (
                  <Form method="post">
                    <input
                      type="hidden"
                      name="intent"
                      value="clear_simulated_cases"
                    />
                    <Button submit loading={isBusy}>
                      {`Clear Simulated (${simulatedDisputesCount})`}
                    </Button>
                  </Form>
                ) : (
                  <Form method="post">
                    <input
                      type="hidden"
                      name="intent"
                      value="seed_sample_cases"
                    />
                    <Button submit loading={isBusy}>
                      Load Sample Cases
                    </Button>
                  </Form>
                )}
                <Form method="post">
                  <input
                    type="hidden"
                    name="intent"
                    value="simulate_chargeback"
                  />
                  <Button submit variant="primary" loading={isBusy}>
                    Simulate New Chargeback
                  </Button>
                </Form>
              </ButtonGroup>
            </InlineStack>

            <Form method="post">
              <input
                type="hidden"
                name="intent"
                value="lookup_shopify_order"
              />
              <InlineStack gap="200" blockAlign="end">
                <div style={{ flex: 1, maxWidth: "360px" }}>
                  <TextField
                    label="Fetch Any Historical Shopify Order by #"
                    labelHidden
                    name="orderQuery"
                    value={orderSearchQuery}
                    onChange={setOrderSearchQuery}
                    placeholder="Search Shopify Order # (e.g. #1001) to extract proof..."
                    autoComplete="off"
                  />
                </div>
                <Button submit loading={isBusy}>
                  Fetch Order Proof
                </Button>
              </InlineStack>
            </Form>
          </BlockStack>
        </Card>

        {/* 실시간 동기화된 실제 Shopify 스토어 주문 목록 — 사유 코드 선택 + 1클릭 증빙 PDF 즉시 생성 */}
        {syncedOrders.length > 0 && (
          <Card padding="0">
            <Box padding="400">
              <InlineStack align="space-between" blockAlign="center">
                <BlockStack gap="050">
                  <InlineStack gap="200" blockAlign="center">
                    <Text as="h2" variant="headingMd">
                      Live Synced Store Orders ({syncedOrders.length})
                    </Text>
                    <Badge tone="info">Forensic Store Telemetry</Badge>
                  </InlineStack>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Choose the bank&rsquo;s chargeback reason code for any real
                    Shopify order below and click{" "}
                    <strong>Defend &amp; Generate PDF</strong> to build a
                    4-exhibit representment dossier.
                  </Text>
                </BlockStack>
              </InlineStack>
            </Box>
            <Divider />
            <IndexTable
              selectable={false}
              itemCount={syncedOrders.length}
              resourceName={{
                singular: "store order",
                plural: "store orders",
              }}
              headings={[
                { title: "Order #" },
                { title: "Items & Card Auth" },
                { title: "Order Total" },
                { title: "Payment" },
                { title: "Carrier Tracking" },
                { title: "Reason & 1-Click Defense" },
              ]}
            >
              {syncedOrders.slice(0, 10).map((ord, idx) => {
                const chosenReason =
                  selectedReasonByOrder[ord.id] || "FRAUDULENT";
                return (
                  <IndexTable.Row id={ord.id} key={ord.id} position={idx}>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodyMd" fontWeight="bold">
                        {ord.orderNumber}
                      </Text>
                    </IndexTable.Cell>
                    <IndexTable.Cell>
                      <BlockStack gap="050">
                        <Text as="span" variant="bodySm">
                          {ord.lineItemsSummary.slice(0, 38)}
                          {ord.lineItemsSummary.length > 38 ? "..." : ""}
                        </Text>
                        {(ord.avsResultCode ||
                          ord.cvvResultCode ||
                          ord.cardCompany) && (
                          <Text as="span" variant="bodySm" tone="subdued">
                            {[
                              ord.cardCompany,
                              ord.avsResultCode
                                ? `AVS:${ord.avsResultCode}`
                                : "",
                              ord.cvvResultCode
                                ? `CVV:${ord.cvvResultCode}`
                                : "",
                            ]
                              .filter(Boolean)
                              .join(" • ")}
                          </Text>
                        )}
                      </BlockStack>
                    </IndexTable.Cell>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodyMd" fontWeight="semibold">
                        {formatStoreCurrency(ord.amount, ord.currency)}
                      </Text>
                    </IndexTable.Cell>
                    <IndexTable.Cell>
                      {renderOrderFinancialBadge(ord.financialStatus)}
                    </IndexTable.Cell>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodySm">
                        {ord.trackingNumber
                          ? `${ord.carrier} #${ord.trackingNumber.slice(0, 16)}`
                          : ord.fulfillmentStatus}
                      </Text>
                    </IndexTable.Cell>
                    <IndexTable.Cell>
                      {ord.linkedDisputeId ? (
                        <Button
                          size="slim"
                          onClick={() =>
                            navigate(
                              preserveEmbeddedSearch(
                                `/app/disputes/${ord.linkedDisputeId}`,
                                location.search
                              )
                            )
                          }
                        >
                          Open Evidence Packet
                        </Button>
                      ) : (
                        <Form method="post">
                          <input
                            type="hidden"
                            name="intent"
                            value="defend_store_order"
                          />
                          <input
                            type="hidden"
                            name="syncedOrderId"
                            value={ord.id}
                          />
                          <input
                            type="hidden"
                            name="reason"
                            value={chosenReason}
                          />
                          <InlineStack gap="150" wrap={false} blockAlign="center">
                            <div style={{ minWidth: "155px" }}>
                              <Select
                                label="Dispute Reason"
                                labelHidden
                                options={DISPUTE_REASON_OPTIONS}
                                value={chosenReason}
                                onChange={(val) =>
                                  setSelectedReasonByOrder((prev) => ({
                                    ...prev,
                                    [ord.id]: val,
                                  }))
                                }
                              />
                            </div>
                            <Button
                              submit
                              size="slim"
                              variant="primary"
                              loading={isBusy}
                            >
                              Defend &amp; Generate PDF
                            </Button>
                          </InlineStack>
                        </Form>
                      )}
                    </IndexTable.Cell>
                  </IndexTable.Row>
                );
              })}
            </IndexTable>
          </Card>
        )}

        {/* 실제 셀러용 수동 분쟁 케이스 빠른 생성 패널 (외부 Stripe / PayPal 등) */}
        {showCustomModal && (
          <Card>
            <Form method="post" onSubmit={() => setShowCustomModal(false)}>
              <input type="hidden" name="intent" value="create_custom_dispute" />
              <BlockStack gap="400">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="h2" variant="headingMd">
                    Create Dispute Defense Case (Shopify Payments / Stripe /
                    PayPal)
                  </Text>
                  <Button
                    variant="plain"
                    onClick={() => setShowCustomModal(false)}
                  >
                    Close
                  </Button>
                </InlineStack>
                <FormLayout>
                  <FormLayout.Group>
                    <TextField
                      label="Order Number"
                      name="orderNumber"
                      value={orderNumber}
                      onChange={setOrderNumber}
                      autoComplete="off"
                    />
                    <Select
                      label="Chargeback Reason Code"
                      name="reason"
                      options={DISPUTE_REASON_OPTIONS}
                      value={reason}
                      onChange={setReason}
                    />
                    <TextField
                      label={`Disputed Amount (${currency})`}
                      name="amount"
                      type="number"
                      step={0.01}
                      value={amount}
                      onChange={setAmount}
                      autoComplete="off"
                    />
                  </FormLayout.Group>
                  <FormLayout.Group>
                    <TextField
                      label="Shipping Carrier"
                      name="carrier"
                      value={carrier}
                      onChange={setCarrier}
                      autoComplete="off"
                    />
                    <TextField
                      label="Carrier Tracking Number"
                      name="trackingNumber"
                      value={trackingNumber}
                      onChange={setTrackingNumber}
                      autoComplete="off"
                    />
                    <TextField
                      label="Carrier Tracking URL (Optional)"
                      name="trackingUrl"
                      value={trackingUrl}
                      onChange={setTrackingUrl}
                      autoComplete="off"
                      placeholder="https://www.ups.com/track?tracknum=..."
                    />
                  </FormLayout.Group>
                  <FormLayout.Group>
                    <TextField
                      label="Fulfilled Line Items Summary"
                      name="lineItemsSummary"
                      value={lineItemsSummary}
                      onChange={setLineItemsSummary}
                      autoComplete="off"
                    />
                    <TextField
                      label="Carrier Delivery Proof Note"
                      name="deliveryProofNote"
                      value={deliveryProofNote}
                      onChange={setDeliveryProofNote}
                      autoComplete="off"
                    />
                    <TextField
                      label="Buyer Email (Optional — auto-hashed for Watchlist)"
                      name="buyerEmail"
                      value={buyerEmail}
                      onChange={setBuyerEmail}
                      autoComplete="off"
                      placeholder="buyer@domain.com"
                    />
                  </FormLayout.Group>
                  <InlineStack align="end" gap="200">
                    <Button onClick={() => setShowCustomModal(false)}>
                      Cancel
                    </Button>
                    <Button submit variant="primary" loading={isBusy}>
                      Save Dispute Case
                    </Button>
                  </InlineStack>
                </FormLayout>
              </BlockStack>
            </Form>
          </Card>
        )}

        {/* 활성 차지백 방어 테이블 */}
        <Card padding="0">
          <Box padding="300">
            <Tabs
              tabs={filterTabs}
              selected={filterTab}
              onSelect={setFilterTab}
            />
          </Box>
          <Divider />

          {filteredDisputes.length === 0 ? (
            <Box padding="600">
              <EmptyState
                heading="No chargeback cases in this view yet"
                image="https://cdn.shopify.com/s/files/1/0262/4071/2726/files/emptystate-files.png"
              >
                <p>
                  {syncedOrders.length > 0 ? (
                    <>
                      Select a dispute reason on any live store order above and
                      click <strong>Defend &amp; Generate PDF</strong>, or click{" "}
                      <strong>Simulate New Chargeback</strong> to test
                      multi-exhibit PDF generation right away.
                    </>
                  ) : (
                    <>
                      Click <strong>Simulate New Chargeback</strong> or{" "}
                      <strong>Load Sample Cases</strong> above to test 1-click
                      4-exhibit English Rebuttal PDF generation and repeat
                      refunder alerts immediately.
                    </>
                  )}
                </p>
                <Box paddingBlockStart="400">
                  <InlineStack align="center" gap="300">
                    <Form method="post">
                      <input
                        type="hidden"
                        name="intent"
                        value="simulate_chargeback"
                      />
                      <Button submit variant="primary" loading={isBusy}>
                        Simulate New Chargeback
                      </Button>
                    </Form>
                    <Form method="post">
                      <input
                        type="hidden"
                        name="intent"
                        value="seed_sample_cases"
                      />
                      <Button submit loading={isBusy}>
                        Load Sample Cases
                      </Button>
                    </Form>
                  </InlineStack>
                </Box>
              </EmptyState>
            </Box>
          ) : (
            <IndexTable
              selectable={false}
              itemCount={filteredDisputes.length}
              resourceName={{
                singular: "dispute case",
                plural: "dispute cases",
              }}
              headings={[
                { title: "Order #" },
                { title: "Reason & Network Rule" },
                { title: "Amount" },
                { title: "Carrier Proof" },
                { title: "Due Date" },
                { title: "Status" },
                { title: "Evidence Actions" },
              ]}
            >
              {filteredDisputes.map((d, index) => {
                const reasonMeta = formatDisputeReasonLabel(d.reason);
                const dueStr = new Date(d.dueDate).toLocaleDateString("en-US", {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                });

                return (
                  <IndexTable.Row id={d.id} key={d.id} position={index}>
                    <IndexTable.Cell>
                      <BlockStack gap="050">
                        <InlineStack gap="150" blockAlign="center">
                          <Text as="span" variant="bodyMd" fontWeight="bold">
                            {d.orderNumber}
                          </Text>
                          {d.isSimulated && <Badge>Simulated</Badge>}
                        </InlineStack>
                        <Text as="span" variant="bodySm" tone="subdued">
                          {d.lineItemsSummary.slice(0, 34)}
                          {d.lineItemsSummary.length > 34 ? "..." : ""}
                        </Text>
                      </BlockStack>
                    </IndexTable.Cell>

                    <IndexTable.Cell>
                      <BlockStack gap="100">
                        <Text as="span" variant="bodySm" fontWeight="semibold">
                          {reasonMeta.label}
                        </Text>
                        <InlineStack>
                          <Badge tone={reasonMeta.tone}>
                            {reasonMeta.networkCode}
                          </Badge>
                        </InlineStack>
                      </BlockStack>
                    </IndexTable.Cell>

                    <IndexTable.Cell>
                      <Text as="span" variant="bodyMd" fontWeight="bold">
                        {formatStoreCurrency(d.amount, d.currency)}
                      </Text>
                    </IndexTable.Cell>

                    <IndexTable.Cell>
                      <BlockStack gap="050">
                        <Text as="span" variant="bodySm" fontWeight="medium">
                          {d.carrier} • {d.deliveryStatus}
                        </Text>
                        <Text as="span" variant="bodySm" tone="subdued">
                          {d.trackingNumber
                            ? `#${d.trackingNumber.slice(0, 18)}`
                            : "Tracking Logged"}
                        </Text>
                      </BlockStack>
                    </IndexTable.Cell>

                    <IndexTable.Cell>
                      <Text as="span" variant="bodySm">
                        {dueStr}
                      </Text>
                    </IndexTable.Cell>

                    <IndexTable.Cell>
                      {renderStatusBadge(d.status)}
                    </IndexTable.Cell>

                    <IndexTable.Cell>
                      <InlineStack gap="200" wrap={false}>
                        {!d.hasEvidence ? (
                          <Form method="post">
                            <input
                              type="hidden"
                              name="intent"
                              value="generate_evidence"
                            />
                            <input
                              type="hidden"
                              name="disputeId"
                              value={d.id}
                            />
                            <Button
                              submit
                              variant="primary"
                              size="slim"
                              loading={isBusy}
                            >
                              Generate Evidence PDF
                            </Button>
                          </Form>
                        ) : (
                          <Button
                            variant="primary"
                            size="slim"
                            onClick={() =>
                              navigate(
                                preserveEmbeddedSearch(
                                  `/app/disputes/${d.id}`,
                                  location.search
                                )
                              )
                            }
                          >
                            Open Evidence Packet
                          </Button>
                        )}

                        <Button
                          size="slim"
                          loading={downloadingId === d.id}
                          onClick={() =>
                            handleDirectPdfDownload(d.id, d.orderNumber)
                          }
                        >
                          Download PDF
                        </Button>
                      </InlineStack>
                    </IndexTable.Cell>
                  </IndexTable.Row>
                );
              })}
            </IndexTable>
          )}
        </Card>
      </BlockStack>
    </Page>
  );
}

export function ErrorBoundary() {
  return (
    <ShopifyRouteErrorBoundary
      error={useRouteError()}
      scope="Chargeback Dashboard"
    />
  );
}
