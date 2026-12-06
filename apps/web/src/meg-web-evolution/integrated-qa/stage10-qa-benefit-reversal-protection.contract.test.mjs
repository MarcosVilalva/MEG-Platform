import test from 'node:test';
import assert from 'node:assert/strict';
import {benefitReversalLink,linkedBenefitReversals,BENEFIT_REVERSAL_KIND,benefitReversalBalance,benefitReversalBudget} from '../../../../api/src/modules/finance/benefit-reversal-link.ts';
import {submitQaBenefitEditLocked} from './stage10-qa-benefit-durable-edit.ts';
import {benefitEditIdentity,normalizeBenefitEdit} from './stage10-qa-benefit-edit-contract.ts';
import {qaEditReservationKey} from './stage10-qa-mutation-reservation.ts';
test('reversal link is explicit and scoped, never inferred from descriptions',()=>{
 const tag={kind:BENEFIT_REVERSAL_KIND,sourceEventId:'source'};
 assert.equal(benefitReversalLink(tag),'source');
 for(const v of [null,{},'Estorno',[],{kind:'legacy',sourceEventId:'source'},{kind:BENEFIT_REVERSAL_KIND,sourceEventId:3}])assert.equal(benefitReversalLink(v),null);
 assert.deepEqual(linkedBenefitReversals('w','source'),{workspaceId:'w',AND:[{sourcePayload:{path:['kind'],equals:BENEFIT_REVERSAL_KIND}},{sourcePayload:{path:['sourceEventId'],equals:'source'}}]});
});
test('edit racing with an existing reversal releases reservation only on exact precommit rejection',async()=>{
 const user='u',operationId='12345678-1234-4234-8234-123456789012',target={workspaceId:'w',eventId:'food',expectedUpdatedAt:'2026-12-06T10:00:00.000Z',accountId:'benefit',paymentMethodId:'v'};
 const fields={description:'Synthetic food',date:'2026-12-06',amountDecimal:'12.34',categoryId:'c',notes:''};
 const identity=await benefitEditIdentity(target.eventId,normalizeBenefitEdit(target,fields));
 for(const exact of [true,false]){
  const map=new Map();let calls=0;
  const p={storage:{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)},sessionMatches:()=>true,
   submit:async()=>{calls++;throw {status:409,disposition:'rejected-before-commit',operationId,workspaceId:'w',eventId:'food',requestHash:exact?identity.requestHash:'wrong',code:'QA_BENEFIT_REVERSAL_LINK_PROTECTED'};},
   lookup:async()=>({status:'pending'})};
  assert.equal((await submitQaBenefitEditLocked(p,user,target,fields,operationId)).phase,exact?'rejected':'pending');
  assert.equal(map.has(qaEditReservationKey(user)),!exact);assert.equal(calls,1);
 }
});

test('canonical reversal budget preserves cents and rejects cumulative excess',()=>{
 assert.deepEqual(benefitReversalBudget('75.01',[],'30.01'),{status:'allowed',previousReversed:'0.00',remaining:'45.00'});
 assert.deepEqual(benefitReversalBudget('75.01',['30.01','30'],'15.00'),{status:'allowed',previousReversed:'60.01',remaining:'0.00'});
 assert.deepEqual(benefitReversalBudget('75.01',['30.01','30'],'15.01'),{status:'exceeds'});
 assert.deepEqual(benefitReversalBudget('0.30',['0.10'],'0.20'),{status:'allowed',previousReversed:'0.10',remaining:'0.00'});
 for(const value of ['0','-1','1.001','NaN','1e2',''])assert.equal(benefitReversalBudget('75.01',[value],'1.00').status,'invalid');
 assert.equal(benefitReversalBudget('75.01',['75.02'],'0.01').status,'invalid');
 assert.equal(benefitReversalBudget('75.011',[],'1.00').status,'invalid');
 assert.equal(benefitReversalBudget('75.01',[],'0.001').status,'invalid');
});

test('canonical reversal balance shares budget semantics even when exhausted',()=>{
 assert.deepEqual(benefitReversalBalance('75.01',[]),{originalDecimal:'75.01',reversedDecimal:'0.00',remainingDecimal:'75.01'});
 assert.deepEqual(benefitReversalBalance('75.01',['30.01','30']),{originalDecimal:'75.01',reversedDecimal:'60.01',remainingDecimal:'15.00'});
 assert.deepEqual(benefitReversalBalance('75.01',['30.01','30','15']),{originalDecimal:'75.01',reversedDecimal:'75.01',remainingDecimal:'0.00'});
 for(const previous of [['75.02'],['-1'],['0.001'],['0']])assert.equal(benefitReversalBalance('75.01',previous),null);
 assert.equal(benefitReversalBalance('75.01000000000001',[]),null);
});
