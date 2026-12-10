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
  resolveBillingTestMode,
  withDetailedLoaderError,
} from "~/services/auth.server";
import { ensureShopPolicy } from "~/services/policy.server";
import { MONTHLY_PLAN } from "~/shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  return withDetailedLoaderError("BillingLoader", async () => {
    const auth = await authenticateMerchant(request);
    const policy = await ensureShopPolicy(auth.shop);
    const url = new URL(request.url);
    const paywallTriggered = url.searchParams.get("paywall") === "required";
    const isTestCharge = await resolveBillingTestMode(auth);

    let activeShopifySubId: string | null = policy.chargeId;
    let currentStatus = policy.subscriptionStatus;
    let hasShopifyBillingSub = false;

    if (!auth.isDemoMode && auth.billing) {
      try {
        const check = await auth.billing.check({
          plans: [MONTHLY_PLAN],
          isTest: isTestCharge,
        });
        if (check.hasActivePayment && check.appSubscriptions[0]) {
          hasShopifyBillingSub = true;
          activeShopifySubId = check.appSubscriptions[0].id;
          if (currentStatus !== "ACTIVE" && currentStatus !== "TRIALING") {
            currentStatus = "ACTIVE";
            await prisma.shopPolicy.update({
              where: { shop: auth.shop },
              data: {
                subscriptionStatus: "ACTIVE",
                chargeId: activeShopifySubId,
              },
            });
          }
        }
      } catch (checkErr) {
        if (checkErr instanceof Response) {
          throw checkErr;
        }
        console.warn("[DisputeShield] 빌링 상태 조회 경고:", checkErr);
      }
    }

    return json({
      shop: auth.shop,
      isDemoMode: auth.isDemoMode,
      isTestCharge,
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
    const isTest = await resolveBillingTestMode(auth);

    // 1) $29.00/월 (7일 무료 체험) Shopify Billing API 구독 승인 요청
    if (intent === "start_subscription") {
      if (!auth.isDemoMode && auth.billing) {
        try {
          await auth.billing.request({
            plan: MONTHLY_PLAN,
            isTest,
          });
        } catch (errOrResponse) {
          if (errOrResponse instanceof Response) {
            throw errOrResponse;
          }

          const errMsg =
            errOrResponse instanceof Error
              ? errOrResponse.message
              : String(errOrResponse);
          return json({
            ok: false,
            canActivateDevTrial: true,
            message: `Shopify Billing API notice: "${errMsg}". On development or draft stores before public distribution approval, you can activate a 7-day Dev Store Free Trial below to test all DisputeShield features immediately.`,
          });
        }
      }

      const trialEndsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      await prisma.shopPolicy.update({
        where: { shop: auth.shop },
        data: {
          planName: MONTHLY_PLAN,
          subscriptionStatus: "TRIALING",
          chargeId: `gid://shopify/AppSubscription/${Date.now()}`,
          trialEndsAt,
        },
      });

      return auth.redirect("/app?billing=approved");
    }

    // 2) 개발 스토어 7일 무료 체험 즉시 활성화 안전 폴백
    if (intent === "activate_dev_trial") {
      const trialEndsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      await prisma.shopPolicy.update({
        where: { shop: auth.shop },
        data: {
          planName: MONTHLY_PLAN,
          subscriptionStatus: "TRIALING",
          chargeId: `gid://shopify/AppSubscription/dev-trial-${Date.now()}`,
          trialEndsAt,
        },
      });

      return auth.redirect("/app?billing=approved");
    }

    // 3) 구독 취소 처리
    if (intent === "cancel_subscription") {
      const policy = await ensureShopPolicy(auth.shop);

      if (
        !auth.isDemoMode &&
        auth.billing &&
        policy.chargeId &&
        !policy.chargeId.includes("dev-trial-")
      ) {
        try {
          await auth.billing.cancel({
            subscriptionId: policy.chargeId,
            isTest,
            prorate: true,
          });
        } catch (cancelErr) {
          if (cancelErr instanceof Response) {
            throw cancelErr;
          }
          console.warn("[DisputeShield] 빌링 해지 경고:", cancelErr);
        }
      }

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
        canActivateDevTrial: false,
        message:
          "Subscription cancelled. You can reactivate your 7-day free trial or subscription anytime below.",
      });
    }

    return json({
      ok: false,
      canActivateDevTrial: false,
      message: "Unknown billing action.",
    });
  });
};

