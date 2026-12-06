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
temp=Path(tempfile.mkdtemp(prefix='meg-webfirst-credit-reversal-pg17-'))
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
   'MEG_WEB_FIRST_EDIT_PROBE_DISPOSABLE':'1','MEG_STAGE10_ISOLATED_PG':'1','MEG_STAGE10_WEB_FIRST_CREDIT_QA':'1','MEG_STAGE10_WEB_FIRST_CREDIT_REVERSAL_QA':'1',
   'MEG_STAGE10_WEB_WRITE_QA':'1' if kind=='monetary' else '0',
   'MEG_STAGE10_HISTORICAL_DISPOSABLE_WRITE_TEST':'1' if kind=='historical' else '0'}
  print('WEB_FIRST_RUNTIME_START='+kind,flush=True)
  # Rehearse the link migration over the previous schema (including notes).
  current=(root/'packages/database/prisma/schema.prisma').read_text()
  previous=current.replace('  reversalOfPurchaseId String?\n  reversalOfPurchase CardPurchase? @relation("CardPurchaseReversal", fields: [reversalOfPurchaseId], references: [id], onDelete: NoAction)\n  reversals CardPurchase[] @relation("CardPurchaseReversal")\n\n  @@index([reversalOfPurchaseId])\n','')
  assert previous!=current
  prior=temp/'prior.prisma';prior.write_text(previous)
  run(['npm','--workspace','packages/database','exec','--','prisma','db','push','--skip-generate','--schema',str(prior)],environment=e,capture=True)
  target=[str(pg/'psql'),'-X','-h',str(temp),'-p','55459','-U',admin,'-d',db,'-v','ON_ERROR_STOP=1']
  assert run(target+['-At','-c','SHOW data_directory'],capture=True).stdout.strip()==str(temp/'data')
  migration=root/'packages/database/prisma/card-purchase-reversal-link-additive.sql'
  run(target+['-f',str(migration)],capture=True)
  run(target+['-f',str(migration)],capture=True)
  print('WEB_FIRST_CREDIT_REVERSAL_ADDITIVE_MIGRATION_REPLAY=PASS',flush=True)

  run(['node','--import','tsx','apps/api/web-first-credit-reversal.http.pg17.qa.ts'],environment=e)
 print('WEB_FIRST_CREDIT_REVERSAL_RUNTIME_HTTP_JWT_PG17=PASS_SCOPE_'+(sys.argv[1] if len(sys.argv)>1 else 'both'),flush=True)
finally:
 if started:
  run([str(pg/'pg_ctl'),'-D',str(temp/'data'),'-m','fast','-w','stop'])
 # Remove only the just-created ephemeral cluster, never existing paths.
 assert temp.name.startswith('meg-webfirst-credit-reversal-pg17-') and temp.parent==Path('/tmp')
 shutil.rmtree(temp)
 with socket.socket() as s:s.bind(('127.0.0.1',55459))
 print('WEB_FIRST_DISPOSABLE_CLEANUP=PASS',flush=True)
