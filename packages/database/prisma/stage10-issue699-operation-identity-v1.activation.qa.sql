-- MEG-IDEMPOTENCY-V1 | Gate #699 P0 | staged QA activation.
-- Never execute against production or a protected database.
-- Preconditions: Prisma additive schema deployed, HMAC policy guard installed,
-- EVERY preexisting receipt backfilled with its verified HMAC identity.
-- This script intentionally fails closed when any prerequisite is absent.

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "OperationIdentityKeyGuard"
    WHERE id = 'MEG-IDEMPOTENCY-V1' AND "keyVersion" = 1
      AND "keyFingerprint" ~ '^[0-9a-f]{64}$'
  ) THEN
    RAISE EXCEPTION 'OPERATION_IDENTITY_KEY_GUARD_REQUIRED';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "CloudMutationReceipt" r
    WHERE r."identityDigest" IS NULL
       OR r."identityKeyVersion" IS DISTINCT FROM 1
       OR r."identityKeyFingerprint" IS NULL
       OR r."identityDigest" !~ '^[0-9a-f]{64}$'
       OR NOT EXISTS (
         SELECT 1 FROM "OperationIdentityKeyGuard" g
         WHERE g.id = 'MEG-IDEMPOTENCY-V1'
           AND r."identityKeyFingerprint" = g."keyFingerprint"
       )
       OR NOT EXISTS (
         SELECT 1 FROM "ConsumedOperationIdentity" i
         WHERE i."workspaceId" = r."workspaceId"
           AND i."keyVersion" = r."identityKeyVersion"
           AND i."identityDigest" = r."identityDigest"
       )
  ) THEN
    RAISE EXCEPTION 'OPERATION_IDENTITY_BACKFILL_REQUIRED';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION meg_consumed_operation_claim_v1()
RETURNS TRIGGER LANGUAGE plpgsql AS $function$
DECLARE
  claimed_id text;
BEGIN
  IF NEW."identityDigest" IS NULL
    OR NEW."identityDigest" !~ '^[0-9a-f]{64}$'
    OR NEW."identityKeyVersion" IS DISTINCT FROM 1
    OR NOT EXISTS (
      SELECT 1 FROM "OperationIdentityKeyGuard"
      WHERE id = 'MEG-IDEMPOTENCY-V1' AND "keyVersion" = NEW."identityKeyVersion"
        AND "keyFingerprint" = NEW."identityKeyFingerprint"
    )
  THEN
    RAISE EXCEPTION 'OPERATION_IDENTITY_INVALID_OR_KEY_CHANGED' USING ERRCODE='23514';
  END IF;

  -- This is executed within the SAME PostgreSQL transaction as the receipt,
  -- financial event, ledger, audit and AppState revision.
  INSERT INTO "ConsumedOperationIdentity" (
    id, "workspaceId", "identityDigest", "keyVersion", "firstCommittedAt"
  ) VALUES (
    gen_random_uuid()::text, NEW."workspaceId", NEW."identityDigest",
    NEW."identityKeyVersion", now()
  ) ON CONFLICT ("workspaceId", "keyVersion", "identityDigest") DO NOTHING
    RETURNING id INTO claimed_id;

  IF claimed_id IS NULL THEN
    RAISE EXCEPTION 'OPERATION_ID_REUSED'
      USING ERRCODE='23505', CONSTRAINT='ConsumedOperationIdentity_workspace_key_unique';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION meg_consumed_operation_immutable_v1()
RETURNS TRIGGER LANGUAGE plpgsql AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'OPERATION_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  -- OnDelete:Cascade from a removed parent workspace is the ONLY allowed
  -- lifecycle deletion. A manual deletion while its workspace exists fails.
  IF EXISTS (SELECT 1 FROM "Workspace" WHERE id = OLD."workspaceId") THEN
    RAISE EXCEPTION 'OPERATION_IDENTITY_LIFETIME_GUARD' USING ERRCODE='23514';
  END IF;
  RETURN OLD;
END;
$function$;

CREATE OR REPLACE FUNCTION meg_receipt_identity_immutable_v1()
RETURNS TRIGGER LANGUAGE plpgsql AS $function$
BEGIN
  IF OLD."workspaceId" IS DISTINCT FROM NEW."workspaceId"
    OR OLD."operationId" IS DISTINCT FROM NEW."operationId"
    OR OLD."identityDigest" IS DISTINCT FROM NEW."identityDigest"
    OR OLD."identityKeyVersion" IS DISTINCT FROM NEW."identityKeyVersion"
    OR OLD."identityKeyFingerprint" IS DISTINCT FROM NEW."identityKeyFingerprint"
  THEN
    RAISE EXCEPTION 'OPERATION_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION meg_receipt_purge_requires_identity_v1()
RETURNS TRIGGER LANGUAGE plpgsql AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "Workspace" WHERE id = OLD."workspaceId") THEN
    RETURN OLD;
  END IF;
  IF OLD."identityDigest" IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM "ConsumedOperationIdentity"
      WHERE "workspaceId" = OLD."workspaceId"
        AND "keyVersion" = OLD."identityKeyVersion"
        AND "identityDigest" = OLD."identityDigest"
    ) THEN
    RAISE EXCEPTION 'OPERATION_IDENTITY_BACKFILL_REQUIRED' USING ERRCODE='23514';
  END IF;
  RETURN OLD;
END;
$function$;

DROP TRIGGER IF EXISTS meg_operation_identity_claim_v1 ON "CloudMutationReceipt";
CREATE TRIGGER meg_operation_identity_claim_v1
  AFTER INSERT ON "CloudMutationReceipt"
  FOR EACH ROW EXECUTE FUNCTION meg_consumed_operation_claim_v1();

DROP TRIGGER IF EXISTS meg_operation_receipt_immutable_v1 ON "CloudMutationReceipt";
CREATE TRIGGER meg_operation_receipt_immutable_v1
  BEFORE UPDATE ON "CloudMutationReceipt"
  FOR EACH ROW EXECUTE FUNCTION meg_receipt_identity_immutable_v1();

DROP TRIGGER IF EXISTS meg_operation_receipt_delete_v1 ON "CloudMutationReceipt";
CREATE TRIGGER meg_operation_receipt_delete_v1
  BEFORE DELETE ON "CloudMutationReceipt"
  FOR EACH ROW EXECUTE FUNCTION meg_receipt_purge_requires_identity_v1();

DROP TRIGGER IF EXISTS meg_operation_identity_immutable_v1 ON "ConsumedOperationIdentity";
CREATE TRIGGER meg_operation_identity_immutable_v1
  BEFORE UPDATE OR DELETE ON "ConsumedOperationIdentity"
  FOR EACH ROW EXECUTE FUNCTION meg_consumed_operation_immutable_v1();

-- The key must never rotate silently. A future approved migration must
-- explicitly replace this guard AFTER safely migrating all old digests.
CREATE OR REPLACE FUNCTION meg_operation_identity_key_immutable_v1()
RETURNS TRIGGER LANGUAGE plpgsql AS $function$
BEGIN
  RAISE EXCEPTION 'OPERATION_IDENTITY_KEY_IMMUTABLE' USING ERRCODE='23514';
END;
$function$;

DROP TRIGGER IF EXISTS meg_operation_identity_key_immutable_v1
  ON "OperationIdentityKeyGuard";
CREATE TRIGGER meg_operation_identity_key_immutable_v1
  BEFORE UPDATE OR DELETE ON "OperationIdentityKeyGuard"
  FOR EACH ROW EXECUTE FUNCTION meg_operation_identity_key_immutable_v1();