export default function BillingPlanPage() {
  const {
    shop,
    isDemoMode,
    isTestCharge,
    hasShopifyBillingSub,
    paywallTriggered,
    plan,
  } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();

  const isBusy = navigation.state !== "idle";
  const isSubscribed = plan.status === "ACTIVE" || plan.status === "TRIALING";

  return (
    <Page
      narrowWidth
      title="Subscription & Billing"
      subtitle="Official Shopify Billing API recurring charge management"
    >
      <BlockStack gap="500">
        {paywallTriggered && !isSubscribed && (
          <Banner
            title="Subscription Required to Access DisputeShield"
            tone="warning"
          >
            <p>
              Start your <strong>7-day free trial</strong> of{" "}
              <strong>DisputeShield Pro ($29.00/month)</strong> via Shopify
              Billing to unlock 1-click AI Chargeback Rebuttal PDFs, live order
              tracking sync, and the Repeat Refunder Watchlist.
            </p>
          </Banner>
        )}

        {actionData?.message && (
          <Banner
            title={
              actionData.ok
                ? "Billing Status Updated"
                : "Shopify Billing Notice"
            }
            tone={actionData.ok ? "info" : "warning"}
          >
            <BlockStack gap="300">
              <p>{actionData.message}</p>
              {actionData.canActivateDevTrial && (
                <Form method="post">
                  <input
                    type="hidden"
                    name="intent"
                    value="activate_dev_trial"
                  />
                  <Button submit variant="primary" loading={isBusy}>
                    Activate 7-Day Dev Store Free Trial
                  </Button>
                </Form>
              )}
            </BlockStack>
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
                    {isTestCharge && (
                      <Badge tone="info">Test Charge Mode</Badge>
                    )}
                  </InlineStack>
                  <Badge tone={isSubscribed ? "success" : "critical"}>
                    {plan.status === "TRIALING"
                      ? "7-Day Free Trial Active"
                      : plan.status === "ACTIVE"
                        ? "Active Subscription"
                        : "Unsubscribed"}
                  </Badge>
                </InlineStack>

                <InlineStack gap="200" blockAlign="baseline">
                  <Text as="span" variant="heading2xl" fontWeight="bold">
                    ${plan.priceUsd}.00
                  </Text>
                  <Text as="span" variant="bodyMd" tone="subdued">
                    USD / every 30 days • Includes {plan.trialDays}-day free
                    trial (winning just 1 dispute saves $100–$300+)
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
                      Custom Store Refund Policy URL &amp; Carrier Chain-of-Custody
                      exhibit injection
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
                        Connected Store
                      </Text>
                      <Text as="span" variant="bodyMd" fontWeight="semibold">
                        {shop}
                      </Text>
                    </BlockStack>
                    <BlockStack gap="050">
                      <Text as="span" variant="bodySm" tone="subdued">
                        Billing Charge Reference
                      </Text>
                      <Text as="span" variant="bodySm">
                        {plan.chargeId || "Pending merchant approval"}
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
                  {!isSubscribed ? (
                    <Form method="post">
                      <input
                        type="hidden"
                        name="intent"
                        value="start_subscription"
                      />
                      <Button
                        submit
                        variant="primary"
                        size="large"
                        loading={isBusy}
                      >
                        Approve $29.00/mo Plan (Start 7-Day Free Trial)
                      </Button>
                    </Form>
                  ) : (
                    <InlineStack gap="300" blockAlign="center">
                      {!isDemoMode && !hasShopifyBillingSub && (
                        <Form method="post">
                          <input
                            type="hidden"
                            name="intent"
                            value="start_subscription"
                          />
                          <Button submit variant="primary" loading={isBusy}>
                            Approve $29.00/mo via Shopify Billing (7-Day Free
                            Trial)
                          </Button>
                        </Form>
                      )}
                      <Text as="span" variant="bodySm" tone="success">
                        Full access to all DisputeShield Pro defense features
                        enabled.
                      </Text>
                      <Form method="post">
                        <input
                          type="hidden"
                          name="intent"
                          value="cancel_subscription"
                        />
                        <Button submit tone="critical" loading={isBusy}>
                          Cancel Subscription
                        </Button>
                      </Form>
                    </InlineStack>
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
