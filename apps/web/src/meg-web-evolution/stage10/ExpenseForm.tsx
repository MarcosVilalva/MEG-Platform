import {useCallback,useEffect,useId,useMemo,useRef,useState,type ClipboardEvent,type KeyboardEvent,type RefObject,type CSSProperties} from 'react';
import {Icon} from '../components/Icon';
import {suggestionsFromCanonicalHistory,descriptionSuggestionsFromCanonicalHistory,categoryHistoryChoices,categoryOnlySelection,suggestionLinkLabels,type HistorySnapshot,type AutocompleteSuggestion} from './autocomplete-history';
import {browserRecommendationStorage,readRecommendationPreference,recommendationPreferenceKey,writeRecommendationPreference,type SuggestionPreferenceScope} from './history-recommendation-preference';
import {normalizeFinancialTextInput} from './text-entry-policy';
import {sameAutocompleteScope,nextAutocompleteIndex,autocompleteFeedback,type AutocompleteScope} from './autocomplete-interaction';
import {benefitDraftPatch,benefitSuggestionPatch,isBenefitSuggestion,validBenefitBinding,type BenefitBinding} from '../integrated-qa/stage10-qa-benefit-form-contract';
import {creditSuggestionPatch} from '../integrated-qa/stage10-qa-credit-autocomplete-contract';
import {EMPTY_BRL_INPUT,brlBackspace,brlDigit,brlFormatted,brlFromPasted,brlSignedDecimal,brlToggleSign,type BRLInput} from './brl-money-mask';
import {filterCategoryOptions,categoryPickerPage} from './category-picker-search';
import {pendingAccountGuidance} from '../integrated-qa/stage10-qa-monetary-create';
import './ExpenseForm.css';

/** Stage10: QA visual sem write. A projeção de parcelas vem exclusivamente do domínio canônico. */
export type ExpenseCatalogOption={id:string;name:string;active:boolean;icon?:string;frequencyRank?:number};
export type ExpenseCreditCard=ExpenseCatalogOption & {issuer?:string|null;brand?:string|null;lastFour?:string|null;closingDay?:number|null;dueDay?:number|null;color?:string|null};
export type ExpenseCatalogs={
 categories:readonly (ExpenseCatalogOption & {group?:string})[];
 creditCards?:readonly ExpenseCreditCard[];
 accounts:readonly (ExpenseCatalogOption & {kind:'monetary'|'benefit'|'investment'})[];
 paymentMethods:readonly (ExpenseCatalogOption & {kind:'ordinary'|'credit'|'benefit'})[];
};
export type ExpenseDraft={
 description:string;categoryId:string;accountId:string;paymentMethodId:string;modality:'cash'|'credit'|'benefit';
 date:string;amountInput:string;requestedStatus:'paid'|'planned';creditCardId:string;
 notes:string;installmentsInput:string;firstInstallmentDate:string;
};
export type InstallmentSchedule={
 cardId:string;purchaseDate:string;installments:number;amountDecimal:string;
 rows:readonly {sequence:number;dueDate:string;amountDecimal:string;competence:string;statementMonth?:string}[];
 source:'canonical';
};
export type ExpenseFormProps={
 catalogs:ExpenseCatalogs;historySnapshot?:HistorySnapshot;recommendationScope?:SuggestionPreferenceScope;
 searchHistorySuggestions?:(query:string,signal:AbortSignal,modality?:ExpenseDraft['modality'])=>Promise<AutocompleteSuggestion[]>;
 schedule?:InstallmentSchedule;
 loadCreditSchedule?:(query:{cardId:string;purchaseDate:string;amountDecimal:string;installments:number},signal:AbortSignal)=>Promise<InstallmentSchedule>;
 onBack:()=>void;onRequestSave?:(draft:ExpenseDraft)=>void;saveEnabled?:boolean;onRequestArchive?:()=>void;archiveEnabled?:boolean;
 creditSaveEnabled?:boolean;benefitBinding?:BenefitBinding|null;onDraftChange?:(draft:ExpenseDraft)=>void;
 mode?:'create'|'edit';initialDraft?:ExpenseDraft;
 launchType?:'expense'|'income';
 /** PT65: manter campos financeiros sem writer específico bloqueados na edição histórica. */
 historicalRestricted?:boolean;
 /** Espelha exclusivamente as restrições do writer QA de edição monetária. */
 qaMonetaryRestricted?:boolean;
 /** Canonical benefit expense edit: date, amount, category and text remain editable. */
 qaBenefitRestricted?:boolean;
 /** Rótulos neutros para o caminho real de consulta, mantendo QA original por padrão. */
 readOnlyRealData?:boolean;
};
export const EMPTY_EXPENSE_DRAFT:ExpenseDraft={
 description:'',categoryId:'',accountId:'',paymentMethodId:'',
 date:'',amountInput:'',requestedStatus:'paid',creditCardId:'',modality:'cash',
 notes:'',installmentsInput:'1',firstInstallmentDate:'',
};
const fmt=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
function dateBR(s:string){return /^\d{4}-\d{2}-\d{2}$/.test(s)?s.slice(8)+'/'+s.slice(5,7)+'/'+s.slice(0,4):'Não informada';}

