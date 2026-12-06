import {useEffect,useId,useRef,useState} from 'react';
import type {ExpenseCatalogs} from '../stage10/ExpenseForm';
import {Icon} from '../components/Icon';
import {cardEditDraft,buildCardEditRequest,submitCardEditWithConfirmation,type CardEditSelection,type CardEditSnapshot,type CardEditScope,type CardEditDraft} from './stage10-qa-credit-editor-contract';
import {loadStage10QaCardEditSnapshot} from './stage10-qa-credit-edit-client';
import type {QaCardEditChanges,QaCardEditTarget,QaCardEditResult} from './stage10-qa-credit-durable-edit';
import {readSession} from '../../app/auth-client';
import '../stage10/ExpenseForm.css';
import './CreditEditQa.css';
type Props={userId:string;workspaceId:string;selection:CardEditSelection;catalogs:ExpenseCatalogs;enabled:boolean;
 onReverse?:(cardId:string,cardName:string)=>void;onClose:()=>void;onSave:(target:QaCardEditTarget,changes:QaCardEditChanges)=>Promise<QaCardEditResult>};
const money=(value:string)=>'R$ '+value.replace('.',',');
const date=(value:string)=>value.slice(8,10)+'/'+value.slice(5,7)+'/'+value.slice(0,4);
const month=(value:string)=>value.slice(5,7)+'/'+value.slice(0,4);
export function CreditEditQa({userId,workspaceId,selection,catalogs,enabled,onReverse,onClose,onSave}:Props){
 const root=useRef<HTMLDialogElement>(null),titleId=useId();
 const [snapshot,setSnapshot]=useState<CardEditSnapshot|null>(null);
 const [draft,setDraft]=useState<CardEditDraft|null>(null);
 const [scope,setScope]=useState<CardEditScope|null>(null);
 const [busy,setBusy]=useState(false),[locked,setLocked]=useState(false),[message,setMessage]=useState('');
 const busyRef=useRef(false),mounted=useRef(false),context=useRef({enabled,userId,workspaceId,selection,scope,draft});
 context.current={enabled,userId,workspaceId,selection,scope,draft};
 useEffect(()=>{
  mounted.current=true;
  const dialog=root.current,previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
  if(dialog&&!dialog.open)dialog.showModal();
  return()=>{mounted.current=false;if(dialog?.open)dialog.close();previous?.focus();};
 },[]);
 useEffect(()=>{
  const abort=new AbortController();
  setSnapshot(null);setDraft(null);setScope(null);setLocked(false);setMessage('');
  void loadStage10QaCardEditSnapshot(userId,workspaceId,selection,abort.signal).then(data=>{
   if(!abort.signal.aborted){setSnapshot(data);setDraft(cardEditDraft(data,selection));}
  }).catch(()=>{if(!abort.signal.aborted){setLocked(true);setMessage('Não foi possível conferir a compra e suas parcelas. Nenhum dado será alterado.');}});
  return()=>abort.abort();
 },[userId,workspaceId,selection]);
 const p=snapshot?.purchase,e=p?.entries.find(entry=>entry.id===selection.installmentId);
 const protectedCredit=Boolean(p&&(Number(p.totalDecimal)<=0||p.entries.some(entry=>Number(entry.amountDecimal)<=0)));
 const disabled=busy||locked||!enabled;
 const change=<K extends keyof CardEditDraft>(key:K,value:CardEditDraft[K])=>setDraft(old=>old?{...old,[key]:value}:old);
 const choose=(next:CardEditScope)=>{
  if(next===scope||disabled||!snapshot||!(next==='purchase'?p?.editable:e?.editable))return;
  setScope(next);setDraft(cardEditDraft(snapshot,selection));setMessage('');
 };
 let request:ReturnType<typeof buildCardEditRequest>=null,invalid=false;
 if(snapshot&&draft&&scope&&!disabled){
  try{request=buildCardEditRequest(snapshot,selection,scope,draft,catalogs);}catch{invalid=true;}
 }
 const close=()=>{if(!busyRef.current)onClose();};
 async function save(){
  if(!request||busyRef.current||disabled)return;
  const fingerprint=JSON.stringify({scope,draft}),currentRequest=request;
  const stillCurrent=()=>{
   const c=context.current;
   return mounted.current&&c.enabled&&readSession()?.user?.id===userId&&c.userId===userId&&c.workspaceId===workspaceId&&
    c.selection.purchaseId===selection.purchaseId&&c.selection.installmentId===selection.installmentId&&JSON.stringify({scope:c.scope,draft:c.draft})===fingerprint;
  };
  busyRef.current=true;setBusy(true);setMessage('Conferindo a alteração na API...');
  try{
   const result=await submitCardEditWithConfirmation(currentRequest,onSave,()=>window.confirm('A alteração excede o limite. Confirma que foi autorizada pelo emissor?'),stillCurrent);
   if(!mounted.current)return;
   if(result.phase==='confirmed'){setMessage('Alteração confirmada pelo recibo e pela compra relida.');return;}
   if(result.phase==='rejected'){
    if(result.code==='QA_CARD_EDIT_STALE_SNAPSHOT'){setLocked(true);setMessage('A compra mudou. Feche e abra novamente para consultar a versão atual.');}
    else setMessage(result.code==='CARD_LIMIT_EXCEEDED'?'Limite insuficiente. Nenhuma alteração efetuada.':result.code==='CARD_LIMIT_CONFIRMATION_REQUIRED'?'Alteração acima do limite não confirmada.':'Alteração recusada pela API ('+result.code+'). Confira os dados.');
   }else{setLocked(true);setMessage('Confirmação não comprovada. Não repita a operação. Feche e confira a recuperação pendente.');}
  }catch{if(mounted.current){setLocked(true);setMessage('Não foi possível comprovar a alteração. Confira a recuperação antes de tentar novamente.');}}
  finally{busyRef.current=false;if(mounted.current)setBusy(false);}
 }
 return <dialog ref={root} className="meg-t10-expense-subdialog meg-t10-credit-edit" aria-labelledby={titleId}
  onCancel={event=>{event.preventDefault();close();}} data-testid="stage10-credit-edit-dialog">
  <header><h3 id={titleId}><Icon name="card"/> Editar lançamento de crédito</h3>
   <button type="button" aria-label="Fechar edição" disabled={busy} onClick={close}>×</button></header>
  <div className="meg-t10-credit-edit-body">
   {!p&&!message&&<p role="status">Consultando compra e parcelas...</p>}
   {p&&e&&draft&&<>
    <div className="meg-t10-expense-panel meg-t10-credit-edit-panel">
     <strong>{p.description}</strong><span>{p.cardName} · Compra em {date(p.purchaseDate)}</span>
     <span>Valor atual da compra: <strong>{money(p.totalDecimal)}</strong> · {p.installments} parcela(s)</span>
     <fieldset className="meg-t10-expense-choice"><legend>O que deseja editar?</legend>
      <button type="button" disabled={disabled||!p.editable} aria-pressed={scope==='purchase'} onClick={()=>choose('purchase')}>Compra completa</button>
      <button type="button" disabled={disabled||!e.editable} aria-pressed={scope==='installment'} onClick={()=>choose('installment')}>Somente parcela {e.number}/{p.installments}</button>
     </fieldset>
     {onReverse&&!protectedCredit&&<button type="button" className="meg-t10-benefit-reversal-full" disabled={disabled} onClick={()=>onReverse(p.cardId,p.cardName)}>Estornar compra</button>}
     {protectedCredit&&<small>Compra com crédito ou valor não positivo: somente consulta neste editor.</small>}
     {!p.editable&&!protectedCredit&&<small>Compra completa protegida: cartão inativo, pagamento ou estorno vinculado.</small>}
     {!e.editable&&!protectedCredit&&<small>Parcela selecionada protegida: cartão inativo, pagamento ou estorno vinculado.</small>}
    </div>
    {scope==='purchase'&&<div className="meg-t10-expense-panel meg-t10-credit-edit-panel">
     <label>Descrição<input value={draft.description} maxLength={160} disabled={disabled} onChange={event=>change('description',event.target.value)}/></label>
     <label>Categoria<select value={draft.categoryId} disabled={disabled} onChange={event=>change('categoryId',event.target.value)}>
      <option value="">Selecione uma categoria</option>{!catalogs.categories.some(c=>c.active&&c.id===draft.categoryId)&&draft.categoryId&&<option value={draft.categoryId} disabled>Categoria indisponível</option>}
      {catalogs.categories.filter(c=>c.active).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
     <label>Cartão<select value={draft.cardId} disabled={disabled} onChange={event=>change('cardId',event.target.value)}>
      {!catalogs.creditCards?.some(c=>c.active&&c.id===draft.cardId)&&<option value={draft.cardId} disabled>Cartão indisponível</option>}
      {catalogs.creditCards?.filter(c=>c.active).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
     <label>Data da compra<input type="date" value={draft.purchaseDate} disabled={disabled} onChange={event=>change('purchaseDate',event.target.value)}/></label>
     <label>Observações<textarea value={draft.notes} maxLength={1000} rows={3} disabled={disabled} onChange={event=>change('notes',event.target.value)}/></label>
     <small>O valor e a quantidade de parcelas não são editados neste escopo. Alterar cartão ou data pode recalcular os meses das faturas pela API, preservando os IDs e valores das parcelas.</small>
    </div>}
    {scope==='installment'&&<div className="meg-t10-expense-panel meg-t10-credit-edit-panel">
     <strong>Parcela {e.number}/{p.installments}</strong>
     <span>Vencimento atual: {date(e.dueDate)} · Competência atual: {month(e.dueDate.slice(0,7))}</span>
     <label>Valor da parcela (R$)<input inputMode="decimal" value={draft.amountInput} disabled={disabled} onChange={event=>change('amountInput',event.target.value)}/></label>
     <label>Mês da fatura<input type="month" value={draft.statementMonth} disabled={disabled} onChange={event=>change('statementMonth',event.target.value)}/></label>
     <small>O vencimento e o total da compra serão atualizados pela API. As demais parcelas serão preservadas. Nenhum pagamento será realizado.</small>
    </div>}
    <section className="meg-t10-expense-panel meg-t10-credit-edit-panel" aria-label="Parcelas atuais">
     <strong>Parcelas atuais</strong>
     {p.entries.map(entry=><div className="meg-t10-credit-edit-entry" key={entry.id}>
      <span>{entry.number}/{p.installments}{entry.id===e.id?' · Selecionada':''}</span>
      <span>{date(entry.dueDate)}</span><strong>{money(entry.amountDecimal)}</strong>
      <span>{entry.status==='paid'?'Paga':'Em aberto'}{entry.editable?'':' · Protegida'}<small>Valor pago: {money(entry.partialPaidDecimal)}</small></span>
     </div>)}
    </section>
   </>}
   {invalid&&<p role="status">Confira os campos e os vínculos ativos antes de salvar.</p>}
   {message&&<p role="status">{message}</p>}
   {!enabled&&<p role="status">Gravação indisponível neste contexto.</p>}
  </div>
  <footer className="meg-t10-expense-footer">
   <button className="meg-t10-expense-footer-back" type="button" disabled={busy} onClick={close}>Voltar</button>
   <button className="meg-t10-expense-footer-save" type="button" disabled={!request||disabled} onClick={()=>void save()}>{busy?'Conferindo...':'Salvar alterações'}</button>
  </footer>
 </dialog>;
}
