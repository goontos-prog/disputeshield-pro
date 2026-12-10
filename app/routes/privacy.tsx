import type { LoaderFunctionArgs, MetaFunction } from "@remix-run/node";
import { json } from "@remix-run/node";
import { useLoaderData } from "@remix-run/react";
import {
  AppProvider as PolarisAppProvider,
  Badge,
  BlockStack,
  Box,
  Card,
  Divider,
  InlineStack,
  Layout,
  List,
  Page,
  Text,
} from "@shopify/polaris";
import enTranslations from "@shopify/polaris/locales/en.json";

export const meta: MetaFunction = () => [
  { title: "Privacy Policy — DisputeShield" },
  {
    name: "description",
    content:
      "DisputeShield Privacy Policy: minimal read-only order and carrier fulfillment processing, zero raw customer PII storage, anonymized AI rebuttal generation, and full GDPR webhook compliance.",
  },
];

// 인증 없이 누구나 공개 접근 가능한 개인정보처리방침 페이지 (App Store 심사 필수 항목)
export const loader = async (_args: LoaderFunctionArgs) => {
  return json({
    effectiveDate: "December 10, 2026",
    appName: "DisputeShield",
    polarisTranslations: enTranslations,
  });
};

export default function PrivacyPolicyPage() {
  const { effectiveDate, appName, polarisTranslations } =
    useLoaderData<typeof loader>();

  return (
    <PolarisAppProvider i18n={polarisTranslations}>
      <Box background="bg-surface-secondary" minHeight="100vh" paddingBlock="600">
        <Page
          narrowWidth
          title={`${appName} Privacy Policy`}
          subtitle={`Effective & Last Updated: ${effectiveDate}`}
        >
          <Layout>
            <Layout.Section>
              <Card>
                <BlockStack gap="500">
                  <InlineStack align="space-between" blockAlign="center">
                    <Text as="h2" variant="headingMd">
                      1. Overview
                    </Text>
                    <Badge tone="success">GDPR &amp; CCPA Compliant</Badge>
                  </InlineStack>
                  <Text as="p" variant="bodyMd">
                    <strong>{appName}</strong> (&ldquo;we&rdquo;, &ldquo;our&rdquo;,
                    or &ldquo;the App&rdquo;) provides automated credit card
                    chargeback representment tools, bank-ready rebuttal PDF
                    generation, and repeat-refund risk alerts for e-commerce
                    merchants. This Privacy Policy explains what store data we
                    access, how we safeguard privacy, and how we comply with
                    global data protection laws.
                  </Text>

                  <Divider />

                  <BlockStack gap="300">
                    <Text as="h2" variant="headingMd">
                      2. Store Data Accessed &amp; Purpose of Processing
                    </Text>
                    <Text as="p" variant="bodyMd">
                      {appName} requests only the minimum read-only API scope (
                      <code>read_orders</code>) and processes order and refund
                      webhooks (<code>orders/create</code>,{" "}
                      <code>orders/updated</code>, <code>refunds/create</code>,
                      and <code>app/uninstalled</code>) strictly to deliver
                      chargeback defense services:
                    </Text>
                    <List type="bullet">
                      <List.Item>
                        <strong>Order &amp; Fulfillment Telemetry:</strong> We
                        process order numbers, transaction dates, currency,
                        amounts, line-item titles/SKUs, shipping carrier names,
                        tracking numbers, and delivery timestamps to assemble
                        chargeback representment packets.
                      </List.Item>
                      <List.Item>
                        <strong>Hashed &amp; Masked Repeat-Refund Signals:</strong>{" "}
                        To alert merchants of repeat refund or chargeback
                        patterns without storing raw personal profiles, buyer
                        identifiers are immediately converted into one-way
                        cryptographic SHA-256 hashes alongside masked reference
                        labels. We never store payment card numbers, phone
                        numbers, or street addresses.
                      </List.Item>
                      <List.Item>
                        <strong>Anonymized AI Rebuttal Drafting:</strong> When
                        generating formal English rebuttal letters via Google
                        Gemini API, only anonymized transaction facts (order
                        reference, carrier tracking status, AVS/CVV match codes,
                        and published store refund policy links) are submitted.
                        Zero raw customer PII is transmitted to external AI
                        models.
                      </List.Item>
                    </List>
                  </BlockStack>

                  <Divider />

                  <BlockStack gap="300">
                    <Text as="h2" variant="headingMd">
                      3. Zero Data Selling or Third-Party Sharing
                    </Text>
                    <Text as="p" variant="bodyMd">
                      We <strong>never sell, rent, trade, or monetize</strong>{" "}
                      merchant or buyer data with data brokers, advertisers, or
                      unauthorized third parties. All records remain strictly
                      isolated per store workspace.
                    </Text>
                  </BlockStack>

                  <Divider />

                  <BlockStack gap="300">
                    <Text as="h2" variant="headingMd">
                      4. Mandatory GDPR &amp; Privacy Compliance Webhooks
                    </Text>
                    <Text as="p" variant="bodyMd">
                      {appName} verifies cryptographic HMAC signatures and
                      honors all mandatory privacy webhooks automatically:
                    </Text>
                    <List type="bullet">
                      <List.Item>
                        <code>customers/data_request</code>: Confirms no raw
                        customer-identifiable PII profile is stored by {appName}.
                      </List.Item>
                      <List.Item>
                        <code>customers/redact</code>: Immediately purges any
                        matching hashed watchlist record associated with the
                        redaction request.
                      </List.Item>
                      <List.Item>
                        <code>shop/redact</code> &amp;{" "}
                        <code>app/uninstalled</code>: Immediately revokes OAuth
                        sessions upon uninstallation and permanently deletes all
                        dispute cases, hashed risk records, and store policy
                        configurations upon shop redaction.
                      </List.Item>
                    </List>
                  </BlockStack>

                  <Divider />

                  <BlockStack gap="300">
                    <Text as="h2" variant="headingMd">
                      5. Security, Retention &amp; Contact
                    </Text>
                    <Text as="p" variant="bodyMd">
                      All communications use TLS 1.2+ encryption in transit and
                      encrypted PostgreSQL storage at rest. Records are retained
                      only while your store maintains an active installation of{" "}
                      {appName}. For privacy inquiries or deletion requests,
                      contact our Data Protection Team at{" "}
                      <a href="mailto:goontos@daum.net">goontos@daum.net</a>.
                    </Text>
                  </BlockStack>
                </BlockStack>
              </Card>
            </Layout.Section>
          </Layout>
        </Page>
      </Box>
    </PolarisAppProvider>
  );
}
