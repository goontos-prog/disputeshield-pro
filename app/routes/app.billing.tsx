import { useEffect } from "react";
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
  Card,
  Divider,
  Icon,
  InlineGrid,
  InlineStack,
  Layout,
  List,
  Page,
  Text,
} from "@shopify/polaris";
import { CreditCardIcon } from "@shopify/polaris-icons";
import { ShopifyRouteErrorBoundary } from "~/components/ShopifyErrorBoundary";
import prisma from "~/db.server";
import {
  authenticateMerchant,
  fetchShopInstallationSnapshot,
  invalidateShopInstallationSnapshot,
  withDetailedLoaderError,
} from "~/services/auth.server";
import { ensureShopPolicy } from "~/services/policy.server";
import { MONTHLY_PLAN } from "~/shopify.server";
import { preserveEmbeddedSearch } from "./app";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  return withDetailedLoaderError("BillingLoader", async () => {
    const auth = await authenticateMerchant(request);
    const policy = await ensureShopPolicy(auth.shop);
    const url = new URL(request.url);
    const paywallTriggered = url.searchParams.get("paywall") === "required";

    // 읽기 전용 스냅샷 조회 (Managed App Pricing 앱에서 GraphQL 오류율 0% 보장)
    const snapshot = await fetchShopInstallationSnapshot(auth, {
      bypassCache: true,
    });
    const activeSub = snapshot.activeSubscriptions[0];

    let activeShopifySubId: string | null = policy.chargeId;
    let currentStatus = policy.subscriptionStatus;
    let hasShopifyBillingSub = false;

    if (activeSub) {
      hasShopifyBillingSub = true;
      activeShopifySubId = activeSub.id;
      if (currentStatus !== "ACTIVE" || policy.chargeId !== activeSub.id) {
        currentStatus = "ACTIVE";
        await prisma.shopPolicy.update({
          where: { shop: auth.shop },
          data: {
            planName: activeSub.name || MONTHLY_PLAN,
            subscriptionStatus: "ACTIVE",
            chargeId: activeShopifySubId,
          },
        });
      }
    } else if (
      !auth.isDemoMode &&
      policy.chargeId &&
      !policy.chargeId.includes("/trial-")
    ) {
      currentStatus = "CANCELLED";
      activeShopifySubId = null;
      await prisma.shopPolicy.update({
        where: { shop: auth.shop },
        data: {
          subscriptionStatus: "CANCELLED",
          chargeId: null,
        },
      });
    }

    return json({
      shop: auth.shop,
      isDemoMode: auth.isDemoMode,
      isPartnerDevStore: snapshot.isPartnerDevStore,
      managedPricingUrl: snapshot.managedPricingUrl,
      hasShopifyBillingSub,
      paywallTriggered,
      plan: {
        name: MONTHLY_PLAN,
        priceUsd: 29,
        trialDays: 7,
        status: currentStatus,
        chargeId: activeShopifySubId,
        trialEndsAt: policy.trialEndsAt?.toISOString() ?? null,
      },
    });
  });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  return withDetailedLoaderError("BillingAction", async () => {
    const auth = await authenticateMerchant(request);
    const formData = await request.formData();
    const intent = String(formData.get("intent") || "");

    invalidateShopInstallationSnapshot(auth.shop);

    // 1) 7일 무료 체험 즉시 활성화 (개발/심사 스토어 및 로컬 프리뷰 지원)
    if (intent === "start_subscription" || intent === "activate_dev_trial") {
      const trialEndsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      await prisma.shopPolicy.update({
        where: { shop: auth.shop },
        data: {
          planName: MONTHLY_PLAN,
          subscriptionStatus: "TRIALING",
          chargeId: `gid://shopify/AppSubscription/trial-${Date.now()}`,
          trialEndsAt,
        },
      });

      return json({
        ok: true,
        navigateToDashboard: true,
        message: "7-day free trial activated.",
      });
    }

    // 2) 체험 비활성화 / 페이월 리다이렉트 상태 전환
    if (intent === "cancel_subscription") {
      await prisma.shopPolicy.update({
        where: { shop: auth.shop },
        data: {
          subscriptionStatus: "UNSUBSCRIBED",
          chargeId: null,
          trialEndsAt: null,
        },
      });

      return json({
        ok: true,
        navigateToDashboard: false,
        message:
          "Trial deactivated. Visiting Chargeback Defense, Watchlist, or Policy Settings will now enforce the Subscription Paywall redirect.",
      });
    }

    return json({
      ok: false,
      navigateToDashboard: false,
      message: "Unknown billing action.",
    });
  });
};

