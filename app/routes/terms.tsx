import type { LoaderFunctionArgs, MetaFunction } from "@remix-run/node";
import { json } from "@remix-run/node";
import { useLoaderData } from "@remix-run/react";
import {
  AppProvider as PolarisAppProvider,
  BlockStack,
  Box,
  Card,
  Divider,
  Layout,
  Page,
  Text,
} from "@shopify/polaris";
import enTranslations from "@shopify/polaris/locales/en.json";

export const meta: MetaFunction = () => [
  { title: "Terms of Service — DisputeShield" },
];

export const loader = async (_args: LoaderFunctionArgs) => {
  return json({
    effectiveDate: "December 10, 2026",
    polarisTranslations: enTranslations,
  });
};

export default function TermsOfServicePage() {
  const { effectiveDate, polarisTranslations } = useLoaderData<typeof loader>();

  return (
    <PolarisAppProvider i18n={polarisTranslations}>
      <Box background="bg-surface-secondary" minHeight="100vh" paddingBlock="600">
        <Page
          narrowWidth
          title="DisputeShield Terms of Service"
          subtitle={`Effective Date: ${effectiveDate}`}
        >
          <Layout>
            <Layout.Section>
              <Card>
                <BlockStack gap="400">
                  <Text as="h2" variant="headingMd">
                    1. Service Scope &amp; Subscription Billing
                  </Text>
                  <Text as="p" variant="bodyMd">
                    DisputeShield provides automated chargeback evidence
                    organization, AI-assisted English rebuttal letter drafting,
                    downloadable PDF representment packets, and repeat-refund
                    risk monitoring. Subscriptions ($29.00 USD every 30 days
                    following a 7-day free trial) are processed exclusively
                    through the official platform Billing API.
                  </Text>

                  <Divider />

                  <Text as="h2" variant="headingMd">
                    2. Dispute Adjudication Disclaimer
                  </Text>
                  <Text as="p" variant="bodyMd">
                    Final chargeback decisions are determined solely by the
                    cardholder&rsquo;s issuing bank and card network. While
                    DisputeShield structures evidence according to Visa and
                    Mastercard compelling evidence guidelines, DisputeShield
                    does not provide formal legal representation or guarantee
                    issuing-bank outcomes on individual disputes.
                  </Text>

                  <Divider />

                  <Text as="h2" variant="headingMd">
                    3. Cancellation &amp; Data Deletion
                  </Text>
                  <Text as="p" variant="bodyMd">
                    Merchants may cancel their subscription or uninstall
                    DisputeShield at any time. Upon uninstallation and{" "}
                    <code>shop/redact</code> notification, all store records are
                    permanently deleted in accordance with our{" "}
                    <a href="/privacy">Privacy Policy</a>.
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
