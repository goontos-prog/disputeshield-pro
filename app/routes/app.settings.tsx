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
  Banner,
  BlockStack,
  Button,
  Card,
  Divider,
  FormLayout,
  InlineStack,
  Layout,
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
import { ensureShopPolicy } from "~/services/policy.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  return withDetailedLoaderError("SettingsLoader", async () => {
    const auth = await requireActiveSubscription(request);
    const policy = await ensureShopPolicy(auth.shop);

    return json({
      policy: {
        shop: policy.shop,
        storeDisplayName: policy.storeDisplayName,
        supportEmail: policy.supportEmail,
        refundPolicyUrl: policy.refundPolicyUrl,
        termsPolicyUrl: policy.termsPolicyUrl,
        returnWindowDays: policy.returnWindowDays,
        defaultCarrier: policy.defaultCarrier,
        signatureThreshold: policy.signatureThreshold,
        carrierProofTemplate: policy.carrierProofTemplate,
        currency: policy.currency,
      },
    });
  });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  return withDetailedLoaderError("SettingsAction", async () => {
    const auth = await requireActiveSubscription(request);
    const formData = await request.formData();

    const storeDisplayName = String(
      formData.get("storeDisplayName") || ""
    ).trim();
    const supportEmail = String(formData.get("supportEmail") || "").trim();
    const refundPolicyUrl = String(
      formData.get("refundPolicyUrl") || ""
    ).trim();
    const termsPolicyUrl = String(formData.get("termsPolicyUrl") || "").trim();
    const returnWindowDays = Math.min(
      365,
      Math.max(0, Number(formData.get("returnWindowDays") || 30))
    );
    const defaultCarrier = String(
      formData.get("defaultCarrier") || "UPS"
    ).trim();
    const signatureThreshold = Math.max(
      10,
      Number(formData.get("signatureThreshold") || 150)
    );
    const carrierProofTemplate = String(
      formData.get("carrierProofTemplate") || ""
    ).trim();
    const currency = String(formData.get("currency") || "USD")
      .trim()
      .toUpperCase();

    await ensureShopPolicy(auth.shop);

    await prisma.shopPolicy.update({
      where: { shop: auth.shop },
      data: {
        storeDisplayName,
        supportEmail,
        refundPolicyUrl,
        termsPolicyUrl,
        returnWindowDays,
        defaultCarrier,
        signatureThreshold,
        carrierProofTemplate,
        currency: currency || "USD",
      },
    });

    return json({
      ok: true,
      message:
        "Saved store refund policy, carrier proof template, and risk threshold settings. All newly generated AI Rebuttal PDFs will cite these details automatically.",
    });
  });
};

