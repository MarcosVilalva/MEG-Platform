-- Additive only. Rehearse in isolated QA before a separately authorized migration.
ALTER TABLE "CardPurchase" ADD COLUMN IF NOT EXISTS "reversalOfPurchaseId" TEXT;
CREATE INDEX IF NOT EXISTS "CardPurchase_reversalOfPurchaseId_idx" ON "CardPurchase"("reversalOfPurchaseId");
DO $migration$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='CardPurchase_reversalOfPurchaseId_fkey' AND conrelid='"CardPurchase"'::regclass) THEN
  ALTER TABLE "CardPurchase" ADD CONSTRAINT "CardPurchase_reversalOfPurchaseId_fkey" FOREIGN KEY ("reversalOfPurchaseId") REFERENCES "CardPurchase"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
 END IF;
END
$migration$;
