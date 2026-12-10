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

// App Store 심사관이 2분 내에 모든 핵심 기능을 즉시 테스트할 수 있는 안내 페이지
export default function ScreencastWalkthroughPage() {
  const { polarisTranslations } = useLoaderData<typeof loader>();

  return (
    <PolarisAppProvider i18n={polarisTranslations}>
      <Box background="bg-surface-secondary" minHeight="100vh" paddingBlock="600">
        <Page
          narrowWidth
          title="DisputeShield — Reviewer Testing Walkthrough"
          subtitle="End-to-end verification guide for embedded chargeback simulation, AI rebuttal PDF download, and repeat refunder alerts"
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
                      Store Admin with a safe Dev Store trial fallback.
                    </List.Item>
                    <List.Item>
                      <strong>1-Click Chargeback Simulation:</strong> On the{" "}
                      <strong>Chargeback Defense</strong> dashboard, click{" "}
                      <strong>Simulate New Chargeback</strong> (or{" "}
                      <strong>Load Sample Cases</strong>) to create realistic
                      disputes complete with carrier tracking, delivery
                      confirmation, and AVS/CVV verification codes.
                    </List.Item>
                    <List.Item>
                      <strong>Generate &amp; Download Evidence PDF:</strong>{" "}
                      Click <strong>Generate Evidence PDF</strong> on any row,
                      then open the Evidence Packet view to inspect the formal
                      English rebuttal letter and click{" "}
                      <strong>Download Official PDF</strong> or{" "}
                      <strong>Print / Save PDF</strong>.
                    </List.Item>
                    <List.Item>
                      <strong>Repeat Refunder Watchlist &amp; Settings:</strong>{" "}
                      Open <strong>Repeat Refunder Watchlist</strong> to verify
                      automated risk scoring and recommended actions, and visit{" "}
                      <strong>Policy &amp; Proof Settings</strong> and{" "}
                      <strong>Plan &amp; Billing</strong> to verify store policy
                      customization and Billing API integration.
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
