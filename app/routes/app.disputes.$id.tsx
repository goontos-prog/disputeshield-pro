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
  FormLayout,
  InlineGrid,
  InlineStack,
  Layout,
  List,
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
import { generateDisputeEvidencePackage } from "~/services/evidence-generator.server";
import { ensureShopPolicy } from "~/services/policy.server";
import { formatStoreCurrency } from "~/utils/currency";
import { formatDisputeReasonLabel } from "~/utils/dispute-reasons";
import {
  downloadAuthenticatedEvidencePdf,
  preserveEmbeddedSearch,
} from "./app";

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  return withDetailedLoaderError("DisputeDetailLoader", async () => {
    const auth = await requireActiveSubscription(request);
    const disputeId = params.id || "";
    const url = new URL(request.url);
    const justGenerated = url.searchParams.get("generated") === "1";

    let dispute = await prisma.disputeCase.findFirst({
      where: { id: disputeId, shop: auth.shop },
    });

    if (!dispute) {
      throw new Response("Dispute case not found", { status: 404 });
    }

    if (!dispute.rebuttalLetterText) {
      const generated = await generateDisputeEvidencePackage(
        auth.shop,
        dispute.id
      );
      dispute = generated.dispute;
    }

    const policy = await ensureShopPolicy(auth.shop);
    let checklist: string[] = [];
    try {
      checklist = JSON.parse(dispute.evidenceChecklistJson || "[]");
    } catch {
      checklist = [];
    }

    return json({
      justGenerated,
      policy: {
        shop: policy.shop,
        storeDisplayName: policy.storeDisplayName,
        supportEmail: policy.supportEmail,
        refundPolicyUrl: policy.refundPolicyUrl,
        returnWindowDays: policy.returnWindowDays,
      },
      dispute: {
        id: dispute.id,
        orderNumber: dispute.orderNumber,
        reason: dispute.reason,
        status: dispute.status,
        amount: dispute.amount,
        currency: dispute.currency || policy.currency || "USD",
        dueDate: dispute.dueDate.toISOString(),
        carrier: dispute.carrier,
        trackingNumber: dispute.trackingNumber,
        trackingUrl: dispute.trackingUrl || "",
        deliveryStatus: dispute.deliveryStatus,
        deliveredAt: dispute.deliveredAt?.toISOString() ?? null,
        deliveryProofNote: dispute.deliveryProofNote,
        avsResult: dispute.avsResult,
        cvvResult: dispute.cvvResult,
        billingZipMatch: dispute.billingZipMatch,
        priorOrdersCount: dispute.priorOrdersCount,
        lineItemsSummary: dispute.lineItemsSummary,
        customerNotes: dispute.customerNotes,
        rebuttalLetterText: dispute.rebuttalLetterText || "",
        checklist,
        aiSource: dispute.aiSource || "structured-legal-engine",
        evidenceGeneratedAt: dispute.evidenceGeneratedAt?.toISOString() ?? null,
      },
    });
  });
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  return withDetailedLoaderError("DisputeDetailAction", async () => {
    const auth = await requireActiveSubscription(request);
    const disputeId = params.id || "";
    const formData = await request.formData();
    const intent = String(formData.get("intent") || "");

    const existing = await prisma.disputeCase.findFirst({
      where: { id: disputeId, shop: auth.shop },
    });
    if (!existing) {
      throw new Response("Dispute case not found", { status: 404 });
    }

    // 1) 사유 코드/택배 송장/송장 URL/AVS/CVV/상담 로그 수정 후 반박 서한 & 4-Exhibit PDF 즉시 재생성
    if (intent === "save_and_regenerate") {
      await prisma.disputeCase.update({
        where: { id: existing.id },
        data: {
          reason: String(formData.get("reason") || existing.reason),
          carrier: String(formData.get("carrier") || existing.carrier),
          trackingNumber: String(formData.get("trackingNumber") || ""),
          trackingUrl: String(formData.get("trackingUrl") || ""),
          deliveryStatus: String(
            formData.get("deliveryStatus") || "DELIVERED"
          ),
          deliveryProofNote: String(formData.get("deliveryProofNote") || ""),
          avsResult: String(formData.get("avsResult") || existing.avsResult),
          cvvResult: String(formData.get("cvvResult") || existing.cvvResult),
          priorOrdersCount: Math.max(
            0,
            Number(formData.get("priorOrdersCount") || 0)
          ),
          lineItemsSummary: String(
            formData.get("lineItemsSummary") || existing.lineItemsSummary
          ),
          customerNotes: String(formData.get("customerNotes") || ""),
        },
      });

      await generateDisputeEvidencePackage(auth.shop, existing.id);

      return json({
        ok: true,
        message:
          "Updated dispute classification & fulfillment proof and regenerated the 4-Exhibit English Rebuttal Dossier & PDF.",
      });
    }

    // 2) 판매자가 반박문 문구를 직접 다듬어 저장
    if (intent === "save_manual_letter") {
      const editedText = String(formData.get("rebuttalLetterText") || "").trim();
      await prisma.disputeCase.update({
        where: { id: existing.id },
        data: {
          rebuttalLetterText: editedText || existing.rebuttalLetterText,
          status:
            existing.status === "NEEDS_RESPONSE"
              ? "EVIDENCE_READY"
              : existing.status,
        },
      });
      return json({
        ok: true,
        message:
          "Saved customized rebuttal letter. Your downloadable PDF now includes these exact edits.",
      });
    }

    // 3) 은행 제출 완료 / 승소 / 패소 상태 전환
    if (intent === "set_case_status") {
      const nextStatus = String(formData.get("nextStatus") || "SUBMITTED");
      await prisma.disputeCase.update({
        where: { id: existing.id },
        data: { status: nextStatus },
      });
      return json({
        ok: true,
        message: `Case status updated to ${nextStatus}.`,
      });
    }

    return json({ ok: false, message: "Unknown action." });
  });
};

