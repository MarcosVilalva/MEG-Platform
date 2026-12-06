import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateReversalSnapshot,reversalFormRequest,reversalIdentity,normalizeReversal} from './stage10-qa-credit-reversal-contract.ts';
import {submitQaCreditReversalLocked,recoverQaCreditReversalLocked,isQaCreditReversalReservation} from './stage10-qa-credit-durable-reversal.ts';
import {recoverQaBenefitReversalLocked} from './stage10-qa-benefit-durable-reversal.ts';
import {qaEditReservationKey} from './stage10-qa-mutation-reservation.ts';
import {qaCreateReservationKey} from './stage10-qa-create-reservation-key.ts';
const user='actor',operationId='12345678-1234-4234-8234-123456789012';
const snapshot={workspaceId:'w',sourcePurchaseId:'original',cardId:'card',expectedSnapshot:'a'.repeat(64),description:'Synthetic purchase',sourceDate:'2026-08-26',originalDecimal:'120.00',reversedDecimal:'90.01',remainingDecimal:'29.99',eligible:true};
const draft={date:'2026-10-11',statementMonth:'2026-11',amountInput:'29,99',reason:' Return '};
const {target,fields}=reversalFormRequest(snapshot,draft);
const identity=await reversalIdentity(user,target.sourcePurchaseId,normalizeReversal(target,fields));
const receipt={...identity,status:'found',actorId:user,operationId,reversalPurchaseId:'refund',installmentId:'entry'};
const key=qaEditReservationKey(user);
function fixture(){const m=new Map();return {m,storage:{getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)},sessionMatches:()=>true};}
test('canonical snapshot bound to workspace, card, purchase and version; explicit month',()=>{
 assert.deepEqual(validateReversalSnapshot(snapshot,'w','original','card'),snapshot);
 for(const patch of [{cardId:'other'},{sourcePurchaseId:'other'},{workspaceId:'other'},{expectedSnapshot:'bad'},{remainingDecimal:'29.999'},{eligible:false}])assert.throws(()=>validateReversalSnapshot({...snapshot,...patch},'w','original','card'));
 assert.deepEqual(fields,{date:'2026-10-11',statementMonth:'2026-11',amountDecimal:'29.99',reason:'Return'});
 for(const patch of [{date:''},{date:'2026-08-25'},{statementMonth:''},{statementMonth:'2026-13'},{amountInput:'0'},{amountInput:'1,001'},{reason:''}])assert.throws(()=>reversalFormRequest(snapshot,{...draft,...patch}));
 assert.throws(()=>reversalFormRequest({...snapshot,eligible:false,remainingDecimal:'0.00'},draft));
 assert.equal(reversalFormRequest(snapshot,{...draft,amountInput:'30,00'}).fields.amountDecimal,'30.00');
});
test('lost ACK retains shared reservation, other protocol cannot release, exact GET only',async()=>{
 const p=fixture();let posts=0;
 const result=await submitQaCreditReversalLocked({...p,submit:async(id,b)=>{posts++;assert.equal(id,'original');assert.equal(b.statementMonth,'2026-11');assert.ok(p.m.has(key));assert.ok(!p.m.get(key).includes('29.99'));throw Error('lost');},lookup:async()=>{throw Error('offline');}},user,target,fields,operationId);
 assert.equal(result.phase,'pending');assert.ok(isQaCreditReversalReservation(p.storage,user));
 assert.equal((await recoverQaBenefitReversalLocked({...p,lookup:async()=>{throw Error('wrong');}},user)).phase,'blocked');
 assert.equal((await submitQaCreditReversalLocked({...p,submit:async()=>{posts++;},lookup:async()=>receipt},user,target,fields,operationId)).phase,'blocked');
 assert.deepEqual(await recoverQaCreditReversalLocked({...p,lookup:async()=>receipt},user),{phase:'confirmed',purchaseId:'refund'});
 assert.equal(posts,1);assert.equal(p.m.size,0);
});
test('exact rejection clears; mismatched receipt, collision and create slot preserve protection',async()=>{
 for(const patch of [{actorId:'other'},{expectedSnapshot:'b'.repeat(64)},{sourcePurchaseId:'other'},{reversalPurchaseId:'original'},{installmentId:null}]){
  const p=fixture();assert.equal((await submitQaCreditReversalLocked({...p,submit:async()=>{},lookup:async()=>({...receipt,...patch})},user,target,fields,operationId)).phase,'blocked');assert.ok(p.m.has(key));
 }
 for(const [patch,phase] of [[{},'rejected'],[{requestHash:'bad'},'pending'],[{code:'OPERATION_ID_REUSED'},'pending']]){
  const p=fixture();const r=await submitQaCreditReversalLocked({...p,submit:async()=>{throw {status:409,disposition:'rejected-before-commit',actorId:user,operationId,...identity,code:'QA_CREDIT_REVERSAL_EXCEEDS_SOURCE',...patch};},lookup:async()=>({status:'pending'})},user,target,fields,operationId);
  assert.equal(r.phase,phase);assert.equal(p.m.has(key),phase!=='rejected');
 }
 const p=fixture();p.m.set(qaCreateReservationKey(user),'reserved');assert.equal((await submitQaCreditReversalLocked({...p,submit:async()=>assert.fail('unexpected POST'),lookup:async()=>receipt},user,target,fields,operationId)).phase,'blocked');
});
test('dedicated UI, gates and recovery routing',()=>{
 const read=p=>readFileSync(new URL(p,import.meta.url),'utf8'),prism=read('./PrismOperationalLaunches.tsx'),dialog=read('./CreditReversalQa.tsx'),client=read('./stage10-qa-credit-reversal-client.ts'),editor=read('./CreditEditQa.tsx');
 assert.match(prism,/const recovery=creditReversalReservation/);
 assert.ok(prism.includes('submitStage10QaCreditReversal(userId,target,fields)'));
 assert.ok(prism.includes('target.sourcePurchaseId!==c.selection.purchaseId'));
 assert.ok(editor.includes('onReverse&&!protectedCredit'));
 assert.ok(client.includes("VITE_STAGE10_QA_CREDIT_REVERSAL==='true'"));
 assert.ok(client.includes('expectedUserId:userId,retryUnauthorized:false'));
 assert.ok(dialog.includes("const emptyDraft={date:'',statementMonth:'',amountInput:'',reason:''}"));
 assert.ok(dialog.includes('snapshot.remainingDecimal'));
});
