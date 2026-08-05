-- CreateTable
CREATE TABLE "MergeSession" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "groups" JSONB NOT NULL DEFAULT '[]',
    "draftGroup" JSONB,
    "name" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MergeSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MergeSession_shop_status_idx" ON "MergeSession"("shop", "status");
