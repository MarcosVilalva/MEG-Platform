#!/usr/bin/env python3
"""Create only fresh PG17 fixture cluster. No protected DB connection."""
from pathlib import Path
import os,sys,subprocess,tempfile,socket,secrets,shutil
root=Path(__file__).resolve().parents[1]
head=subprocess.check_output(['git','-C',str(root),'rev-parse','HEAD'],text=True).strip()
branch=subprocess.check_output(['git','-C',str(root),'branch','--show-current'],text=True).strip()
assert root==Path('/home/m_vil/meg-stage10-web-first-20261203')
assert branch=='stage10/web-first-edit-recovery-20261203'
assert subprocess.run(['git','-C',str(root),'merge-base','--is-ancestor','3b98c094fe1e700fa69d6e34acdd6fb04ef251d3','HEAD']).returncode==0
assert len(sys.argv)<=2 and (len(sys.argv)==1 or sys.argv[1] in ('monetary',))
for folder in [root,root/'packages/database',root/'apps/api',root/'apps/web']:
 assert not (folder/'.env').exists()
for key in ['DATABASE_URL','DIRECT_URL','DATABASE_CONNECTION_URI','SUPABASE_SERVICE_ROLE_KEY','PGHOST','PGDATABASE','PGUSER','PGPASSWORD']:
 assert not os.environ.get(key), 'PROTECTED_ENV_PRESENT:'+key
with socket.socket() as s:s.bind(('127.0.0.1',55459))
pg=Path('/usr/lib/postgresql/17/bin')
temp=Path(tempfile.mkdtemp(prefix='meg-webfirst-credit-create-pg17-'))
assert temp.parent==Path('/tmp')
admin='meg_webfirst_fixture_admin'
env={k:os.environ[k] for k in ['PATH','HOME','LANG','LC_ALL','TZ'] if k in os.environ}
env['NODE_ENV']='test';env['HOST']='127.0.0.1'
started=False
def run(cmd,environment=env,capture=False,**kw):
 return subprocess.run(cmd,cwd=root,env=environment,check=True,text=True,stdout=subprocess.PIPE if capture else None,**kw)
