-- AlterTable SyncedStoreOrder (Idempotent additive forensic columns)
ALTER TABLE "SyncedStoreOrder" ADD COLUMN IF NOT EXISTS "trackingUrl" TEXT NOT NULL DEFAULT '';
ALTER TABLE "SyncedStoreOrder" ADD COLUMN IF NOT EXISTS "avsResultCode" TEXT NOT NULL DEFAULT '';
ALTER TABLE "SyncedStoreOrder" ADD COLUMN IF NOT EXISTS "cvvResultCode" TEXT NOT NULL DEFAULT '';
ALTER TABLE "SyncedStoreOrder" ADD COLUMN IF NOT EXISTS "cardCompany" TEXT NOT NULL DEFAULT '';
ALTER TABLE "SyncedStoreOrder" ADD COLUMN IF NOT EXISTS "paymentGateway" TEXT NOT NULL DEFAULT '';
ALTER TABLE "SyncedStoreOrder" ADD COLUMN IF NOT EXISTS "fraudRiskLevel" TEXT NOT NULL DEFAULT 'LOW';

-- AlterTable DisputeCase (Idempotent additive forensic columns)
ALTER TABLE "DisputeCase" ADD COLUMN IF NOT EXISTS "trackingUrl" TEXT NOT NULL DEFAULT '';
ALTER TABLE "DisputeCase" ADD COLUMN IF NOT EXISTS "cardCompany" TEXT NOT NULL DEFAULT '';
ALTER TABLE "DisputeCase" ADD COLUMN IF NOT EXISTS "paymentGateway" TEXT NOT NULL DEFAULT '';
