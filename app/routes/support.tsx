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
  { title: "Support & Help Center — DisputeShield" },
  {
    name: "description",
    content:
      "DisputeShield Merchant Help Center: 2-minute setup guide, chargeback evidence PDF workflow, repeat refunder watchlist FAQ, and direct engineering support.",
  },
];

export const loader = async (_args: LoaderFunctionArgs) => {
  return json({ polarisTranslations: enTranslations });
};

export default function SupportPage() {
  const { polarisTranslations } = useLoaderData<typeof loader>();

  return (
    <PolarisAppProvider i18n={polarisTranslations}>
      <Box background="bg-surface-secondary" minHeight="100vh" paddingBlock="600">
        <Page
          narrowWidth
          title="DisputeShield Help Center & Merchant Support"
          subtitle="2-minute setup guide, representment PDF tips, and direct support"
        >
          <Layout>
            <Layout.Section>
              <Card>
                <BlockStack gap="500">
                  <InlineStack align="space-between" blockAlign="center">
                    <Text as="h2" variant="headingMd">
                      1. Quick-Start Chargeback Defense Guide (2 Minutes)
                    </Text>
                    <Badge tone="success">24h Support SLA</Badge>
                  </InlineStack>
                  <List type="number">
                    <List.Item>
                      <strong>Configure Store Refund Policy:</strong> Open{" "}
                      <strong>Policy &amp; Proof Settings</strong> inside
                      DisputeShield to confirm your Store Refund Policy URL,
                      Support Email, and Default Shipping Carrier proof
                      statement.
                    </List.Item>
                    <List.Item>
                      <strong>Sync Orders or Add a Dispute Case:</strong> On the{" "}
                      <strong>Chargeback Defense</strong> dashboard, click{" "}
                      <strong>Sync Store Orders</strong> (or{" "}
                      <strong>Simulate New Chargeback</strong> to test
                      immediately) to import order, tracking, and delivery
                      records.
                    </List.Item>
                    <List.Item>
                      <strong>1-Click AI Evidence PDF Generation:</strong> Click{" "}
                      <strong>Generate Evidence PDF</strong> on any active case
                      to draft a formal English representment letter citing card
                      network rules, AVS/CVV match, and carrier tracking
                      telemetry, then download the ready-to-upload PDF file.
                    </List.Item>
                    <List.Item>
                      <strong>Monitor Repeat Refunders:</strong> Visit{" "}
                      <strong>Repeat Refunder Watchlist</strong> to review
                      flagged buyers and apply signature-on-delivery protections
                      on future shipments.
                    </List.Item>
                  </List>

                  <Divider />

                  <BlockStack gap="300">
                    <Text as="h2" variant="headingMd">
                      2. Frequently Asked Questions (FAQ)
                    </Text>
                    <Text as="p" variant="bodyMd">
                      <strong>
                        Where do I upload the downloaded Evidence PDF?
                      </strong>
                      <br />
                      Attach the generated PDF directly to the dispute response
                      form inside your payment processor portal (Shopify
                      Payments Dispute Details, Stripe Dashboard, PayPal
                      Resolution Center, or your acquiring bank portal) before
                      the response due date.
                    </Text>
                    <Text as="p" variant="bodyMd">
                      <strong>How do I cancel my subscription?</strong>
                      <br />
                      You can cancel anytime inside{" "}
                      <strong>Plan &amp; Billing</strong> or by uninstalling
                      DisputeShield from your Store Admin Apps settings. Future
                      recurring charges stop automatically upon cancellation.
                    </Text>
                  </BlockStack>

                  <Divider />

                  <BlockStack gap="200">
                    <Text as="h2" variant="headingMd">
                      3. Contact Engineering Support
                    </Text>
                    <Text as="p" variant="bodyMd">
                      Need assistance customizing representment templates or
                      carrier tracking exhibits? Email our merchant support team
                      at{" "}
                      <a href="mailto:goontos@daum.net">goontos@daum.net</a>{" "}
                      (typical response time: under 12 business hours).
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
