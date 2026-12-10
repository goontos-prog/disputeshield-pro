-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "isOnline" BOOLEAN NOT NULL DEFAULT false,
    "scope" TEXT,
    "expires" TIMESTAMP(3),
    "accessToken" TEXT NOT NULL,
    "userId" BIGINT,
    "firstName" TEXT,
    "lastName" TEXT,
    "email" TEXT,
    "accountOwner" BOOLEAN NOT NULL DEFAULT false,
    "locale" TEXT,
    "collaborator" BOOLEAN DEFAULT false,
    "emailVerified" BOOLEAN DEFAULT false,
    "refreshToken" TEXT,
    "refreshTokenExpires" TIMESTAMP(3),

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShopPolicy" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "storeDisplayName" TEXT NOT NULL DEFAULT '',
    "supportEmail" TEXT NOT NULL DEFAULT '',
    "refundPolicyUrl" TEXT NOT NULL DEFAULT '',
    "termsPolicyUrl" TEXT NOT NULL DEFAULT '',
    "returnWindowDays" INTEGER NOT NULL DEFAULT 30,
    "defaultCarrier" TEXT NOT NULL DEFAULT 'UPS',
    "signatureThreshold" DOUBLE PRECISION NOT NULL DEFAULT 150.0,
    "carrierProofTemplate" TEXT NOT NULL DEFAULT 'All shipments are scanned at dispatch with carrier tracking confirmation, package weight verification, and automated buyer delivery notifications.',
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "planName" TEXT NOT NULL DEFAULT 'DisputeShield Pro',
    "subscriptionStatus" TEXT NOT NULL DEFAULT 'TRIALING',
    "chargeId" TEXT,
    "trialEndsAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShopPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DisputeCase" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "shopifyOrderId" TEXT NOT NULL,
    "shopifyDisputeId" TEXT,
    "orderNumber" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'NEEDS_RESPONSE',
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "dueDate" TIMESTAMP(3) NOT NULL,
    "carrier" TEXT NOT NULL DEFAULT 'UPS',
    "trackingNumber" TEXT NOT NULL DEFAULT '',
    "deliveryStatus" TEXT NOT NULL DEFAULT 'DELIVERED',
    "deliveredAt" TIMESTAMP(3),
    "deliveryProofNote" TEXT NOT NULL DEFAULT '',
    "avsResult" TEXT NOT NULL DEFAULT 'Y - Street & Postal Code Match',
    "cvvResult" TEXT NOT NULL DEFAULT 'M - CVV2 Cryptographic Match',
    "billingZipMatch" BOOLEAN NOT NULL DEFAULT true,
    "priorOrdersCount" INTEGER NOT NULL DEFAULT 0,
    "lineItemsSummary" TEXT NOT NULL DEFAULT '',
    "customerRef" TEXT NOT NULL DEFAULT '',
    "customerNotes" TEXT NOT NULL DEFAULT '',
    "rebuttalLetterText" TEXT,
    "evidenceChecklistJson" TEXT NOT NULL DEFAULT '[]',
    "aiSource" TEXT,
    "evidenceGeneratedAt" TIMESTAMP(3),
    "orderCreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DisputeCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RiskCustomer" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "customerKey" TEXT NOT NULL,
    "maskedIdentifier" TEXT NOT NULL,
    "lastOrderNumber" TEXT NOT NULL DEFAULT '',
    "totalOrders" INTEGER NOT NULL DEFAULT 1,
    "refundCount" INTEGER NOT NULL DEFAULT 0,
    "disputeCount" INTEGER NOT NULL DEFAULT 0,
    "totalRefundedAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "totalDisputedAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "riskScore" INTEGER NOT NULL DEFAULT 25,
    "riskLevel" TEXT NOT NULL DEFAULT 'LOW',
    "recommendedAction" TEXT NOT NULL DEFAULT 'Standard Fulfillment',
    "riskReasonsJson" TEXT NOT NULL DEFAULT '[]',
    "requireSignature" BOOLEAN NOT NULL DEFAULT false,
    "lastIncidentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RiskCustomer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ShopPolicy_shop_key" ON "ShopPolicy"("shop");

-- CreateIndex
CREATE INDEX "DisputeCase_shop_status_idx" ON "DisputeCase"("shop", "status");

-- CreateIndex
CREATE INDEX "DisputeCase_shop_dueDate_idx" ON "DisputeCase"("shop", "dueDate");

-- CreateIndex
CREATE INDEX "RiskCustomer_shop_riskLevel_idx" ON "RiskCustomer"("shop", "riskLevel");

-- CreateIndex
CREATE UNIQUE INDEX "RiskCustomer_shop_customerKey_key" ON "RiskCustomer"("shop", "customerKey");
