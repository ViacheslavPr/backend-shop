-- DropIndex
DROP INDEX "orders_user_id_created_at_idx";

-- AlterTable
ALTER TABLE "order_status_history" ALTER COLUMN "changed_at" SET DEFAULT clock_timestamp();

-- AlterTable
ALTER TABLE "orders" ALTER COLUMN "created_at" SET DEFAULT clock_timestamp();

-- AlterTable
ALTER TABLE "outbox_events" ALTER COLUMN "occurred_at" SET DEFAULT clock_timestamp();

-- AlterTable
ALTER TABLE "refresh_tokens" ALTER COLUMN "created_at" SET DEFAULT clock_timestamp();

-- CreateIndex
CREATE INDEX "orders_user_id_created_at_id_idx" ON "orders"("user_id", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "orders_status_created_at_id_idx" ON "orders"("status", "created_at" DESC, "id" DESC);

