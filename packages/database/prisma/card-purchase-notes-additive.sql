-- Candidate only; review and authorize before any production migration.
ALTER TABLE public."CardPurchase" ADD COLUMN IF NOT EXISTS "notes" TEXT;
