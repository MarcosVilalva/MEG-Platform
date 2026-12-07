import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {rankRelatedHistory} from '../../../../../packages/core/src/insights/history-recommendation.ts';
import {suggestionsFromCanonicalHistory,descriptionSuggestionsFromCanonicalHistory,categoryHistoryChoices,categoryOnlySelection,suggestionLinkLabels} from './autocomplete-history.ts';
import {recommendationPreferenceKey,readRecommendationPreference,writeRecommendationPreference} from './history-recommendation-preference.ts';
const now=Date.parse('2026-12-06T00:00:00Z');
const row=(id,patch={})=>({id,description:'Farmácia Central',categoryId:'farmacia',domain:'cash',linkKey:'pix',occurredAt:'2026-11-30',...patch});
test('frequency counts distinct events before dedup, never repeated transport rows',()=>{
 const rows=[row('a'),row('a'),row('b'),row('c',{categoryId:'saude',linkKey:'boleto'})];
 const ranked=rankRelatedHistory(rows,'farmacia',{now});
 assert.equal(ranked[0].row.categoryId,'farmacia');
 assert.equal(ranked[0].matches,2);
 assert.equal(ranked[0].categoryMatches,2);
 assert.equal(ranked[1].matches,1);
});
test('recency ranks equivalent evidence and future timestamps add no recency',()=>{
 const ranked=rankRelatedHistory([row('old',{linkKey:'old',occurredAt:'2024-01-01'}),row('recent',{linkKey:'recent'}),row('future',{linkKey:'future',occurredAt:'2027-01-01'})],'farmacia',{now});
 assert.equal(ranked[0].row.id,'recent');
 assert.equal(ranked.at(-1).row.id,'future');
});
test('similarity, accent folding, deterministic order and unrelated matches',()=>{
 const rows=[row('a',{description:'Compra Farmácia'}),row('b',{description:'Farmácia'}),row('c',{description:'Farmácia São José'}),row('x',{description:'Mercado'})];
 const first=rankRelatedHistory(rows,'FARMACIA',{now}).map(x=>x.row.id);
 assert.deepEqual(first,['b','c','a']);
 assert.deepEqual(rankRelatedHistory([...rows].reverse(),'farmacia',{now}).map(x=>x.row.id),first);
});
test('conflicting transport copies are excluded and modalities have separate evidence',()=>{
 const ranked=rankRelatedHistory([row('a'),row('a',{categoryId:'other'}),row('b'),row('c',{domain:'benefit'}),row('d',{domain:'credit'})],'farmacia',{now,preferredDomain:'benefit'});
 assert.equal(ranked[0].row.domain,'benefit');
 assert.equal(ranked.length,3);
 assert.ok(ranked.every(x=>x.categoryMatches===1));
});
const historical=(id,patch={})=>({id,description:'Farmácia Central',type:'expense',status:'paid',categoryId:'farmacia',category:{id:'farmacia',name:'Farmácia'},accountId:'bank',paymentMethodId:'pix',createdAt:'2026-11-30',signedAmount:-10,...patch});
const snapshot=items=>({kind:'complete',protocol:'financial-history-v1',items});
test('archived, drafts, refunds and unrelated types cannot teach recommendations',()=>{
 const items=[historical('a'),historical('a'),historical('b'),historical('archive',{status:'archived'}),historical('draft',{status:'draft'}),historical('refund',{signedAmount:10}),historical('transfer',{type:'transfer'})];
 const [s]=suggestionsFromCanonicalHistory(snapshot(items),'farmacia');
 assert.equal(s.recommendation.matches,2);
 for(const field of ['amount','signedAmount','date','createdAt','status','notes'])assert.ok(!(field in s));
 assert.deepEqual(suggestionsFromCanonicalHistory({kind:'limit-exceeded',protocol:'financial-history-v1',total:6000,limit:5000},'farmacia'),[]);
});
test('category-only choices use active catalog names and do not set financial fields',()=>{
 const s=suggestionsFromCanonicalHistory(snapshot([historical('a'),historical('b',{categoryId:'inactive'}),historical('income',{type:'income'})]),'farmacia');
 const cats=[{id:'farmacia',name:'Farmácia atual',active:true},{id:'inactive',name:'Inativa',active:false}];
 const choices=categoryHistoryChoices(s,cats,'farmacia','cash');
 assert.equal(choices.length,1);
 assert.equal(choices[0].categoryName,'Farmácia atual');
 assert.deepEqual(categoryOnlySelection(choices[0],'cash',['farmacia']),{categoryId:'farmacia'});
 assert.equal(categoryOnlySelection(choices[0],'credit',['farmacia']),null);
 assert.equal(categoryOnlySelection(choices[0],'cash',[]),null);
 assert.equal(choices[0].accountId,null);
 assert.equal(choices[0].paymentMethodId,null);
});
test('credit category choice cannot copy card or account; benefit recharge cannot teach consumption',()=>{
 const credit={source:'card-purchase',sourceEventId:'purchase:1',categoryId:'farmacia',creditCardId:'card'};
 const categories=[{id:'farmacia',name:'Farmácia',active:true}];
 const [c]=categoryHistoryChoices([credit],categories,'farmacia','credit');
 assert.ok(c);assert.ok(!('creditCardId' in c));
 assert.deepEqual(categoryOnlySelection(c,'credit',['farmacia']),{categoryId:'farmacia'});
 const benefit=suggestionsFromCanonicalHistory(snapshot([historical('recarga',{type:'income',account:{id:'benefit',type:'benefit'}})]),'farmacia');
 assert.deepEqual(categoryHistoryChoices(benefit,categories,'farmacia','benefit'),[]);
});
test('display preference is explicitly scoped and stores only a boolean token',()=>{
 const values=new Map(),storage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)};
 const a=recommendationPreferenceKey({userId:'u1',workspaceId:'w1'});
 const b=recommendationPreferenceKey({userId:'u1',workspaceId:'w2'});
 const c=recommendationPreferenceKey({userId:'u2',workspaceId:'w1'});
 assert.notEqual(a,b);assert.notEqual(a,c);
 assert.equal(readRecommendationPreference(storage,a),true);
 writeRecommendationPreference(storage,a,false);
 assert.equal(readRecommendationPreference(storage,a),false);
 assert.equal(readRecommendationPreference(storage,b),true);
 assert.equal(readRecommendationPreference(storage,c),true);
 assert.deepEqual([...values.values()],['hidden']);
 writeRecommendationPreference(storage,null,false);
 assert.equal(values.size,1);
 const blocked={getItem(){throw Error('blocked')},setItem(){throw Error('blocked')}};
 assert.equal(readRecommendationPreference(blocked,a),true);
 assert.doesNotThrow(()=>writeRecommendationPreference(blocked,a,true));
});
test('UI keeps explicit selection and preference out of financial draft',()=>{
 const form=readFileSync(new URL('./ExpenseForm.tsx',import.meta.url),'utf8');
 assert.match(form,/if\(s\.categoryOnly\).*chooseCategory\(selection\.categoryId\).*return;/);
 assert.match(form,/!isEdit&&showRecommendations\?categoryHistoryChoices/);
 assert.match(form,/aria-pressed=\{showRecommendations\}/);
 assert.match(form,/Sem copiar valor ou data/);
});
test('historical text lookup preserves old inactive and archived description choices',()=>{
 const s=descriptionSuggestionsFromCanonicalHistory(snapshot([historical('old',{categoryId:'inactive',status:'archived'})]),'farmacia');
 assert.equal(s.length,1);assert.equal(s[0].categoryId,'inactive');assert.ok(!s[0].recommendation);
});
test('link previews only show authorized active choices and never pending account',()=>{
 const [s]=suggestionsFromCanonicalHistory(snapshot([historical('a')]),'farmacia');
 const catalogs={accounts:[{id:'bank',name:'Banco ativo',active:true,kind:'monetary'}],paymentMethods:[{id:'pix',name:'PIX',active:true,kind:'ordinary'}]};
 assert.deepEqual(suggestionLinkLabels(s,catalogs,'paid'),['Banco ativo','PIX']);
 assert.deepEqual(suggestionLinkLabels(s,catalogs,'planned'),['PIX']);
 assert.deepEqual(suggestionLinkLabels(s,{...catalogs,accounts:[{...catalogs.accounts[0],active:false}]},'paid'),['PIX']);
 assert.deepEqual(suggestionLinkLabels({...s,categoryOnly:true},catalogs,'paid'),[]);
});
test('operational create and edit history paths remain distinct',()=>{
 const prism=readFileSync(new URL('../integrated-qa/PrismOperationalLaunches.tsx',import.meta.url),'utf8');
 assert.ok(prism.includes('const rank=modality?suggestionsFromCanonicalHistory:descriptionSuggestionsFromCanonicalHistory'));
 assert.ok(prism.includes("searchHistorySuggestions(term,signal,'expense',modality??'cash')"));
 assert.ok(prism.includes("searchHistorySuggestions(query,signal,'income','cash')"));
 assert.ok(prism.includes('searchHistorySuggestions={incomeEditHistory}'));
 assert.ok(prism.includes('AUTOCOMPLETE_SESSION_CHANGED'));
});
