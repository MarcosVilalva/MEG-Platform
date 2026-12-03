import {test} from 'node:test';
import assert from 'node:assert/strict';
import {restoreExplicitLegacyQa} from './stage10-legacy-restore-qa.js';

const PROTOCOL='meg-explicit-legacy-restore-qa-v1';
const ID='12345678-1234-4234-8234-123456789abc';
const preview={protocol:PROTOCOL,eligible:true,legacyTransactionId:'legacy-1',
  eventId:'financial-1',expectedRevision:4,expectedArchivedAt:'2026-11-01T10:00:00.000Z',
  expectedUpdatedAt:'2026-11-01T10:00:00.000Z'};
function fixture(){
  const f={state:{workspace:{id:'qa-workspace'},revision:4,normalizedPrimary:true,dataSource:'normalized',integrity:{reconciled:true},state:{transactions:[]}},
    journal:null,posts:[],gets:[],newIds:0,loseAck:false,conflict:false,cancel:false,
    badAck:false,wrongWorkspace:false,previewStatus:200,snapshot:true};
  const clone=x=>structuredClone(x);
  const deps={legacyId:'legacy-1',actorId:'qa-actor',apiOrigin:'http://127.0.0.1:3333',
    readState:async()=>clone(f.state),assertSession:()=>{},
    withLock:async(_key,fn)=>fn(),confirm:()=>!f.cancel,safetySnapshot:async()=>f.snapshot,
    readJournal:async()=>clone(f.journal),writeJournal:async(_kind,v)=>{f.journal=clone(v)},
    clearJournal:async(_kind,id)=>{if(f.journal?.operationId!==id)return false;f.journal=null;return true},
    newOperationId:()=>{f.newIds++;return ID},
    request:async(path,opt)=>{
      assert.equal(path,'/app-state/legacy-restore/legacy-1');
      if(opt.method==='GET'){f.gets.push(path);return {ok:f.previewStatus===200,status:f.previewStatus,json:async()=>preview}}
      assert.equal(opt.method,'POST');
      const body=JSON.parse(opt.body);
      assert.deepEqual(body,f.journal.body);
      assert.equal(body.operationId,f.journal.operationId);
      f.posts.push(body);
      if(f.conflict)return {ok:false,status:409};
      if(f.state.revision===4){
        f.state.revision=5;f.state.state.transactions=[{id:'legacy-1',description:'canonical restored record'}];
      }
      if(f.loseAck)throw Error('ACK_LOST');
      if(f.wrongWorkspace)f.state.workspace.id='other-workspace';
      return {ok:true,status:200,json:async()=>({protocol:PROTOCOL,id:'financial-1',
        legacyTransactionId:'legacy-1',operationId:f.badAck?'wrong':body.operationId,archived:false,revision:5})};
    }};
  return {f,deps,run:(extra={})=>restoreExplicitLegacyQa({...deps,...extra})};
}

test('explicit restore uses canonical server identity and confirms one restored row',async()=>{
  const {f,run}=fixture();const result=await run();
  assert.equal(result.restoredCount,1);assert.equal(result.restored[0].description,'canonical restored record');
  assert.equal(f.posts.length,1);assert.equal(f.newIds,1);assert.equal(f.journal,null);
  assert.deepEqual(Object.keys(f.posts[0]).sort(),['confirmation','eventId','expectedArchivedAt','expectedRevision','expectedUpdatedAt','operationId']);
});
test('lost ACK: resume requires confirmation and reuses the exact request',async()=>{
  const {f,run}=fixture();f.loseAck=true;
  await assert.rejects(run(),/ACK_LOST/);
  assert.equal(f.posts.length,1);assert.ok(f.journal);
  f.loseAck=false;f.cancel=true;
  assert.equal((await run({legacyId:null})).cancelled,true);assert.equal(f.posts.length,1);
  f.cancel=false;assert.equal((await run({legacyId:null})).restoredCount,1);
  assert.equal(f.newIds,1);assert.deepEqual(f.posts[0],f.posts[1]);assert.equal(f.journal,null);
});
test('permanent conflict, invalid ACK or wrong workspace retain original reservation',async()=>{
  for(const [flag,code] of [['conflict','409'],['badAck','RECEIPT_MISMATCH'],['wrongWorkspace','READBACK_NOT_CONFIRMED']]){
    const {f,run}=fixture();f[flag]=true;
    await assert.rejects(run(),new RegExp(code));
    assert.equal(f.posts.length,1);assert.ok(f.journal);
    if(flag!=='wrongWorkspace')await assert.rejects(run({legacyId:'different'}),/PREVIOUS_OPERATION_PENDING/);
    assert.equal(f.newIds,1);assert.equal(f.posts.length,1);
  }
});
test('unavailable preview, cancellation, missing snapshot and existing record do not write',async()=>{
  let x=fixture();x.f.previewStatus=404;await assert.rejects(x.run(),/PREVIEW_REFUSED_404/);assert.equal(x.f.posts.length,0);
  x=fixture();x.f.cancel=true;assert.equal((await x.run()).cancelled,true);assert.equal(x.f.posts.length,0);
  x=fixture();x.f.snapshot=false;await assert.rejects(x.run(),/SNAPSHOT_REQUIRED/);assert.equal(x.f.posts.length,0);
  x=fixture();x.f.state.state.transactions=[{id:'legacy-1'}];assert.deepEqual((await x.run()).skippedExisting,['legacy-1']);assert.equal(x.f.posts.length,0);
  x=fixture();assert.equal((await x.run({legacyId:null})).noPending,true);assert.equal(x.f.posts.length,0);
});


test('local-substituted or fallback read is not a canonical restoration proof',async()=>{
  for(const override of [{protectedLocal:true},{normalizedPrimary:false},{dataSource:'app-state-fallback'},{integrity:{reconciled:false}}]){
    const {f,run}=fixture();Object.assign(f.state,override);
    await assert.rejects(run(),/CANONICAL_STATE_INVALID/);
    assert.equal(f.posts.length,0);assert.equal(f.newIds,0);assert.equal(f.journal,null);
  }
});
