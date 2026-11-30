#!/usr/bin/env python3
"""QA-only: prove a previously purged and restored identity cannot post again."""
import json,urllib.request,urllib.error,subprocess
from pathlib import Path
root=Path('/tmp/meg-idempotency-v1-qa-20261130')
assert (root/'data/PG_VERSION').read_text().strip()=='17'
fixture=json.loads((root/'historic-orphan-fixture.json').read_text())
base='http://127.0.0.1:55523'
def http(method,path,data=None,token=None):
 headers={'Accept':'application/json'}
 if data is not None:headers['Content-Type']='application/json'
 if token:headers['Authorization']='Bearer '+token
 request=urllib.request.Request(base+path,method=method,headers=headers,
   data=json.dumps(data).encode() if data is not None else None)
 try:
  with urllib.request.urlopen(request,timeout=12) as resp:
   return resp.status,json.loads(resp.read().decode() or '{}')
 except urllib.error.HTTPError as e:
  return e.code,json.loads(e.read().decode() or '{}')
def count():
 p=subprocess.run(['/usr/lib/postgresql/17/bin/psql','-X','-Atc',
  "SELECT COUNT(*) FROM \"FinancialEvent\" WHERE \"workspaceId\"='"+fixture['workspaceId']+"'",
  '-h','127.0.0.1','-p','55522','-U','meg_stage10_ci','-d','meg_stage10_sandbox'],
  capture_output=True,text=True,check=True)
 return int(p.stdout.strip())
status,login=http('POST','/auth/login',{
  'email':'identity-qa@example.invalid',
  'password':'Synthetic-Idempotency-QA-Only-2026!',
})
assert status==200
token=login['accessToken']
before=count()
status,result=http('POST','/finance/events',{
  'description':'QA must refuse historic reused operation',
  'type':'expense','status':'planned','date':'2026-11-27','amount':3.33,
  'operationId':fixture['operationId'],
},token)
assert status==409 and result.get('error')=='OPERATION_ID_REUSED' and result.get('retryable') is False,(status,result)
assert count()==before,(before,count())
print('HISTORIC_OPERATION_REPLAY_HTTP409_NO_EXTRA_EVENT=PASS')
