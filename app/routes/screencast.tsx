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
  { title: "Reviewer Demo Walkthrough — DisputeShield" },
];

export const loader = async (_args: LoaderFunctionArgs) => {
  return json({ polarisTranslations: enTranslations });
};

// App Store 심사관이 2분 내에 실시간 주문 포렌식 연동, VAMP 레이더 및 4-Exhibit PDF 생성을 테스트할 수 있는 안내 페이지
export default function ScreencastWalkthroughPage() {
  const { polarisTranslations } = useLoaderData<typeof loader>();

  return (
    <PolarisAppProvider i18n={polarisTranslations}>
      <Box
        background="bg-surface-secondary"
        minHeight="100vh"
        paddingBlock="600"
      >
        <Page
          narrowWidth
          title="DisputeShield — Reviewer Testing Walkthrough"
          subtitle="End-to-end verification guide for real-time store order forensics, historical Order # lookup, Visa VAMP radar, and 4-Exhibit PDF download"
        >
          <Layout>
            <Layout.Section>
              <Card>
                <BlockStack gap="400">
                  <InlineStack align="space-between" blockAlign="center">
                    <Text as="h2" variant="headingMd">
                      Complete Reviewer Verification Flow (Under 2 Minutes)
                    </Text>
                    <Badge tone="success">Embedded App Bridge v4</Badge>
                  </InlineStack>

                  <List type="number">
                    <List.Item>
                      <strong>Zero-Login Embedded Launch:</strong> Install
                      DisputeShield on any development store. It authenticates
                      immediately via Managed Installation session tokens inside
                      Store Admin with expiring offline tokens and a safe Dev
                      Store trial fallback.
                    </List.Item>
                    <List.Item>
                      <strong>
                        Real-Time Order Forensics &amp; Historical Order #
                        Lookup:
                      </strong>{" "}
                      DisputeShield automatically syncs real orders, AVS/CVV
                      codes, carrier tracking numbers/URLs, and refunds via
                      Webhooks + Admin GraphQL into{" "}
                      <strong>Live Synced Store Orders</strong>—or search any
                      historical order by <strong>Order #</strong>, select any
                      of the 6 Visa/Mastercard dispute reason codes, and click{" "}
                      <strong>Defend &amp; Generate PDF</strong> (or click{" "}
                      <strong>Simulate New Chargeback</strong> on an empty
                      store).
                    </List.Item>
                    <List.Item>
                      <strong>
                        4-Exhibit Representment PDF &amp; Visa VAMP Radar:
                      </strong>{" "}
                      Inspect the Visa VAMP 0.65% threshold monitor, open any
                      case&rsquo;s Evidence Packet (Exhibits A–D citing Visa CE
                      3.0 &amp; Mastercard rules), and click{" "}
                      <strong>Download Official PDF (.pdf)</strong> or{" "}
                      <strong>Export Disputes CSV</strong>.
                    </List.Item>
                    <List.Item>
                      <strong>
                        Repeat Refunder Watchlist, Settings &amp; Billing:
                      </strong>{" "}
                      Open <strong>Repeat Refunder Watchlist</strong> to verify
                      SHA-256 hashed risk scoring and 3PL CSV export, and visit{" "}
                      <strong>Policy &amp; Proof Settings</strong> and{" "}
                      <strong>Plan &amp; Billing</strong> to verify store policy
                      customization and Managed App Pricing integration.
                    </List.Item>
                  </List>

                  <Divider />

                  <Text as="p" variant="bodySm" tone="subdued">
                    Questions during review? Contact our engineering desk
                    anytime at{" "}
                    <a href="mailto:goontos@daum.net">goontos@daum.net</a>.
                  </Text>
                </BlockStack>
              </Card>
            </Layout.Section>
          </Layout>
        </Page>
      </Box>
    </PolarisAppProvider>
  );
}
