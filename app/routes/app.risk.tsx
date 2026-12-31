import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import {
  Form,
  useActionData,
  useLoaderData,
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
  SIMULATED_SAMPLE_EMAILS,
} from "~/services/demo-simulator.server";
import { ensureShopPolicy } from "~/services/policy.server";
import {
  hashCustomerKey,
  recordBuyerIncident,
  syncLiveShopifyOrders,
} from "~/services/risk-engine.server";
import { formatStoreCurrency } from "~/utils/currency";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  return withDetailedLoaderError("RiskWatchlistLoader", async () => {
    const auth = await requireActiveSubscription(request);
    await syncLiveShopifyOrders(auth, { first: 25, minIntervalMs: 3500 });
    const policy = await ensureShopPolicy(auth.shop);

    const customers = await prisma.riskCustomer.findMany({
      where: { shop: auth.shop },
      orderBy: [{ riskScore: "desc" }, { lastIncidentAt: "desc" }],
    });

    const sampleKeySet = new Set(
      SIMULATED_SAMPLE_EMAILS.map((email) => hashCustomerKey(auth.shop, email))
    );
    const sampleProfilesCount = customers.filter((c) =>
      sampleKeySet.has(c.customerKey)
    ).length;

    const highCount = customers.filter((c) => c.riskLevel === "HIGH").length;
    const mediumCount = customers.filter(
      (c) => c.riskLevel === "MEDIUM"
    ).length;
    const signatureHoldCount = customers.filter(
      (c) => c.requireSignature
    ).length;
    const totalExposure = customers.reduce(
      (sum, c) => sum + c.totalRefundedAmount + c.totalDisputedAmount,
      0
    );

    return json({
      currency: policy.currency || "USD",
      signatureThreshold: policy.signatureThreshold,
      sampleProfilesCount,
      stats: {
        highCount,
        mediumCount,
        signatureHoldCount,
        totalExposure: Math.round(totalExposure * 100) / 100,
      },
      customers: customers.map((c) => {
        let reasons: string[] = [];
        try {
          reasons = JSON.parse(c.riskReasonsJson || "[]");
        } catch {
          reasons = [];
        }
        return {
          id: c.id,
          isSample: sampleKeySet.has(c.customerKey),
          maskedIdentifier: c.maskedIdentifier,
          lastOrderNumber: c.lastOrderNumber,
          totalOrders: c.totalOrders,
          refundCount: c.refundCount,
          disputeCount: c.disputeCount,
          totalRefundedAmount: c.totalRefundedAmount,
          totalDisputedAmount: c.totalDisputedAmount,
          riskScore: c.riskScore,
          riskLevel: c.riskLevel,
          recommendedAction: c.recommendedAction,
          requireSignature: c.requireSignature,
          reasons,
        };
      }),
    });
  });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  return withDetailedLoaderError("RiskWatchlistAction", async () => {
    const auth = await requireActiveSubscription(request);
    const policy = await ensureShopPolicy(auth.shop);
    const formData = await request.formData();
    const intent = String(formData.get("intent") || "");

    if (intent === "simulate_repeat_refunder") {
      const samplePool = [
        {
          email: "jordan.mercer@gmail.com",
          order: "#1102",
          amt: 196.0,
          type: "REFUND" as const,
        },
        {
          email: "vanessa.kline@hotmail.com",
          order: "#1098",
          amt: 265.0,
          type: "DISPUTE" as const,
        },
        {
          email: "tyler.brooks@icloud.com",
          order: "#1095",
          amt: 148.5,
          type: "REFUND" as const,
        },
      ];
      const existingCount = await prisma.riskCustomer.count({
        where: { shop: auth.shop },
      });
      const chosen = samplePool[existingCount % samplePool.length];

      await recordBuyerIncident({
        shop: auth.shop,
        rawIdentifier: chosen.email,
        orderNumber: chosen.order,
        incidentType: chosen.type,
        amount: chosen.amt,
        totalOrdersHint: 3,
        signatureThreshold: policy.signatureThreshold,
      });
      await recordBuyerIncident({
        shop: auth.shop,
        rawIdentifier: chosen.email,
        orderNumber: chosen.order,
        incidentType: "REFUND",
        amount: 84.0,
        totalOrdersHint: 3,
        signatureThreshold: policy.signatureThreshold,
      });

      return json({
        ok: true,
        notice:
          "Flagged repeat refunder incident and recalculated risk score & recommended fulfillment protection.",
      });
    }

    if (intent === "seed_watchlist") {
      await seedSampleDefenseWorkspace(auth.shop);
      return json({
        ok: true,
        notice: "Loaded sample repeat-refunder watchlist profiles.",
      });
    }

    if (intent === "clear_sample_watchlist") {
      const cleared = await clearSimulatedWorkspaceData(auth.shop);
      return json({
        ok: true,
        notice: `Cleared ${cleared.clearedWatchlist} simulated watchlist profile(s). Real store buyer profiles remain intact.`,
      });
    }

    if (intent === "sync_orders_risk") {
      const syncResult = await syncLiveShopifyOrders(auth, {
        first: 50,
        force: true,
      });
      return json({
        ok: true,
        notice: `Scanned ${syncResult.syncedOrdersCount} recent Shopify orders and updated ${syncResult.flaggedBuyersUpdated} buyer risk profiles.`,
      });
    }

    if (intent === "manual_flag_buyer") {
      const identifier = String(formData.get("identifier") || "").trim();
      const orderNumber =
        String(formData.get("orderNumber") || "#1108").trim() || "#1108";
      const incidentType =
        String(formData.get("incidentType") || "REFUND") === "DISPUTE"
          ? "DISPUTE"
          : "REFUND";
      const amount = Math.max(1, Number(formData.get("amount") || 120));

      if (!identifier) {
        return json({
          ok: false,
          notice: "Please enter a buyer email or customer ID to flag.",
        });
      }

      await recordBuyerIncident({
        shop: auth.shop,
        rawIdentifier: identifier,
        orderNumber: orderNumber.startsWith("#")
          ? orderNumber
          : `#${orderNumber}`,
        incidentType,
        amount,
        totalOrdersHint: 2,
        signatureThreshold: policy.signatureThreshold,
      });

      return json({
        ok: true,
        notice:
          "Hashed buyer identifier and updated Repeat Refunder Watchlist risk score.",
      });
    }

    if (intent === "toggle_signature_hold") {
      const id = String(formData.get("customerId") || "");
      const current = String(formData.get("current") || "") === "true";
      await prisma.riskCustomer.updateMany({
        where: { id, shop: auth.shop },
        data: {
          requireSignature: !current,
          recommendedAction: !current
            ? "Mandatory Adult Signature on Delivery Enabled by Merchant"
            : "Standard Tracked Fulfillment",
        },
      });
      return json({
        ok: true,
        notice: !current
          ? "Enabled mandatory signature-on-delivery protection for this buyer."
          : "Reverted buyer fulfillment rule to standard tracked delivery.",
      });
    }

    return json({ ok: false, notice: "Unknown watchlist action." });
  });
};

