import {CreditReversalQa} from './CreditReversalQa';
import {pendingQaCreditReversalForUser,recoverStage10QaCreditReversal,stage10CreditReversalQaEnabled,submitStage10QaCreditReversal} from './stage10-qa-credit-reversal-client';
import type {ReversalTarget as CreditReversalTarget,ReversalFields as CreditReversalFields} from './stage10-qa-credit-reversal-contract';
import type {ReversalResult as CreditReversalResult} from './stage10-qa-credit-durable-reversal';
import {pendingQaBenefitReversalForUser,recoverStage10QaBenefitReversal,stage10BenefitReversalQaEnabled,submitStage10QaBenefitReversal} from './stage10-qa-benefit-reversal-client';
import {BenefitReversalQa} from './BenefitReversalQa';
import type {ReversalTarget,ReversalFields} from './stage10-qa-benefit-reversal-contract';
import type {ReversalResult} from './stage10-qa-benefit-durable-reversal';
import {eligibleQaArchive} from './stage10-qa-archive-contract';
import {stage10ArchiveEnabled,pendingQaArchiveForUser,submitStage10QaArchive,recoverStage10QaArchive} from './stage10-qa-archive-client';
import {incomeEditDraft,incomeEditFields} from './stage10-qa-income-edit-contract';
import {stage10IncomeEditEnabled,pendingQaIncomeEditForUser,submitStage10QaIncomeEdit,recoverStage10QaIncomeEdit} from './stage10-qa-income-edit-client';
import {qaEditReservationKey} from './stage10-qa-mutation-reservation';
import {qaCreateReservationKey} from './stage10-qa-create-reservation-key';
import {pendingQaBenefitEditForUser,recoverStage10QaBenefitEdit,stage10BenefitEditQaEnabled,loadStage10QaBenefitEditSnapshot,submitStage10QaBenefitEdit} from './stage10-qa-benefit-edit-client';
import {eligibleBenefitEdit,benefitEditorDraft,benefitEditorRequest} from './stage10-qa-benefit-editor-contract';
import type {BenefitEditSnapshot} from './stage10-qa-benefit-edit-contract';
import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {stage10QaEditNeedsReadback,STAGE10_QA_EDIT_READBACK_NOTICE} from './stage10-qa-edit-ack-policy';
import type {LaunchPeriod} from '../launches/period-scope';
import {OperationalLaunches,type PrismReadData,type PrismReadOnlyCallbacks} from '../launches/OperationalLaunches';
import type {QaLaunchTarget} from '../stage10/LaunchActionsQa';
import {ExpenseForm,EMPTY_EXPENSE_DRAFT,type ExpenseCatalogs,type ExpenseDraft} from '../stage10/ExpenseForm';
import type {HistoricalExpenseEditPayload} from './HistoricalExpenseWorkbenchEditor';
import {PrismLaunchChoice,PrismCloseGlyph} from './PrismLaunchChoice';
import {suggestionsFromCanonicalHistory,descriptionSuggestionsFromCanonicalHistory} from '../stage10/autocomplete-history';
import {readQaCreditSuggestions} from './stage10-qa-credit-autocomplete-client';
import {mergeExpenseSuggestions} from './stage10-qa-credit-autocomplete-contract';
import {readAuthorizedHistory} from '../launches/authorized-history';
import {financeClient} from '../../app/finance-client';
import {authenticatedRequest,readSession} from '../../app/auth-client';
import {pendingQaEditForUser,withQaDurableEdit,recoverQaDurableEdit} from './stage10-qa-durable-edit';
import {pendingQaCardEditForUser,recoverStage10QaCardEdit,stage10CreditEditQaEnabled,submitStage10QaCardEdit} from './stage10-qa-credit-edit-client';
import {CreditEditQa} from './CreditEditQa';
import type {CardEditSelection} from './stage10-qa-credit-editor-contract';
import type {QaCardEditTarget,QaCardEditChanges,QaCardEditResult} from './stage10-qa-credit-durable-edit';
import {editReadbackPath} from './stage10-qa-edit-readback-contract';
import {stage10LocalQaWriteOptIn,approvedQaCatalogs,toQaMonetaryExpense} from './stage10-qa-monetary-create';
import {createStage10QaExpenseWithDurableReadback,pendingQaCreateForUser,recoverStage10QaCreateWithoutPayload} from './stage10-qa-durable-create';
import {brlFromCanonicalExpense,brlSignedDecimal} from '../stage10/brl-money-mask';
import {loadQaCreditSchedule,type CreditScheduleQuery} from './stage10-qa-credit-preview-client';
import {pendingQaCreditForUser,recoverStage10QaCreditWithoutPayload,createStage10QaCreditWithDurableReadback,stage10CreditFormQaEnabled} from './stage10-qa-credit-create-client';
import {pendingQaBenefitForUser,recoverStage10QaBenefitWithoutPayload,createStage10QaBenefitWithDurableReadback,stage10BenefitFormQaEnabled} from './stage10-qa-benefit-create-client';
import {isVerocard,toQaBenefitConsumption,submitBenefitWithConfirmation,type BenefitBinding} from './stage10-qa-benefit-form-contract';
import {toQaCreditPurchase,submitCreditWithConfirmation} from './stage10-qa-credit-form-contract';
import prismCssText from '../stage08-qa/prism-type-pilot.css?inline';
import '../launches/new-launch.css';
import '../launches/launch-type-picker.css';
import './unified-qa.css';

/**
 * Etapa 10: composição Prism em sessão AUTENTICADA da Web operacional.
 * Fonte: OperationalLaunches, cujo histórico e totais vêm da API canônica.
 * Nenhuma fixture, simulação de sessão, override de fetch ou writer.
 * A rota da API e o banco não são alterados por este componente.
 */
type Overlay='choice'|'expense'|'income'|'edit'|'card-edit'|'benefit-edit'|'income-edit'|'benefit-reversal'|'credit-reversal'|null;
type CardEditorContext={userId:string;workspaceId:string;selection:CardEditSelection;catalogs:ExpenseCatalogs};
type Props={
 userId:string;userName:string;onHome:()=>void;
 periodMonth?:string;onPeriodChange?:(month:string)=>void;
 periodSelection?:LaunchPeriod;onPeriodSelectionChange?:(period:LaunchPeriod)=>void;
 globalSearch?:{query:string;revision:number};
 initialNew?:boolean;onInitialNewConsumed?:()=>void;
};

function catalogsFromRealRead(data:PrismReadData):ExpenseCatalogs{
 return {
  categories:data.categories.map(category=>({
   id:category.id,name:category.name,active:category.isActive,group:category.group??undefined,
  })),
  accounts:data.accounts.flatMap(account=>{
   const kind=account.type==='checking'?'monetary':
    account.type.trim().toLowerCase()==='benefit'?'benefit':
    account.type==='investment'?'investment':null;
   // Unknown types are excluded instead of assigning an invented scope.
   return kind?[{id:account.id,name:account.name,active:account.isActive,kind}]:[];
  }),
  paymentMethods:data.methods.map(method=>({
   id:method.id,name:method.name,active:method.isActive,
   kind:method.type==='credit'?'credit':method.type==='benefit'?'benefit':'ordinary',
  })),
  // These are real CreditCard catalog entries, never benefit/prepaid cards.
  creditCards:data.cards.map(card=>({
   id:card.id,name:card.name,active:card.isActive,
   closingDay:card.closingDay,dueDay:card.dueDay,
   issuer:card.issuer,brand:card.brand,lastFour:card.lastFour,
  })),
 };
}

/** Adapt DTO to the APPROVED editor. Only explicit catalog IDs are retained. */
function existingExpenseDraft(
 data:PrismReadData,catalogs:ExpenseCatalogs,eventId:string,
):ExpenseDraft|null{
 const event=data.events.find(row=>row.id===eventId);
 if(!event||event.type!=='expense'||!['paid','planned'].includes(event.status))return null;
 const unassignedPending=event.status==='planned'&&event.accountId===null&&event.legacyTransactionId===event.id&&event.sourcePayload?.id===event.id&&event.sourcePayload?.__megStage10QaSource==='web-monetary-create-v1'&&event.sourcePayload?.financialAccountId===null&&Number(event.signedAmount)<0;
 if(!unassignedPending&&(!event.accountId||!catalogs.accounts.some(account=>account.id===event.accountId&&account.kind==='monetary')))return null;
 const method=event.paymentMethodId?data.methods.find(item=>item.id===event.paymentMethodId):undefined;
 if(method?.type==='credit'||method?.type==='benefit')return null;
 // API: amount is absolute; signedAmount preserves the stored refund direction.
 const cents=brlFromCanonicalExpense(event.amount,event.signedAmount);
 if(!cents)return null;
 const amountInput=brlSignedDecimal(cents);
 if(!amountInput)return null;
 const validCategory=event.categoryId&&catalogs.categories.some(item=>item.id===event.categoryId);
 const validMethod=event.paymentMethodId&&catalogs.paymentMethods.some(item=>item.id===event.paymentMethodId);
 return {
  ...EMPTY_EXPENSE_DRAFT,
  description:event.description,
  notes:event.notes??'',
  categoryId:validCategory?event.categoryId!:'',
  accountId:event.accountId??'',
  paymentMethodId:validMethod?event.paymentMethodId!:'',
  date:event.date.slice(0,10),
  amountInput,
  requestedStatus:event.status==='paid'?'paid':'planned',
 };
}

