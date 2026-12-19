-- CreateTable
CREATE TABLE IF NOT EXISTS "SyncedStoreOrder" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "shopifyOrderId" TEXT NOT NULL,
    "orderNumber" TEXT NOT NULL,
    "financialStatus" TEXT NOT NULL DEFAULT 'PAID',
    "fulfillmentStatus" TEXT NOT NULL DEFAULT 'UNFULFILLED',
    "amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "refundedAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "refundCount" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "carrier" TEXT NOT NULL DEFAULT 'UPS',
    "trackingNumber" TEXT NOT NULL DEFAULT '',
    "deliveredAt" TIMESTAMP(3),
    "lineItemsSummary" TEXT NOT NULL DEFAULT '',
    "orderCreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SyncedStoreOrder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "SyncedStoreOrder_shop_shopifyOrderId_key" ON "SyncedStoreOrder"("shop", "shopifyOrderId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SyncedStoreOrder_shop_orderCreatedAt_idx" ON "SyncedStoreOrder"("shop", "orderCreatedAt");
