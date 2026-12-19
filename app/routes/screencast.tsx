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

// App Store 심사관이 2분 내에 실시간 주문 연동 및 핵심 기능을 즉시 테스트할 수 있는 안내 페이지
export default function ScreencastWalkthroughPage() {
  const { polarisTranslations } = useLoaderData<typeof loader>();

  return (
    <PolarisAppProvider i18n={polarisTranslations}>
      <Box background="bg-surface-secondary" minHeight="100vh" paddingBlock="600">
        <Page
          narrowWidth
          title="DisputeShield — Reviewer Testing Walkthrough"
          subtitle="End-to-end verification guide for real-time store order sync, AI rebuttal PDF download, and repeat refunder alerts"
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
                      <strong>Real-Time Store Order Sync (or 1-Click Simulation):</strong>{" "}
                      DisputeShield automatically syncs real orders, tracking
                      numbers, and refunds via Webhooks + Admin GraphQL into{" "}
                      <strong>Live Synced Store Orders</strong> on the{" "}
                      <strong>Chargeback Defense</strong> dashboard—click{" "}
                      <strong>Defend &amp; Generate PDF</strong> on any real
                      order, or click <strong>Simulate New Chargeback</strong>{" "}
                      on an empty store.
                    </List.Item>
                    <List.Item>
                      <strong>Generate &amp; Download Evidence PDF:</strong>{" "}
                      Inspect the formal English rebuttal letter citing card
                      network rules (Visa CE 3.0 / Mastercard), AVS/CVV match,
                      and carrier tracking telemetry, then click{" "}
                      <strong>Download Official PDF (.pdf)</strong>.
                    </List.Item>
                    <List.Item>
                      <strong>Repeat Refunder Watchlist, Settings &amp; Billing:</strong>{" "}
                      Open <strong>Repeat Refunder Watchlist</strong> to verify
                      SHA-256 hashed risk scoring on refunded orders, and visit{" "}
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