try:
 pwfile=temp/'initpw';pwfile.write_text(secrets.token_hex(32)+'\n');pwfile.chmod(0o600)
 run([str(pg/'initdb'),'-D',str(temp/'data'),'-U',admin,'--auth-local=trust','--auth-host=scram-sha-256','--pwfile='+str(pwfile),'--no-instructions'],capture=True)
 run([str(pg/'pg_ctl'),'-D',str(temp/'data'),'-l',str(temp/'pg.log'),'-o',f'-h 127.0.0.1 -p 55459 -k {temp}','-w','start'])
 started=True
 psql=[str(pg/'psql'),'-X','-h',str(temp),'-p','55459','-U',admin,'-d','postgres','-v','ON_ERROR_STOP=1']
 actual=run(psql+['-At','-c','SHOW data_directory'],capture=True).stdout.strip()
 assert Path(actual)==temp/'data'
 print('WEB_FIRST_DISPOSABLE_PG17_IDENTITY=PASS',flush=True)
 for kind,db,role in [('monetary','meg_stage10_sandbox','meg_stage10_ci')]:
  if len(sys.argv)>1 and sys.argv[1]!=kind: continue
  password=secrets.token_hex(32)
  # credentials only on stdin; never print them.
  run(psql,input=f"CREATE ROLE {role} LOGIN PASSWORD '{password}';\nCREATE DATABASE {db} OWNER {role};\n",capture=True)
  e={**env,'DATABASE_URL':f'postgresql://{role}:{password}@127.0.0.1:55459/{db}',
   'JWT_SECRET':secrets.token_hex(32),'MEG_OPERATION_ID_HMAC_KEY':secrets.token_hex(32),
   'ADMIN_EMAIL':'fixture@example.invalid','MEG_WEB_FIRST_EDIT_PROBE_KIND':kind,
   'MEG_WEB_FIRST_EDIT_PROBE_DISPOSABLE':'1','MEG_STAGE10_ISOLATED_PG':'1','MEG_STAGE10_WEB_FIRST_CREDIT_QA':'1',
   'MEG_STAGE10_WEB_WRITE_QA':'1' if kind=='monetary' else '0',
   'MEG_STAGE10_HISTORICAL_DISPOSABLE_WRITE_TEST':'1' if kind=='historical' else '0'}
  print('WEB_FIRST_RUNTIME_START='+kind,flush=True)
  # Rehearse the additive migration over the exact prior schema and legacy fixture.
  old_schema=run(['git','show','d1701d836846e9c5a116677c21160b745d0e9294:packages/database/prisma/schema.prisma'],capture=True).stdout
  current_schema=(root/'packages/database/prisma/schema.prisma').read_text()
  expected=old_schema.replace('  description  String\n  totalAmount  Decimal\n  purchaseDate DateTime','  description  String\n  notes        String?\n  totalAmount  Decimal\n  purchaseDate DateTime')
  linked=expected.replace('  entries      CardInstallment[]\n\n  @@index([userId, purchaseDate])','  entries      CardInstallment[]\n  reversalOfPurchaseId String?\n  reversalOfPurchase CardPurchase? @relation("CardPurchaseReversal", fields: [reversalOfPurchaseId], references: [id], onDelete: NoAction)\n  reversals CardPurchase[] @relation("CardPurchaseReversal")\n\n  @@index([reversalOfPurchaseId])\n  @@index([userId, purchaseDate])')
  assert linked==current_schema and linked!=expected and expected!=old_schema
  prior_schema=temp/'prior.prisma';prior_schema.write_text(old_schema)
  run(['npm','--workspace','packages/database','exec','--','prisma','db','push','--skip-generate','--schema',str(prior_schema)],environment=e,capture=True)
  migration=root/'packages/database/prisma/card-purchase-notes-additive.sql'
  sql=migration.read_text()
  probe='''BEGIN;
INSERT INTO "User" ("id","name","email","updatedAt") VALUES ('notes-legacy-user','Synthetic legacy','notes-legacy@example.invalid',NOW());
INSERT INTO "CreditCard" ("id","userId","name","creditLimit","closingDay","dueDay","updatedAt") VALUES ('notes-legacy-card','notes-legacy-user','Synthetic legacy card',500,25,5,NOW());
INSERT INTO "CardPurchase" ("id","userId","cardId","description","totalAmount","purchaseDate","installments","updatedAt") VALUES ('notes-legacy-purchase','notes-legacy-user','notes-legacy-card','Synthetic old purchase',100.00,'2026-11-26',2,NOW());
INSERT INTO "CardInstallment" ("id","purchaseId","number","amount","statementMonth") VALUES ('notes-legacy-part-1','notes-legacy-purchase',1,50,'2026-12'),('notes-legacy-part-2','notes-legacy-purchase',2,50,'2027-01');
'''+sql+'''
DO $probe$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM "CardPurchase" WHERE "id"='notes-legacy-purchase' AND "notes" IS NULL AND "totalAmount"=100 AND "installments"=2 AND "description"='Synthetic old purchase') THEN RAISE EXCEPTION 'legacy purchase changed'; END IF;
 IF (SELECT COUNT(*) FROM "CardInstallment" WHERE "purchaseId"='notes-legacy-purchase')<>2 OR (SELECT SUM("amount") FROM "CardInstallment" WHERE "purchaseId"='notes-legacy-purchase')<>100 THEN RAISE EXCEPTION 'legacy installments changed'; END IF;
END $probe$;
ROLLBACK;
'''
  target_psql=[str(pg/'psql'),'-X','-h',str(temp),'-p','55459','-U',admin,'-d',db,'-v','ON_ERROR_STOP=1']
  run(target_psql,input=probe,capture=True)
  run(target_psql+['-f',str(migration)],capture=True)
  run(target_psql+['-f',str(migration)],capture=True)
  print('WEB_FIRST_CREDIT_NOTES_ADDITIVE_LEGACY_REHEARSAL=PASS',flush=True)
  link_migration=root/'packages/database/prisma/card-purchase-reversal-link-additive.sql'
  # Preserve a populated old purchase and its installments during additive link rehearsal.
  link_probe='''BEGIN;
INSERT INTO "User" ("id","name","email","updatedAt") VALUES ('link-legacy-user','Synthetic legacy','link-legacy@example.invalid',NOW());
INSERT INTO "CreditCard" ("id","userId","name","creditLimit","closingDay","dueDay","updatedAt") VALUES ('link-legacy-card','link-legacy-user','Synthetic card',500,25,5,NOW());
INSERT INTO "CardPurchase" ("id","userId","cardId","description","notes","totalAmount","purchaseDate","installments","updatedAt") VALUES ('link-legacy-purchase','link-legacy-user','link-legacy-card','Synthetic old purchase','Original notes',100.01,'2026-11-26',2,NOW());
INSERT INTO "CardInstallment" ("id","purchaseId","number","amount","statementMonth") VALUES ('link-legacy-part-1','link-legacy-purchase',1,50.01,'2026-12'),('link-legacy-part-2','link-legacy-purchase',2,50,'2027-01');
'''+link_migration.read_text()+'''
DO $probe$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM "CardPurchase" WHERE id='link-legacy-purchase' AND "reversalOfPurchaseId" IS NULL AND "totalAmount"=100.01 AND notes='Original notes') THEN RAISE EXCEPTION 'legacy purchase changed'; END IF;
 IF (SELECT COUNT(*) FROM "CardInstallment" WHERE "purchaseId"='link-legacy-purchase')<>2 OR (SELECT SUM(amount) FROM "CardInstallment" WHERE "purchaseId"='link-legacy-purchase')<>100.01 THEN RAISE EXCEPTION 'legacy installments changed'; END IF;
END $probe$;
ROLLBACK;
'''
  run(target_psql,input=link_probe,capture=True)
  run(target_psql+['-f',str(link_migration)],capture=True)
  run(target_psql+['-f',str(link_migration)],capture=True)
  print('WEB_FIRST_CREDIT_REVERSAL_ADDITIVE_POPULATED_REHEARSAL=PASS',flush=True)

  run(['node','--import','tsx','apps/api/web-first-credit-create.http.pg17.qa.ts'],environment=e)
 print('WEB_FIRST_RUNTIME_HTTP_JWT_PG17=PASS_SCOPE_'+(sys.argv[1] if len(sys.argv)>1 else 'both'),flush=True)
finally:
 if started:
  run([str(pg/'pg_ctl'),'-D',str(temp/'data'),'-m','fast','-w','stop'])
 # Remove only the just-created ephemeral cluster, never existing paths.
 assert temp.name.startswith('meg-webfirst-credit-create-pg17-') and temp.parent==Path('/tmp')
 shutil.rmtree(temp)
 with socket.socket() as s:s.bind(('127.0.0.1',55459))
 print('WEB_FIRST_DISPOSABLE_CLEANUP=PASS',flush=True)