export default function StorePolicySettingsPage() {
  const { policy } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();

  const [storeDisplayName, setStoreDisplayName] = useState(
    policy.storeDisplayName
  );
  const [supportEmail, setSupportEmail] = useState(policy.supportEmail);
  const [refundPolicyUrl, setRefundPolicyUrl] = useState(
    policy.refundPolicyUrl
  );
  const [termsPolicyUrl, setTermsPolicyUrl] = useState(policy.termsPolicyUrl);
  const [returnWindowDays, setReturnWindowDays] = useState(
    String(policy.returnWindowDays)
  );
  const [defaultCarrier, setDefaultCarrier] = useState(policy.defaultCarrier);
  const [signatureThreshold, setSignatureThreshold] = useState(
    String(policy.signatureThreshold)
  );
  const [carrierProofTemplate, setCarrierProofTemplate] = useState(
    policy.carrierProofTemplate
  );
  const [currency, setCurrency] = useState(policy.currency);

  const isBusy = navigation.state !== "idle";

  return (
    <Page
      narrowWidth
      title="Store Policy & Carrier Proof Settings"
      subtitle="Configure the official refund policy links, merchant contact details, and shipping verification statement embedded into every Chargeback Rebuttal PDF"
    >
      <BlockStack gap="500">
        {actionData?.message && (
          <Banner title="Policy Configuration Saved" tone="success">
            <p>{actionData.message}</p>
          </Banner>
        )}

        <Form method="post">
          <Layout>
            <Layout.Section>
              <Card>
                <BlockStack gap="400">
                  <Text as="h2" variant="headingMd">
                    1. Merchant Identity &amp; Published Store Policies
                  </Text>
                  <FormLayout>
                    <FormLayout.Group>
                      <TextField
                        label="Merchant / Store Display Name"
                        name="storeDisplayName"
                        value={storeDisplayName}
                        onChange={setStoreDisplayName}
                        autoComplete="off"
                        helpText="Printed in the Merchant of Record header on bank representment PDFs."
                      />
                      <TextField
                        label="Customer Support Contact Email"
                        name="supportEmail"
                        type="email"
                        value={supportEmail}
                        onChange={setSupportEmail}
                        autoComplete="email"
                        helpText="Cited to show buyers had accessible merchant support prior to filing a dispute."
                      />
                    </FormLayout.Group>

                    <TextField
                      label="Store Refund & Return Policy URL"
                      name="refundPolicyUrl"
                      type="url"
                      value={refundPolicyUrl}
                      onChange={setRefundPolicyUrl}
                      autoComplete="off"
                      helpText="Official storefront refund policy URL agreed to by the cardholder at checkout."
                    />

                    <TextField
                      label="Store Terms of Service URL"
                      name="termsPolicyUrl"
                      type="url"
                      value={termsPolicyUrl}
                      onChange={setTermsPolicyUrl}
                      autoComplete="off"
                    />

                    <FormLayout.Group>
                      <TextField
                        label="Published Return Window (Days)"
                        name="returnWindowDays"
                        type="number"
                        value={returnWindowDays}
                        onChange={setReturnWindowDays}
                        autoComplete="off"
                      />
                      <Select
                        label="Default Store Currency"
                        name="currency"
                        options={[
                          { label: "USD ($)", value: "USD" },
                          { label: "EUR (€)", value: "EUR" },
                          { label: "GBP (£)", value: "GBP" },
                          { label: "CAD ($)", value: "CAD" },
                          { label: "AUD ($)", value: "AUD" },
                        ]}
                        value={currency}
                        onChange={setCurrency}
                      />
                    </FormLayout.Group>
                  </FormLayout>

                  <Divider />

                  <Text as="h2" variant="headingMd">
                    2. Default Shipping Carrier Proof &amp; Risk Thresholds
                  </Text>
                  <FormLayout>
                    <FormLayout.Group>
                      <Select
                        label="Default Shipping Carrier"
                        name="defaultCarrier"
                        options={[
                          { label: "UPS", value: "UPS" },
                          { label: "FedEx", value: "FedEx" },
                          { label: "USPS", value: "USPS" },
                          { label: "DHL Express", value: "DHL" },
                          { label: "Royal Mail", value: "Royal Mail" },
                          { label: "Canada Post", value: "Canada Post" },
                          { label: "Australia Post", value: "Australia Post" },
                        ]}
                        value={defaultCarrier}
                        onChange={setDefaultCarrier}
                      />
                      <TextField
                        label="Signature Protection Threshold ($)"
                        name="signatureThreshold"
                        type="number"
                        step={5}
                        value={signatureThreshold}
                        onChange={setSignatureThreshold}
                        autoComplete="off"
                        helpText="Orders or repeat refunders above this value trigger Signature-on-Delivery alerts."
                      />
                    </FormLayout.Group>

                    <TextField
                      label="Standard Carrier Chain-of-Custody Proof Statement"
                      name="carrierProofTemplate"
                      multiline={3}
                      value={carrierProofTemplate}
                      onChange={setCarrierProofTemplate}
                      autoComplete="off"
                      helpText="Included automatically in Product Not Received (INR) and Friendly Fraud rebuttal exhibits."
                    />
                  </FormLayout>

                  <InlineStack align="end">
                    <Button submit variant="primary" size="large" loading={isBusy}>
                      Save Policy &amp; Proof Settings
                    </Button>
                  </InlineStack>
                </BlockStack>
              </Card>
            </Layout.Section>
          </Layout>
        </Form>
      </BlockStack>
    </Page>
  );
}

export function ErrorBoundary() {
  return (
    <ShopifyRouteErrorBoundary error={useRouteError()} scope="Policy Settings" />
  );
}
