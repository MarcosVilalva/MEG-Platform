#!/usr/bin/env python3
"""#699: interruption, activation rollback and reuse on a brand-new disposable PG17.

Requires G699_MIGRATION_FRESH_CLUSTER_ONLY=YES, NODE_ENV=test, QA user.
Copies ONLY schema from the known synthetic local QA database.
Never contacts production, changes the source QA database or uses real user data.
"""
import hashlib
import hmac
import os
import pwd
import pathlib
import re
import subprocess
import sys
import tempfile

ROOT = pathlib.Path("/work/g699-ui-e2e.jdYCSIrQ")
BIN = pathlib.Path("/usr/lib/postgresql/17/bin")
SOURCE_HOST, SOURCE_PORT, SOURCE_DB = "127.0.0.1", "55522", "meg_stage10_sandbox"
TARGET_PORT, TARGET_DB = "55642", "meg_g699_migration_sandbox"
ROLE = "meg_stage10_ci"
WORKSPACE = "g699-migration-workspace-0001"
KEY = b"synthetic-G699-only-separate-hmac-key-not-for-production-2026"
ACTIVATION = ROOT / "packages/database/prisma/stage10-issue699-operation-identity-v1.activation.qa.sql"

def shell(args, *, env=None, input_text=None, check=True):
    proc = subprocess.run(
        [str(x) for x in args], input=input_text, text=True,
        capture_output=True, env=env, timeout=90,
    )
    if check and proc.returncode:
        raise RuntimeError("G699_CMD_FAILED " + " ".join(map(str,args[:3])) +
                           " " + (proc.stderr or proc.stdout)[-750:])
    return proc

def ensure(test, marker):
    if not test:
        raise AssertionError("G699_" + marker)

def expected_error(result, message):
    ensure(result.returncode != 0 and message in result.stderr,
           "EXPECTED_FAIL_CLOSED_" + message)

def digest(message):
    return hmac.new(KEY, message.encode(), hashlib.sha256).hexdigest()

