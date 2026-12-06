import test from 'node:test';
import assert from 'node:assert/strict';
import {benefitDraftPatch,benefitSuggestionPatch,isBenefitSuggestion,toQaBenefitConsumption,submitBenefitWithConfirmation,validBenefitBinding} from './stage10-qa-benefit-form-contract.ts';
import {suggestionsFromCanonicalHistory} from '../stage10/autocomplete-history.ts';
const binding={workspaceId:'w',accountId:'b',paymentMethodId:'v'};
const catalogs={accounts:[{id:'b',name:'Benefício',kind:'benefit',active:true},{id:'bank',kind:'monetary',active:true}],
 paymentMethods:[{id:'v',name:'Verocard',kind:'benefit',active:true},{id:'pix',name:'PIX',kind:'ordinary',active:true}],
 categories:[{id:'cat',name:'Mercado',active:true}]};
const draft={description:' Mercado ',categoryId:'cat',notes:' Nota ',date:'2026-12-06',amountInput:'75.01',...benefitDraftPatch(binding)};
const input=toQaBenefitConsumption(draft,catalogs,binding);
test('locks canonical benefit without monetary or card payload',()=>{
 assert.deepEqual(input,{workspaceId:'w',type:'expense',description:'Mercado',notes:'Nota',date:'2026-12-06',amountDecimal:'75.01',accountId:'b',paymentMethodId:'v',categoryId:'cat'});
});
test('wrong domain and invalid input fail closed',()=>{
 for(const patch of [{modality:'cash'},{modality:'credit'},{requestedStatus:'planned'},{accountId:'bank'},{paymentMethodId:'pix'},
 {creditCardId:'card'},{installmentsInput:'2'},{firstInstallmentDate:'2027-01-01'},{amountInput:'-1.00'},{amountInput:'1.001'},
 {amountInput:'0.00'},{amountInput:'999999999999999.99'},{date:'2026-02-30'},{categoryId:'missing'},{description:'x'}])
  assert.throws(()=>toQaBenefitConsumption({...draft,...patch},catalogs,binding),/BENEFIT_FORM/);
 assert.equal(validBenefitBinding(binding,{...catalogs,accounts:[]}),false);
 assert.equal(validBenefitBinding(binding,{...catalogs,paymentMethods:[{id:'v',active:true,kind:'benefit',name:'PIX'}]}),false);
});
test('history selects benefit only for exact authorized links, without value or date',()=>{
 const [s]=suggestionsFromCanonicalHistory({kind:'complete',protocol:'financial-history-v1',items:[{id:'e',description:'Mercado',type:'expense',date:'2025-01-01',amount:999,
 categoryId:'cat',account:{id:'b',type:'benefit'},paymentMethod:{id:'v',name:'VEROCARD'}}]},'mercado');
 assert.equal(s.source,'benefit-event');assert.equal(isBenefitSuggestion(s,catalogs),true);
 const patch=benefitSuggestionPatch(s,binding,catalogs);assert.ok(patch);
 assert.deepEqual({...draft,...patch},{...draft,...benefitDraftPatch(binding),description:'Mercado',categoryId:'cat'});
 assert.equal('amountInput' in patch,false);assert.equal('date' in patch,false);
 assert.equal(benefitSuggestionPatch(s,null,catalogs),null);
 assert.equal(benefitSuggestionPatch({...s,benefitDirection:'income'},binding,catalogs),null);
 assert.equal(benefitSuggestionPatch({...s,benefitDirection:undefined},binding,catalogs),null);
 assert.equal(benefitSuggestionPatch({...s,paymentMethodId:'pix'},binding,catalogs),null);
 const ordinary={...s,source:undefined,accountId:'bank',paymentMethodId:'pix',paymentMethodName:'PIX'};
 assert.equal(isBenefitSuggestion(ordinary,catalogs),false);assert.equal(benefitSuggestionPatch(ordinary,binding,catalogs),null);
});
test('returned benefit expenses cannot seed new consumption autocomplete',()=>{
 const original={id:'original',description:'Mercado',type:'expense',amount:75.01,signedAmount:-75.01,categoryId:'cat',account:{id:'b',type:'benefit'},paymentMethod:{id:'v',name:'VEROCARD'}};
 const reversal={...original,id:'reverse',description:'Estorno Mercado',signedAmount:30.01,amount:30.01};
 const tagged={...original,id:'tagged',description:'Estorno Mercado',sourcePayload:{kind:'meg-stage10-qa-benefit-reversal-v1',sourceEventId:'original'}};
 const result=suggestionsFromCanonicalHistory({kind:'complete',protocol:'financial-history-v1',items:[reversal,tagged,original]},'mercado');
 assert.deepEqual(result.map(x=>x.sourceEventId),['original']);
 assert.ok(benefitSuggestionPatch(result[0],binding,catalogs));
 assert.equal('signedAmount' in result[0],false);
});
test('duplicate exception needs explicit confirmation; never retries unknown or insufficient',async()=>{
 const calls=[];let prompts=0;
 const result=await submitBenefitWithConfirmation({...input,allowDuplicate:true},async p=>{calls.push(p);return calls.length===1?{phase:'rejected',code:'POSSIBLE_DUPLICATE'}:{phase:'confirmed',eventId:'e'};},()=>{prompts++;return true;},()=>true);
 assert.equal(result.phase,'confirmed');assert.deepEqual(calls,[input,{...input,allowDuplicate:true}]);assert.equal(prompts,1);
 for(const result of [{phase:'pending',reason:'lost'},{phase:'blocked',reason:'unknown'},{phase:'rejected',code:'INSUFFICIENT_BENEFIT_BALANCE'}]){
  let n=0;assert.deepEqual(await submitBenefitWithConfirmation(input,async()=>{n++;return result;},()=>{throw Error('unexpected prompt');},()=>true),result);assert.equal(n,1);
 }
});
test('cancel or changed context cannot submit another operation',async()=>{
 for(const answer of [false,true]){
  let n=0,active=true;
  const result=await submitBenefitWithConfirmation(input,async()=>{n++;return {phase:'rejected',code:'POSSIBLE_DUPLICATE'};},()=>{active=false;return answer;},()=>active);
  assert.equal(result.phase,'rejected');assert.equal(n,1);
 }
});
