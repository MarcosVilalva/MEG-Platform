import {useEffect,useId,useRef,useState} from 'react';
import {loadStage10QaCreditReversalSnapshot} from './stage10-qa-credit-reversal-client';
import {reversalFormRequest,reversalMoneyLabel,type ReversalSnapshot,type ReversalTarget,type ReversalFields} from './stage10-qa-credit-reversal-contract';
import type {ReversalResult} from './stage10-qa-credit-durable-reversal';
import {readSession} from '../../app/auth-client';
import {reversalDraftGuidance} from './stage10-qa-reversal-draft-guidance';
import {Icon} from '../components/Icon';
import '../stage10/ExpenseForm.css';
import './BenefitReversalQa.css';
type Props={userId:string;workspaceId:string;sourcePurchaseId:string;cardId:string;cardName:string;enabled:boolean;onClose:()=>void;onSave:(target:ReversalTarget,fields:ReversalFields)=>Promise<ReversalResult>};
const emptyDraft={date:'',statementMonth:'',amountInput:'',reason:''};
export function CreditReversalQa({userId,workspaceId,sourcePurchaseId,cardId,cardName,enabled,onClose,onSave}:Props){
 const root=useRef<HTMLDialogElement>(null),titleId=useId();
 const [snapshot,setSnapshot]=useState<ReversalSnapshot|null>(null),[draft,setDraft]=useState(emptyDraft);
 const [busy,setBusy]=useState(false),[locked,setLocked]=useState(false),[message,setMessage]=useState('');
 const busyRef=useRef(false),mounted=useRef(false),context=useRef({enabled,userId,workspaceId,sourcePurchaseId});
 context.current={enabled,userId,workspaceId,sourcePurchaseId};
 useEffect(()=>{
  mounted.current=true;
  const dialog=root.current,previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
  if(dialog&&!dialog.open)dialog.showModal();
  return()=>{mounted.current=false;if(dialog?.open)dialog.close();if(previous?.isConnected)previous.focus({preventScroll:true});};
 },[]);
 useEffect(()=>{
  const abort=new AbortController();
  setSnapshot(null);setDraft(emptyDraft);setLocked(false);setMessage('');
  void loadStage10QaCreditReversalSnapshot(userId,workspaceId,sourcePurchaseId,cardId,abort.signal).then(data=>{
   if(!abort.signal.aborted)setSnapshot(data);
  }).catch(()=>{if(!abort.signal.aborted){setLocked(true);setMessage('Não foi possível consultar a compra. Nenhum dado será alterado.');}});
  return()=>abort.abort();
 },[userId,workspaceId,sourcePurchaseId,cardId]);
 const disabled=busy||locked||!enabled||!snapshot?.eligible;
 let request:ReturnType<typeof reversalFormRequest>|null=null;
 let validationMessage='';
 if(snapshot&&!disabled){try{request=reversalFormRequest(snapshot,draft);}catch(error){validationMessage=reversalDraftGuidance(draft,error);}}
 const close=()=>{if(!busyRef.current)onClose();};
 const change=(key:keyof typeof emptyDraft,value:string)=>{if(!disabled)setDraft(d=>({...d,[key]:value}));};
 async function save(){
  if(!request||disabled||busyRef.current||readSession()?.user?.id!==userId)return;
  const current=context.current;
  if(!mounted.current||!current.enabled||current.userId!==userId||current.workspaceId!==workspaceId||current.sourcePurchaseId!==sourcePurchaseId)return;
  busyRef.current=true;setBusy(true);setMessage('Conferindo estorno na API...');
  try{
   const result=await onSave(request.target,request.fields);
   if(!mounted.current)return;
   setLocked(true);
   if(result.phase==='confirmed'){setMessage('Estorno confirmado pelo recibo.');return;}
   if(result.phase==='rejected'){
    setMessage(result.code==='QA_CREDIT_REVERSAL_EXCEEDS_SOURCE'?'Valor acima do saldo estornável. Nenhuma gravação. Reabra para consultar o saldo atual.':
      result.code==='QA_CREDIT_REVERSAL_DUPLICATE'?'Devolução equivalente já registrada. Nenhuma gravação.':
      'Estorno rejeitado pela API. Nenhuma gravação. Reabra a compra para conferir os dados.');
   }else setMessage('Confirmação não comprovada. Feche e consulte o recibo. Não reenvie o estorno.');
  }catch{if(mounted.current){setLocked(true);setMessage('Não foi possível confirmar o estorno. Confira a recuperação antes de tentar outra operação.');}}
  finally{busyRef.current=false;if(mounted.current)setBusy(false);}
 }
 return <dialog ref={root} className="meg-t10-expense-subdialog meg-t10-benefit-reversal" aria-labelledby={titleId}
  onCancel={e=>{e.preventDefault();close();}} data-testid="stage10-credit-reversal-dialog">
  <header><h3 id={titleId}><Icon name="clock"/> Estornar compra</h3><button type="button" aria-label="Fechar estorno" disabled={busy} onClick={close}>×</button></header>
  <div className="meg-t10-benefit-reversal-body">
   {!snapshot&&!message&&<p role="status">Consultando saldo estornável...</p>}
   {snapshot&&<>
    <section className="meg-t10-expense-panel meg-t10-benefit-reversal-panel" aria-label="Compra original">
     <strong>{snapshot.description}</strong><span>{cardName} | Crédito</span>
     <span>Data: {snapshot.sourceDate.split('-').reverse().join('/')}</span>
     <dl><div><dt>Valor original</dt><dd>{reversalMoneyLabel(snapshot.originalDecimal)}</dd></div>
      <div><dt>Já estornado</dt><dd>{reversalMoneyLabel(snapshot.reversedDecimal)}</dd></div>
      <div className="meg-t10-benefit-reversal-available"><dt>Disponível para estorno</dt><dd>{reversalMoneyLabel(snapshot.remainingDecimal)}</dd></div></dl>
     {!snapshot.eligible&&<p role="status">Compra integralmente estornado. Nenhuma nova devolução permitida.</p>}
    </section>
    {snapshot.eligible&&<section className="meg-t10-expense-panel meg-t10-benefit-reversal-panel" aria-label="Dados da devolução">
     <label>Data da devolução<input type="date" min={snapshot.sourceDate} required value={draft.date} disabled={disabled} onChange={e=>change('date',e.target.value)}/></label>
     <label>Mês da fatura que recebeu o crédito<input type="month" required value={draft.statementMonth} disabled={disabled} onChange={e=>change('statementMonth',e.target.value)}/></label>
     <label>Valor da devolução (R$)<input type="text" inputMode="decimal" autoComplete="off" placeholder="0,00" maxLength={18} required value={draft.amountInput} disabled={disabled} onChange={e=>change('amountInput',e.target.value)}/></label>
     <button type="button" className="meg-t10-benefit-reversal-full" disabled={disabled} onClick={()=>change('amountInput',snapshot.remainingDecimal.replace('.',','))}>Usar saldo estornável</button>
     <label>Motivo da devolução<textarea required rows={3} maxLength={1000} value={draft.reason} disabled={disabled} onChange={e=>change('reason',e.target.value)}/></label>
     <small>O lançamento original será preservado. O crédito será registrado na fatura indicada, sem alterar o saldo bancário ou cancelar parcelas futuras.</small>
    </section>}
   </>}
   {validationMessage&&<p role="status">{validationMessage}</p>}
   {message&&<p role="status">{message}</p>}
   {!enabled&&!busy&&<p role="status">Gravação indisponível neste contexto.</p>}
  </div>
  <footer className="meg-t10-expense-footer">
   <button className="meg-t10-expense-footer-back" type="button" disabled={busy} onClick={close}>Cancelar</button>
   <button className="meg-t10-expense-footer-save" type="button" disabled={!request||disabled} onClick={()=>void save()}>{busy?'Conferindo...':'Confirmar estorno'}</button>
  </footer>
 </dialog>;
}
