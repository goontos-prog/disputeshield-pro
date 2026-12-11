import { useEffect, useState } from "react";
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
import { configuredApiKey, login } from "~/shopify.server";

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
  return json({
    errors,
    apiKey: configuredApiKey,
    polarisTranslations: enTranslations,
  });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const errors = parseLoginErrors(await login(request));
  return json({ errors });
};

export default function AuthLoginPage() {
  const loaderData = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const [shop, setShop] = useState("");
  const [isRecoveringEmbedded, setIsRecoveringEmbedded] = useState(false);
  const errors = actionData?.errors || loaderData.errors;

  // 만약 쿠키 차단 환경 등에서 임베디드 iframe 내부가 /auth/login에 도달한 경우
  // App Bridge v4 글로벌 설정(window.shopify.config)에서 shop과 host를 즉시 읽어 임베디드 앱으로 자동 복구합니다.
  useEffect(() => {
    if (typeof window === "undefined" || window === window.top) {
      return;
    }

    const win = window as unknown as {
      shopify?: { config?: { shop?: string; host?: string } };
    };
    const embeddedShop =
      win.shopify?.config?.shop ||
      (() => {
        try {
          return window.sessionStorage.getItem("ds_embedded_shop") || "";
        } catch {
          return "";
        }
      })();
    const embeddedHost =
      win.shopify?.config?.host ||
      (() => {
        try {
          return window.sessionStorage.getItem("ds_embedded_host") || "";
        } catch {
          return "";
        }
      })();

    if (embeddedShop) {
      setIsRecoveringEmbedded(true);
      const params = new URLSearchParams({
        embedded: "1",
        shop: embeddedShop,
      });
      if (embeddedHost) {
        params.set("host", embeddedHost);
      }
      window.location.replace(`/app?${params.toString()}`);
    }
  }, []);

  return (
    <PolarisAppProvider i18n={loaderData.polarisTranslations}>
      <script
        src="https://cdn.shopify.com/shopifycloud/app-bridge.js"
        data-api-key={loaderData.apiKey}
      />
      <Page narrowWidth title="Install DisputeShield">
        <Card>
          {isRecoveringEmbedded ? (
            <BlockStack gap="200">
              <Text as="h2" variant="headingMd">
                Reconnecting Embedded Store Session...
              </Text>
              <Text as="p" tone="subdued">
                Restoring authenticated session inside Shopify Admin.
              </Text>
            </BlockStack>
          ) : (
            <Form method="post">
              <BlockStack gap="400">
                <Text as="h2" variant="headingMd">
                  Connect your Store to DisputeShield
                </Text>
                <Text as="p" tone="subdued">
                  Enter your .myshopify.com domain to launch automated
                  chargeback defense, AI rebuttal PDF generation, and repeat
                  refunder alerts.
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
          )}
        </Card>
      </Page>
    </PolarisAppProvider>
  );
}