def main():
    ensure(os.geteuid() != 0 and pwd.getpwuid(os.geteuid()).pw_name == "qa", "MUST_RUN_AS_QA")
    ensure(os.environ.get("G699_MIGRATION_FRESH_CLUSTER_ONLY") == "YES", "FRESH_CLUSTER_FLAG")
    ensure(os.environ.get("NODE_ENV") == "test", "NOT_TEST")
    ensure(ROOT.is_dir() and ACTIVATION.is_file(), "SOURCE_MISSING")
    for exe in ["initdb","pg_ctl","psql","pg_dump","createdb","pg_isready"]:
        ensure((BIN / exe).is_file(), "POSTGRES_BINARY_MISSING_" + exe)
    source_env = dict(os.environ, PGPASSWORD="meg_stage10_disposable_only")
    def source(query):
        return shell([BIN/"psql","-X","-At","-h",SOURCE_HOST,"-p",SOURCE_PORT,
                      "-U",ROLE,"-d",SOURCE_DB,"-c",query],env=source_env).stdout.strip()

    ensure(source("SHOW data_directory") == "/tmp/meg-idempotency-v1-qa-20261130/data",
           "UNEXPECTED_SOURCE_DATABASE")
    ensure(source('SELECT string_agg(email, \',\' ORDER BY email) FROM "User"')
           == "identity-qa@example.invalid,qa-cascade-only@example.invalid", "SOURCE_NOT_SYNTHETIC")
    ensure(shell([BIN/"pg_isready","-h","127.0.0.1","-p",TARGET_PORT],
                 check=False).returncode != 0, "TARGET_PORT_IN_USE")

    schema = shell([BIN/"pg_dump","--schema-only","--no-owner","--no-privileges",
                    "-h",SOURCE_HOST,"-p",SOURCE_PORT,"-U",ROLE,"-d",SOURCE_DB],
                   env=source_env).stdout
    ensure(len(schema) > 30000, "SCHEMA_DUMP_INCOMPLETE")

    with tempfile.TemporaryDirectory(prefix="g699-idempotency-migration-rehearsal.",
                                     dir="/work") as temp:
        folder=pathlib.Path(temp)
        data=folder/"data"
        (folder/"socket").mkdir()
        shell([BIN/"initdb","-D",data,"--auth-local=trust","--auth-host=trust",
               "-U",ROLE,"--no-instructions"])
        started=False
        try:
            shell([BIN/"pg_ctl","-D",data,"-l",folder/"postgres.log","-o",
                   "-h 127.0.0.1 -p "+TARGET_PORT+" -k "+str(folder/"socket"),"start"])
            started=True
            shell([BIN/"createdb","-h","127.0.0.1","-p",TARGET_PORT,"-U",ROLE,TARGET_DB])
            base=[BIN/"psql","-X","-v","ON_ERROR_STOP=1","-h","127.0.0.1",
                  "-p",TARGET_PORT,"-U",ROLE,"-d",TARGET_DB]
            def sql(script, check=True):
                return shell(base,input_text=script,check=check)
            def scalar(query):
                return shell(base+["-Atc",query]).stdout.strip()
            sql(schema)
            ensure(scalar('SELECT COUNT(*) FROM "Workspace"')=="0","NOT_EMPTY_FRESH_DB")
            ensure(scalar('SELECT COUNT(*) FROM "CloudMutationReceipt"')=="0","NOT_EMPTY_RECEIPTS")
            print("G699_MIGRATION_FRESH_PG17_SCHEMA_ONLY_ZERO_DATA=PASS",flush=True)

            sql("""
            DROP TRIGGER IF EXISTS meg_operation_identity_claim_v1 ON "CloudMutationReceipt";
            DROP TRIGGER IF EXISTS meg_operation_receipt_immutable_v1 ON "CloudMutationReceipt";
            DROP TRIGGER IF EXISTS meg_operation_receipt_delete_v1 ON "CloudMutationReceipt";
            DROP TRIGGER IF EXISTS meg_operation_identity_immutable_v1 ON "ConsumedOperationIdentity";
            DROP TRIGGER IF EXISTS meg_operation_identity_key_immutable_v1 ON "OperationIdentityKeyGuard";
            INSERT INTO "User" (id,name,email,"updatedAt")
            VALUES ('g699-migration-user-0001','QA migration','migration-qa@example.invalid',now());
            INSERT INTO "Workspace" (id,name,slug,"ownerId","updatedAt")
            VALUES ('g699-migration-workspace-0001','QA workspace','g699-migration-only','g699-migration-user-0001',now());
            INSERT INTO "CloudMutationReceipt"
              (id,"workspaceId","operationId","requestHash","mutationType",revision,response,"expiresAt")
            VALUES
            ('g699-mig-receipt-1','g699-migration-workspace-0001','g699-mig-operation-0001',repeat('a',64),'QA_HISTORIC',1,'{}','2027-03-01'),
            ('g699-mig-receipt-2','g699-migration-workspace-0001','g699-mig-operation-0002',repeat('b',64),'QA_HISTORIC',1,'{}','2027-03-01');
            """)
            activation=ACTIVATION.read_text(encoding="utf-8")
            expected_error(sql(activation,check=False),"OPERATION_IDENTITY_KEY_GUARD_REQUIRED")
            ensure(scalar("SELECT COUNT(*) FROM pg_trigger WHERE tgname='meg_operation_identity_claim_v1'")=="0",
                   "ACTIVATION_NOT_BLOCKED")
            print("G699_MIGRATION_MISSING_KEY_FAIL_CLOSED=PASS",flush=True)

            fp=digest("MEG-IDEMPOTENCY-V1/KEY-FINGERPRINT")
            digests=[digest("MEG-IDEMPOTENCY-V1\0"+WORKSPACE+"\0g699-mig-operation-000"+str(i))
                     for i in [1,2,3]]
            ensure(all(re.fullmatch("[0-9a-f]{64}",x) for x in [fp,*digests]),"HMAC_BAD")
            sql("""
            INSERT INTO "OperationIdentityKeyGuard"(id,"keyVersion","keyFingerprint")
            VALUES('MEG-IDEMPOTENCY-V1',1,'"""+fp+"""');
            BEGIN;
            UPDATE "CloudMutationReceipt"
              SET "identityDigest"='"""+digests[0]+"""',"identityKeyVersion"=1,"identityKeyFingerprint"='"""+fp+"""'
              WHERE id='g699-mig-receipt-1';
            INSERT INTO "ConsumedOperationIdentity"(id,"workspaceId","identityDigest","keyVersion")
              VALUES('g699-mig-marker-1','"""+WORKSPACE+"""','"""+digests[0]+"""',1);
            COMMIT;""")
            expected_error(sql(activation,check=False),"OPERATION_IDENTITY_BACKFILL_REQUIRED")
            ensure(scalar('SELECT COUNT(*) FROM "ConsumedOperationIdentity"')=="1",
                   "INTERRUPTED_BACKFILL_CORRUPTED_MARKER")
            print("G699_MIGRATION_INTERRUPTED_BACKFILL_BLOCKS_ACTIVATION=PASS",flush=True)

            sql("""
            BEGIN;
            UPDATE "CloudMutationReceipt"
              SET "identityDigest"='"""+digests[1]+"""',"identityKeyVersion"=1,"identityKeyFingerprint"='"""+fp+"""'
              WHERE id='g699-mig-receipt-2';
            INSERT INTO "ConsumedOperationIdentity"(id,"workspaceId","identityDigest","keyVersion")
              VALUES('g699-mig-marker-2','"""+WORKSPACE+"""','"""+digests[1]+"""',1);
            COMMIT;""")
            # Force failure INSIDE a single DDL transaction. No half-installed triggers.
            expected_error(sql("BEGIN;\n"+activation+"\nSELECT 1/0;\nCOMMIT;",check=False),
                           "division by zero")
            ensure(scalar("SELECT COUNT(*) FROM pg_trigger WHERE tgname='meg_operation_identity_claim_v1'")=="0",
                   "ROLLBACK_LEFT_ACTIVE_TRIGGERS")
            ensure(scalar('SELECT COUNT(*) FROM "ConsumedOperationIdentity"')=="2",
                   "ROLLBACK_LOST_DURABLE_IDENTITIES")
            print("G699_MIGRATION_DDL_FAILURE_ATOMIC_ROLLBACK=PASS",flush=True)
            sql("BEGIN;\n"+activation+"\nCOMMIT;")
            active=scalar("""SELECT COUNT(*) FROM pg_trigger
                 WHERE NOT tgisinternal AND tgenabled <> 'D'
                 AND tgname IN ('meg_operation_identity_claim_v1',
                 'meg_operation_receipt_immutable_v1','meg_operation_receipt_delete_v1',
                 'meg_operation_identity_immutable_v1','meg_operation_identity_key_immutable_v1')""")
            ensure(active=="5","GUARD_TRIGGER_COUNT")
            print("G699_MIGRATION_RESUME_AND_ATOMIC_ACTIVATION=PASS",flush=True)

            sql("""
            INSERT INTO "CloudMutationReceipt"
             (id,"workspaceId","operationId","requestHash","mutationType",revision,response,
               "expiresAt","identityDigest","identityKeyVersion","identityKeyFingerprint")
            VALUES ('g699-mig-receipt-3','"""+WORKSPACE+"""','g699-mig-operation-0003',
                    repeat('c',64),'QA_NEW',2,'{}','2027-03-01','"""+digests[2]+"""',1,'"""+fp+"""');""")
            ensure(scalar('SELECT COUNT(*) FROM "ConsumedOperationIdentity"')=="3",
                   "CLAIM_NOT_ATOMIC")
            sql("""DELETE FROM "CloudMutationReceipt"
                   WHERE id='g699-mig-receipt-3';""")
            ensure(scalar("SELECT COUNT(*) FROM \"CloudMutationReceipt\" WHERE \"operationId\"='g699-mig-operation-0003'")=="0","RECEIPT_NOT_DELETED")
            ensure(scalar("SELECT COUNT(*) FROM \"ConsumedOperationIdentity\" WHERE \"identityDigest\"='"+digests[2]+"'")=="1",
                   "PURGE_LOST_MARKER")
            conflict=sql("""
            INSERT INTO "CloudMutationReceipt"
             (id,"workspaceId","operationId","requestHash","mutationType",revision,response,
               "expiresAt","identityDigest","identityKeyVersion","identityKeyFingerprint")
            VALUES ('g699-mig-receipt-reused','"""+WORKSPACE+"""','g699-mig-operation-0003',
                    repeat('d',64),'QA_REUSE',3,'{}','2027-03-01','"""+digests[2]+"""',1,'"""+fp+"""');""",check=False)
            expected_error(conflict,"OPERATION_ID_REUSED")
            ensure(scalar("SELECT COUNT(*) FROM \"CloudMutationReceipt\" WHERE \"operationId\"='g699-mig-operation-0003'")=="0","REUSED_COMMITTED")
            print("G699_MIGRATION_PHYSICAL_PURGE_REUSE_DENIED=PASS",flush=True)

            expected_error(sql("DELETE FROM \"ConsumedOperationIdentity\" WHERE \"identityDigest\"='"+digests[2]+"';",check=False),
                           "OPERATION_IDENTITY_LIFETIME_GUARD")
            expected_error(sql("""UPDATE "OperationIdentityKeyGuard" SET "keyVersion"=2
                              WHERE id='MEG-IDEMPOTENCY-V1';""",check=False),
                           "OPERATION_IDENTITY_KEY_IMMUTABLE")
            print("G699_MIGRATION_ROLLBACK_FAIL_CLOSED_KEY_AND_MARKER_IMMUTABLE=PASS",flush=True)
            sql("DELETE FROM \"Workspace\" WHERE id='"+WORKSPACE+"';")
            ensure(scalar('SELECT COUNT(*) FROM "ConsumedOperationIdentity"')=="0","WORKSPACE_DELETE_LEFT_MARKER")
            ensure(scalar('SELECT COUNT(*) FROM "CloudMutationReceipt"')=="0","WORKSPACE_DELETE_LEFT_RECEIPT")
            print("G699_MIGRATION_WORKSPACE_DELETION_ERASES_MARKER=PASS",flush=True)
            print("G699_MIGRATION_DISPOSABLE_PG17_INTERRUPTION_RECOVERY_ROLLBACK_GATE=PASS",flush=True)
        finally:
            if started:
                shell([BIN/"pg_ctl","-D",data,"-m","immediate","stop"],check=False)

if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("G699_MIGRATION_GATE=FAIL "+str(error),file=sys.stderr)
        sys.exit(1)
