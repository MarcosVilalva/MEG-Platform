import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {sameAutocompleteScope,nextAutocompleteIndex,autocompleteFeedback} from './autocomplete-interaction.ts';
const search=()=>{},scope={query:'Mercado',modality:'cash',search};
test('same text is not enough: modality and loader identity must match',()=>{
 assert.equal(sameAutocompleteScope(scope,{...scope}),true);
 for(const patch of [{query:'Outro'},{modality:'credit'},{modality:'benefit'},{search:()=>{}}])assert.equal(sameAutocompleteScope(scope,{...scope,...patch}),false);
 assert.equal(sameAutocompleteScope(null,scope),false);
});
test('keyboard navigation is bounded, wraps, and does not select an empty list',()=>{
 assert.equal(nextAutocompleteIndex(-1,3,1),0);
 assert.equal(nextAutocompleteIndex(-1,3,-1),2);
 assert.equal(nextAutocompleteIndex(2,3,1),0);
 assert.equal(nextAutocompleteIndex(0,3,-1),2);
 assert.equal(nextAutocompleteIndex(0,0,1),-1);
 assert.equal(nextAutocompleteIndex(5,2,1),0);
});
test('form binds async results/errors to scope and keyboard uses explicit existing selection',()=>{
 const src=readFileSync(new URL('./ExpenseForm.tsx',import.meta.url),'utf8');
 for(const marker of ['sameAutocompleteScope(remoteResult?.scope,historyScope)','sameAutocompleteScope(remoteError?.scope,historyScope)','setRemoteResult({scope,items})','if(!controller.signal.aborted)','role="combobox"','aria-activedescendant={activeIndex>=0?formId+\'suggestion-\'+activeIndex:undefined}','if(event.key===\'Enter\'&&activeIndex>=0)','selectSuggestion(visibleSuggestions[activeIndex])','if(event.key===\'Escape\'&&suggestionsOpen)','event.stopPropagation()','if(!suggestionsOpen||!visibleSuggestions.includes(s))return;'])assert.ok(src.includes(marker),marker);
});

test('feedback distinguishes current loading, empty complete response, and errors',()=>{
 const base={open:true,remote:true,query:'Mercado',resultMatches:false,errorMatches:false,count:0};
 assert.equal(autocompleteFeedback(base),'loading');
 assert.equal(autocompleteFeedback({...base,resultMatches:true}),'empty');
 for(const patch of [{open:false},{remote:false},{query:'M'},{errorMatches:true},{resultMatches:true,count:2}])assert.equal(autocompleteFeedback({...base,...patch}),null);
});
test('form announces current search status and does not present it as a financial suggestion',()=>{
 const src=readFileSync(new URL('./ExpenseForm.tsx',import.meta.url),'utf8');
 assert.ok(src.includes("aria-busy={historyFeedback==='loading'||undefined}"));
 assert.ok(src.includes('role="status" aria-live="polite" aria-atomic="true"'));
 assert.ok(src.includes('resultMatches:sameAutocompleteScope(remoteResult?.scope,historyScope)'));
 const css=readFileSync(new URL('./ExpenseForm.css',import.meta.url),'utf8');
 assert.ok(css.includes('prefers-reduced-motion: no-preference'));
});

test('dismissal clears cached results and errors and invalidates late async responses',()=>{
 const src=readFileSync(new URL('./ExpenseForm.tsx',import.meta.url),'utf8');
 const close=src.split('const closeSuggestions=useCallback(()=>{')[1]?.split('},[]);')[0]||'';
 for(const marker of ['historyRequestEpoch.current++','setSuggestionsOpen(false)','setActiveSuggestion(null)','setRemoteResult(null)','setRemoteError(null)'])assert.ok(close.includes(marker),marker);
 assert.doesNotMatch(close,/setDraft|onRequestSave|patch\(/);
 for(const marker of ['ref={descriptionRef}','ref={suggestionsRef}','!descriptionRef.current?.contains(target)&&!suggestionsRef.current?.contains(target)','document.addEventListener(\'pointerdown\',dismissOutside)','document.addEventListener(\'focusin\',dismissOutside)','document.removeEventListener(\'pointerdown\',dismissOutside)','document.removeEventListener(\'focusin\',dismissOutside)','const epoch=++historyRequestEpoch.current','if(epoch===historyRequestEpoch.current)setRemoteResult','if(epoch!==historyRequestEpoch.current)return'])assert.ok(src.includes(marker),marker);
});
