/** QA-only replay denial for all three historical benefit versions. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prisma} from '@meg/database';
import {BenefitEventMutationError,createBenefitEventProtected,updateBenefitEventProtected} from './src/modules/finance/benefit-event-mutation';
import {consumedOperationDigest} from './src/modules/app-state/mutation-receipt';

const url=new URL(process.env.DATABASE_URL||'');
assert.equal(process.env.NODE_ENV,'test');
assert.equal(process.env.MEG_STAGE10_ISOLATED_PG,'1');
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.port,'55522');
assert.equal(url.pathname,'/meg_stage10_sandbox');

const f=JSON.parse(readFileSync('/tmp/meg-idempotency-v1-qa-20261130/benefit-chain-historical-gap.json','utf8')) as {
 eventId:string;workspaceId:string;operations:string[];accountId:string;categoryId:string;paymentMethodId:string;
};
const ws=await prisma.workspace.findUniqueOrThrow({where:{id:f.workspaceId},select:{ownerId:true}});
const detail=()=>prisma.$transaction(async tx=>({
  events:await tx.financialEvent.count({where:{workspaceId:f.workspaceId}}),
  current:await tx.financialEvent.findUniqueOrThrow({
    where:{id:f.eventId},include:{ledgerEntries:true},
  }),
  receipts:await tx.cloudMutationReceipt.count({where:{
    workspaceId:f.workspaceId,operationId:{in:f.operations},
  }}),
}));
try{
  assert.equal(f.operations.length,3);
  const before=await detail();
  assert.equal(before.receipts,0);
  assert.equal(before.current.ledgerEntries.length,1);
  for(const operationId of f.operations){
    assert.equal(await prisma.consumedOperationIdentity.count({where:{
      workspaceId:f.workspaceId,keyVersion:1,
      identityDigest:consumedOperationDigest(f.workspaceId,operationId),
    }}),1);
    for(const mutation of ['create','update'] as const){
      let blocked=false;
      try{
        const input={
          description:'G699 forbidden replay '+mutation,
          type:'income' as const,date:'2026-11-29',amount:99.31,
          accountId:f.accountId,paymentMethodId:f.paymentMethodId,
          categoryId:f.categoryId,operationId,
        };
        if(mutation==='create')await createBenefitEventProtected(ws.ownerId,input);
        else await updateBenefitEventProtected(ws.ownerId,f.eventId,input);
      }catch(err){
        if(err instanceof BenefitEventMutationError && err.code==='OPERATION_ID_REUSED')
          blocked=true;
        else throw err;
      }
      assert.ok(blocked,'Historical '+mutation+' replay was not blocked');
    }
  }
  const after=await detail();
  assert.deepEqual(JSON.parse(JSON.stringify(after)),JSON.parse(JSON.stringify(before)));
  console.log('G699_HISTORIC_CREATION_AND_TWO_UPDATES_REPLAY_BLOCKED_NO_FINANCIAL_EFFECT=PASS');
}finally{await prisma.$disconnect()}