export default function DisputeEvidenceWorkspacePage() {
  const { justGenerated, policy, dispute } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const navigate = useNavigate();
  const location = useLocation();

  const [reason, setReason] = useState(dispute.reason);
  const [carrier, setCarrier] = useState(dispute.carrier);
  const [trackingNumber, setTrackingNumber] = useState(dispute.trackingNumber);
  const [trackingUrl, setTrackingUrl] = useState(dispute.trackingUrl);
  const [deliveryStatus, setDeliveryStatus] = useState(dispute.deliveryStatus);
  const [deliveryProofNote, setDeliveryProofNote] = useState(
    dispute.deliveryProofNote
  );
  const [avsResult, setAvsResult] = useState(dispute.avsResult);
  const [cvvResult, setCvvResult] = useState(dispute.cvvResult);
  const [priorOrdersCount, setPriorOrdersCount] = useState(
    String(dispute.priorOrdersCount)
  );
  const [lineItemsSummary, setLineItemsSummary] = useState(
    dispute.lineItemsSummary
  );
  const [customerNotes, setCustomerNotes] = useState(dispute.customerNotes);

  const [isEditingLetter, setIsEditingLetter] = useState(false);
  const [editableLetter, setEditableLetter] = useState(
    dispute.rebuttalLetterText
  );
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const isBusy = navigation.state !== "idle";
  const reasonMeta = formatDisputeReasonLabel(dispute.reason);

  async function handleDownloadOfficialPdf() {
    try {
      setDownloadingPdf(true);
      setPdfError(null);
      await downloadAuthenticatedEvidencePdf(
        dispute.id,
        dispute.orderNumber,
        location.search
      );
    } catch (err) {
      setPdfError(
        err instanceof Error ? err.message : "Could not download PDF."
      );
    } finally {
      setDownloadingPdf(false);
    }
  }

  async function handleCopyRebuttal() {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      await navigator.clipboard.writeText(dispute.rebuttalLetterText);
      setCopiedNotice(true);
      setTimeout(() => setCopiedNotice(false), 3000);
    }
  }

  return (
    <Page
      backAction={{
        content: "Chargeback Defense",
        onAction: () =>
          navigate(preserveEmbeddedSearch("/app", location.search)),
      }}
      title={`Evidence Packet — Order ${dispute.orderNumber}`}
      subtitle={`${formatStoreCurrency(dispute.amount, dispute.currency)} • ${reasonMeta.label} (${reasonMeta.networkCode})`}
      primaryAction={{
        content: "Download Official PDF (.pdf)",
        loading: downloadingPdf,
        onAction: handleDownloadOfficialPdf,
      }}
      secondaryActions={[
        {
          content: "Print / Save as PDF",
          onAction: () => {
            if (typeof window !== "undefined") {
              window.print();
            }
          },
        },
        {
          content: copiedNotice ? "Copied to Clipboard!" : "Copy Rebuttal Text",
          onAction: handleCopyRebuttal,
        },
      ]}
    >
      <BlockStack gap="500">
        <div className="ds-no-print">
          <BlockStack gap="400">
            {justGenerated && (
              <Banner
                title="4-Exhibit Bank-Ready English Rebuttal & Evidence PDF Generated"
                tone="success"
              >
                <p>
                  Click <strong>Download Official PDF (.pdf)</strong> above to
                  save the formatted representment dossier (Exhibits A–D) and
                  upload it directly to Shopify Payments, Stripe, PayPal, or
                  your acquiring bank.
                </p>
              </Banner>
            )}

            {actionData?.message && (
              <Banner
                title={actionData.ok ? "Evidence Packet Updated" : "Notice"}
                tone={actionData.ok ? "success" : "warning"}
              >
                <p>{actionData.message}</p>
              </Banner>
            )}

            {pdfError && (
              <Banner title="PDF Download Notice" tone="critical">
                <p>{pdfError}</p>
              </Banner>
            )}

            {/* 분쟁 진행 상태 전환 워크플로우 바 */}
            <Card>
              <InlineStack align="space-between" blockAlign="center" gap="300">
                <InlineStack gap="200" blockAlign="center">
                  <Text as="span" variant="headingSm">
                    Current Dispute Status:
                  </Text>
                  <Badge
                    tone={
                      dispute.status === "WON"
                        ? "success"
                        : dispute.status === "SUBMITTED"
                          ? "attention"
                          : "info"
                    }
                  >
                    {dispute.status}
                  </Badge>
                  <Badge>
                    {dispute.aiSource === "gemini-ai"
                      ? "Gemini AI + Visa CE 3.0 Engine"
                      : "Visa CE 3.0 & Mastercard Legal Engine"}
                  </Badge>
                </InlineStack>

                <ButtonGroup>
                  <Form method="post">
                    <input type="hidden" name="intent" value="set_case_status" />
                    <input
                      type="hidden"
                      name="nextStatus"
                      value="SUBMITTED"
                    />
                    <Button submit size="slim" loading={isBusy}>
                      Mark Submitted to Bank
                    </Button>
                  </Form>
                  <Form method="post">
                    <input type="hidden" name="intent" value="set_case_status" />
                    <input type="hidden" name="nextStatus" value="WON" />
                    <Button
                      submit
                      size="slim"
                      variant="primary"
                      loading={isBusy}
                    >
                      Mark Dispute Won
                    </Button>
                  </Form>
                </ButtonGroup>
              </InlineStack>
            </Card>
          </BlockStack>
        </div>

        <Layout>
          {/* 우측/메인 인쇄 영역: 공식 영문 반박 서한 및 증빙 패키지 프리뷰 */}
          <Layout.Section>
            <div className="ds-print-packet">
              <Card>
                <BlockStack gap="400">
                  <Box
                    background="bg-surface-secondary"
                    padding="400"
                    borderRadius="200"
                  >
                    <BlockStack gap="200">
                      <InlineStack align="space-between" blockAlign="center">
                        <Text as="h2" variant="headingMd" fontWeight="bold">
                          OFFICIAL CHARGEBACK REPRESENTMENT DOSSIER (EXHIBITS A–D)
                        </Text>
                        <Badge tone="success">Bank-Upload Ready</Badge>
                      </InlineStack>
                      <InlineGrid columns={{ xs: 1, sm: 3 }} gap="200">
                        <Text as="span" variant="bodySm">
                          <strong>Merchant:</strong>{" "}
                          {policy.storeDisplayName || policy.shop}
                        </Text>
                        <Text as="span" variant="bodySm">
                          <strong>Order Reference:</strong>{" "}
                          {dispute.orderNumber}
                        </Text>
                        <Text as="span" variant="bodySm">
                          <strong>Disputed Amount:</strong>{" "}
                          {formatStoreCurrency(dispute.amount, dispute.currency)}
                        </Text>
                        <Text as="span" variant="bodySm">
                          <strong>Carrier &amp; Tracking:</strong>{" "}
                          {dispute.carrier} #{dispute.trackingNumber || "Logged"}
                        </Text>
                        <Text as="span" variant="bodySm">
                          <strong>Delivery Status:</strong>{" "}
                          {dispute.deliveryStatus}
                        </Text>
                        <Text as="span" variant="bodySm">
                          <strong>Network Rule:</strong>{" "}
                          {reasonMeta.networkCode}
                        </Text>
                      </InlineGrid>
                    </BlockStack>
                  </Box>

                  <BlockStack gap="200">
                    <Text as="h3" variant="headingSm">
                      Verified Compelling Evidence Checklist
                    </Text>
                    <List type="bullet">
                      {dispute.checklist.map((item, idx) => (
                        <List.Item key={idx}>{item}</List.Item>
                      ))}
                    </List>
                  </BlockStack>

                  <Divider />

                  <InlineStack align="space-between" blockAlign="center">
                    <Text as="h3" variant="headingSm">
                      Formal English Chargeback Rebuttal Letter
                    </Text>
                    <div className="ds-no-print">
                      <Button
                        variant="plain"
                        onClick={() => {
                          setEditableLetter(dispute.rebuttalLetterText);
                          setIsEditingLetter((v) => !v);
                        }}
                      >
                        {isEditingLetter
                          ? "Cancel Manual Edit"
                          : "Edit Letter Text"}
                      </Button>
                    </div>
                  </InlineStack>

                  {isEditingLetter ? (
                    <Form
                      method="post"
                      onSubmit={() => setIsEditingLetter(false)}
                    >
                      <input
                        type="hidden"
                        name="intent"
                        value="save_manual_letter"
                      />
                      <BlockStack gap="300">
                        <TextField
                          label="Custom Rebuttal Letter Text"
                          labelHidden
                          name="rebuttalLetterText"
                          multiline={18}
                          value={editableLetter}
                          onChange={setEditableLetter}
                          autoComplete="off"
                        />
                        <InlineStack align="end" gap="200">
                          <Button onClick={() => setIsEditingLetter(false)}>
                            Cancel
                          </Button>
                          <Button submit variant="primary" loading={isBusy}>
                            Save Custom Rebuttal Text
                          </Button>
                        </InlineStack>
                      </BlockStack>
                    </Form>
                  ) : (
                    <Box
                      background="bg-surface"
                      borderWidth="025"
                      borderColor="border"
                      borderRadius="200"
                      padding="400"
                    >
                      <pre
                        style={{
                          margin: 0,
                          whiteSpace: "pre-wrap",
                          wordBreak: "break-word",
                          fontFamily:
                            "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
                          fontSize: "13.5px",
                          lineHeight: 1.65,
                          color: "#202223",
                        }}
                      >
                        {dispute.rebuttalLetterText}
                      </pre>
                    </Box>
                  )}

                  <Divider />

                  <InlineStack
                    align="space-between"
                    blockAlign="center"
                    gap="300"
                  >
                    <Text as="span" variant="bodySm" tone="subdued">
                      Store Policy Exhibit:{" "}
                      {policy.refundPolicyUrl ||
                        `https://${policy.shop}/policies/refund-policy`}{" "}
                      ({policy.returnWindowDays}-day return policy)
                    </Text>
                    <div className="ds-no-print">
                      <ButtonGroup>
                        <Button onClick={handleCopyRebuttal}>
                          {copiedNotice ? "Copied!" : "Copy Text"}
                        </Button>
                        <Button
                          variant="primary"
                          loading={downloadingPdf}
                          onClick={handleDownloadOfficialPdf}
                        >
                          Download Official PDF (.pdf)
                        </Button>
                      </ButtonGroup>
                    </div>
                  </InlineStack>
                </BlockStack>
              </Card>
            </div>
          </Layout.Section>

          {/* 보조 편집 사이드바: 사유 코드/송장/송장 URL/AVS/CVV 증빙 팩트 수정 및 즉시 재생성 */}
          <Layout.Section variant="oneThird">
            <div className="ds-no-print">
              <Card>
                <Form method="post">
                  <input
                    type="hidden"
                    name="intent"
                    value="save_and_regenerate"
                  />
                  <BlockStack gap="300">
                    <Text as="h2" variant="headingMd">
                      Customize Case Proof &amp; Regenerate Dossier
                    </Text>
                    <Text as="p" variant="bodySm" tone="subdued">
                      Adjust the dispute reason code, carrier tracking link,
                      AVS/CVV codes, or support communication log and regenerate
                      Exhibits A–D.
                    </Text>

                    <FormLayout>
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
                          {
                            label: "Duplicate Processing (Visa 12.6 / MC 4834)",
                            value: "DUPLICATE",
                          },
                        ]}
                        value={reason}
                        onChange={setReason}
                      />
                      <Select
                        label="Shipping Carrier"
                        name="carrier"
                        options={[
                          { label: "UPS", value: "UPS" },
                          { label: "FedEx", value: "FedEx" },
                          { label: "USPS", value: "USPS" },
                          { label: "DHL Express", value: "DHL" },
                          { label: "Royal Mail", value: "Royal Mail" },
                          { label: "Canada Post", value: "Canada Post" },
                        ]}
                        value={carrier}
                        onChange={setCarrier}
                      />
                      <TextField
                        label="Tracking Number"
                        name="trackingNumber"
                        value={trackingNumber}
                        onChange={setTrackingNumber}
                        autoComplete="off"
                      />
                      <TextField
                        label="Official Carrier Tracking URL"
                        name="trackingUrl"
                        value={trackingUrl}
                        onChange={setTrackingUrl}
                        autoComplete="off"
                        placeholder="https://..."
                      />
                      <Select
                        label="Carrier Delivery Status"
                        name="deliveryStatus"
                        options={[
                          {
                            label: "DELIVERED (Confirmed by Carrier)",
                            value: "DELIVERED",
                          },
                          {
                            label: "DELIVERED — Adult Signature Signed",
                            value: "DELIVERED_SIGNED",
                          },
                          {
                            label: "IN TRANSIT (Active Carrier Scan)",
                            value: "IN_TRANSIT",
                          },
                        ]}
                        value={deliveryStatus}
                        onChange={setDeliveryStatus}
                      />
                      <TextField
                        label="AVS Verification Result"
                        name="avsResult"
                        value={avsResult}
                        onChange={setAvsResult}
                        autoComplete="off"
                      />
                      <TextField
                        label="CVV2 Verification Result"
                        name="cvvResult"
                        value={cvvResult}
                        onChange={setCvvResult}
                        autoComplete="off"
                      />
                      <TextField
                        label="Prior Undisputed Orders (Visa CE 3.0)"
                        name="priorOrdersCount"
                        type="number"
                        value={priorOrdersCount}
                        onChange={setPriorOrdersCount}
                        autoComplete="off"
                      />
                      <TextField
                        label="Line Items Fulfilled"
                        name="lineItemsSummary"
                        value={lineItemsSummary}
                        onChange={setLineItemsSummary}
                        autoComplete="off"
                      />
                      <TextField
                        label="Carrier GPS / Weight / Signature Note"
                        name="deliveryProofNote"
                        multiline={2}
                        value={deliveryProofNote}
                        onChange={setDeliveryProofNote}
                        autoComplete="off"
                      />
                      <TextField
                        label="Customer Support Communication Log"
                        name="customerNotes"
                        multiline={2}
                        value={customerNotes}
                        onChange={setCustomerNotes}
                        autoComplete="off"
                      />
                      <Button
                        submit
                        variant="primary"
                        fullWidth
                        loading={isBusy}
                      >
                        Regenerate Rebuttal &amp; PDF
                      </Button>
                    </FormLayout>
                  </BlockStack>
                </Form>
              </Card>
            </div>
          </Layout.Section>
        </Layout>
      </BlockStack>
    </Page>
  );
}

export function ErrorBoundary() {
  return (
    <ShopifyRouteErrorBoundary
      error={useRouteError()}
      scope="Evidence Workspace"
    />
  );
}