export default function PrismOperationalLaunches({
 userId,userName,onHome,periodMonth,onPeriodChange,periodSelection,onPeriodSelectionChange,globalSearch,initialNew=false,onInitialNewConsumed,
}:Props){
 const [readData,setReadData]=useState<PrismReadData|null>(null);
 const readDataRef=useRef<PrismReadData|null>(null);
 const [overlay,setOverlay]=useState<Overlay>(null);
 const [editId,setEditId]=useState<string|null>(null);
 const [notice,setNotice]=useState('');
 const [qaWriteReady,setQaWriteReady]=useState(false);
 const [incomeGate,setIncomeGate]=useState<{workspaceId:string;methodIds:string[]}|null>(null);
 const [archiveWorkspace,setArchiveWorkspace]=useState<string|null>(null);
 const [recommendationWorkspace,setRecommendationWorkspace]=useState<{userId:string;workspaceId:string}|null>(null);
 const [incomeEditReady,setIncomeEditReady]=useState(false);
 const [incomeEditWorkspace,setIncomeEditWorkspace]=useState<string|null>(null);
 const [benefitBinding,setBenefitBinding]=useState<BenefitBinding|null>(null);
 const [benefitRecoveryWorkspace,setBenefitRecoveryWorkspace]=useState<string|null>(null);
 const [benefitEditReady,setBenefitEditReady]=useState(false);
 const [benefitEditWorkspace,setBenefitEditWorkspace]=useState<string|null>(null);
 const [benefitReversalWorkspace,setBenefitReversalWorkspace]=useState<string|null>(null);
 const [benefitReversalReady,setBenefitReversalReady]=useState(false);
 const [reversalSelection,setReversalSelection]=useState<{userId:string;workspaceId:string;sourceEventId:string}|null>(null);
 const reversalSelectionRef=useRef(reversalSelection);reversalSelectionRef.current=reversalSelection;
 const [benefitSnapshot,setBenefitSnapshot]=useState<BenefitEditSnapshot|null>(null);
 const benefitLoadRef=useRef<AbortController|null>(null);
 const benefitEditGateRef=useRef<{enabled:boolean;binding:BenefitBinding|null;catalogs:ExpenseCatalogs|null}>({enabled:false,binding:null,catalogs:null});
 const benefitSnapshotRef=useRef<BenefitEditSnapshot|null>(null);
 benefitSnapshotRef.current=benefitSnapshot;
 const [creditPreviewWorkspace,setCreditPreviewWorkspace]=useState<string|null>(null);
 const [creditHistoryReady,setCreditHistoryReady]=useState(false);
 const [creditEditReady,setCreditEditReady]=useState(false);
 const [creditReversalReady,setCreditReversalReady]=useState(false);
 const [creditReversalWorkspace,setCreditReversalWorkspace]=useState<string|null>(null);
 const [creditReversalCard,setCreditReversalCard]=useState<{cardId:string;cardName:string}|null>(null);
 const [cardEditor,setCardEditor]=useState<CardEditorContext|null>(null);
 const cardEditorRef=useRef<CardEditorContext|null>(null);
 cardEditorRef.current=cardEditor;
 const creditEditGateRef=useRef({enabled:false,workspaceId:null as string|null});
 const creditEditEnabled=qaWriteReady&&creditEditReady&&Boolean(creditPreviewWorkspace)&&stage10CreditEditQaEnabled();
 creditEditGateRef.current={enabled:creditEditEnabled,workspaceId:creditPreviewWorkspace};
 const creditReversalEnabled=qaWriteReady&&creditReversalReady&&Boolean(creditReversalWorkspace)&&stage10CreditReversalQaEnabled();
 const creditReversalGateRef=useRef({enabled:creditReversalEnabled,workspaceId:creditReversalWorkspace});
 creditReversalGateRef.current={enabled:creditReversalEnabled,workspaceId:creditReversalWorkspace};
 const creditFormDraft=useRef<ExpenseDraft|null>(null);
 const captureCreditDraft=useCallback((draft:ExpenseDraft)=>{creditFormDraft.current=draft;},[]);
 const creditContext=useRef({userId,overlay,workspace:creditPreviewWorkspace,ready:creditHistoryReady});
 creditContext.current={userId,overlay,workspace:creditPreviewWorkspace,ready:creditHistoryReady};
 const loadCreditSchedule=useCallback((query:CreditScheduleQuery,signal:AbortSignal)=>{
  if(!creditPreviewWorkspace)throw new Error('QA_CREDIT_PREVIEW_DISABLED');
  return loadQaCreditSchedule(creditPreviewWorkspace,query,signal);
 },[creditPreviewWorkspace]);
 // Estabiliza onNew entre mudanças do gate. O efeito de leitura não pode
 // reiniciar e desmontar o modal por mudança de identidade do callback.
 const qaWriteReadyRef=useRef(false);
 qaWriteReadyRef.current=qaWriteReady;
 const [historicalWorkbenchReady,setHistoricalWorkbenchReady]=useState(false);
 const [qaSaving,setQaSaving]=useState(false);
 const [reservationRevision,setReservationRevision]=useState(0);
 const [externalRefreshUser,setExternalRefreshUser]=useState<string|null>(null);
 useEffect(()=>{
  const onStorage=(e:StorageEvent)=>{
   if(e.key===null||e.key===qaEditReservationKey(userId)||e.key===qaCreateReservationKey(userId)){
    setReservationRevision(v=>v+1);
    // A released reservation is not proof of commit: reread the canonical history only.
    if(e.key!==null&&e.oldValue!==null&&e.newValue===null)setExternalRefreshUser(userId);
   }
  };
  window.addEventListener('storage',onStorage);
  return()=>window.removeEventListener('storage',onStorage);
 },[userId]);
 const benefitMutationPending=pendingQaBenefitForUser(userId)||pendingQaBenefitEditForUser(userId)||pendingQaBenefitReversalForUser(userId);
 const [qaEditBlocked,setQaEditBlocked]=useState(false);
 const [writeRefreshRevision,setWriteRefreshRevision]=useState(0);
 const qaSavingRef=useRef(false);
 useEffect(()=>{
  if(externalRefreshUser!==userId||overlay!==null||qaSaving||qaSavingRef.current||
   readSession()?.user?.id!==userId||pendingQaEditForUser(userId)||pendingQaCreateForUser(userId))return;
  setExternalRefreshUser(null);
  setWriteRefreshRevision(v=>v+1);
 },[externalRefreshUser,userId,overlay,qaSaving,reservationRevision]);
 const recoveryForUserRef=useRef<string|null>(null);
 const lastEditRef=useRef<{fingerprint:string;operationId:string}|null>(null);

 useEffect(()=>{
  const root=document.documentElement;
  const previousTypography=root.dataset.megTypographyPilot;
  const previousPrism=root.dataset.megPrismUi;
  root.dataset.megTypographyPilot='true';
  root.dataset.megPrismUi='true';
  const style=document.createElement('style');
  style.dataset.megPrismStyle='operational-readonly';
  style.textContent=prismCssText;
  document.head.appendChild(style);
  return ()=>{
   style.remove();
   if(previousTypography===undefined)delete root.dataset.megTypographyPilot;
   else root.dataset.megTypographyPilot=previousTypography;
   if(previousPrism===undefined)delete root.dataset.megPrismUi;
   else root.dataset.megPrismUi=previousPrism;
  };
 },[]);

 const catalogs=useMemo(()=>readData
    ? stage10LocalQaWriteOptIn()
      ? (()=>{const base=catalogsFromRealRead(readData),approved=approvedQaCatalogs(readData);return {...base,...approved,
       accounts:[...approved.accounts,...base.accounts.filter(a=>a.kind==='benefit')],
       paymentMethods:approved.paymentMethods.map(m=>isVerocard(m.name)?{...m,kind:'benefit' as const}:m)};})()
      : catalogsFromRealRead(readData)
    : null,[readData]);
 const benefitEditEnabled=qaWriteReady&&benefitEditReady&&Boolean(benefitBinding)&&stage10BenefitEditQaEnabled();
 benefitEditGateRef.current={enabled:benefitEditEnabled,binding:benefitBinding,catalogs};
 const qaBenefitEditIds=useMemo(()=>new Set(benefitEditEnabled&&readData?readData.events.filter(e=>eligibleBenefitEdit(e,benefitBinding,catalogs)).map(e=>e.id):[]),[benefitEditEnabled,readData,benefitBinding,catalogs]);
 const benefitReversalEnabled=qaWriteReady&&benefitReversalReady&&Boolean(benefitBinding)&&stage10BenefitReversalQaEnabled();
 const qaBenefitReversalIds=useMemo(()=>new Set(benefitReversalEnabled&&readData?readData.events.filter(e=>eligibleBenefitEdit(e,benefitBinding,catalogs)).map(e=>e.id):[]),[benefitReversalEnabled,readData,benefitBinding,catalogs]);
 const reversalGateRef=useRef({enabled:benefitReversalEnabled,workspaceId:benefitReversalWorkspace,ids:qaBenefitReversalIds});
 reversalGateRef.current={enabled:benefitReversalEnabled,workspaceId:benefitReversalWorkspace,ids:qaBenefitReversalIds};
 const benefitContext=useRef({userId,overlay,binding:benefitBinding,catalogs,ready:qaWriteReady});
 benefitContext.current={userId,overlay,binding:benefitBinding,catalogs,ready:qaWriteReady};
 useEffect(()=>{
  setBenefitBinding(null);setBenefitRecoveryWorkspace(null);setBenefitEditReady(false);setBenefitEditWorkspace(null);setBenefitReversalWorkspace(null);setBenefitReversalReady(false);
  setQaWriteReady(false);setArchiveWorkspace(null);setRecommendationWorkspace(null);setIncomeGate(null);setIncomeEditReady(false);setIncomeEditWorkspace(null);setCreditPreviewWorkspace(null);setCreditHistoryReady(false);setCreditEditReady(false);setCreditReversalReady(false);setCreditReversalWorkspace(null);
  if(!readData||!stage10LocalQaWriteOptIn())return;
  let cancelled=false;
  void authenticatedRequest<{protocol:string;allowed:boolean;incomeSupported?:boolean;archiveSupported?:boolean;incomeEditSupported?:boolean;incomeEditReadbackSupported?:boolean;creditPreviewSupported?:boolean;creditHistorySupported?:boolean;creditEditSupported?:boolean;creditReversalSupported?:boolean;creditReversalReadbackSupported?:boolean;workspaceId?:string;incomePaymentMethodIds?:string[];benefitSupported?:boolean;benefitReadbackSupported?:boolean;benefitEditSupported?:boolean;benefitEditReadbackSupported?:boolean;benefitReversalReadbackSupported?:boolean;benefitReversalSupported?:boolean;benefitBinding?:{accountId:string;paymentMethodId:string}|null}>('/app-state/stage10-qa-write-gate',{cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false})
   .then(result=>{if(!cancelled){
    const ready=result.protocol==='meg-stage10-qa-transactional-mirror-v1'&&result.allowed===true;
    if(readSession()?.user?.id!==userId)return;
    setQaWriteReady(ready);
    if(ready&&typeof result.workspaceId==='string'&&result.workspaceId)setRecommendationWorkspace({userId,workspaceId:result.workspaceId});
    if(ready&&result.archiveSupported===true&&result.workspaceId)setArchiveWorkspace(result.workspaceId);
    setIncomeEditReady(ready&&result.incomeEditSupported===true);
    if(ready&&result.incomeEditReadbackSupported===true&&result.workspaceId)setIncomeEditWorkspace(result.workspaceId);
    setBenefitEditReady(ready&&result.benefitEditSupported===true);
    setBenefitReversalReady(ready&&result.benefitReversalSupported===true);
    if(ready&&result.benefitReversalReadbackSupported===true&&result.workspaceId)setBenefitReversalWorkspace(result.workspaceId);
    if(ready&&result.benefitEditReadbackSupported===true&&typeof result.workspaceId==='string'&&result.workspaceId)setBenefitEditWorkspace(result.workspaceId);
    if(ready&&result.benefitReadbackSupported===true&&typeof result.workspaceId==='string'&&result.workspaceId){
     setBenefitRecoveryWorkspace(result.workspaceId);
     const b=result.benefitBinding;
     if(result.benefitSupported===true&&b&&typeof b.accountId==='string'&&b.accountId&&typeof b.paymentMethodId==='string'&&b.paymentMethodId)
      setBenefitBinding({workspaceId:result.workspaceId,accountId:b.accountId,paymentMethodId:b.paymentMethodId});
    }
    setCreditHistoryReady(ready&&result.creditHistorySupported===true);
    setCreditEditReady(ready&&result.creditEditSupported===true);
    setCreditReversalReady(ready&&result.creditReversalSupported===true);
    if(ready&&result.creditReversalReadbackSupported===true&&result.workspaceId)setCreditReversalWorkspace(result.workspaceId);
    if(ready&&result.creditPreviewSupported===true&&typeof result.workspaceId==='string'&&result.workspaceId)
     setCreditPreviewWorkspace(result.workspaceId);
    if(ready&&result.incomeSupported===true&&typeof result.workspaceId==='string'&&result.workspaceId&&
      Array.isArray(result.incomePaymentMethodIds)&&result.incomePaymentMethodIds.length===3&&
      new Set(result.incomePaymentMethodIds).size===3&&result.incomePaymentMethodIds.every(id=>typeof id==='string'&&id))
     setIncomeGate({workspaceId:result.workspaceId,methodIds:result.incomePaymentMethodIds});
   }})
   .catch(()=>{if(!cancelled)setQaWriteReady(false);});
  return()=>{cancelled=true;};
 },[readData,userId]);
 useEffect(()=>{
  setHistoricalWorkbenchReady(false);
  if(!readData||import.meta.env.VITE_STAGE10_EDIT_WORKBENCH!=='true')return;
  let cancelled=false;
  void authenticatedRequest<{allowed:boolean;protocol:string}>(
   '/finance/stage10-historical-write-gate',{cache:'no-store'}
  ).then(gate=>{
   if(!cancelled)setHistoricalWorkbenchReady(gate.allowed===true&&
    gate.protocol==='stage10-historical-monetary-edit-v1');
  }).catch(()=>{if(!cancelled)setHistoricalWorkbenchReady(false);});
  return()=>{cancelled=true;};
 },[readData,userId]);
 // PT90: após reload, reconciliar somente por identidade/recibo canônico.
 // Nenhum payload fica em localStorage e nenhuma tentativa POST é iniciada.
 useEffect(()=>{
  if(!qaWriteReady||!readData||qaSavingRef.current||recoveryForUserRef.current===userId)return;
  if(!pendingQaCreateForUser(userId))return;
  const benefitReservation=pendingQaBenefitForUser(userId);
  const creditReservation=pendingQaCreditForUser(userId);
  if((benefitReservation&&!benefitRecoveryWorkspace)||(creditReservation&&!creditPreviewWorkspace)){
   setNotice('Operação anterior reservada. Aguarde a autorização do domínio para conferir sem novo POST.');return;
  }
  recoveryForUserRef.current=userId;
  let cancelled=false;
  qaSavingRef.current=true;setQaSaving(true);
  setNotice('Verificando lançamento pendente na API QA, sem reenviar dados...');
  const recovery=benefitReservation
    ? recoverStage10QaBenefitWithoutPayload(userId,benefitRecoveryWorkspace)
    : creditReservation
    ? recoverStage10QaCreditWithoutPayload(userId,creditPreviewWorkspace)
    : recoverStage10QaCreateWithoutPayload(userId);
  void recovery.then(state=>{
    if(cancelled)return;
    if(state.phase==='confirmed'){
      setOverlay(null);setWriteRefreshRevision(v=>v+1);
      setNotice(benefitReservation?'Consumo anterior confirmado pelo recibo e ledger, sem novo POST.':creditReservation?'Compra anterior confirmada pelo recibo e pelas parcelas armazenadas, sem novo POST.':'Operação anterior confirmada por recibo e histórico canônico, sem novo POST ou reentrada dos campos.');
    }else if(state.phase==='pending'){
      setNotice(benefitReservation?'Consumo anterior pendente ('+state.reason+'). Identidade preservada, sem novo POST.':creditReservation?'Compra anterior pendente ('+state.reason+'). Identidade preservada, sem novo POST.':'Operação anterior ainda pendente ('+state.reason+'). Identidade preservada. Só é permitido reenviar os dados originais, com a mesma chave.');
    }else if(state.phase==='blocked'){
      setNotice('Recuperação segura bloqueada ('+state.reason+'). Não criar outra operação até conciliação.');
    }
  }).catch(()=>{
    if(!cancelled)setNotice('Não foi possível verificar a operação pendente. Não gere outra identidade.');
  }).finally(()=>{
    qaSavingRef.current=false;
    setQaSaving(false);
  });
  return()=>{cancelled=true;};
 },[qaWriteReady,readData,userId,creditPreviewWorkspace,benefitRecoveryWorkspace]);
 // Read-only recovery: exact receipt, audit and event; no PATCH and no new identity.
 useEffect(()=>{
  if((!qaWriteReady&&!historicalWorkbenchReady)||qaSavingRef.current||
    !pendingQaEditForUser(userId)||pendingQaCreateForUser(userId))return;
  let cancelled=false;
  const creditReversalReservation=pendingQaCreditReversalForUser(userId);
  if(creditReversalReservation&&(!qaWriteReady||!creditReversalWorkspace))return;
  const reversalReservation=pendingQaBenefitReversalForUser(userId);
  if(reversalReservation&&(!qaWriteReady||!benefitReversalWorkspace))return;
  const benefitReservation=pendingQaBenefitEditForUser(userId);
  if(benefitReservation&&(!qaWriteReady||!benefitEditWorkspace))return;
  const cardReservation=pendingQaCardEditForUser(userId);
  if(cardReservation&&(!qaWriteReady||!creditPreviewWorkspace))return;
  const archiveReservation=pendingQaArchiveForUser(userId);
  if(archiveReservation&&!archiveWorkspace)return;
  const incomeReservation=pendingQaIncomeEditForUser(userId);
  if(incomeReservation&&!incomeEditWorkspace)return;
  const recovery=creditReversalReservation
   ?recoverStage10QaCreditReversal(userId,creditReversalWorkspace).then(r=>r.phase==='rejected'?'blocked':r.phase)
   :reversalReservation
   ?recoverStage10QaBenefitReversal(userId,benefitReversalWorkspace).then(r=>r.phase==='rejected'?'blocked':r.phase)
   :benefitReservation
   ?recoverStage10QaBenefitEdit(userId,benefitEditWorkspace).then(r=>r.phase==='rejected'?'blocked':r.phase)
   :archiveReservation
   ?recoverStage10QaArchive(userId,archiveWorkspace!)
   :incomeReservation
   ?recoverStage10QaIncomeEdit(userId,incomeEditWorkspace!)
   :cardReservation
   ?recoverStage10QaCardEdit(userId,creditPreviewWorkspace).then(r=>r.phase==='rejected'?'blocked':r.phase)
   :recoverQaDurableEdit(userId,()=>readSession()?.user?.id===userId,async(intent)=>{
   if(!intent.readback)return {status:'blocked'};
   if(intent.readback.kind==='monetary'?!qaWriteReady:!historicalWorkbenchReady)return {status:'pending'};
   return authenticatedRequest<unknown>(editReadbackPath(intent.eventId,intent.operationId,intent.readback),{cache:'no-store'});
  });
  void recovery.then(result=>{
   if(cancelled||readSession()?.user?.id!==userId)return;
   if(result==='confirmed'){
    lastEditRef.current=null;setQaEditBlocked(false);setOverlay(value=>value==='edit'||value==='benefit-edit'||value==='income-edit'||value==='benefit-reversal'||value==='credit-reversal'?null:value);
    if(benefitReservation)setBenefitSnapshot(null);
    if(reversalReservation)setReversalSelection(null);
    if(creditReversalReservation){setCardEditor(null);setCreditReversalCard(null);}
    setEditId(null);setWriteRefreshRevision(v=>v+1);
    setNotice((reversalReservation||creditReversalReservation)?'Estorno anterior confirmado pelo recibo, sem novo POST.':'Edição anterior confirmada pelo recibo e histórico canônico, sem reenviar dados.');
   }else if(result==='blocked'||result==='pending'){
    setQaEditBlocked(true);setNotice(STAGE10_QA_EDIT_READBACK_NOTICE);
   }
  }).catch(()=>{
   if(!cancelled&&readSession()?.user?.id===userId){
    setQaEditBlocked(true);setNotice(STAGE10_QA_EDIT_READBACK_NOTICE);
   }
  });
  return()=>{cancelled=true;};
 },[qaWriteReady,historicalWorkbenchReady,userId,editId,creditPreviewWorkspace,benefitEditWorkspace,incomeEditWorkspace,archiveWorkspace,benefitReversalWorkspace,creditReversalWorkspace]);
 const editQaExpense=useCallback(async(draft:ExpenseDraft)=>{
  if(!qaWriteReady||!catalogs||!editId||qaSavingRef.current||qaEditBlocked||pendingQaBenefitEditForUser(userId)||pendingQaBenefitForUser(userId)||pendingQaEditForUser(userId)||pendingQaCreateForUser(userId))return;
  const current=readDataRef.current?.events.find(item=>item.id===editId);
  if(!current||current.legacyTransactionId!==current.id
    ||current.sourcePayload?.__megStage10QaSource!=='web-monetary-create-v1'
    ||!current.updatedAt){
    setNotice('Edição QA permitida somente para lançamentos criados na Web QA e identificados por ID.');
    return;
  }
  let requestIssued=false;
  try{
   const payload=toQaMonetaryExpense(draft,catalogs);
   // Defesa adicional antes de qualquer PATCH: mesmas restrições da API QA.
   if((payload.accountId??null)!==(current.accountId??null)||payload.date!==current.date.slice(0,10)||payload.status!==current.status){
    setNotice('Conta, data e situação são protegidas nesta edição. Nenhuma alteração foi enviada.');return;
   }
   const fingerprint=JSON.stringify({id:editId,payload,updatedAt:current.updatedAt});
   if(!lastEditRef.current||lastEditRef.current.fingerprint!==fingerprint){
     lastEditRef.current={fingerprint,operationId:globalThis.crypto.randomUUID()};
   }
   const operationId=lastEditRef.current.operationId;
   qaSavingRef.current=true;setQaSaving(true);setNotice('');
   const gate=await authenticatedRequest<{
     protocol:string;allowed:boolean;editSupported:boolean;revision:number|null;
   }>('/app-state/stage10-qa-write-gate',{cache:'no-store'});
   if(!gate.allowed||!gate.editSupported||gate.revision===null||!Number.isSafeInteger(gate.revision)
     ||gate.protocol!=='meg-stage10-qa-transactional-mirror-v1')
     throw new Error('STAGE10_QA_GATE_NAO_AUTORIZADO');
   const request={
     description:payload.description,date:payload.date,status:payload.status,
     amount:payload.amount,accountId:payload.accountId??null,
     categoryId:payload.categoryId,paymentMethodId:payload.paymentMethodId,
     notes:payload.notes??'',expectedUpdatedAt:current.updatedAt,
     expectedRevision:gate.revision,operationId,
   };
   await withQaDurableEdit(userId,editId,operationId,request,
    ()=>readSession()?.user?.id===userId,async()=>{
     requestIssued=true;
     const saved=await financeClient.updateStage10QaMonetaryExpense(editId,request);
     if(!saved?.id||saved.id!==editId||saved.legacyTransactionId!==editId
       ||saved.revision!==request.expectedRevision+1
       ||typeof saved.updatedAt!=='string'||!Number.isFinite(Date.parse(saved.updatedAt))){
       throw new Error('STAGE10_QA_EDICAO_SEM_CONFIRMACAO');
     }
     return saved;
    },error=>stage10QaEditNeedsReadback(error,requestIssued),{kind:'monetary',legacyTransactionId:editId});
   lastEditRef.current=null;
   setOverlay(null);setEditId(null);setWriteRefreshRevision(v=>v+1);
   setNotice('Alterações confirmadas na base financeira QA.');
  }catch(error){
   if(stage10QaEditNeedsReadback(error,requestIssued)){
    setQaEditBlocked(true);
    setNotice(STAGE10_QA_EDIT_READBACK_NOTICE);
   }else if(pendingQaEditForUser(userId)){
    setQaEditBlocked(true);
    setNotice(STAGE10_QA_EDIT_READBACK_NOTICE);
   }else{
    setNotice(error instanceof Error?error.message:'Falha na edição QA. Nenhum dado foi confirmado.');
   }
  }finally{qaSavingRef.current=false;setQaSaving(false);}
 },[qaWriteReady,catalogs,editId,qaEditBlocked,userId]);

 const saveHistoricalWorkbenchExpense=useCallback(async(next:HistoricalExpenseEditPayload)=>{
  if(!historicalWorkbenchReady||!editId||qaSavingRef.current||qaEditBlocked||pendingQaEditForUser(userId)||pendingQaCreateForUser(userId)){
   throw new Error('Edição histórica ainda não autorizada pela API local.');
  }
  const current=readDataRef.current?.events.find(item=>item.id===editId);
  if(!current||!current.legacyTransactionId||!current.updatedAt||
   current.type!=='expense'||!['paid','planned'].includes(current.status)||
   !current.accountId||!current.account||
   !['checking','savings','cash'].includes(current.account.type)){
   throw new Error('Este lançamento exige um editor financeiro específico.');
  }
  const fingerprint=JSON.stringify({id:editId,updatedAt:current.updatedAt,...next});
  if(!lastEditRef.current||lastEditRef.current.fingerprint!==fingerprint){
   if(!globalThis.crypto?.randomUUID)throw new Error('Identificador seguro indisponível.');
   lastEditRef.current={fingerprint,operationId:globalThis.crypto.randomUUID()};
  }
  const operationId=lastEditRef.current.operationId;
  qaSavingRef.current=true;setQaSaving(true);
  let requestIssued=false;
  try{
   const gate=await authenticatedRequest<{
    allowed:boolean;protocol:string;revision:number;
   }>('/finance/stage10-historical-write-gate',{cache:'no-store'});
   if(!gate.allowed||gate.protocol!=='stage10-historical-monetary-edit-v1'||
    !Number.isSafeInteger(gate.revision))throw new Error('Gate financeiro não autorizado.');
   const request={...next,operationId,
    expectedUpdatedAt:current.updatedAt,expectedRevision:gate.revision};
   await withQaDurableEdit(userId,editId,operationId,request,
    ()=>readSession()?.user?.id===userId,async()=>{
     requestIssued=true;
     const saved=await authenticatedRequest<{
      id:string;legacyTransactionId:string;revision:number;updatedAt:string;
     }>('/finance/events/'+encodeURIComponent(editId)+'/stage10-historical-edit',{
      method:'PATCH',body:JSON.stringify(request),
     });
     if(saved?.id!==editId||saved.legacyTransactionId!==current.legacyTransactionId||
      saved.revision!==gate.revision+1||typeof saved.updatedAt!=='string'||
      !Number.isFinite(Date.parse(saved.updatedAt)))throw new Error('A API não confirmou a edição.');
     return saved;
    },error=>stage10QaEditNeedsReadback(error,requestIssued),{kind:'historical',legacyTransactionId:current.legacyTransactionId});
   lastEditRef.current=null;
   setOverlay(null);setEditId(null);setWriteRefreshRevision(v=>v+1);
   setNotice('Alteração financeira salva e confirmada no banco local de homologação.');
  }catch(error){
   if(stage10QaEditNeedsReadback(error,requestIssued)){
    setQaEditBlocked(true);
    setNotice(STAGE10_QA_EDIT_READBACK_NOTICE);
    return;
   }
   if(pendingQaEditForUser(userId)){
    setQaEditBlocked(true);
    setNotice(STAGE10_QA_EDIT_READBACK_NOTICE);
    return;
   }
   throw error;
  }finally{qaSavingRef.current=false;setQaSaving(false);}
 },[historicalWorkbenchReady,editId,qaEditBlocked,userId]);
 const retryBenefitReadback=useCallback(async()=>{
  if(!qaWriteReady||!benefitRecoveryWorkspace||qaSavingRef.current||readSession()?.user?.id!==userId||!pendingQaBenefitForUser(userId))return;
  qaSavingRef.current=true;setQaSaving(true);
  setNotice('Consultando recibo de benefício, sem novo POST...');
  try{
   const result=await recoverStage10QaBenefitWithoutPayload(userId,benefitRecoveryWorkspace);
   if(readSession()?.user?.id!==userId)return;
   if(result.phase==='confirmed'){
    setOverlay(null);setWriteRefreshRevision(v=>v+1);setNotice('Consumo anterior confirmado pelo recibo e ledger.');
   }else setNotice('Consumo ainda não confirmado. A identidade permanece preservada; não reenvie os dados.');
  }catch{setNotice('Consulta de recibo indisponível. Reserva preservada.');}
  finally{qaSavingRef.current=false;setQaSaving(false);}
 },[qaWriteReady,benefitRecoveryWorkspace,userId]);
 const createQaBenefit=useCallback(async(draft:ExpenseDraft)=>{
  if(!qaWriteReady||!catalogs||!benefitBinding||qaSavingRef.current||!stage10BenefitFormQaEnabled())return;
  if(pendingQaEditForUser(userId)||pendingQaCreateForUser(userId)){setNotice('Operação anterior pendente. Reconcilie antes de registrar novo consumo.');return;}
  try{
   const input=toQaBenefitConsumption(draft,catalogs,benefitBinding),original=JSON.stringify(input);
   const stillCurrent=()=>{
    const c=benefitContext.current;
    if(!stage10BenefitFormQaEnabled()||readSession()?.user?.id!==userId||c.userId!==userId||c.overlay!=='expense'||!c.ready||!c.binding||!c.catalogs||!creditFormDraft.current)return false;
    try{return JSON.stringify(toQaBenefitConsumption(creditFormDraft.current,c.catalogs,c.binding))===original;}catch{return false;}
   };
   qaSavingRef.current=true;setQaSaving(true);
   setNotice('Registrando consumo de benefício com conferência do recibo...');
   const result=await submitBenefitWithConfirmation(input,payload=>createStage10QaBenefitWithDurableReadback(userId,payload),
    payload=>window.confirm('Possível consumo duplicado. Confirma outro consumo?\\n'+payload.description+' | R$ '+payload.amountDecimal.replace('.',',')),stillCurrent);
   if(readSession()?.user?.id!==userId)return;
   if(result.phase==='confirmed'){
    setOverlay(null);setWriteRefreshRevision(v=>v+1);setNotice('Consumo de benefício confirmado pelo recibo e ledger canônicos.');
   }else if(result.phase==='rejected')setNotice(result.code==='INSUFFICIENT_BENEFIT_BALANCE'?'Consumo bloqueado: saldo de benefício insuficiente.':'Consumo não registrado. Duplicidade não confirmada ou nova rejeição da API.');
   else setNotice('Consumo não confirmado ('+('reason' in result?result.reason:result.phase)+'). Não faça outro lançamento antes da conciliação.');
  }catch(error){setNotice('Benefício não confirmado: '+(error instanceof Error?error.message:'erro desconhecido'));}
  finally{qaSavingRef.current=false;setQaSaving(false);}
 },[qaWriteReady,catalogs,benefitBinding,userId]);
 const createQaCredit=useCallback(async(draft:ExpenseDraft)=>{
  if(!qaWriteReady||!catalogs||!creditPreviewWorkspace||!creditHistoryReady||qaSavingRef.current||!stage10CreditFormQaEnabled())return;
  if(pendingQaEditForUser(userId)||pendingQaBenefitForUser(userId)){setNotice('Operação anterior pendente. Reconcilie antes de criar uma compra.');return;}
  try{
   const input=toQaCreditPurchase(draft,catalogs,creditPreviewWorkspace);
   const original=JSON.stringify(input);
   const stillCurrent=()=>{
    const c=creditContext.current;
    if(!stage10CreditFormQaEnabled()||readSession()?.user?.id!==userId||c.userId!==userId||
     c.overlay!=='expense'||c.workspace!==creditPreviewWorkspace||!c.ready||!creditFormDraft.current)return false;
    try{return JSON.stringify(toQaCreditPurchase(creditFormDraft.current,catalogs,creditPreviewWorkspace))===original;}
    catch{return false;}
   };
   qaSavingRef.current=true;setQaSaving(true);
   setNotice('Registrando compra QA com conferência do recibo e parcelas...');
   const result=await submitCreditWithConfirmation(input,payload=>createStage10QaCreditWithDurableReadback(userId,payload),
    (code,payload)=>window.confirm(
     (code==='POSSIBLE_DUPLICATE'?'Possível compra duplicada. Confirma que se trata de outra compra?':'Limite insuficiente. Confirma que a compra foi autorizada pelo emissor mesmo acima do limite?')+
     '\n'+payload.description+' | R$ '+payload.amountDecimal.replace('.',',')+' | '+payload.installments+' parcela(s).'),stillCurrent);
   if(result.phase==='confirmed'){
    setOverlay(null);setWriteRefreshRevision(v=>v+1);
    setNotice('Compra confirmada pelo recibo e parcelas. Consulte o vencimento na grade de lançamentos.');
   }else if(result.phase==='rejected'){
    setNotice(result.code==='CARD_LIMIT_EXCEEDED'?'Compra bloqueada: limite insuficiente.':'Compra não registrada. Confirmação não concedida ou nova rejeição da API.');
   }else{
    setNotice('Compra não confirmada ('+('reason' in result?result.reason:result.phase)+'). Confira a reserva antes de repetir.');
   }
  }catch(error){setNotice('Crédito não confirmado: '+(error instanceof Error?error.message:'erro desconhecido'));}
  finally{qaSavingRef.current=false;setQaSaving(false);}
 },[qaWriteReady,catalogs,creditPreviewWorkspace,creditHistoryReady,userId]);
 const createQaExpense=useCallback(async(draft:ExpenseDraft)=>{
  if(!qaWriteReady||!catalogs||qaSavingRef.current||pendingQaEditForUser(userId)||pendingQaBenefitForUser(userId))return;
  try {
   const payload=toQaMonetaryExpense(draft,catalogs);
   qaSavingRef.current=true;setQaSaving(true);
   setNotice('Registrando operação QA com identidade durável e conferência canônica…');
   const gate=await authenticatedRequest<{protocol:string;allowed:boolean;workspaceId?:string}>('/app-state/stage10-qa-write-gate',{cache:'no-store'});
   if(!gate.allowed||gate.protocol!=='meg-stage10-qa-transactional-mirror-v1'){
    throw new Error('STAGE10_QA_GATE_NAO_AUTORIZADO');
   }
   const unassignedPending=payload.status==='planned'&&!payload.accountId;
   if(unassignedPending&&!gate.workspaceId)throw new Error('STAGE10_QA_PENDING_WORKSPACE_REQUIRED');
   const result=await createStage10QaExpenseWithDurableReadback(payload,userId,unassignedPending?gate.workspaceId:undefined);
   if(result.phase==='confirmed'){
    setOverlay(null);setWriteRefreshRevision(v=>v+1);
    setNotice('Lançamento confirmado na API QA e relido pelo identificador exato no histórico canônico. Identidade de operação liberada.');
   }else if(result.phase==='pending'){
    setNotice('Gravação QA ainda não reconciliada ('+result.reason+'). A operação original foi preservada neste navegador. Não crie outro lançamento: confira o mesmo formulário para retomar com a mesma chave.');
   }else if(result.phase==='blocked'){
    setNotice('Gravação QA bloqueada ('+result.reason+'). Nenhuma nova tentativa foi iniciada sem reconciliação segura.');
   }else{
    setNotice('Gravação QA sem estado final. Não gerar nova operação até revisão.');
   }
  }catch(error){
   setNotice('Confirmação QA não comprovada. Não repita com novos dados até reconciliar a operação pendente. Detalhe: '+
     (error instanceof Error?error.message:'erro desconhecido'));
  }finally{qaSavingRef.current=false;setQaSaving(false);}
 },[qaWriteReady,catalogs,userId]);
 // Full historical suggestions are fetched only after the user types a query.
 // Never label the selected month's records as a complete lifetime snapshot.
 const searchHistorySuggestions=useCallback(async(query:string,signal:AbortSignal,type?:'income'|'expense',modality?:ExpenseDraft['modality'])=>{
  const term=query.trim();
  const assertScope=()=>{if(signal.aborted||readSession()?.user?.id!==userId)throw new Error('AUTOCOMPLETE_SESSION_CHANGED');};
  assertScope();
  if(term.length<2)return [];
  if(term.length>120)throw new Error('A descrição da pesquisa excedeu o limite autorizado.');
  // PostgreSQL in a C locale may not case-fold accented letters in ILIKE.
  // Read the same authenticated endpoint with both letter cases, then apply
  // the existing locale-aware canonical matcher. Never use partial results.
  const cases=[...new Set([term.toLocaleUpperCase('pt-BR'),term.toLocaleLowerCase('pt-BR')])];
  const reads=await Promise.all(cases.map(variant=>readAuthorizedHistory(
   (page,pageSize,requestSignal)=>financeClient.listEvents(page,pageSize,variant,requestSignal),
   signal,
  )));
  assertScope();
  const activeIds=new Set(readDataRef.current?.categories.filter(c=>c.isActive&&(!type||c.type===type)).map(c=>c.id)??[]);
  const eligible=(row:import('../../app/finance-client').FinancialEvent)=> (!type||row.type===type)&&(!modality||activeIds.has(row.categoryId??row.category?.id??''));
  const domain=type==='income'?'income':modality;
  const rank=modality?suggestionsFromCanonicalHistory:descriptionSuggestionsFromCanonicalHistory;
  const merged=reads.flat().filter(eligible);
  const matched=rank(
   {kind:'complete',protocol:'financial-history-v1',items:merged},term,5,domain,
  );
  if(matched.length)return matched;
  // Mixed-case historical accents may not match either database case.
  // Fallback only to the bounded, consistent authenticated snapshot.
  // The server refuses unbounded snapshots; never show incomplete guesses.
  const snapshot=await financeClient.getHistorySnapshot(signal);
  assertScope();
  if(snapshot.kind!=='complete'||snapshot.protocol!=='financial-history-v1'
    ||snapshot.consistency!=='repeatable-read'||snapshot.total>5000
    ||snapshot.items.length!==snapshot.total){
    throw new Error('AUTOCOMPLETE_HISTORY_SNAPSHOT_REQUIRED');
  }
  return rank(
   {kind:'complete',protocol:'financial-history-v1',items:snapshot.items.filter(eligible)},term,5,domain,
  );
 },[userId]);
 const expenseHistory=useCallback(async(query:string,signal:AbortSignal,modality?:ExpenseDraft['modality'])=>{
  const term=query.trim();
  if(!creditHistoryReady||!creditPreviewWorkspace||!stage10LocalQaWriteOptIn())
   return searchHistorySuggestions(term,signal,'expense',modality??'cash');
  if(term.length<2)return [];
  const [events,credits]=await Promise.all([
   searchHistorySuggestions(term,signal,'expense',modality??'cash'),
   readQaCreditSuggestions(userId,creditPreviewWorkspace,term,signal),
  ]);
  if(readSession()?.user?.id!==userId)throw new Error('CREDIT_AUTOCOMPLETE_SESSION_CHANGED');
  return mergeExpenseSuggestions(events,credits,modality==='credit');
 },[searchHistorySuggestions,creditHistoryReady,creditPreviewWorkspace,userId]);
 const editHistory=useCallback((query:string,signal:AbortSignal)=>searchHistorySuggestions(query,signal),[searchHistorySuggestions]);
 const incomeCatalogs=useMemo<ExpenseCatalogs|null>(()=>{
  if(!readData||!incomeGate||!catalogs)return null;
  const methods=catalogs.paymentMethods.filter(m=>m.active&&m.kind==='ordinary'&&incomeGate.methodIds.includes(m.id));
  const categories=readData.categories.filter(c=>c.isActive&&c.type==='income').map(c=>({id:c.id,name:c.name,active:true,group:c.group??undefined}));
  if(methods.length!==3||!categories.length||!catalogs.accounts.some(a=>a.active&&a.kind==='monetary'))return null;
  return {...catalogs,categories,paymentMethods:methods,creditCards:[]};
 },[readData,catalogs,incomeGate]);
 const incomeHistory=useCallback((query:string,signal:AbortSignal)=>searchHistorySuggestions(query,signal,'income','cash'),[searchHistorySuggestions]);
 const incomeEditHistory=useCallback((query:string,signal:AbortSignal)=>searchHistorySuggestions(query,signal,'income'),[searchHistorySuggestions]);
 const incomeEditContext=useRef<{ready:boolean;workspaceId:string|null;catalogs:ExpenseCatalogs|null}>({ready:false,workspaceId:null,catalogs:null});
 const incomeEditorEnabled=qaWriteReady&&incomeEditReady&&stage10IncomeEditEnabled()&&Boolean(incomeCatalogs&&incomeEditWorkspace);
 incomeEditContext.current={ready:incomeEditorEnabled,workspaceId:incomeEditWorkspace,catalogs:incomeCatalogs};
 const qaIncomeEditIds=useMemo(()=>new Set(incomeEditorEnabled&&readData?readData.events.filter(e=>incomeEditDraft(e,incomeCatalogs)).map(e=>e.id):[]),[incomeEditorEnabled,readData,incomeCatalogs]);
 const saveIncomeEdit=useCallback(async(draft:ExpenseDraft)=>{
  const g=incomeEditContext.current,event=readDataRef.current?.events.find(e=>e.id===editId);
  if(!g.ready||!g.workspaceId||!g.catalogs||!event?.updatedAt||qaSavingRef.current||pendingQaEditForUser(userId)||pendingQaCreateForUser(userId)||readSession()?.user?.id!==userId)return;
  try{
   const fields=incomeEditFields(event,draft,g.catalogs);
   qaSavingRef.current=true;setQaSaving(true);
   await submitStage10QaIncomeEdit(userId,g.workspaceId,event.id,event.updatedAt,fields);
   if(readSession()?.user?.id!==userId)return;
   setOverlay(null);setEditId(null);setWriteRefreshRevision(v=>v+1);setNotice('Edição de receita confirmada pelo recibo canônico.');
  }catch(error){
   if(pendingQaEditForUser(userId)){setNotice('Edição de receita pendente. Consulte o recibo sem repetir a gravação.');}
   else{const code=error instanceof Error?error.message:String((error as {code?:unknown})?.code??'');
    setNotice(code==='STAGE10_QA_INSUFFICIENT_ACCOUNT_BALANCE'?'A redução da receita deixaria saldo insuficiente. Nenhuma alteração gravada.':'Edição de receita não confirmada: '+code);
    if(code==='STAGE10_QA_STALE_EVENT'||code==='STAGE10_QA_REVISION_CONFLICT'){setOverlay(null);setEditId(null);setWriteRefreshRevision(v=>v+1);}
   }
  }finally{qaSavingRef.current=false;setQaSaving(false);}
 },[editId,userId]);
 const archiveCurrent=useCallback(async()=>{
  const event=readDataRef.current?.events.find(e=>e.id===editId);
  if(!archiveWorkspace||!qaWriteReady||!stage10ArchiveEnabled()||!event?.updatedAt||!eligibleQaArchive(event)||
   !['edit','income-edit'].includes(overlay??'')||historicalWorkbenchReady||qaSavingRef.current||pendingQaEditForUser(userId)||pendingQaCreateForUser(userId)||readSession()?.user?.id!==userId)return;
  qaSavingRef.current=true;setQaSaving(true);
  try{
   await submitStage10QaArchive(userId,archiveWorkspace,event.id,event.updatedAt);
   if(readSession()?.user?.id!==userId)return;
   setOverlay(null);setEditId(null);setWriteRefreshRevision(v=>v+1);setNotice('Lançamento arquivado, histórico preservado e recibo confirmado.');
  }catch(error){
   if(pendingQaEditForUser(userId))setNotice('Arquivamento não confirmado. Consulte o recibo; não repita a operação.');
   else setNotice(error instanceof Error?error.message:'Arquivamento rejeitado.');
  }finally{qaSavingRef.current=false;setQaSaving(false);}
 },[archiveWorkspace,qaWriteReady,editId,overlay,historicalWorkbenchReady,userId]);
 const retryArchiveReadback=useCallback(async()=>{
  if(!archiveWorkspace||qaSavingRef.current||!pendingQaArchiveForUser(userId))return;
  qaSavingRef.current=true;setQaSaving(true);
  try{
   const result=await recoverStage10QaArchive(userId,archiveWorkspace);
   if(readSession()?.user?.id!==userId)return;
   if(result==='confirmed'){setOverlay(null);setEditId(null);setQaEditBlocked(false);setWriteRefreshRevision(v=>v+1);setNotice('Arquivamento confirmado pelo recibo, sem novo POST.');}
   else setNotice('Arquivamento pendente. Reserva preservada.');
  }catch{setNotice('Consulta indisponível. Reserva preservada.');}
  finally{qaSavingRef.current=false;setQaSaving(false);}
 },[archiveWorkspace,userId]);
 const retryIncomeEditReadback=useCallback(async()=>{
  if(!incomeEditWorkspace||qaSavingRef.current||!pendingQaIncomeEditForUser(userId))return;
  qaSavingRef.current=true;setQaSaving(true);
  try{
   const result=await recoverStage10QaIncomeEdit(userId,incomeEditWorkspace);
   if(readSession()?.user?.id!==userId)return;
   if(result==='confirmed'){setOverlay(null);setEditId(null);setQaEditBlocked(false);setWriteRefreshRevision(v=>v+1);setNotice('Edição de receita confirmada pelo recibo, sem novo PATCH.');}
   else setNotice('Edição de receita ainda não confirmada. Reserva preservada.');
  }catch{setNotice('Consulta indisponível. Reserva preservada.');}
  finally{qaSavingRef.current=false;setQaSaving(false);}
 },[incomeEditWorkspace,userId]);
 const createQaIncome=useCallback(async(draft:ExpenseDraft)=>{
  if(!qaWriteReady||!incomeCatalogs||!incomeGate||qaSavingRef.current||pendingQaEditForUser(userId)||pendingQaBenefitForUser(userId))return;
  try{
   const converted=toQaMonetaryExpense(draft,incomeCatalogs);
   if(converted.amount<=0||converted.status!=='paid')throw new Error('Informe o valor positivo da receita recebida.');
   const payload={...converted,type:'income' as const};
   qaSavingRef.current=true;setQaSaving(true);
   const gate=await authenticatedRequest<{protocol:string;allowed:boolean;incomeSupported?:boolean;workspaceId?:string;incomePaymentMethodIds?:string[]}>('/app-state/stage10-qa-write-gate',{cache:'no-store'});
   if(gate.protocol!=='meg-stage10-qa-transactional-mirror-v1'||!gate.allowed||!gate.incomeSupported||gate.workspaceId!==incomeGate.workspaceId||!gate.incomePaymentMethodIds?.includes(payload.paymentMethodId))throw new Error('Catálogo ou contexto da receita não autorizado.');
   const result=await createStage10QaExpenseWithDurableReadback(payload,userId,incomeGate.workspaceId);
   if(result.phase==='confirmed'){
    setOverlay(null);setWriteRefreshRevision(v=>v+1);setNotice('Receita confirmada no histórico financeiro canônico.');
   }else setNotice('Receita ainda não confirmada ('+('reason' in result?result.reason:'estado pendente')+'). Identidade preservada.');
  }catch(error){setNotice(error instanceof Error?error.message:'Receita não confirmada.');}
  finally{qaSavingRef.current=false;setQaSaving(false);}
 },[qaWriteReady,incomeCatalogs,incomeGate,userId]);
 const editDraft=useMemo(()=>readData&&catalogs&&editId?
  existingExpenseDraft(readData,catalogs,editId):null,[readData,catalogs,editId]);
 const editedEvent=useMemo(()=>readData?.events.find(e=>e.id===editId),[readData,editId]);
 const canOfferArchive=Boolean(archiveWorkspace&&qaWriteReady&&!historicalWorkbenchReady&&stage10ArchiveEnabled()&&eligibleQaArchive(editedEvent));
 const archiveEnabled=canOfferArchive&&!qaSaving&&!pendingQaEditForUser(userId)&&!pendingQaCreateForUser(userId);

 const startNew=useCallback(()=>{
  if(qaSavingRef.current)return;
  if(pendingQaBenefitForUser(userId)){setNotice('Consumo anterior pendente. Confira o recibo, sem reenviar os dados.');return;}
  if(pendingQaEditForUser(userId)){setNotice(STAGE10_QA_EDIT_READBACK_NOTICE);return;}
  if(pendingQaCreditForUser(userId)){
   setNotice('Compra anterior pendente de conferência. Não inicie outro lançamento nem reenvie os dados.');
   return;
  }
  setQaEditBlocked(false);
  setNotice(qaWriteReadyRef.current&&pendingQaCreateForUser(userId)
    ? 'Há uma gravação anterior pendente neste navegador QA. Refaça exatamente os mesmos dados para reconciliar com o mesmo identificador, sem gerar duplicidade.'
    : '');
  setEditId(null);setOverlay('choice');
 },[userId]);
 const startEdit=useCallback((row:QaLaunchTarget)=>{
  if(qaSavingRef.current||pendingQaBenefitForUser(userId)||pendingQaBenefitEditForUser(userId)){setNotice('Operação de benefício pendente de conferência. Edição bloqueada.');return;}
  lastEditRef.current=null;
  const blocked=pendingQaEditForUser(userId);
  setQaEditBlocked(blocked);
  const current=readDataRef.current;
  if(!current){setNotice('Histórico financeiro ainda não disponível.');return;}
  const event=current.events.find(item=>item.id===row.id);
  if(event?.type==='income'){
   const g=incomeEditContext.current;
   if(blocked||pendingQaCreateForUser(userId)||!g.ready||!incomeEditDraft(event,g.catalogs)){setNotice('Edição de receita indisponível ou operação pendente.');return;}
   setNotice('');setEditId(row.id);setOverlay('income-edit');return;
  }
  const unassignedPending=event?.status==='planned'&&event.accountId===null&&event.legacyTransactionId===event.id&&event.sourcePayload?.id===event.id&&event.sourcePayload?.__megStage10QaSource==='web-monetary-create-v1'&&event.sourcePayload?.financialAccountId===null&&Number(event.signedAmount)<0;
  if(!event||event.type!=='expense'||(row.accountKind!=='monetary'&&!unassignedPending)){
   setNotice('Este lançamento não pertence ao editor monetário de despesas. Consulta preservada.');
   return;
  }
  if(!['paid','planned'].includes(event.status)){
   setNotice('O status original exige um editor canônico específico. Nenhuma alteração permitida.');
   return;
  }
  setNotice(blocked?STAGE10_QA_EDIT_READBACK_NOTICE:'');setEditId(row.id);setOverlay('edit');
 },[userId]);
 const startBenefitEdit=useCallback(async(row:QaLaunchTarget)=>{
  const g=benefitEditGateRef.current,data=readDataRef.current;
  if(qaSavingRef.current||pendingQaEditForUser(userId)||pendingQaCreateForUser(userId)){setNotice(STAGE10_QA_EDIT_READBACK_NOTICE);return;}
  if(!g.enabled||!g.binding||!g.catalogs||!eligibleBenefitEdit(data?.events.find(e=>e.id===row.id),g.binding,g.catalogs)||readSession()?.user?.id!==userId)return;
  benefitLoadRef.current?.abort();
  const controller=new AbortController();benefitLoadRef.current=controller;
  const binding=g.binding;
  setBenefitSnapshot(null);setOverlay('benefit-edit');setNotice('Consultando versão canônica do consumo...');
  try{
   const snapshot=await loadStage10QaBenefitEditSnapshot(userId,binding.workspaceId,row.id,controller.signal);
   const current=benefitEditGateRef.current;
   if(controller.signal.aborted||readSession()?.user?.id!==userId||!current.enabled||current.binding?.workspaceId!==binding.workspaceId||
    current.binding.accountId!==snapshot.accountId||current.binding.paymentMethodId!==snapshot.paymentMethodId||
    pendingQaCreateForUser(userId)||pendingQaEditForUser(userId))throw Error('BENEFIT_EDIT_CONTEXT_CHANGED');
   setBenefitSnapshot(snapshot);setNotice('');
  }catch(error){if(!controller.signal.aborted){setBenefitSnapshot(null);setOverlay(null);setNotice('Edição de benefício indisponível: '+(error instanceof Error?error.message:'consulta não confirmada'));}}
 },[userId]);
 const closeBenefitEdit=useCallback(()=>{
  if(qaSavingRef.current)return;
  benefitLoadRef.current?.abort();setBenefitSnapshot(null);setOverlay(null);
 },[]);
 const saveBenefitEdit=useCallback(async(draft:ExpenseDraft)=>{
  const snapshot=benefitSnapshotRef.current,g=benefitEditGateRef.current;
  if(!snapshot||!g.enabled||!g.binding||!g.catalogs||qaSavingRef.current||readSession()?.user?.id!==userId||pendingQaEditForUser(userId)||pendingQaCreateForUser(userId))return;
  try{
   const {target,changes}=benefitEditorRequest(snapshot,draft,g.catalogs,g.binding);
   qaSavingRef.current=true;setQaSaving(true);setNotice('');
   const result=await submitStage10QaBenefitEdit(userId,target,changes);
   if(readSession()?.user?.id!==userId)return;
   if(result.phase==='confirmed'){
    setBenefitSnapshot(null);setOverlay(null);setWriteRefreshRevision(v=>v+1);setNotice('Edição de benefício confirmada pelo recibo e histórico canônico.');
   }else if(result.phase==='rejected'){
    setNotice(result.code==='INSUFFICIENT_BENEFIT_BALANCE'?'Saldo de benefício insuficiente na data ou em data posterior. Nenhuma alteração gravada.':['INVALID_CATEGORY','BENEFIT_CATEGORY_TYPE_MISMATCH'].includes(result.code)?'Categoria indisponível ou incompatível. Nenhuma alteração gravada.':'Edição rejeitada. Reabra o lançamento para consultar a versão atual.');
    if(!['INSUFFICIENT_BENEFIT_BALANCE','INVALID_CATEGORY','BENEFIT_CATEGORY_TYPE_MISMATCH'].includes(result.code)){setBenefitSnapshot(null);setOverlay(null);}
   }else setNotice('Edição não confirmada. Consulte o recibo antes de tentar outra operação.');
  }catch(error){setNotice(error instanceof Error?error.message:'Edição não confirmada.');}
  finally{qaSavingRef.current=false;setQaSaving(false);}
 },[userId]);
 const retryBenefitEditReadback=useCallback(async()=>{
  if(!benefitEditWorkspace||!qaWriteReady||qaSavingRef.current||!pendingQaBenefitEditForUser(userId))return;
  qaSavingRef.current=true;setQaSaving(true);
  try{
   const result=await recoverStage10QaBenefitEdit(userId,benefitEditWorkspace);
   if(readSession()?.user?.id!==userId)return;
   if(result.phase==='confirmed'){setBenefitSnapshot(null);setOverlay(null);setQaEditBlocked(false);setWriteRefreshRevision(v=>v+1);setNotice('Edição de benefício confirmada pelo recibo, sem novo PATCH.');}
   else setNotice('Edição de benefício ainda não confirmada. Reserva preservada.');
  }catch{setNotice('Consulta indisponível. Reserva preservada.');}
  finally{qaSavingRef.current=false;setQaSaving(false);}
 },[benefitEditWorkspace,qaWriteReady,userId]);
 const retryBenefitReversalReadback=useCallback(async()=>{
  if(!benefitReversalWorkspace||qaSavingRef.current||!pendingQaBenefitReversalForUser(userId))return;
  qaSavingRef.current=true;setQaSaving(true);
  try{
   const r=await recoverStage10QaBenefitReversal(userId,benefitReversalWorkspace);
   if(readSession()?.user?.id!==userId)return;
   if(r.phase==='confirmed'){setQaEditBlocked(false);setWriteRefreshRevision(v=>v+1);setNotice('Estorno confirmado pelo recibo, sem novo POST.');}
   else setNotice('Estorno ainda não confirmado. Reserva preservada.');
  }catch{setNotice('Consulta indisponível. Reserva preservada.');}
  finally{qaSavingRef.current=false;setQaSaving(false);}
 },[benefitReversalWorkspace,userId]);
 useEffect(()=>()=>benefitLoadRef.current?.abort(),[userId]);
 const startBenefitReversal=useCallback((row:QaLaunchTarget)=>{
  const g=reversalGateRef.current;
  if(!g.enabled||!g.workspaceId||!g.ids.has(row.id)||readSession()?.user?.id!==userId)return;
  if(qaSavingRef.current||pendingQaCreateForUser(userId)||pendingQaEditForUser(userId)){setNotice(STAGE10_QA_EDIT_READBACK_NOTICE);return;}
  setNotice('');setReversalSelection({userId,workspaceId:g.workspaceId,sourceEventId:row.id});setOverlay('benefit-reversal');
 },[userId]);
 const closeBenefitReversal=useCallback(()=>{
  if(qaSavingRef.current)return;
  setReversalSelection(null);setOverlay(null);
 },[]);
 const saveBenefitReversal=useCallback(async(target:ReversalTarget,fields:ReversalFields):Promise<ReversalResult>=>{
  const g=reversalGateRef.current,c=reversalSelectionRef.current;
  if(!c||c.userId!==userId||readSession()?.user?.id!==userId||!g.enabled||g.workspaceId!==c.workspaceId||
   !g.ids.has(c.sourceEventId)||target.workspaceId!==c.workspaceId||target.sourceEventId!==c.sourceEventId||
   qaSavingRef.current||pendingQaEditForUser(userId)||pendingQaCreateForUser(userId))return {phase:'blocked',reason:'REVERSAL_CONTEXT_OR_RESERVATION_CHANGED'};
  qaSavingRef.current=true;setQaSaving(true);
  try{
   const r=await submitStage10QaBenefitReversal(userId,target,fields);
   if(readSession()?.user?.id!==userId)return {phase:'blocked',reason:'REVERSAL_SESSION_CHANGED'};
   if(r.phase==='confirmed'){
    setReversalSelection(null);setOverlay(null);setQaEditBlocked(false);setWriteRefreshRevision(v=>v+1);
    setNotice('Estorno confirmado pelo recibo e histórico canônico.');
   }else if(r.phase==='pending'||r.phase==='blocked')setNotice('Estorno não confirmado. Consulte o recibo antes de iniciar outra operação.');
   return r;
  }finally{qaSavingRef.current=false;setQaSaving(false);}
 },[userId]);
 const startCardEdit=useCallback((selection:CardEditSelection)=>{
  const gate=creditEditGateRef.current,data=readDataRef.current;
  if(!gate.enabled||!gate.workspaceId||!data||qaSavingRef.current||readSession()?.user?.id!==userId)return;
  if(pendingQaEditForUser(userId)||pendingQaCreateForUser(userId)){setNotice(STAGE10_QA_EDIT_READBACK_NOTICE);return;}
  setCardEditor({userId,workspaceId:gate.workspaceId,selection,catalogs:{...catalogsFromRealRead(data),...approvedQaCatalogs(data)}});
  setNotice('');setOverlay('card-edit');
 },[userId]);
 const closeCardEdit=useCallback(()=>{
  if(qaSavingRef.current)return;
  setCardEditor(null);setOverlay(null);
 },[]);
 const saveCardEdit=useCallback(async(target:QaCardEditTarget,changes:QaCardEditChanges):Promise<QaCardEditResult>=>{
  const c=cardEditorRef.current,g=creditEditGateRef.current;
  if(!c||c.userId!==userId||readSession()?.user?.id!==userId||!g.enabled||g.workspaceId!==c.workspaceId||
   target.workspaceId!==c.workspaceId||target.purchaseId!==c.selection.purchaseId||
   target.targetId!==(target.kind==='purchase'?c.selection.purchaseId:c.selection.installmentId)||
   qaSavingRef.current||pendingQaCreateForUser(userId)||pendingQaEditForUser(userId))
   return {phase:'blocked',reason:'CARD_EDIT_CONTEXT_OR_RESERVATION_CHANGED'};
  qaSavingRef.current=true;setQaSaving(true);
  try{
   const result=await submitStage10QaCardEdit(userId,target,changes);
   if(readSession()?.user?.id!==userId)return {phase:'blocked',reason:'CARD_EDIT_SESSION_CHANGED'};
   if(result.phase==='confirmed'){
    setCardEditor(null);setOverlay(null);setWriteRefreshRevision(v=>v+1);
    setNotice('Alteração de crédito confirmada pelo recibo e compra canônica.');
   }
   return result;
  }finally{qaSavingRef.current=false;setQaSaving(false);}
 },[userId]);
 const startCreditReversal=useCallback((cardId:string,cardName:string)=>{
  const c=cardEditorRef.current,g=creditReversalGateRef.current;
  if(!c||c.userId!==userId||!g.enabled||g.workspaceId!==c.workspaceId||readSession()?.user?.id!==userId||qaSavingRef.current||pendingQaEditForUser(userId)||pendingQaCreateForUser(userId))return;
  setCreditReversalCard({cardId,cardName});setOverlay('credit-reversal');
 },[userId]);
 const saveCreditReversal=useCallback(async(target:CreditReversalTarget,fields:CreditReversalFields):Promise<CreditReversalResult>=>{
  const c=cardEditorRef.current,g=creditReversalGateRef.current;
  if(!c||c.userId!==userId||!g.enabled||g.workspaceId!==c.workspaceId||target.workspaceId!==c.workspaceId||target.sourcePurchaseId!==c.selection.purchaseId||readSession()?.user?.id!==userId||qaSavingRef.current||pendingQaEditForUser(userId)||pendingQaCreateForUser(userId))return {phase:'blocked',reason:'CREDIT_REVERSAL_CONTEXT_CHANGED'};
  qaSavingRef.current=true;setQaSaving(true);
  try{
   const r=await submitStage10QaCreditReversal(userId,target,fields);
   if(readSession()?.user?.id!==userId)return {phase:'blocked',reason:'CREDIT_REVERSAL_SESSION_CHANGED'};
   if(r.phase==='confirmed'){setCardEditor(null);setCreditReversalCard(null);setOverlay(null);setQaEditBlocked(false);setWriteRefreshRevision(v=>v+1);setNotice('Estorno de compra confirmado pelo recibo.');}
   else if(r.phase==='pending'||r.phase==='blocked')setNotice('Estorno de compra pendente. Consulte o recibo antes de outra operação.');
   return r;
  }finally{qaSavingRef.current=false;setQaSaving(false);}
 },[userId]);
 const retryCreditReversalReadback=useCallback(async()=>{
  if(!creditReversalWorkspace||qaSavingRef.current||!pendingQaCreditReversalForUser(userId))return;
  qaSavingRef.current=true;setQaSaving(true);
  try{
   const r=await recoverStage10QaCreditReversal(userId,creditReversalWorkspace);
   if(readSession()?.user?.id!==userId)return;
   if(r.phase==='confirmed'){setCardEditor(null);setCreditReversalCard(null);setOverlay(null);setQaEditBlocked(false);setWriteRefreshRevision(v=>v+1);setNotice('Estorno confirmado pelo recibo, sem novo POST.');}
   else setNotice('Confirmação pendente. Reserva preservada.');
  }catch{setNotice('Consulta indisponível. Reserva preservada.');}
  finally{qaSavingRef.current=false;setQaSaving(false);}
 },[creditReversalWorkspace,userId]);
 const receive=useCallback((next:PrismReadData)=>{readDataRef.current=next;setReadData(next);},[]);
 const clear=useCallback(()=>{benefitLoadRef.current?.abort();setBenefitSnapshot(null);readDataRef.current=null;setReadData(null);setEditId(null);if(!(cardEditorRef.current&&qaSavingRef.current)){setOverlay(null);setCardEditor(null);setReversalSelection(null);}setQaEditBlocked(false);},[]);
 const callbacks=useMemo<PrismReadOnlyCallbacks>(()=>({
  onLoaded:receive,onLoading:clear,onNew:startNew,onEdit:startEdit,onCardEdit:startCardEdit,onBenefitEdit:startBenefitEdit,onBenefitReversal:startBenefitReversal,onNotice:setNotice,
 }),[receive,clear,startNew,startEdit,startCardEdit,startBenefitEdit,startBenefitReversal]);

 useEffect(()=>{
  if(initialNew&&readData){
   startNew();
   onInitialNewConsumed?.();
  }
 },[initialNew,readData,startNew,onInitialNewConsumed]);

 return <div data-meg-operational-prism={historicalWorkbenchReady?'isolated-historical-expense-edit':qaWriteReady?'isolated-qa-financial-write':'read-only'}>
  <OperationalLaunches key={userId} refreshRevision={writeRefreshRevision} userId={userId} userName={userName} onHome={onHome}
   periodMonth={periodMonth} onPeriodChange={onPeriodChange}
    periodSelection={periodSelection} onPeriodSelectionChange={onPeriodSelectionChange} globalSearch={globalSearch} prismReadOnlyCallbacks={callbacks} cardEditEnabled={creditEditEnabled} qaBenefitEditIds={qaBenefitEditIds} qaBenefitReversalIds={qaBenefitReversalIds} qaIncomeEditIds={qaIncomeEditIds}/>
  {overlay==='benefit-reversal'&&reversalSelection&&reversalSelection.userId===userId&&<BenefitReversalQa key={reversalSelection.sourceEventId} userId={userId} workspaceId={reversalSelection.workspaceId} sourceEventId={reversalSelection.sourceEventId}
   enabled={benefitReversalEnabled&&benefitReversalWorkspace===reversalSelection.workspaceId&&!pendingQaEditForUser(userId)&&!pendingQaCreateForUser(userId)} onClose={closeBenefitReversal} onSave={saveBenefitReversal}/>}
  {overlay==='card-edit'&&cardEditor&&cardEditor.userId===userId&&<CreditEditQa key={cardEditor.selection.purchaseId+':'+cardEditor.selection.installmentId}
   userId={userId} workspaceId={cardEditor.workspaceId} selection={cardEditor.selection} catalogs={cardEditor.catalogs}
   enabled={creditEditEnabled&&creditPreviewWorkspace===cardEditor.workspaceId&&!benefitMutationPending} onReverse={creditReversalEnabled?startCreditReversal:undefined} onClose={closeCardEdit} onSave={saveCardEdit}/>}
  {overlay==='credit-reversal'&&cardEditor&&creditReversalCard&&cardEditor.userId===userId&&<CreditReversalQa key={cardEditor.selection.purchaseId} userId={userId} workspaceId={cardEditor.workspaceId} sourcePurchaseId={cardEditor.selection.purchaseId} cardId={creditReversalCard.cardId} cardName={creditReversalCard.cardName} enabled={creditReversalEnabled&&creditReversalWorkspace===cardEditor.workspaceId&&!pendingQaEditForUser(userId)&&!pendingQaCreateForUser(userId)} onClose={closeCardEdit} onSave={saveCreditReversal}/>}
  {overlay==='benefit-edit'&&!benefitSnapshot&&<div role="status" className="meg-unified-notice">Consultando lançamento de benefício... <button type="button" onClick={closeBenefitEdit}>Cancelar</button></div>}
  {overlay==='benefit-edit'&&benefitSnapshot&&catalogs&&<ExpenseForm key={benefitSnapshot.eventId+':'+benefitSnapshot.expectedUpdatedAt}
   mode="edit" qaBenefitRestricted catalogs={catalogs} initialDraft={benefitEditorDraft(benefitSnapshot)}
   benefitBinding={benefitBinding} searchHistorySuggestions={editHistory}
   readOnlyRealData={!benefitEditEnabled} saveEnabled={benefitEditEnabled&&!qaSaving&&!pendingQaEditForUser(userId)&&!pendingQaCreateForUser(userId)}
   onRequestSave={saveBenefitEdit} onBack={closeBenefitEdit}/>}
  {overlay==='choice'&&catalogs&&<div className="meg-new-launch__overlay is-choice-overlay meg-unified-choice-overlay">
   <section className="meg-new-launch is-choose" role="dialog" aria-modal="true" aria-labelledby="meg-unified-new-title">
    <header className="meg-new-launch__header">
     <div className="meg-new-launch__headline">
      <h2 id="meg-unified-new-title">Novo lançamento</h2>
      <p>Escolha o tipo de lançamento.</p>
     </div>
     <button type="button" className="meg-new-launch__close" aria-label="Fechar novo lançamento"
      title="Fechar novo lançamento" onClick={()=>setOverlay(null)}><PrismCloseGlyph/></button>
    </header>
    <PrismLaunchChoice incomeEnabled={Boolean(qaWriteReady&&incomeCatalogs)} onBack={()=>setOverlay(null)} onChoose={type=>{
     if(type==='expense')setOverlay('expense');
     else if(type==='income'&&qaWriteReady&&incomeCatalogs)setOverlay('income');
    }}/>
   </section>
  </div>}
  {overlay==='expense'&&catalogs&&<ExpenseForm
   catalogs={catalogs} searchHistorySuggestions={expenseHistory}
   recommendationScope={qaWriteReady&&recommendationWorkspace?.userId===userId?recommendationWorkspace:undefined}
   loadCreditSchedule={creditPreviewWorkspace?loadCreditSchedule:undefined}
   creditSaveEnabled={stage10CreditFormQaEnabled()&&creditHistoryReady&&Boolean(creditPreviewWorkspace)}
   benefitBinding={qaWriteReady&&stage10BenefitFormQaEnabled()?benefitBinding:null}
   onDraftChange={captureCreditDraft}
   readOnlyRealData={!qaWriteReady} saveEnabled={qaWriteReady&&!qaSaving&&!benefitMutationPending&&!pendingQaEditForUser(userId)}
   onRequestSave={draft=>draft.modality==='benefit'?void createQaBenefit(draft):draft.modality==='credit'?void createQaCredit(draft):void createQaExpense(draft)}
   onBack={()=>{if(!qaSavingRef.current)setOverlay('choice');}}/>}
  {overlay==='income'&&incomeCatalogs&&<ExpenseForm
   key="income-create" launchType="income" catalogs={incomeCatalogs} searchHistorySuggestions={incomeHistory}
   recommendationScope={qaWriteReady&&recommendationWorkspace?.userId===userId?recommendationWorkspace:undefined}
   readOnlyRealData={!qaWriteReady} saveEnabled={qaWriteReady&&!qaSaving&&!benefitMutationPending&&!pendingQaEditForUser(userId)}
   onRequestSave={createQaIncome} onBack={()=>setOverlay('choice')}/>}
  {overlay==='income-edit'&&editedEvent&&incomeCatalogs&&incomeEditDraft(editedEvent,incomeCatalogs)&&<ExpenseForm key={'income-edit-'+editedEvent.id+':'+editedEvent.updatedAt} mode="edit" launchType="income" qaMonetaryRestricted catalogs={incomeCatalogs} initialDraft={incomeEditDraft(editedEvent,incomeCatalogs)!} searchHistorySuggestions={incomeEditHistory} readOnlyRealData={!incomeEditorEnabled} saveEnabled={incomeEditorEnabled&&!qaSaving&&!pendingQaEditForUser(userId)&&!pendingQaCreateForUser(userId)} onRequestSave={saveIncomeEdit} onRequestArchive={canOfferArchive?archiveCurrent:undefined} archiveEnabled={archiveEnabled} onBack={()=>{if(!qaSavingRef.current){setOverlay(null);setEditId(null);}}}/>}
  {overlay==='edit'&&historicalWorkbenchReady&&editedEvent&&catalogs&&editDraft&&<ExpenseForm
   key={'historical-canonical-'+editedEvent.id} mode="edit" catalogs={catalogs}
   initialDraft={editDraft} historicalRestricted readOnlyRealData={false}
   saveEnabled={!qaSaving&&!qaEditBlocked&&!benefitMutationPending&&!pendingQaEditForUser(userId)&&!pendingQaCreateForUser(userId)}
   onRequestSave={draft=>{
    const current=existingExpenseDraft(readData!,catalogs,editedEvent.id);
    if(!current||draft.categoryId!==current.categoryId||draft.accountId!==current.accountId||
     draft.paymentMethodId!==current.paymentMethodId||draft.modality!==current.modality||
     draft.date!==current.date||draft.requestedStatus!==current.requestedStatus||
     draft.creditCardId!==current.creditCardId||draft.installmentsInput!==current.installmentsInput){
     setNotice('Campo financeiro protegido: alteração não homologada. Nenhum dado foi salvo.');return;
    }
    const amount=Number(draft.amountInput);
    if(!Number.isFinite(amount)||amount<=0){setNotice('Valor inválido para a edição histórica.');return;}
    void saveHistoricalWorkbenchExpense({description:draft.description,notes:draft.notes,amount})
     .catch(error=>setNotice(error instanceof Error?error.message:'Falha na edição histórica.'));
   }}
   onBack={()=>{setOverlay(null);setEditId(null);}}/>}
  {overlay==='edit'&&!historicalWorkbenchReady&&catalogs&&editDraft&&<ExpenseForm
   key={'prism-read-'+editId} mode="edit" catalogs={catalogs}
   initialDraft={editDraft} searchHistorySuggestions={editHistory}
   qaMonetaryRestricted
   readOnlyRealData={!qaWriteReady} saveEnabled={qaWriteReady&&!qaSaving&&!qaEditBlocked&&!benefitMutationPending&&!pendingQaEditForUser(userId)&&!pendingQaCreateForUser(userId)
     &&readData?.events.find(event=>event.id===editId)?.sourcePayload?.__megStage10QaSource==='web-monetary-create-v1'}
   onRequestSave={editQaExpense}
   onRequestArchive={canOfferArchive?archiveCurrent:undefined} archiveEnabled={archiveEnabled}
   onBack={()=>{setOverlay(null);setEditId(null);}}/>}
  {overlay==='edit'&&((historicalWorkbenchReady&&(!editedEvent||!editDraft))||(!historicalWorkbenchReady&&!editDraft))&&<div role="alert">
   O lançamento não pode ser representado com segurança no editor. Nenhum valor foi estimado.
   <button type="button" onClick={()=>{setOverlay(null);setEditId(null);}}>Fechar</button>
  </div>}
  {(notice||pendingQaCreditReversalForUser(userId)||pendingQaBenefitReversalForUser(userId)||pendingQaBenefitForUser(userId)||pendingQaBenefitEditForUser(userId)||pendingQaIncomeEditForUser(userId)||pendingQaArchiveForUser(userId))&&<output className="meg-unified-notice" role="status">{notice||((pendingQaBenefitReversalForUser(userId)||pendingQaCreditReversalForUser(userId))?'Estorno aguardando conferência.':'Consumo de benefício aguardando conferência.')}
   {pendingQaCreditReversalForUser(userId)&&<button type="button" disabled={qaSaving||!creditReversalWorkspace} onClick={()=>void retryCreditReversalReadback()}>Consultar recibo do estorno de compra</button>}
   {pendingQaBenefitReversalForUser(userId)&&<button type="button" disabled={qaSaving||!benefitReversalWorkspace} onClick={()=>void retryBenefitReversalReadback()}>Consultar recibo do estorno</button>}
   {pendingQaArchiveForUser(userId)&&<button type="button" disabled={qaSaving||!archiveWorkspace} onClick={()=>void retryArchiveReadback()}>Consultar recibo da exclusão</button>}
   {pendingQaIncomeEditForUser(userId)&&<button type="button" disabled={qaSaving||!incomeEditWorkspace} onClick={()=>void retryIncomeEditReadback()}>Consultar recibo da receita</button>}
   {pendingQaBenefitEditForUser(userId)&&<button type="button" disabled={qaSaving||!qaWriteReady||!benefitEditWorkspace} onClick={()=>void retryBenefitEditReadback()}>Consultar recibo da edição</button>}
   {pendingQaBenefitForUser(userId)&&<button type="button" disabled={qaSaving||!qaWriteReady||!benefitRecoveryWorkspace} onClick={()=>void retryBenefitReadback()}>Consultar recibo</button>}
   <button type="button" aria-label="Fechar aviso" onClick={()=>setNotice('')}>×</button>
  </output>}
 </div>;
}