function renderRiskBadge(level: string, score: number) {
  const upper = level.toUpperCase();
  if (upper === "HIGH") {
    return <Badge tone="critical">{`High Risk (${score}/99)`}</Badge>;
  }
  if (upper === "MEDIUM") {
    return <Badge tone="warning">{`Medium Risk (${score}/99)`}</Badge>;
  }
  return <Badge tone="success">{`Low Risk (${score}/99)`}</Badge>;
}

export default function RepeatRefunderWatchlistPage() {
  const { currency, signatureThreshold, sampleProfilesCount, stats, customers } =
    useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();

  const [showAddForm, setShowAddForm] = useState(false);
  const [identifier, setIdentifier] = useState("");
  const [orderNumber, setOrderNumber] = useState("#1109");
  const [incidentType, setIncidentType] = useState("REFUND");
  const [amount, setAmount] = useState("155.00");

  const isBusy = navigation.state !== "idle";

  function handleExportWatchlistCsv() {
    if (typeof window === "undefined" || customers.length === 0) return;
    const esc = (v: string | number | boolean) =>
      `"${String(v ?? "").replace(/"/g, '""')}"`;
    const header = [
      "Masked Buyer Identifier",
      "Last Order",
      "Total Orders",
      "Refund Count",
      "Dispute Count",
      "Total Claim Exposure",
      "Currency",
      "Risk Score",
      "Risk Level",
      "Signature Required",
      "Recommended 3PL / Warehouse Action",
    ].join(",");
    const rows = customers.map((c) =>
      [
        esc(c.maskedIdentifier),
        esc(c.lastOrderNumber),
        esc(c.totalOrders),
        esc(c.refundCount),
        esc(c.disputeCount),
        esc((c.totalRefundedAmount + c.totalDisputedAmount).toFixed(2)),
        esc(currency),
        esc(c.riskScore),
        esc(c.riskLevel),
        esc(c.requireSignature ? "YES" : "NO"),
        esc(c.recommendedAction),
      ].join(",")
    );
    const csvContent = "\uFEFF" + [header, ...rows].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `DisputeShield-Watchlist-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  return (
    <Page
      title="Repeat Refunder & Fraud Risk Watchlist"
      subtitle="Privacy-safe SHA-256 hashed buyer monitoring & 3PL signature-hold export to stop serial friendly-fraud claims before fulfillment"
      primaryAction={
        <Form method="post">
          <input type="hidden" name="intent" value="simulate_repeat_refunder" />
          <Button submit variant="primary" loading={isBusy}>
            Simulate Repeat Refunder
          </Button>
        </Form>
      }
      secondaryActions={[
        {
          content: showAddForm ? "Hide Manual Flag Form" : "Flag Buyer Manually",
          onAction: () => setShowAddForm((v) => !v),
        },
        ...(customers.length > 0
          ? [
              {
                content: "Export Watchlist CSV",
                onAction: handleExportWatchlistCsv,
              },
            ]
          : []),
      ]}
    >
      <BlockStack gap="500">
        {actionData?.notice && (
          <Banner
            title={actionData.ok ? "Watchlist Updated" : "Validation Notice"}
            tone={actionData.ok ? "success" : "warning"}
          >
            <p>{actionData.notice}</p>
          </Banner>
        )}

        <InlineGrid columns={{ xs: 1, sm: 2, lg: 4 }} gap="400">
          <Card>
            <BlockStack gap="100">
              <Text as="span" variant="bodySm" tone="subdued">
                High-Risk Buyers
              </Text>
              <Text as="p" variant="headingXl" fontWeight="bold">
                {stats.highCount}
              </Text>
              <Text as="span" variant="bodySm" tone="subdued">
                Prior chargebacks or 3+ repeat refunds
              </Text>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="100">
              <Text as="span" variant="bodySm" tone="subdued">
                Medium-Risk Buyers
              </Text>
              <Text as="p" variant="headingXl" fontWeight="bold">
                {stats.mediumCount}
              </Text>
              <Text as="span" variant="bodySm" tone="subdued">
                Elevated refund frequency under monitoring
              </Text>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="100">
              <Text as="span" variant="bodySm" tone="subdued">
                Flagged Refund &amp; Dispute Exposure
              </Text>
              <Text as="p" variant="headingXl" fontWeight="bold">
                {formatStoreCurrency(stats.totalExposure, currency)}
              </Text>
              <Text as="span" variant="bodySm" tone="subdued">
                Cumulative claims across watchlist profiles
              </Text>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="100">
              <Text as="span" variant="bodySm" tone="subdued">
                Signature-on-Delivery Holds
              </Text>
              <Text as="p" variant="headingXl" fontWeight="bold">
                {stats.signatureHoldCount}
              </Text>
              <Text as="span" variant="bodySm" tone="subdued">
                Auto-triggered over{" "}
                {formatStoreCurrency(signatureThreshold, currency)} threshold
              </Text>
            </BlockStack>
          </Card>
        </InlineGrid>

        {showAddForm && (
          <Card>
            <Form method="post" onSubmit={() => setShowAddForm(false)}>
              <input type="hidden" name="intent" value="manual_flag_buyer" />
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">
                  Flag Suspicious Refunder / Chargeback Buyer
                </Text>
                <FormLayout>
                  <FormLayout.Group>
                    <TextField
                      label="Buyer Email or Customer ID (Stored as SHA-256 Hash + Masked Label)"
                      name="identifier"
                      value={identifier}
                      onChange={setIdentifier}
                      placeholder="customer@domain.com"
                      autoComplete="off"
                    />
                    <TextField
                      label="Recent Order Number"
                      name="orderNumber"
                      value={orderNumber}
                      onChange={setOrderNumber}
                      autoComplete="off"
                    />
                  </FormLayout.Group>
                  <FormLayout.Group>
                    <Select
                      label="Incident Type"
                      name="incidentType"
                      options={[
                        { label: "Repeat Refund Claim", value: "REFUND" },
                        { label: "Credit Card Chargeback", value: "DISPUTE" },
                      ]}
                      value={incidentType}
                      onChange={setIncidentType}
                    />
                    <TextField
                      label={`Claim Amount (${currency})`}
                      name="amount"
                      type="number"
                      step={0.01}
                      value={amount}
                      onChange={setAmount}
                      autoComplete="off"
                    />
                  </FormLayout.Group>
                  <InlineStack align="end" gap="200">
                    <Button onClick={() => setShowAddForm(false)}>
                      Cancel
                    </Button>
                    <Button submit variant="primary" loading={isBusy}>
                      Add to Watchlist
                    </Button>
                  </InlineStack>
                </FormLayout>
              </BlockStack>
            </Form>
          </Card>
        )}

        <Card padding="0">
          <Box padding="400">
            <InlineStack align="space-between" blockAlign="center">
              <BlockStack gap="050">
                <Text as="h2" variant="headingMd">
                  Monitored Buyer Risk Profiles
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">
                  Raw emails are immediately hashed with SHA-256 for GDPR
                  privacy while matching repeat offenders across new orders.
                </Text>
              </BlockStack>
              <ButtonGroup>
                {sampleProfilesCount > 0 && (
                  <Form method="post">
                    <input
                      type="hidden"
                      name="intent"
                      value="clear_sample_watchlist"
                    />
                    <Button submit loading={isBusy}>
                      {`Clear Sample (${sampleProfilesCount})`}
                    </Button>
                  </Form>
                )}
                <Form method="post">
                  <input type="hidden" name="intent" value="sync_orders_risk" />
                  <Button submit loading={isBusy}>
                    Sync Store Refund History
                  </Button>
                </Form>
              </ButtonGroup>
            </InlineStack>
          </Box>
          <Divider />

          {customers.length === 0 ? (
            <Box padding="600">
              <EmptyState
                heading="No repeat refunders flagged yet"
                image="https://cdn.shopify.com/s/files/1/0262/4071/2726/files/emptystate-files.png"
              >
                <p>
                  Click <strong>Simulate Repeat Refunder</strong> or{" "}
                  <strong>Load Sample Watchlist</strong> to preview risk scoring
                  and signature-on-delivery recommendations.
                </p>
                <Box paddingBlockStart="400">
                  <InlineStack align="center" gap="300">
                    <Form method="post">
                      <input
                        type="hidden"
                        name="intent"
                        value="simulate_repeat_refunder"
                      />
                      <Button submit variant="primary" loading={isBusy}>
                        Simulate Repeat Refunder
                      </Button>
                    </Form>
                    <Form method="post">
                      <input
                        type="hidden"
                        name="intent"
                        value="seed_watchlist"
                      />
                      <Button submit loading={isBusy}>
                        Load Sample Watchlist
                      </Button>
                    </Form>
                  </InlineStack>
                </Box>
              </EmptyState>
            </Box>
          ) : (
            <IndexTable
              selectable={false}
              itemCount={customers.length}
              resourceName={{
                singular: "flagged customer",
                plural: "flagged customers",
              }}
              headings={[
                { title: "Buyer (Masked)" },
                { title: "Last Order" },
                { title: "Refunds / Chargebacks" },
                { title: "Claim Exposure" },
                { title: "Risk Score" },
                { title: "Recommended Action" },
                { title: "Protection Rule" },
              ]}
            >
              {customers.map((c, idx) => (
                <IndexTable.Row id={c.id} key={c.id} position={idx}>
                  <IndexTable.Cell>
                    <BlockStack gap="050">
                      <InlineStack gap="150" blockAlign="center">
                        <Text as="span" variant="bodyMd" fontWeight="bold">
                          {c.maskedIdentifier}
                        </Text>
                        {c.isSample && <Badge>Sample</Badge>}
                      </InlineStack>
                      <Text as="span" variant="bodySm" tone="subdued">
                        {c.reasons[0] || "Monitored buyer"}
                      </Text>
                    </BlockStack>
                  </IndexTable.Cell>

                  <IndexTable.Cell>
                    <Text as="span" variant="bodyMd" fontWeight="semibold">
                      {c.lastOrderNumber || "—"}
                    </Text>
                  </IndexTable.Cell>

                  <IndexTable.Cell>
                    <Text as="span" variant="bodySm">
                      {c.refundCount} Refunds • {c.disputeCount} Disputes (
                      {c.totalOrders} orders)
                    </Text>
                  </IndexTable.Cell>

                  <IndexTable.Cell>
                    <Text as="span" variant="bodyMd" fontWeight="bold">
                      {formatStoreCurrency(
                        c.totalRefundedAmount + c.totalDisputedAmount,
                        currency
                      )}
                    </Text>
                  </IndexTable.Cell>

                  <IndexTable.Cell>
                    {renderRiskBadge(c.riskLevel, c.riskScore)}
                  </IndexTable.Cell>

                  <IndexTable.Cell>
                    <div style={{ maxWidth: "280px", whiteSpace: "normal" }}>
                      <Text as="p" variant="bodySm">
                        {c.recommendedAction}
                      </Text>
                    </div>
                  </IndexTable.Cell>

                  <IndexTable.Cell>
                    <Form method="post">
                      <input
                        type="hidden"
                        name="intent"
                        value="toggle_signature_hold"
                      />
                      <input type="hidden" name="customerId" value={c.id} />
                      <input
                        type="hidden"
                        name="current"
                        value={String(c.requireSignature)}
                      />
                      <Button
                        submit
                        size="slim"
                        tone={c.requireSignature ? "critical" : undefined}
                        loading={isBusy}
                      >
                        {c.requireSignature
                          ? "Signature Required ✓"
                          : "Require Signature"}
                      </Button>
                    </Form>
                  </IndexTable.Cell>
                </IndexTable.Row>
              ))}
            </IndexTable>
          )}
        </Card>
      </BlockStack>
    </Page>
  );
}

export function ErrorBoundary() {
  return (
    <ShopifyRouteErrorBoundary error={useRouteError()} scope="Risk Watchlist" />
  );
}
