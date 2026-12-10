import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import {
  Form,
  useActionData,
  useLoaderData,
  useLocation,
  useNavigate,
  useNavigation,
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
  seedSampleDefenseWorkspace,
  simulateNewChargebackCase,
} from "~/services/demo-simulator.server";
import { generateDisputeEvidencePackage } from "~/services/evidence-generator.server";
import { ensureShopPolicy } from "~/services/policy.server";
import {
  calculateDashboardKpis,
  recordBuyerIncident,
  syncLiveShopifyOrders,
} from "~/services/risk-engine.server";
import { formatDisputeReasonLabel } from "~/utils/dispute-reasons";
import { preserveEmbeddedSearch } from "./app";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  return withDetailedLoaderError("DashboardLoader", async () => {
    const auth = await requireActiveSubscription(request);
    const policy = await ensureShopPolicy(auth.shop);
    const url = new URL(request.url);
    const billingApproved = url.searchParams.get("billing") === "approved";

    const [disputes, highRiskCustomersCount] = await Promise.all([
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
    ]);

    const kpis = calculateDashboardKpis(disputes, highRiskCustomersCount);

    return json({
      shop: auth.shop,
      currency: policy.currency || "USD",
      defaultCarrier: policy.defaultCarrier || "UPS",
      billingApproved,
      kpis,
      disputes: disputes.map((d) => ({
        id: d.id,
        orderNumber: d.orderNumber,
        reason: d.reason,
        status: d.status,
        amount: d.amount,
        currency: d.currency,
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

export const action = async ({ request }: ActionFunctionArgs) => {
  return withDetailedLoaderError("DashboardAction", async () => {
    const auth = await requireActiveSubscription(request);
    const formData = await request.formData();
    const intent = String(formData.get("intent") || "");

    // 1) 심사 및 온보딩 테스트용 현실적인 신규 차지백 시뮬레이션
    if (intent === "simulate_chargeback") {
      const created = await simulateNewChargebackCase(auth.shop);
      return json({
        ok: true,
        notice: `Simulated new chargeback on Order ${created.orderNumber} (${created.currency} ${created.amount.toFixed(2)} — ${created.reason}) with ${created.carrier} tracking #${created.trackingNumber}. Click "Generate Evidence PDF" to draft the rebuttal packet.`,
      });
    }

    // 2) 샘플 방어 케이스 일괄 로드
    if (intent === "seed_sample_cases") {
      await seedSampleDefenseWorkspace(auth.shop);
      return json({
        ok: true,
        notice:
          "Loaded sample chargeback cases and flagged repeat-refunder watchlist profiles.",
      });
    }

    // 3) 실제 Shopify 주문/배송/환불 GraphQL 동기화
    if (intent === "sync_live_orders") {
      const syncResult = await syncLiveShopifyOrders(auth);
      if (syncResult.syncedOrdersCount === 0) {
        return json({
          ok: true,
          notice:
            "Connected to Store Admin Orders API — 0 recent store orders found yet. Use 'Simulate New Chargeback' or 'Add Custom Dispute Case' to create a case right away.",
        });
      }
      return json({
        ok: true,
        notice: `Synced ${syncResult.syncedOrdersCount} store orders from Shopify Admin and updated ${syncResult.flaggedBuyersUpdated} repeat-refund watchlist profiles.`,
      });
    }

    // 4) 실제 셀러가 외부 결제사(Stripe, PayPal, Shopify Payments) 분쟁 건을 직접 등록
    if (intent === "create_custom_dispute") {
      const rawOrder = String(formData.get("orderNumber") || "").trim() || "#1101";
      const orderNumber = rawOrder.startsWith("#") ? rawOrder : `#${rawOrder}`;
      const reason = String(formData.get("reason") || "FRAUDULENT");
      const amount = Math.max(1, Number(formData.get("amount") || 125));
      const carrier = String(formData.get("carrier") || "UPS").trim() || "UPS";
      const trackingNumber = String(formData.get("trackingNumber") || "").trim();
      const lineItemsSummary =
        String(formData.get("lineItemsSummary") || "").trim() ||
        "Fulfilled Store Merchandise";
      const buyerEmail = String(formData.get("buyerEmail") || "").trim();
      const deliveryProofNote = String(formData.get("deliveryProofNote") || "").trim();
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

      return json({
        ok: true,
        notice: `Created dispute defense case for Order ${created.orderNumber} (${created.currency} ${created.amount.toFixed(2)}). Click "Generate Evidence PDF" to build your bank-ready rebuttal.`,
      });
    }

    // 5) 1-Click Gemini AI 영문 반박 리포트 생성 후 상세 PDF/인쇄 뷰로 즉시 이동
    if (intent === "generate_evidence") {
      const disputeId = String(formData.get("disputeId") || "");
      const { dispute } = await generateDisputeEvidencePackage(
        auth.shop,
        disputeId
      );
      return auth.redirect(`/app/disputes/${dispute.id}?generated=1`);
    }

    // 6) 분쟁 상태 빠른 업데이트 (WON / SUBMITTED)
    if (intent === "update_status") {
      const disputeId = String(formData.get("disputeId") || "");
      const nextStatus = String(formData.get("nextStatus") || "SUBMITTED");
      await prisma.disputeCase.updateMany({
        where: { id: disputeId, shop: auth.shop },
        data: { status: nextStatus },
      });
      return json({
        ok: true,
        notice: `Updated dispute status to ${nextStatus}.`,
      });
    }

    return json({ ok: false, notice: "Unknown dashboard action." });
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

export default function ChargebackDefenseDashboard() {
  const { currency, defaultCarrier, billingApproved, kpis, disputes } =
    useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const navigate = useNavigate();
  const location = useLocation();

  const [filterTab, setFilterTab] = useState(0);
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  // 수동 케이스 추가 폼 상태
  const [orderNumber, setOrderNumber] = useState("#1105");
  const [reason, setReason] = useState("FRAUDULENT");
  const [amount, setAmount] = useState("189.00");
  const [carrier, setCarrier] = useState(defaultCarrier);
  const [trackingNumber, setTrackingNumber] = useState("1Z999AA101948271");
  const [lineItemsSummary, setLineItemsSummary] = useState(
    "1x Signature Leather Weekender Bag"
  );
  const [buyerEmail, setBuyerEmail] = useState("");
  const [deliveryProofNote, setDeliveryProofNote] = useState(
    "Carrier GPS delivery scan confirmed at buyer front door."
  );

  const isBusy = navigation.state !== "idle";

  // App Bridge 인증 세션 토큰을 자동 첨부하는 fetch()로 PDF 바이너리를 즉시 다운로드
  async function handleDirectPdfDownload(disputeId: string, orderNum: string) {
    try {
      setDownloadingId(disputeId);
      setDownloadError(null);
      const targetUrl = preserveEmbeddedSearch(
        `/api/disputes/${disputeId}/pdf`,
        location.search
      );
      const resp = await fetch(targetUrl);
      if (!resp.ok) {
        throw new Error(`PDF generation failed (HTTP ${resp.status})`);
      }
      const blob = await resp.blob();
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const cleanOrder = orderNum.replace(/[^a-zA-Z0-9_-]/g, "");
      link.href = blobUrl;
      link.download = `DisputeShield-Evidence-Order-${cleanOrder || disputeId.slice(-6)}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
    } catch (err) {
      setDownloadError(
        err instanceof Error ? err.message : "Could not download PDF."
      );
    } finally {
      setDownloadingId(null);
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

  return (
    <Page
      title="Chargeback Defense & Evidence Center"
      subtitle="Automatically assemble Visa & Mastercard compelling evidence packets, AI English rebuttal PDFs, and repeat refunder alerts"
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
              Your 7-day free trial is active. Automated chargeback defense,
              1-click Gemini AI rebuttal PDFs, and repeat refunder alerts are
              fully unlocked.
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
                ${kpis.totalProtectedAmount.toLocaleString("en-US", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </Text>
              <Text as="span" variant="bodySm" tone="subdued">
                Defended with bank-ready evidence (${kpis.wonAmount.toFixed(2)} won)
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

        {/* 빠른 동기화 및 데모 툴바 */}
        <Card>
          <InlineStack align="space-between" blockAlign="center" gap="300">
            <BlockStack gap="050">
              <Text as="h2" variant="headingSm">
                Live Store Sync &amp; 1-Click Chargeback Simulation
              </Text>
              <Text as="p" variant="bodySm" tone="subdued">
                Pull real order &amp; carrier tracking telemetry via Store Admin
                GraphQL, add any external gateway dispute (Stripe / PayPal /
                Shopify Payments), or simulate a live chargeback in one click.
              </Text>
            </BlockStack>
            <ButtonGroup>
              <Form method="post">
                <input type="hidden" name="intent" value="sync_live_orders" />
                <Button submit loading={isBusy}>
                  Sync Store Orders
                </Button>
              </Form>
              <Form method="post">
                <input type="hidden" name="intent" value="seed_sample_cases" />
                <Button submit loading={isBusy}>
                  Load Sample Cases
                </Button>
              </Form>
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
        </Card>

        {/* 실제 셀러용 수동 분쟁 케이스 빠른 생성 패널 */}
        {showCustomModal && (
          <Card>
            <Form
              method="post"
              onSubmit={() => setShowCustomModal(false)}
            >
              <input type="hidden" name="intent" value="create_custom_dispute" />
              <BlockStack gap="400">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="h2" variant="headingMd">
                    Create Dispute Defense Case (Shopify Payments / Stripe / PayPal)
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
                      options={[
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
                      ]}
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
                      label="Buyer Email (Optional — auto-hashed for Watchlist)"
                      name="buyerEmail"
                      value={buyerEmail}
                      onChange={setBuyerEmail}
                      autoComplete="off"
                      placeholder="buyer@domain.com"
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
                  Click <strong>Simulate New Chargeback</strong> or{" "}
                  <strong>Load Sample Cases</strong> above to test 1-click AI
                  English rebuttal PDF generation and repeat refunder alerts
                  immediately.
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
                        <Text as="span" variant="bodyMd" fontWeight="bold">
                          {d.orderNumber}
                        </Text>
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
                        {d.currency} ${d.amount.toFixed(2)}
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
    <ShopifyRouteErrorBoundary error={useRouteError()} scope="Dashboard" />
  );
}
