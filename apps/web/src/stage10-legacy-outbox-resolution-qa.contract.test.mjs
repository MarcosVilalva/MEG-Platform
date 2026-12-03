import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planArchivedOutboxResolution,resolutionConfirmationText} from './stage10-legacy-outbox-resolution-qa.js';
function fixture(){
 const row={id:'legacy-1',description:'fixture',amount:37,type:'expense'};
 const activity={id:'history-1',transactionId:'legacy-1',description:'original'};
 const pending={operationId:'operation-1',generation:4,upserts:[row],deletes:[],activities:[activity],updatedAt:'2026-12-02T00:00:00Z'};
 const marker={operationId:pending.operationId,generation:4,code:'NORMALIZATION_ARCHIVED_EVENT_REQUIRES_RESTORE'};
 return {pending,marker,durablePending:structuredClone(pending),durableMarker:structuredClone(marker),
  remote:{workspace:{id:'workspace-qa',name:'Synthetic QA'},revision:8,dataSource:'normalized',normalizedPrimary:true,
   integrity:{reconciled:true},state:{transactions:[structuredClone(row)],activityLog:[structuredClone(activity)]}},
  actorId:'actor-qa',apiOrigin:'http://127.0.0.1:3333'};
}
test('exact equivalent state yields an explicit retirement plan, not original receipt',()=>{
 const x=fixture();const plan=planArchivedOutboxResolution(x);
 assert.equal(plan.kind,'explicit-equivalence-not-original-receipt');
 assert.equal(plan.originalProvenance,'unknown-legacy-requires-user-confirmation');
 assert.deepEqual(plan.pending,x.pending);assert.deepEqual(plan.marker,x.marker);
 assert.match(resolutionConfirmationText(plan),/workspace-qa/);
 assert.match(resolutionConfirmationText(plan),/history-1/);
 assert.equal(plan.userConfirmed,undefined);
});
test('mismatched history, amount, duplicate canonical row, fallback state block',()=>{
 let x=fixture();x.remote.state.activityLog=[];assert.throws(()=>planArchivedOutboxResolution(x),/CONTENT_OR_HISTORY_DIFFERS/);
 x=fixture();x.remote.state.transactions[0].amount=38;assert.throws(()=>planArchivedOutboxResolution(x),/CONTENT_OR_HISTORY_DIFFERS/);
 x=fixture();x.remote.state.transactions.push(x.remote.state.transactions[0]);assert.throws(()=>planArchivedOutboxResolution(x),/CANONICAL_READ_REQUIRED/);
 x=fixture();x.remote.normalizedPrimary=false;assert.throws(()=>planArchivedOutboxResolution(x),/CANONICAL_READ_REQUIRED/);
 x=fixture();x.remote.protectedLocal=true;assert.throws(()=>planArchivedOutboxResolution(x),/CANONICAL_READ_REQUIRED/);
});
test('original storage divergence, unrelated rejection, delete or mixed operation block',()=>{
 let x=fixture();x.durablePending.upserts[0].amount=99;assert.throws(()=>planArchivedOutboxResolution(x),/STORAGE_DIVERGENCE/);
 x=fixture();x.marker.code=x.durableMarker.code='OPERATION_ID_REUSED';assert.throws(()=>planArchivedOutboxResolution(x),/ARCHIVED_CONFLICT_REQUIRED/);
 x=fixture();x.pending.deletes=x.durablePending.deletes=['another'];assert.throws(()=>planArchivedOutboxResolution(x),/SINGLE_ARCHIVED_UPSERT_REQUIRED/);
 x=fixture();x.pending.upserts.push({id:'another'});x.durablePending=structuredClone(x.pending);assert.throws(()=>planArchivedOutboxResolution(x),/SINGLE_ARCHIVED_UPSERT_REQUIRED/);
});