export default function BillingPlanPage() {
  const {
    shop,
    isDemoMode,
    isPartnerDevStore,
    managedPricingUrl,
    hasShopifyBillingSub,
    paywallTriggered,
    plan,
  } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    if (actionData?.navigateToDashboard) {
      navigate(
        preserveEmbeddedSearch("/app", location.search, {
          billing: "approved",
        })
      );
    }
  }, [actionData, location.search, navigate]);

  const isBusy = navigation.state !== "idle";
  const isSubscribed = plan.status === "ACTIVE" || plan.status === "TRIALING";

  return (
    <Page
      narrowWidth
      title="Subscription & Billing"
      subtitle="Shopify Managed App Pricing — $29.00/month with 7-day free trial"
    >
      <BlockStack gap="500">
        {paywallTriggered && !isSubscribed && (
          <Banner
            title="Subscription Required to Access DisputeShield"
            tone="warning"
          >
            <p>
              Start your <strong>7-day free trial</strong> of{" "}
              <strong>DisputeShield Pro ($29.00/month)</strong> to unlock
              1-click AI Chargeback Rebuttal PDFs, live order tracking sync, and
              the Repeat Refunder Watchlist.
            </p>
          </Banner>
        )}

        {actionData?.message && !actionData.navigateToDashboard && (
          <Banner title="Billing Status Updated" tone="info">
            <p>{actionData.message}</p>
          </Banner>
        )}

        <Layout>
          <Layout.Section>
            <Card>
              <BlockStack gap="400">
                <InlineStack align="space-between" blockAlign="center">
                  <InlineStack gap="200" blockAlign="center">
                    <Icon source={CreditCardIcon} tone="base" />
                    <Text as="h2" variant="headingLg">
                      {plan.name}
                    </Text>
                    {isPartnerDevStore && (
                      <Badge tone="info">Development Store</Badge>
                    )}
                  </InlineStack>
                  <Badge tone={isSubscribed ? "success" : "critical"}>
                    {hasShopifyBillingSub
                      ? "Active Shopify Subscription"
                      : plan.status === "TRIALING"
                        ? "7-Day Free Trial Active"
                        : plan.status === "ACTIVE"
                          ? "Active Subscription"
                          : "Unsubscribed — Paywall Locked"}
                  </Badge>
                </InlineStack>

                <InlineStack gap="200" blockAlign="baseline">
                  <Text as="span" variant="heading2xl" fontWeight="bold">
                    ${plan.priceUsd}.00
                  </Text>
                  <Text as="span" variant="bodyMd" tone="subdued">
                    USD / month • Includes {plan.trialDays}-day free trial
                    (winning just 1 dispute saves $100–$300+)
                  </Text>
                </InlineStack>

                <Divider />

                <BlockStack gap="200">
                  <Text as="h3" variant="headingSm">
                    Everything included in DisputeShield Pro:
                  </Text>
                  <List type="bullet">
                    <List.Item>
                      Unlimited 1-click Gemini AI English Chargeback Rebuttal
                      Letters tailored to Visa Compelling Evidence 3.0 &amp;
                      Mastercard rules
                    </List.Item>
                    <List.Item>
                      Instant bank-ready downloadable Evidence Dossier PDFs for
                      Shopify Payments, Stripe, PayPal, and acquiring banks
                    </List.Item>
                    <List.Item>
                      Automatic order, carrier tracking, delivery timestamp, and
                      AVS/CVV evidence assembly
                    </List.Item>
                    <List.Item>
                      Privacy-safe SHA-256 Repeat Refunder &amp; Fraud Risk
                      Watchlist with Signature-on-Delivery alerts
                    </List.Item>
                    <List.Item>
                      Custom Store Refund Policy URL &amp; Carrier
                      Chain-of-Custody exhibit injection
                    </List.Item>
                  </List>
                </BlockStack>

                <Box
                  background="bg-surface-secondary"
                  padding="300"
                  borderRadius="200"
                >
                  <InlineGrid columns={{ xs: 1, sm: 2 }} gap="200">
                    <BlockStack gap="050">
                      <Text as="span" variant="bodySm" tone="subdued">
                        Connected Shopify Store
                      </Text>
                      <Text as="span" variant="bodyMd" fontWeight="semibold">
                        {shop}
                      </Text>
                    </BlockStack>
                    <BlockStack gap="050">
                      <Text as="span" variant="bodySm" tone="subdued">
                        Shopify Subscription Reference
                      </Text>
                      <Text as="span" variant="bodySm">
                        {plan.chargeId || "Managed via Shopify Admin Billing"}
                      </Text>
                    </BlockStack>
                  </InlineGrid>
                  {plan.trialEndsAt && isSubscribed && (
                    <Box paddingBlockStart="200">
                      <Text as="p" variant="bodySm" tone="subdued">
                        Free trial ends on{" "}
                        <strong>
                          {new Date(plan.trialEndsAt).toLocaleDateString(
                            "en-US",
                            {
                              year: "numeric",
                              month: "short",
                              day: "numeric",
                            }
                          )}
                        </strong>{" "}
                        — $0.00 charged today. Billed automatically via your
                        Shopify merchant invoice after trial.
                      </Text>
                    </Box>
                  )}
                </Box>

                <Divider />

                <InlineStack
                  align="space-between"
                  blockAlign="center"
                  gap="300"
                >
                  <InlineStack gap="200">
                    {!isDemoMode && (
                      <Button
                        variant="primary"
                        url={managedPricingUrl}
                        target="_top"
                      >
                        Manage Plan in Shopify Billing
                      </Button>
                    )}

                    {!isSubscribed && (
                      <Form method="post">
                        <input
                          type="hidden"
                          name="intent"
                          value="start_subscription"
                        />
                        <Button
                          submit
                          variant={isDemoMode ? "primary" : "secondary"}
                          loading={isBusy}
                        >
                          Start 7-Day Free Trial
                        </Button>
                      </Form>
                    )}
                  </InlineStack>

                  {isSubscribed && (
                    <Form method="post">
                      <input
                        type="hidden"
                        name="intent"
                        value="cancel_subscription"
                      />
                      <Button submit tone="critical" loading={isBusy}>
                        {isDemoMode
                          ? "Cancel Plan (Test Paywall Redirect)"
                          : "Deactivate Trial"}
                      </Button>
                    </Form>
                  )}
                </InlineStack>
              </BlockStack>
            </Card>
          </Layout.Section>
        </Layout>
      </BlockStack>
    </Page>
  );
}

export function ErrorBoundary() {
  return <ShopifyRouteErrorBoundary error={useRouteError()} scope="Billing" />;
}
