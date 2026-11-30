/** G699 AppState HTTP/JWT and PG17 synthetic-only post-purge idempotency gate. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {prisma} from '@meg/database';
import {consumedOperationDigest} from './src/modules/app-state/mutation-receipt';

const url=new URL(process.env.DATABASE_URL||'');
assert.equal(process.env.NODE_ENV,'test');
assert.equal(process.env.MEG_STAGE10_ISOLATED_PG,'1');
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.port,'55522');
assert.equal(url.pathname,'/meg_stage10_sandbox');
const api='http://127.0.0.1:55523';

async function request(path:string,method:'POST'|'GET'|'PATCH',payload?:unknown,token?:string){
  const res=await fetch(api+path,{
    method,headers:{
      accept:'application/json',
      ...(payload===undefined?{}:{'content-type':'application/json'}),
      ...(token?{authorization:'Bearer '+token}:{}),
    },
    ...(payload===undefined?{}:{body:JSON.stringify(payload)}),
    signal:AbortSignal.timeout(15000),
  });
  const body=await res.json() as Record<string,any>;
  return {code:res.status,body};
}

const login=await request('/auth/login','POST',{
  email:'identity-qa@example.invalid',
  password:'Synthetic-Idempotency-QA-Only-2026!',
});
assert.equal(login.code,200);
const token=String(login.body.accessToken);
assert.equal(token.split('.').length,3);
const ws=await prisma.workspace.findUniqueOrThrow({
  where:{slug:'g699-identity-qa'},select:{id:true,ownerId:true},
});
const before=await request('/app-state/revision','GET',undefined,token);
assert.equal(before.code,200);
const priorRevision=Number(before.body.revision);
const operationId=randomUUID();
const txId='g699-postpurge-'+randomUUID();
const payload={
  operationId,expectedRevision:priorRevision,
  upserts:[{
    id:txId,date:'2026-11-29',
    description:'Synthetic AppState after-purge idempotency gate',
    type:'income',amount:5.27,status:'planned',
  }],
  deletes:[],activities:[],
};
const first=await request('/app-state/transactions','PATCH',payload,token);
assert.equal(first.code,200,JSON.stringify(first.body));
assert.equal(first.body.changed,true);
assert.equal(first.body.revision,priorRevision+1);
const same=await request('/app-state/transactions','PATCH',payload,token);
assert.equal(same.code,200,JSON.stringify(same.body));
assert.equal(same.body.replayed,true);
console.log('G699_APPSTATE_HTTP_JWT_FIRST_COMMIT_AND_IDENTICAL_REPLAY=PASS');

const state=await prisma.appState.findUniqueOrThrow({
  where:{workspaceId:ws.id},
});
const eventsBefore=await prisma.financialEvent.count({
  where:{workspaceId:ws.id,legacyTransactionId:txId},
});
// The single AppState transaction was projected to exactly one canonical
// financial event, rather than merely changing a JSON revision.
assert.equal(eventsBefore,1,'AppState must materialize the canonical event exactly once');
const ledgerBefore=await prisma.ledgerEntry.count({
  where:{event:{legacyTransactionId:txId}},
});
assert.equal(state.revision,first.body.revision);
const registryBefore=await prisma.consumedOperationIdentity.count({where:{
  workspaceId:ws.id,keyVersion:1,
  identityDigest:consumedOperationDigest(ws.id,operationId),
}});
assert.equal(registryBefore,1);
const receipt=await prisma.cloudMutationReceipt.findUniqueOrThrow({
  where:{workspaceId_operationId:{workspaceId:ws.id,operationId}},
});
assert.equal(receipt.mutationType,'transactions');
await prisma.cloudMutationReceipt.update({
  where:{id:receipt.id},data:{expiresAt:new Date('2020-01-01T00:00:00Z')},
});
await prisma.cloudMutationReceipt.delete({where:{id:receipt.id}});
const missing=await prisma.cloudMutationReceipt.count({where:{id:receipt.id}});
assert.equal(missing,0);
console.log('G699_APPSTATE_RECEIPT_PHYSICALLY_PURGED_MARKER_RETAINED=PASS');

for(const candidate of [payload,{...payload,upserts:[{...payload.upserts[0],amount:23.99}]}]){
  const denied=await request('/app-state/transactions','PATCH',candidate,token);
  assert.equal(denied.code,409,JSON.stringify(denied.body));
  assert.equal(denied.body.error,'OPERATION_ID_REUSED');
  assert.equal(denied.body.retryable,false);
}
const now=await prisma.appState.findUniqueOrThrow({
  where:{workspaceId:ws.id},
});
assert.equal(now.revision,state.revision);
assert.deepEqual(now.state,state.state);
assert.equal(await prisma.financialEvent.count({
  where:{workspaceId:ws.id,legacyTransactionId:txId},
}),eventsBefore);
assert.equal(await prisma.ledgerEntry.count({where:{event:{legacyTransactionId:txId}}}),ledgerBefore);
console.log('G699_APPSTATE_AFTER_PURGE_SAME_AND_ALTERED_REQUEST_409_NO_STATE_OR_FINANCIAL_WRITE=PASS');
await prisma.$disconnect();