export function normalizeEntryDate(text:string,currentYear:number):{display:string;iso:string}|null{
 const match=text.trim().match(/^(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{4}))?$/);
 if(!match)return null;
 const day=Number(match[1]),month=Number(match[2]),year=match[3]?Number(match[3]):currentYear;
 if(year<1||year>9999||month<1||month>12||day<1||day>31)return null;
 const actual=new Date(0);actual.setFullYear(year,month-1,day);actual.setHours(12,0,0,0);
 if(actual.getFullYear()!==year||actual.getMonth()!==month-1||actual.getDate()!==day)return null;
 const pad=(n:number)=>String(n).padStart(2,'0');
 return {display:pad(day)+'/'+pad(month)+'/'+String(year).padStart(4,'0'),iso:String(year).padStart(4,'0')+'-'+pad(month)+'-'+pad(day)};
}
/** Máscara de digitação, sem interpretar data inválida como válida. */
export function formatEntryDateTyping(text:string):string{
 const normalized=text.replace(/[.-]/g,'/').trim();
 if(/^\d{1,2}\/\d{0,2}(?:\/\d{0,4})?$/.test(normalized))return normalized;
 const digits=normalized.replace(/\D/g,'').slice(0,8);
 if(digits.length<=2)return digits;
 if(digits.length<=4)return digits.slice(0,2)+'/'+digits.slice(2);
 return digits.slice(0,2)+'/'+digits.slice(2,4)+'/'+digits.slice(4);
}
function nameOf(items:readonly ExpenseCatalogOption[],id:string){return items.find(x=>x.id===id)?.name??'Não selecionado';}
function CategoryGlyph({name}:{name:string}){
 const slug=name.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
 const p=slug.includes('aliment')?'food':slug.includes('casa')||slug.includes('morad')?'house':slug.includes('transport')||slug.includes('combust')?'car':slug.includes('saude')||slug.includes('medic')?'heart':slug.includes('compra')?'bag':slug.includes('lazer')?'game':'tag';
 return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="meg-t10-category-glyph">
 {p==='food'?<><path d="M4 3v8m3-8v8m3-8v8M7 11v10M17 21V3c-4 2-5 5-5 10h5"/></>:
 p==='house'?<><path d="m3 11 9-8 9 8"/><path d="M5 10v11h14V10M10 21v-7h4v7"/></>:
 p==='car'?<><path d="M5 16H3v-5l3-6h12l3 6v5h-2M5 16h14M5 16v3h3v-3m8 0v3h3v-3M3 11h18"/></>:
 p==='heart'?<path d="M20.8 5.8c-2-2.7-6-2.4-8.8.7-2.8-3.1-6.8-3.4-8.8-.7-3.1 4.5 2.8 9.6 8.8 14.2 6-4.6 11.9-9.7 8.8-14.2Z"/>:
 p==='bag'?<><rect x="4" y="8" width="16" height="13" rx="2"/><path d="M9 9V6a3 3 0 0 1 6 0v3"/></>:
 p==='game'?<><rect x="3" y="7" width="18" height="12" rx="5"/><path d="M7 13h5m-2.5-2.5v5M16 12h.01M18 15h.01"/></>:
 <><path d="m3 12 9-9h9v9l-9 9-9-9Z"/><circle cx="17" cy="7" r="1"/></>}
 </svg>;
}
function OverlayKeys({root,onClose}:{root:RefObject<HTMLElement|null>;onClose:()=>void}){
 const onCloseRef=useRef(onClose);
 onCloseRef.current=onClose;
 useEffect(()=>{
  const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
  const old=document.body.style.overflow;
  document.body.style.overflow='hidden';
  root.current?.querySelector<HTMLElement>('input:not(:disabled),button:not(:disabled)')?.focus();
  function keys(event:globalThis.KeyboardEvent){
   if(event.key==='Escape'){event.preventDefault();onCloseRef.current();return;}
   if(event.key!=='Tab')return;
   const scope=root.current?.querySelector<HTMLElement>('.meg-t10-expense-suboverlay [role="dialog"]')??root.current;
   const all=Array.from(scope?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)')??[]).filter(x=>x.getClientRects().length>0&&x.tabIndex>=0);
   if(all.length&&scope&&!scope.contains(document.activeElement)){event.preventDefault();(event.shiftKey?all[all.length-1]:all[0]).focus();return;}
   if(!all.length)return;
   if(event.shiftKey&&document.activeElement===all[0]){event.preventDefault();all[all.length-1].focus();}
   if(!event.shiftKey&&document.activeElement===all[all.length-1]){event.preventDefault();all[0].focus();}
  }
  document.addEventListener('keydown',keys);
  return()=>{document.body.style.overflow=old;document.removeEventListener('keydown',keys);previous?.focus();};
 },[root]);
 return null;
}
/** Mesmo SVG Prism usado no botão de fechar da prévia isolada de edição. */
function EditCloseGlyph(){
 const id=useId().replace(/:/g,'');
 const gradient='meg-t10-edit-close-'+id;
 return <svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke={'url(#'+gradient+')'} strokeWidth="2.55" strokeLinecap="round" aria-hidden="true" focusable="false" data-meg-prism="icon-2">
  <defs><linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#fff"/><stop offset=".48" stopColor="#a3fff4"/><stop offset="1" stopColor="#1ccbc6"/></linearGradient></defs>
  <path d="M5 5 19 19M19 5 5 19"/>
 </svg>;
}
export function ExpenseForm({catalogs,historySnapshot,recommendationScope,searchHistorySuggestions,schedule,loadCreditSchedule,onBack,onRequestSave,saveEnabled=false,onRequestArchive,archiveEnabled=false,creditSaveEnabled=false,benefitBinding,onDraftChange,mode='create',initialDraft,historicalRestricted=false,qaMonetaryRestricted=false,qaBenefitRestricted=false,readOnlyRealData=false,launchType='expense'}:ExpenseFormProps){
 const isEdit=mode==='edit';
 const isIncome=launchType==='income';
 const preferenceKey=recommendationPreferenceKey(recommendationScope);
 const [recommendationDisplay,setRecommendationDisplay]=useState(()=>({key:preferenceKey,enabled:readRecommendationPreference(browserRecommendationStorage(),preferenceKey)}));
 const showRecommendations=recommendationDisplay.key===preferenceKey?recommendationDisplay.enabled:readRecommendationPreference(browserRecommendationStorage(),preferenceKey);
 function toggleRecommendations(){const enabled=!showRecommendations;setRecommendationDisplay({key:preferenceKey,enabled});writeRecommendationPreference(browserRecommendationStorage(),preferenceKey,enabled);}
 const qaScopeLocked=isEdit&&qaMonetaryRestricted;
 const scopeLocked=historicalRestricted||qaScopeLocked;
 const benefitScopeLocked=isEdit&&qaBenefitRestricted;
 const modalityLocked=scopeLocked||benefitScopeLocked;
 const [draft,setDraft]=useState<ExpenseDraft>(()=>initialDraft??EMPTY_EXPENSE_DRAFT);
 const [money,setMoney]=useState<BRLInput>(()=>initialDraft?.amountInput?brlFromPasted(initialDraft.amountInput):EMPTY_BRL_INPUT);
 const [dateText,setDateText]=useState(()=>initialDraft?.date?dateBR(initialDraft.date):'');
 const [dateError,setDateError]=useState(false);

 const [categoryPicker,setCategoryPicker]=useState(false);
 const [categoryPage,setCategoryPage]=useState(0);
 const [categoryQuery,setCategoryQuery]=useState('');
 const categorySearch=useRef<HTMLInputElement>(null);
 const categoryTrigger=useRef<HTMLButtonElement>(null);
 useEffect(()=>{
  if(!categoryPicker)return;
  const trigger=categoryTrigger.current;
  categorySearch.current?.focus({preventScroll:true});
  return()=>{if(trigger?.isConnected)trigger.focus({preventScroll:true});};
 },[categoryPicker]);
 const [parcelModal,setParcelModal]=useState(false);
 const [loadedSchedule,setLoadedSchedule]=useState<InstallmentSchedule>();
 const [mobileStep,setMobileStep]=useState<'data'|'payment'|'summary'>('data');
 const [suggestionsOpen,setSuggestionsOpen]=useState(false);
 const [notesOpen,setNotesOpen]=useState(false);
 useEffect(()=>{setNotesOpen(Boolean(initialDraft?.notes)||window.matchMedia('(min-width: 1025px) and (min-height: 760px)').matches);},[]);
 const formId=useId();
 const root=useRef<HTMLElement>(null);
 const categories=useMemo(()=>catalogs.categories.filter(x=>x.active),[catalogs.categories]);
 const categoryMatches=useMemo(()=>filterCategoryOptions(categories,categoryQuery),[categories,categoryQuery]);
 const categoryWindow=categoryPickerPage(categoryMatches.length,categoryPage);
 const benefitAvailable=!isIncome&&(!isEdit||benefitScopeLocked)&&validBenefitBinding(benefitBinding,catalogs);
 const isBenefit=!isIncome&&draft.modality==='benefit';
 const monetaryAccounts=useMemo(()=>catalogs.accounts.filter(x=>x.active&&x.kind==='monetary'),[catalogs.accounts]);
 const accounts=isBenefit?catalogs.accounts.filter(x=>x.active&&x.kind==='benefit'&&x.id===benefitBinding?.accountId):monetaryAccounts;
 const methods=useMemo(()=>catalogs.paymentMethods.filter(x=>x.active&&x.kind!=='benefit'),[catalogs.paymentMethods]);
 const ordinaryMethods=useMemo(()=>methods.filter(x=>x.kind==='ordinary'),[methods]);
 const visibleMethods=isBenefit?catalogs.paymentMethods.filter(x=>x.active&&x.kind==='benefit'&&x.id===benefitBinding?.paymentMethodId):ordinaryMethods;
 const cards=useMemo(()=>catalogs.creditCards?.filter(x=>x.active)??[],[catalogs.creditCards]);
 const frequent=useMemo(()=>categories.slice().sort((a,b)=>(a.frequencyRank??999)-(b.frequencyRank??999)||a.name.localeCompare(b.name,'pt-BR')).slice(0,5),[categories]);
 const historyScope:AutocompleteScope={query:draft.description.trim(),modality:draft.modality,search:searchHistorySuggestions};
 const [remoteResult,setRemoteResult]=useState<{scope:AutocompleteScope;items:AutocompleteSuggestion[]}|null>(null);
 const [remoteError,setRemoteError]=useState<{scope:AutocompleteScope;message:string}|null>(null);
 const [activeSuggestion,setActiveSuggestion]=useState<AutocompleteSuggestion|null>(null);
 const descriptionRef=useRef<HTMLInputElement>(null);
 const suggestionsRef=useRef<HTMLDivElement>(null);
 const historyRequestEpoch=useRef(0);
 const closeSuggestions=useCallback(()=>{
  historyRequestEpoch.current++;
  setSuggestionsOpen(false);setActiveSuggestion(null);setRemoteResult(null);setRemoteError(null);
 },[]);
 useEffect(()=>{
  if(!suggestionsOpen)return;
  const dismissOutside=(event:Event)=>{
   const target=event.target;
   if(target instanceof Node&&!descriptionRef.current?.contains(target)&&!suggestionsRef.current?.contains(target))closeSuggestions();
  };
  document.addEventListener('pointerdown',dismissOutside);
  document.addEventListener('focusin',dismissOutside);
  return()=>{document.removeEventListener('pointerdown',dismissOutside);document.removeEventListener('focusin',dismissOutside);};
 },[suggestionsOpen,closeSuggestions]);
 const localSuggestions=useMemo(()=>historySnapshot?(isEdit?descriptionSuggestionsFromCanonicalHistory(historySnapshot,draft.description,5):suggestionsFromCanonicalHistory(historySnapshot,draft.description,5,isIncome?'income':draft.modality)):[],[historySnapshot,draft.description,isEdit,isIncome,draft.modality]);
 useEffect(()=>{
  if(!searchHistorySuggestions||!suggestionsOpen)return;
  const query=draft.description.trim();
  const scope:AutocompleteScope={query,modality:draft.modality,search:searchHistorySuggestions};
  setRemoteError(null);setRemoteResult(null);setActiveSuggestion(null);
  if(query.length<2)return;
  const controller=new AbortController();
  const epoch=++historyRequestEpoch.current;
  const timeout=window.setTimeout(()=>{
   void searchHistorySuggestions(query,controller.signal,draft.modality).then(items=>{
    if(!controller.signal.aborted){if(epoch===historyRequestEpoch.current)setRemoteResult({scope,items});}
   }).catch(()=>{
    if(!controller.signal.aborted){if(epoch!==historyRequestEpoch.current)return;setRemoteError({scope,message:'Falha na pesquisa do histórico. Nenhuma sugestão incompleta foi apresentada.'});}
   });
  },260);
  return ()=>{window.clearTimeout(timeout);controller.abort()};
 },[draft.description,draft.modality,searchHistorySuggestions,suggestionsOpen]);
 const suggestions=searchHistorySuggestions
  ? sameAutocompleteScope(remoteResult?.scope,historyScope)?remoteResult!.items:[]
  : localSuggestions;
 const recommendationDomain=isIncome?'income':draft.modality;
 const visibleSuggestions=useMemo(()=>[...suggestions.slice(0,3),...(!isEdit&&showRecommendations?categoryHistoryChoices(suggestions,categories,draft.description,recommendationDomain):[])],[suggestions,isEdit,showRecommendations,categories,draft.description,recommendationDomain]);
 const historyFeedback=autocompleteFeedback({open:suggestionsOpen,remote:Boolean(searchHistorySuggestions),query:historyScope.query,resultMatches:sameAutocompleteScope(remoteResult?.scope,historyScope),errorMatches:sameAutocompleteScope(remoteError?.scope,historyScope),count:visibleSuggestions.length});
 const activeIndex=suggestionsOpen&&activeSuggestion?visibleSuggestions.indexOf(activeSuggestion):-1;
 useEffect(()=>{
  if(activeIndex<0)return;
  const container=suggestionsRef.current,target=document.getElementById(formId+'suggestion-'+activeIndex);
  if(!container||!target||!container.contains(target))return;
  const bounds=container.getBoundingClientRect(),item=target.getBoundingClientRect();
  if(item.top<bounds.top)container.scrollTop-=bounds.top-item.top;
  else if(item.bottom>bounds.bottom)container.scrollTop+=item.bottom-bounds.bottom;
 },[activeIndex,formId]);
 const selectedAccount=accounts.find(x=>x.id===draft.accountId);
 const method=visibleMethods.find(x=>x.id===draft.paymentMethodId);
 const isCredit=!isIncome&&draft.modality==='credit';
 const showSettlementAccount=!isCredit&&draft.requestedStatus==='paid';
 const selectedCard=cards.find(x=>x.id===draft.creditCardId);
 const requestedAmount=brlSignedDecimal(money);
 const pendingFixedConflict=!isIncome&&!isBenefit&&!isCredit&&draft.requestedStatus==='planned'&&!draft.accountId&&pendingAccountGuidance(categories.find(c=>c.id===draft.categoryId));
 useEffect(()=>{onDraftChange?.({...draft,amountInput:requestedAmount??''});},[draft,requestedAmount,onDraftChange]);
 const isRefund=money.negative&&requestedAmount!==null;
 const isDirty=isEdit&&Boolean(initialDraft)&&(Object.keys(EMPTY_EXPENSE_DRAFT) as (keyof ExpenseDraft)[]).some(key=>draft[key]!==initialDraft![key]);
 const validPayment=isBenefit?Boolean(benefitAvailable&&benefitBinding&&selectedAccount&&method&&draft.accountId===benefitBinding.accountId&&draft.paymentMethodId===benefitBinding.paymentMethodId&&draft.requestedStatus==='paid'&&!draft.creditCardId&&draft.installmentsInput==='1'&&!draft.firstInstallmentDate):isIncome?Boolean(method&&selectedAccount):isCredit?Boolean(selectedCard)&&/^[1-9]\d*$/.test(draft.installmentsInput):Boolean(method)&&(!showSettlementAccount||Boolean(selectedAccount));
 // Histórico: ausência de catálogo atual não pode impedir editar apenas texto.
 // A API valida o vínculo original e impede mutações dos demais campos.
 const canSave=historicalRestricted
  ? Boolean(saveEnabled&&onRequestSave&&draft.description.trim()&&requestedAmount&&(!isEdit||isDirty))
  : Boolean(saveEnabled&&onRequestSave&&draft.description.trim()&&categories.some(x=>x.id===draft.categoryId)&&draft.date&&requestedAmount&&validPayment&&!pendingFixedConflict&&(!isCredit||isEdit||(creditSaveEnabled&&!money.negative&&Number(requestedAmount)>0&&Number(draft.installmentsInput)<=48&&draft.description.trim().length>=2))&&(!(isIncome||isBenefit)||(!money.negative&&Number(requestedAmount)>0&&(!isBenefit||draft.description.trim().length>=2)))&&(!isEdit||isDirty));
 // A gravação continua desabilitada no QA. Para pendências, a API aceita accountId ausente,
 // mas qualquer writer real exigirá caracterização transacional antes de ser conectado.
 const activeSchedule=loadedSchedule??schedule;
 const currentSchedule=Boolean(activeSchedule&&activeSchedule.source==='canonical'&&activeSchedule.cardId===draft.creditCardId&&activeSchedule.purchaseDate===draft.date&&activeSchedule.installments===Number(draft.installmentsInput)&&activeSchedule.amountDecimal===requestedAmount&&activeSchedule.rows.length===Number(draft.installmentsInput));
 useEffect(()=>{
  if(!parcelModal||!isCredit||!loadCreditSchedule||!selectedCard||!draft.date||!requestedAmount||
    money.negative||Number(requestedAmount)<=0||!(/^[1-9]\d*$/.test(draft.installmentsInput))||
    Number(draft.installmentsInput)>48)return;
  const controller=new AbortController();
  setLoadedSchedule(undefined);
  void loadCreditSchedule({cardId:draft.creditCardId,purchaseDate:draft.date,
    amountDecimal:requestedAmount,installments:Number(draft.installmentsInput)},controller.signal)
    .then(value=>{if(!controller.signal.aborted)setLoadedSchedule(value);})
    .catch(()=>{if(!controller.signal.aborted)setLoadedSchedule(undefined);});
  return()=>controller.abort();
 },[parcelModal,isCredit,loadCreditSchedule,selectedCard,draft.creditCardId,draft.date,draft.installmentsInput,requestedAmount,money.negative]);
 const chosenCategory=categories.find(x=>x.id===draft.categoryId);
 const missingRequired=[
  ...(!draft.description.trim()?['Descrição']:[]),
  ...(!draft.date?['Data']:[]),
  ...(!requestedAmount||requestedAmount==='0.00'||requestedAmount==='-0.00'?['Valor']:[]),
  ...(!chosenCategory?['Categoria']:[]),
  ...(pendingFixedConflict?['Conta monetaria para FIXO']:[]),
  ...(isCredit?[
   ...(!selectedCard?['Cartão']:[]),
   ...(!/^[1-9]\d*$/.test(draft.installmentsInput)?['Número de parcelas']:[])
  ]:[
   ...(!method?[isIncome?'Forma de recebimento':'Forma de pagamento']:[]),
   ...(showSettlementAccount&&!selectedAccount?[isIncome?'Conta de entrada':'Conta de saída']:[])
  ])
 ];

 function patch<K extends keyof ExpenseDraft>(key:K,value:ExpenseDraft[K]){setDraft(old=>({...old,[key]:value}));}
 function completeDate(){
  if(!dateText.trim()){patch('date','');setDateError(false);return;}
  const parsed=normalizeEntryDate(dateText,new Date().getFullYear());
  if(parsed){setDateText(parsed.display);patch('date',parsed.iso);setDateError(false);}
  else{patch('date','');setDateError(true);}
 }
 function chooseCategory(id:string){patch('categoryId',id);setCategoryPicker(false);}
 function chooseModality(modality:ExpenseDraft['modality']){
  if(modalityLocked)return;
  if(modality==='benefit'){
   if(!benefitAvailable||!benefitBinding)return;
   setDraft(old=>({...old,...benefitDraftPatch(benefitBinding)}));
  }else setDraft(old=>({...old,modality,requestedStatus:modality==='credit'?'planned':'paid',accountId:modality==='cash'&&monetaryAccounts.length===1?monetaryAccounts[0].id:'',paymentMethodId:'',creditCardId:'',installmentsInput:'1',firstInstallmentDate:''}));
  setParcelModal(false);
 }
 function chooseStatus(status:'paid'|'planned'){
  if(isCredit||isBenefit)return;
  setDraft(old=>({...old,requestedStatus:status,accountId:status==='paid'&&accounts.length===1?accounts[0].id:''}));
 }
 useEffect(()=>{
  // Catálogo ativo pode chegar após a seleção de Paga ou mudar em sessão.
  // Com uma só conta, preenche automaticamente; com várias, não presume escolha.
  if(scopeLocked||isBenefit||!showSettlementAccount)return;
  const selectedValid=accounts.some(a=>a.id===draft.accountId);
  const expected=selectedValid?draft.accountId:accounts.length===1?accounts[0].id:'';
  if(draft.accountId!==expected)setDraft(old=>({...old,accountId:expected}));
 },[showSettlementAccount,accounts,draft.accountId,scopeLocked,isBenefit]);
 function selectSuggestion(s:(typeof suggestions)[number]){
  if(!suggestionsOpen||!visibleSuggestions.includes(s))return;
  setActiveSuggestion(null);
  if(s.categoryOnly){const selection=!isEdit&&!historicalRestricted?categoryOnlySelection(s,recommendationDomain,categories.map(c=>c.id)):null;if(selection)chooseCategory(selection.categoryId);closeSuggestions();return;}
  // Na edição restrita, autocomplete não substitui vínculos do lançamento existente.
  if(modalityLocked){patch('description',normalizeFinancialTextInput(s.description));closeSuggestions();return;}
  if(isBenefitSuggestion(s,catalogs)){
   const selection=benefitAvailable?benefitSuggestionPatch(s,benefitBinding,catalogs):null;
   if(!selection){setRemoteError({scope:historyScope,message:'Vínculo de benefício indisponível ou incompatível. Nenhum vínculo foi substituído.'});return;}
   setDraft(old=>({...old,...selection,description:normalizeFinancialTextInput(s.description)}));
   setLoadedSchedule(undefined);setParcelModal(false);closeSuggestions();return;
  }
  if(s.source==='card-purchase'){
   if(isIncome||isEdit)return;
   const selection=creditSuggestionPatch(s,catalogs);
   if(!selection){setRemoteError({scope:historyScope,message:'Cartão ou categoria não está mais disponível. Atualize o histórico.'});return;}
   setDraft(old=>({...old,...selection,description:normalizeFinancialTextInput(s.description)}));
   setLoadedSchedule(undefined);setParcelModal(false);closeSuggestions();return;
  }
  const categoryId=categories.some(x=>x.id===s.categoryId)?s.categoryId??'':'';
  // Regra consolidada 8: a seleção recupera a conta histórica SOMENTE
  // se ela continua ativa e autorizada no catálogo deste workspace.
  // Nunca escolher arbitrariamente outra conta ao haver várias opções.
  const accountId=monetaryAccounts.find(x=>x.id===s.accountId)?.id??'';
  const matchedMethod=methods.find(x=>x.id===s.paymentMethodId);
  const modality=!isIncome&&matchedMethod?.kind==='credit'?'credit':'cash';
  const paymentMethodId=modality==='cash'&&matchedMethod?.kind==='ordinary'?matchedMethod.id:'';
  // Pendente é uma escolha explícita: autocomplete não autoriza baixa.
  // A conta de saída só deve ser escolhida quando a despesa estiver paga.
  setDraft(old=>({...old,description:normalizeFinancialTextInput(s.description),categoryId,
   accountId:modality==='cash'&&old.requestedStatus==='paid'?accountId:'',
   paymentMethodId,modality,
   requestedStatus:modality==='credit'?'planned':old.requestedStatus,
   creditCardId:'',installmentsInput:'1',firstInstallmentDate:''}));
  closeSuggestions();
 }
 function descriptionKeys(event:KeyboardEvent<HTMLInputElement>){
  if(event.nativeEvent.isComposing||event.ctrlKey||event.metaKey||event.altKey)return;
  if(event.key==='Escape'&&suggestionsOpen){event.preventDefault();event.stopPropagation();closeSuggestions();return;}
  if(event.key==='Tab'){closeSuggestions();return;}
  if(historicalRestricted)return;
  if(event.key==='ArrowDown'||event.key==='ArrowUp'){
   if(!suggestionsOpen){if(historyScope.query.length>=2){event.preventDefault();setSuggestionsOpen(true);setActiveSuggestion(null);}return;}
   if(!visibleSuggestions.length)return;
   event.preventDefault();const next=nextAutocompleteIndex(activeIndex,visibleSuggestions.length,event.key==='ArrowDown'?1:-1);
   setActiveSuggestion(visibleSuggestions[next]??null);return;
  }
  if(event.key==='Enter'&&activeIndex>=0){event.preventDefault();selectSuggestion(visibleSuggestions[activeIndex]);}
 }
 function changeMoney(next:BRLInput){
  if((isIncome||isBenefit)&&next.negative)return;
  if(scopeLocked&&next.negative!==Boolean(initialDraft?.amountInput.startsWith('-')))return;
  setMoney(next);patch('amountInput',brlSignedDecimal(next)??'');
 }
 function moneyKeys(event:KeyboardEvent<HTMLInputElement>){
  if(event.ctrlKey||event.metaKey||event.altKey||event.key==='Tab'||event.key.startsWith('Arrow')||event.key==='Home'||event.key==='End')return;
  if(/^\d$/.test(event.key)){event.preventDefault();changeMoney(brlDigit(money,event.key));}
  else if(event.key==='Backspace'||event.key==='Delete'){event.preventDefault();changeMoney(brlBackspace(money));}
  else if(event.key==='-'||event.key==='Subtract'){event.preventDefault();changeMoney(brlToggleSign(money));}
  else if(event.key.length===1){event.preventDefault();}
 }
 function moneyPaste(event:ClipboardEvent<HTMLInputElement>){event.preventDefault();changeMoney(brlFromPasted(event.clipboardData.getData('text')));}
 return <div className="meg-t10-expense-backdrop">
  <section ref={root} className={'meg-t10-expense'+(isEdit?' meg-t10-edit':'')+(isIncome?' is-income':'')} role="dialog" aria-modal="true" aria-labelledby={formId+'title'} data-testid={isEdit?'stage10-edit-preview':isIncome?'stage10-income-form':undefined}>
   <OverlayKeys root={root} onClose={parcelModal?()=>setParcelModal(false):categoryPicker?()=>setCategoryPicker(false):onBack}/>
   <header className="meg-t10-expense-header">
    {!isEdit&&<button type="button" className="meg-t10-expense-head-icon" aria-label="Voltar à escolha do tipo" onClick={onBack}><Icon name="chevronLeft"/></button>}
    <span className="meg-t10-expense-title"><h2 id={formId+'title'}>{isEdit?'Editar lançamento':'Novo lançamento'}</h2><small><span className="meg-t10-expense-type"><Icon name="chevronDown"/> {isIncome?'RECEITA':'DESPESA'}</span> {isEdit?'Revise os dados do lançamento.':'Registre sua movimentação com segurança.'}</small></span>
    <span className="meg-t10-expense-head-actions">
     <button type="button" className="meg-t10-expense-head-icon" aria-label={isEdit?'Fechar edição':'Fechar formulário'} title={isEdit?'Descartar alterações e fechar':undefined} onClick={onBack}>{isEdit?<EditCloseGlyph/>:'×'}</button>
    </span>
   </header>
   <nav className="meg-t10-expense-mobile-nav" aria-label="Etapas do formulário">
    {([['data','Dados'],['payment',isIncome?'Recebimento':'Pagamento'],['summary','Resumo']] as const).map(([value,label])=><button type="button" key={value} aria-current={mobileStep===value?'step':undefined} onClick={()=>setMobileStep(value)}>{label}</button>)}
   </nav>
   {benefitScopeLocked&&<p role="status" className="meg-t10-expense-checkline">Conta Benefício, Verocard e situação Pago protegidos. Descrição, categoria, data, valor e observações podem ser editados, sujeitos à validação da API.</p>}
   {qaScopeLocked&&<p role="status" className="meg-t10-expense-checkline">{isIncome?'Conta, data e situação Recebida permanecem protegidas. Descrição, categoria, meio de recebimento, valor e observações podem ser editados conforme a validação da API.':'Conta, data, situação, modalidade e sinal permanecem protegidos nesta edição. Descrição, categoria, forma de pagamento, valor e observações podem ser editados conforme a validação da API.'}</p>}
   {historicalRestricted&&<p role="status" className="meg-t10-expense-checkline">Edição histórica: descrição, observações e valor de despesa paga são editáveis. Conta, categoria, data, status, forma de pagamento e parcelas permanecem protegidos até a homologação das respectivas regras.</p>}
   <div className="meg-t10-expense-grid">
    <section className={'meg-t10-expense-panel meg-t10-expense-primary'+(mobileStep==='data'?' is-step':'')} aria-label={isIncome?'Dados da receita':'Dados da despesa'}>
     <label htmlFor={formId+'description'}><Icon name="list"/> Descrição *</label>
     <input ref={descriptionRef} id={formId+'description'} aria-label={isEdit?'Descrição da edição':undefined} maxLength={160} value={draft.description} onChange={e=>{patch('description',normalizeFinancialTextInput(e.target.value));setActiveSuggestion(null);setSuggestionsOpen(!historicalRestricted);}} onKeyDown={descriptionKeys} placeholder={isIncome?'DESCREVA A RECEITA':'DESCREVA A DESPESA'} autoComplete="off" role="combobox" aria-autocomplete="list" aria-busy={historyFeedback==='loading'||undefined} aria-expanded={suggestionsOpen&&visibleSuggestions.length>0} aria-controls={suggestionsOpen&&visibleSuggestions.length>0?formId+'suggestions':undefined} aria-activedescendant={activeIndex>=0?formId+'suggestion-'+activeIndex:undefined}/>
     {historyFeedback&&<div className="meg-t10-expense-suggestions meg-t10-expense-history-feedback" role="status" aria-live="polite" aria-atomic="true">{historyFeedback==='loading'?<><span className="meg-t10-history-spinner" aria-hidden="true"/> Buscando histórico...</>:'Nenhum lançamento semelhante encontrado.'}</div>}
     {suggestionsOpen&&remoteError&&sameAutocompleteScope(remoteError?.scope,historyScope)&&<p role="alert">{remoteError.message}</p>}
     {suggestionsOpen&&visibleSuggestions.length>0&&<div className="meg-t10-expense-suggestions" ref={suggestionsRef} id={formId+'suggestions'} role="listbox" aria-label="Descrições do histórico">
      <strong className="meg-t10-expense-suggestions-title"><Icon name="list"/> Histórico relacionado</strong>
      {visibleSuggestions.map((s,index)=><button type="button" key={s.sourceEventId} id={formId+'suggestion-'+index} role="option" tabIndex={-1} aria-selected={activeIndex===index} onClick={()=>selectSuggestion(s)}>{s.categoryOnly?'Somente categoria: '+s.categoryName:s.description}<small>{s.categoryOnly?'Aplicar apenas a categoria, mantendo os demais campos':<>{s.categoryName??'Categoria indisponível'}{!isEdit&&suggestionLinkLabels(s,catalogs,draft.requestedStatus,benefitBinding).map(label=><span key={label}> · {label}</span>)} · Sem copiar valor ou data</>}{s.recommendation&&showRecommendations?' · '+(s.categoryOnly?s.recommendation.categoryMatches:s.recommendation.matches)+' registro(s) encontrado(s)':''}</small></button>)}
     </div>}
     <div className="meg-t10-category-heading"><label htmlFor={formId+'category'}><Icon name="list"/> Categoria *</label>
     {!isEdit&&<button type="button" className="meg-t10-history-preference" aria-pressed={showRecommendations} onClick={toggleRecommendations}>Sugestões: {showRecommendations?'ativadas':'desativadas'}</button>}</div>
     <select id={formId+'category'} value={draft.categoryId} disabled={historicalRestricted} onChange={e=>chooseCategory(e.target.value)}>
      <option value="">SELECIONE UMA CATEGORIA</option>{categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
     </select>
     <div className="meg-t10-expense-frequent" aria-label="Categorias usadas com maior frequência">
      {frequent.map(c=><button key={c.id} type="button" className="meg-t10-expense-category" aria-pressed={draft.categoryId===c.id} disabled={historicalRestricted} onClick={()=>chooseCategory(c.id)}><CategoryGlyph name={c.name}/><span>{c.name}</span></button>)}
      {categories.length>5&&<button type="button" className="meg-t10-expense-category" ref={categoryTrigger} aria-label="Mais categorias" disabled={historicalRestricted} onClick={()=>{setCategoryQuery('');setCategoryPage(0);setCategoryPicker(true);}}><Icon name="menu"/><span>Mais</span></button>}
     </div>
     {!isIncome&&<fieldset className="meg-t10-expense-choice meg-t10-expense-modality"><legend>Modalidade de pagamento *</legend>
      <button type="button" aria-pressed={draft.modality==='cash'} disabled={modalityLocked} onClick={()=>chooseModality('cash')}><Icon name="card"/> À vista</button>
      <button type="button" aria-pressed={isCredit} disabled={modalityLocked} onClick={()=>chooseModality('credit')}><Icon name="card"/> Crédito</button>
      {(benefitAvailable||isBenefit)&&<button type="button" aria-pressed={isBenefit} disabled={modalityLocked||!benefitAvailable} onClick={()=>chooseModality('benefit')}><Icon name="gift"/> Alimentação</button>}
     </fieldset>}
     {!isCredit&&<div className="meg-t10-expense-method-field">
      <label htmlFor={formId+'method'}><Icon name="card"/> {isIncome?'Forma de recebimento':'Forma de pagamento'} *</label>
      <div className="meg-t10-expense-method-control">
       <Icon name="card"/>
       <select id={formId+'method'} value={draft.paymentMethodId} disabled={historicalRestricted||isBenefit} onChange={e=>patch('paymentMethodId',e.target.value)}><option value="">SELECIONE A FORMA</option>{visibleMethods.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select>
      </div>
     </div>}

     {showSettlementAccount&&<div className="meg-t10-expense-settlement-account">
      <label htmlFor={formId+'account'}><Icon name="card"/> {isIncome?'Conta de entrada do recurso':'Conta de saída do recurso'} *</label>
      <select id={formId+'account'} value={draft.accountId} disabled={scopeLocked||isBenefit} onChange={e=>patch('accountId',e.target.value)}><option value="">SELECIONE A CONTA</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select>
      {isBenefit?<small>Conta Benefício e Verocard vinculados automaticamente.</small>:accounts.length===1&&<small>Conta monetária única preenchida automaticamente.</small>}
      {accounts.length===0&&<small role="status">{isBenefit?'Vínculo de benefício indisponível.':'Nenhuma conta monetária ativa disponível.'}</small>}
     </div>}
    </section>
    <section className={'meg-t10-expense-panel meg-t10-expense-secondary'+(mobileStep==='payment'?' is-step':'')} aria-label={isIncome?'Dados de recebimento':'Dados de pagamento'}>
     <div className="meg-t10-expense-financial-row">
      <div className="meg-t10-expense-date-block">
     <label htmlFor={formId+'date'}><Icon name="calendar"/> Data do lançamento *</label>
     <div className="meg-t10-expense-date-entry">
      <input id={formId+'date'} type="text" inputMode="numeric" autoComplete="off" maxLength={10} placeholder="DD/MM/AAAA" value={dateText} disabled={scopeLocked} aria-invalid={dateError} aria-describedby={formId+'datehint'} onChange={e=>{setDateText(formatEntryDateTyping(e.target.value));patch('date','');setDateError(false);}} onBlur={completeDate}/>
      <div className="meg-t10-expense-date-calendar" title="Selecionar data no calendário">
       <Icon name="calendar"/>
       <input type="date" className="meg-t10-expense-date-picker" aria-label="Selecionar data no calendário" title="Selecionar data no calendário" value={draft.date} disabled={scopeLocked} onChange={e=>{const value=e.target.value;patch('date',value);setDateText(dateBR(value)==='Não informada'?'':dateBR(value));setDateError(false);}}/>
      </div>
     </div>
     <small className="meg-t10-expense-date-hint" id={formId+'datehint'}>{dateError?'Data inválida. Confira dia, mês e ano.':'Digite dia/mês e pressione Tab para completar o ano.'}</small>
      </div>
     <div className="meg-t10-expense-dual">
      <div><label htmlFor={formId+'amount'}><Icon name="card"/> Valor (R$) *</label>
       <div className="meg-t10-expense-money">{!isIncome&&(!isBenefit||money.negative)&&<button type="button" aria-label={isBenefit?'Corrigir valor negativo':'Alternar sinal para estorno'} disabled={scopeLocked} aria-pressed={money.negative} title="Estorno / valor negativo" onClick={()=>changeMoney(brlToggleSign(money))}>±</button>}
        <input id={formId+'amount'} type="text" inputMode="numeric" autoComplete="off" aria-label="Valor *" disabled={historicalRestricted&&draft.requestedStatus!=="paid"} value={brlFormatted(money)} onKeyDown={moneyKeys} onPaste={moneyPaste} onChange={e=>changeMoney(brlFromPasted(e.target.value))}/></div>
      </div>
     </div>
     </div>
     <div className="meg-t10-expense-money-note" role="status">{isRefund?'ESTORNO / VALOR NEGATIVO': 'DIGITE OS CENTAVOS, SEM VÍRGULA'}</div>
     {isBenefit?<div className="meg-t10-expense-checkline"><strong>Status:</strong> Pago, conforme regra do benefício.</div>:isIncome?<div className="meg-t10-expense-checkline"><strong>Status:</strong> Recebida, conforme regra da API.</div>:<fieldset className="meg-t10-expense-choice meg-t10-expense-status"><legend>Status solicitado *</legend>
      <button type="button" aria-pressed={draft.requestedStatus==='paid'} disabled={isCredit||scopeLocked} onClick={()=>chooseStatus('paid')}><Icon name="card"/> Paga</button>
      <button type="button" aria-pressed={draft.requestedStatus==='planned'} disabled={isCredit||scopeLocked} onClick={()=>chooseStatus('planned')}><Icon name="clock"/> Pendente</button>
     </fieldset>}
     {isCredit&&<div className="meg-t10-expense-credit"><div className="meg-t10-expense-credit-title"><Icon name="card"/> Cartão de crédito</div>
      <div className="meg-t10-expense-credit-fields">
       <div><label htmlFor={formId+'card'}>Cartão</label><select id={formId+'card'} value={draft.creditCardId} disabled={scopeLocked} onChange={e=>patch('creditCardId',e.target.value)}><option value="">SELECIONE</option>{cards.map(c=><option key={c.id} value={c.id}>{c.name}{c.lastFour?' • '+c.lastFour:''}</option>)}</select></div>
       <div><label htmlFor={formId+'installments'}>Número de parcelas</label><input id={formId+'installments'} type="number" min="1" max="48" step="1" value={draft.installmentsInput} disabled={scopeLocked} onChange={e=>patch('installmentsInput',e.target.value)}/></div>
      </div>
      {selectedCard&&<div className="meg-t10-credit-preview" aria-label="Identificação do cartão selecionado" style={{'--meg-card-accent':selectedCard.color||'#14e5d4'} as CSSProperties}>
       <div className="meg-t10-credit-mini"><span className="meg-t10-credit-mini-brand">{selectedCard.issuer||selectedCard.name}</span><Icon name="card"/><strong>{selectedCard.brand||'CARTÃO DE CRÉDITO'}</strong><small>{selectedCard.lastFour?'•••• '+selectedCard.lastFour:'Final não informado'}</small></div>
       <div className="meg-t10-credit-details"><strong>{selectedCard.name}</strong><span>Fechamento: {selectedCard.closingDay?'dia '+selectedCard.closingDay:'não informado'}</span><span>Vencimento: {selectedCard.dueDay?'dia '+selectedCard.dueDay:'não informado'}</span></div>
      </div>}
      <button type="button" className="meg-t10-expense-schedule-button" onClick={()=>setParcelModal(true)}><Icon name="calendar"/> Mostrar parcelamento <Icon name="chevronRight"/></button>
     </div>}
     <div className="meg-t10-expense-notes">
      <button type="button" className="meg-t10-expense-expand" aria-expanded={notesOpen} aria-controls={formId+'notes'} onClick={()=>setNotesOpen(o=>!o)}><Icon name="list"/> Observações (opcional){draft.notes.length>0?' ('+draft.notes.length+'/1000)':''} <Icon name="chevronDown"/></button>
      {notesOpen&&<textarea id={formId+'notes'} aria-label="Observações (opcional)" value={draft.notes} maxLength={1000} onChange={e=>patch('notes',normalizeFinancialTextInput(e.target.value))} placeholder="OBSERVAÇÕES ADICIONAIS"/>}
     </div>
     {!isCredit&&<div className="meg-t10-expense-payment-context" aria-live="polite">
      <strong><Icon name="list"/> {isIncome?'Conta de recebimento':'Conta e baixa'}</strong>
      <p>{isBenefit?'Consumo do saldo do benefício, sujeito à confirmação da API. Não movimenta conta monetária.':isIncome?(selectedAccount?'Conta selecionada: '+selectedAccount.name+'. A API confirma a entrada.':'Selecione uma conta monetária ativa para receber o recurso.'):draft.requestedStatus==='planned'?(pendingFixedConflict?'FIXO exige conta monetária. Selecione Paga para informar a conta.':'Compromisso pendente: nenhuma saída do saldo monetário antes da baixa confirmada. A conta será informada na baixa.'):selectedAccount?'Conta selecionada: '+selectedAccount.name+(readOnlyRealData?'. Saldo não consultado neste formulário.':'. Saldo não consultado nesta prévia.'):'Selecione uma conta monetária ativa para a saída do recurso.'}</p>
     </div>}

     {isRefund&&<p className="meg-t10-expense-refund-warning">{isBenefit?'Informe valor positivo para consumo de benefício. Estorno exige operação própria.':'Estorno sinalizado. A gravação deverá seguir o contrato financeiro específico, inclusive o do cartão.'}</p>}
    </section>
    <aside className={'meg-t10-expense-panel meg-t10-expense-summary'+(mobileStep==='summary'?' is-step':'')} aria-label="Resumo do lançamento">
     <h3><Icon name="list"/> Resumo do lançamento</h3>
     <p className="meg-t10-expense-checkline" aria-live="polite"><strong>Conferência:</strong> {historicalRestricted?'Edição restrita de histórico. Vínculos originais preservados; campos não disponíveis no catálogo atual não serão recriados.':missingRequired.length===0?'Campos obrigatórios preenchidos.':'Faltam: '+missingRequired.join(', ')+'.'}</p>
     <strong className={'meg-t10-expense-total'+(isRefund?' is-refund':'')}>{requestedAmount?fmt.format(Number(requestedAmount)):'VALOR NÃO INFORMADO'}</strong>
     {isRefund&&<span className="meg-t10-expense-refund-tag">ESTORNO</span>}
     <dl>
      <div><dt>Tipo</dt><dd>{isIncome?'Receita':'Despesa'}</dd></div>
      <div><dt>Categoria</dt><dd>{chosenCategory?.name??'Não selecionada'}</dd></div>
      {!isIncome&&<div><dt>Modalidade</dt><dd>{isBenefit?'Alimentação':isCredit?'Crédito':'À vista'}</dd></div>}
      {showSettlementAccount&&<div><dt>{isIncome?'Conta de entrada':'Conta de saída'}</dt><dd>{nameOf(accounts,draft.accountId)}</dd></div>}
      {!isCredit&&<div><dt>{isIncome?'Recebimento':'Pagamento'}</dt><dd>{nameOf(visibleMethods,draft.paymentMethodId)}</dd></div>}
      <div><dt>Data</dt><dd>{dateBR(draft.date)}</dd></div>
      <div><dt>{isIncome?'Status':'Status solicitado'}</dt><dd>{isBenefit?'Pago':isIncome?'Recebida':isCredit?'Pendente':draft.requestedStatus==='paid'?'Paga':'Pendente'}</dd></div>
      {isCredit&&<div><dt>Cartão / parcelas</dt><dd>{nameOf(cards,draft.creditCardId)} · {draft.installmentsInput||'1'}x</dd></div>}
      {isCredit&&selectedCard&&<div><dt>Fecha / vence</dt><dd>{selectedCard.closingDay||'?' } / {selectedCard.dueDay||'?'}</dd></div>}
     </dl>
     <div className="meg-t10-expense-summary-footer"><Icon name="gift"/> {historicalRestricted?'Homologação local isolada. Campos protegidos não serão alterados.':readOnlyRealData?'Dados reais consultados. Gravações financeiras indisponíveis.':isBenefit?(isEdit?'Homologação isolada. A edição é confirmada pela API.':'Homologação isolada. O consumo é confirmado pela API.'):isIncome?'Homologação isolada. A entrada é confirmada pela API.':'Prévia fictícia, sem operações financeiras.'}</div>
    </aside>
   </div>
   <footer className={'meg-t10-expense-footer'+(isEdit&&onRequestArchive?' has-archive':'')}>
    {isEdit&&onRequestArchive&&<button type="button" className="meg-t10-expense-footer-archive" disabled={!archiveEnabled||readOnlyRealData}
     onClick={()=>{if(archiveEnabled&&!readOnlyRealData&&window.confirm('Excluir o lançamento original da consulta ativa? Ele será arquivado com histórico preservado. Alterações não salvas serão descartadas.'))onRequestArchive();}}>Excluir lançamento</button>}
    <button type="button" className="meg-t10-expense-footer-back" onClick={onBack}><Icon name="chevronLeft"/> Voltar</button>
    <button type="button" className="meg-t10-expense-footer-save"
     aria-label={isEdit?'Salvar alterações':'Salvar lançamento'}
     title={readOnlyRealData?'Somente leitura: salvamento indisponível':isEdit?'Salvar alterações no QA isolado':'Salvar lançamento'}
     disabled={!canSave} onClick={()=>onRequestSave?.({...draft,amountInput:requestedAmount??''})}>
     <Icon name="plus"/> {isEdit?'Salvar alterações':'Salvar lançamento'}
    </button>
   </footer>
   {categoryPicker&&<div className="meg-t10-expense-suboverlay"><section className="meg-t10-expense-subdialog" role="dialog" aria-modal="true" aria-label="Todas as categorias">
    <header><h3>Selecionar categoria</h3><button type="button" aria-label="Fechar categorias" onClick={()=>setCategoryPicker(false)}>×</button></header>
    <label className="meg-t10-category-search-label">Buscar categoria ou grupo<input ref={categorySearch} type="search" autoComplete="off" value={categoryQuery} onChange={e=>{setCategoryQuery(e.target.value);setCategoryPage(0);}} placeholder="Ex.: saúde, transporte..." onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&categoryMatches.length===1){e.preventDefault();chooseCategory(categoryMatches[0].id);}}}/></label>
    <p className="meg-t10-category-results" role="status" aria-live="polite">{categoryMatches.length===0?'Nenhuma categoria encontrada.':categoryMatches.length+' categoria(s) encontrada(s).'}</p>
    <div className="meg-t10-expense-category-grid meg-t10-category-search-grid">{categoryMatches.slice(categoryWindow.start,categoryWindow.end).map(c=><button key={c.id} type="button" aria-pressed={draft.categoryId===c.id} onClick={()=>chooseCategory(c.id)}><CategoryGlyph name={c.name}/>{c.name}</button>)}</div>
    <footer><button type="button" disabled={categoryWindow.page===0} onClick={()=>setCategoryPage(categoryWindow.page-1)}>Anterior</button><span>{categoryWindow.page+1} / {categoryWindow.pages}</span><button type="button" disabled={categoryWindow.page+1>=categoryWindow.pages} onClick={()=>setCategoryPage(categoryWindow.page+1)}>Próximo</button></footer>
   </section></div>}
   {parcelModal&&<div className="meg-t10-expense-suboverlay"><section className="meg-t10-expense-subdialog" role="dialog" aria-modal="true" aria-label="Mostrar parcelamento">
    <header><h3><Icon name="calendar"/> Parcelamento do cartão</h3><button type="button" aria-label="Fechar parcelamento" onClick={()=>setParcelModal(false)}>×</button></header>
    {currentSchedule&&activeSchedule?<div className="meg-t10-expense-schedule-list"><p>Vencimentos e competências devolvidos pelo domínio financeiro.</p>{activeSchedule.rows.map(r=><div key={r.sequence}><strong>{r.sequence}ª parcela</strong><span>Vence {dateBR(r.dueDate)}</span><span>{r.statementMonth?<>Fatura {r.statementMonth} / Competência {r.competence}</>:r.competence}</span><b>{fmt.format(Number(r.amountDecimal))}</b></div>)}</div>:
    <p className="meg-t10-expense-schedule-unavailable">A programação de vencimentos ainda não foi fornecida pela camada financeira canônica para este cartão, valor e data. Nenhuma parcela ou data será estimada pela tela.</p>}
    <footer><button type="button" onClick={()=>setParcelModal(false)}>Fechar</button></footer>
   </section></div>}
  </section>
 </div>;
}