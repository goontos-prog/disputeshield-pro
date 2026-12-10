import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { Form, useActionData, useLoaderData } from "@remix-run/react";
import {
  AppProvider as PolarisAppProvider,
  BlockStack,
  Button,
  Card,
  FormLayout,
  Page,
  Text,
  TextField,
} from "@shopify/polaris";
import enTranslations from "@shopify/polaris/locales/en.json";
import { LoginErrorType } from "@shopify/shopify-app-remix/server";
import { login } from "~/shopify.server";

function parseLoginErrors(loginResult: { shop?: LoginErrorType }): {
  shop?: string;
} {
  if (loginResult?.shop === LoginErrorType.MissingShop) {
    return {
      shop: "Please enter your store domain (e.g. your-store.myshopify.com).",
    };
  }
  if (loginResult?.shop === LoginErrorType.InvalidShop) {
    return { shop: "Please enter a valid .myshopify.com domain." };
  }
  return {};
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const errors = parseLoginErrors(await login(request));
  return json({ errors, polarisTranslations: enTranslations });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const errors = parseLoginErrors(await login(request));
  return json({ errors });
};

export default function AuthLoginPage() {
  const loaderData = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const [shop, setShop] = useState("");
  const errors = actionData?.errors || loaderData.errors;

  return (
    <PolarisAppProvider i18n={loaderData.polarisTranslations}>
      <Page narrowWidth title="Install DisputeShield">
        <Card>
          <Form method="post">
            <BlockStack gap="400">
              <Text as="h2" variant="headingMd">
                Connect your Store to DisputeShield
              </Text>
              <Text as="p" tone="subdued">
                Enter your .myshopify.com domain to launch automated chargeback
                defense, AI rebuttal PDF generation, and repeat refunder alerts.
              </Text>
              <FormLayout>
                <TextField
                  type="text"
                  name="shop"
                  label="Store domain"
                  helpText="your-store.myshopify.com"
                  value={shop}
                  onChange={setShop}
                  autoComplete="on"
                  error={errors.shop}
                />
                <Button submit variant="primary">
                  Continue to Store Admin
                </Button>
              </FormLayout>
            </BlockStack>
          </Form>
        </Card>
      </Page>
    </PolarisAppProvider>
  );
}
