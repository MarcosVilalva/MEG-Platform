import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {DataGrid} from '../datagrid/DataGrid';
import type {CardHistoryRow} from './qa-card-history-contract';
import type {CardEditSelection} from '../integrated-qa/stage10-qa-credit-editor-contract';
import {displayMoney} from './authorized-history';
import {applyFilters} from '../datagrid/core';
import type {DataGridColumn,DataGridFilterState} from '../datagrid/types';
import type {HomeFinancialData} from '../home/HomeDashboard';
import type {CanonicalFilteredHistorySummary} from '../../app/finance-client';
import {LaunchIcon, type LaunchIconName} from './LaunchIcon';
import {launchCategoryIcon} from './category-icon';
import {LaunchCategoryBadge} from './LaunchCategoryBadge';
import {LaunchPaymentBadge} from './LaunchPaymentBadge';
import {ActionGlyph,LaunchRowQaActions,type QaLaunchTarget} from '../stage10/LaunchActionsQa';
import {QaBatchEditor} from '../stage10/BatchEditQa';
import type {ExpenseCatalogs} from '../stage10/ExpenseForm';
import {applySavedFilter,readSavedFilters,saveNamedFilter,savedFiltersKey,serializeSavedFilters,MAX_SAVED_FILTERS,
 type SavedLaunchesFilter,type LaunchesFilterPreset} from './saved-filters';
export type {LaunchesFilterPreset} from './saved-filters';
import {periodBounds,periodForMonth,periodLabel,validDay,type LaunchPeriod} from './period-scope';
import './launches-stage09.css';

/**
 * Etapa 09: tela somente de LEITURA para validação visual.
 * previewData é a fixture isolada já usada pela Home homologada.
 * Não contém criação, edição, exclusão, liquidação nem regra financeira.
 * Totais financeiros vêm apenas do read model (summary) e ficam ocultos
 * quando os filtros deixam de representar o conjunto canônico do mês.
 */
type Props={
 data:HomeFinancialData;cardHistory?:CardHistoryRow[]|null;onNew:()=>void;onHome:()=>void;
 mode?:'preview'|'live';periodMonth?:string;userId?:string;
 exportUserName?:string;onRefresh?:()=>void;onPeriodChange?:(month:string)=>void;
 periodSelection?:LaunchPeriod;onPeriodSelectionChange?:(period:LaunchPeriod)=>void;
 rememberedFilters?:Partial<LaunchesFilterPreset>;
 globalSearch?:{query:string;revision:number};
 onRememberFilters?:(value:LaunchesFilterPreset)=>void;
 onFilteredSummary?:(criteria:LaunchesFilterPreset,grid:DataGridFilterState,signal:AbortSignal)=>Promise<CanonicalFilteredHistorySummary|null>;
 /** Stage 10 opt-in QA only. Main, read models and finance writers are unchanged. */
 qaActions?:boolean;
 /** Real-data mode permits viewing the approved editor, never mutations or batch editing. */
 readOnlyRealData?:boolean;
 onQaEdit?:(row:QaLaunchTarget)=>void;
 onQaCardEdit?:(selection:CardEditSelection)=>void;
 onQaBenefitEdit?:(row:QaLaunchTarget)=>void;
 qaBenefitEditIds?:ReadonlySet<string>;
 qaBenefitReversalIds?:ReadonlySet<string>;
 onQaBenefitReversal?:(row:QaLaunchTarget)=>void;
 qaIncomeEditIds?:ReadonlySet<string>;
 onQaDuplicate?:(row:QaLaunchTarget)=>void;
 onQaNotice?:(message:string)=>void;
 qaBatchCatalogs?:ExpenseCatalogs;
};
type Row=Record<string,unknown>&{
 id:string;date:string;description:string;category:string;account:string;
 paymentMethod:string;status:string;type:string;signedAmount:number;
 notes:string;categoryId:string;accountId:string;
 categoryOrigin:'canonical'|'historical'|'unclassified';
 typeLabel:string;statusLabel:string;competence:string;
 weekday:string;launchType:string;expenseClass:string;group:string;
 situation:string;modality:string;historicalNotes:string;
 accountKind:'monetary'|'benefit'|'unknown';
 qaUnassignedPending?:boolean;
 cardInstallment?:CardHistoryRow;
};
type HistoryLabels={
 weekday?:string;launchType?:string;expenseClass?:string;
 group?:string;situation?:string;modality?:string;observations?:string;
};
const fmt=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
const dateFmt=(day:string)=>/^\d{4}-\d{2}-\d{2}$/.test(day)?day.slice(8)+'/'+day.slice(5,7)+'/'+day.slice(0,4):'—';
const shortType:Record<string,string>={income:'Receita',expense:'Despesa',transfer:'Transferência',investment:'Investimento',redemption:'Resgate',adjustment:'Ajuste'};
const shortStatus:Record<string,string>={paid:'Pago',planned:'Planejado',confirmed:'Confirmado',draft:'Rascunho',reconciled:'Conciliado',archived:'Arquivado'};
const palette=['#feb83e','#8194aa','#2f97e8','#b74aca','#f4d653','#23c9af','#807ab4','#35b982'];
function currency(value:number|null|undefined){return typeof value==='number'&&Number.isFinite(value)?fmt.format(value):'—'}
function readable(unknownValue:unknown){return typeof unknownValue==='string'&&unknownValue.trim()?unknownValue:'Não informado'}
function sourceRows(source:HomeFinancialData,cardHistory:CardHistoryRow[]|null):Row[]{
 const categories=new Map(source.categories.map(entry=>[entry.id,entry.name]));
 const accounts=new Map(source.accounts.map(entry=>[entry.id,entry.name]));
 const accountKinds=new Map(source.accounts.map(entry=>[entry.id,entry.type]));
 const events:Row[]=source.transactions.map(item=>{
  const original=item as typeof item & {
   notes?:string;legacyCategoryName?:string;paymentMethod?:{name?:string};qaUnassignedPending?:boolean;
   paymentMethodName?:string;sourceDetails?:{paymentMethod?:string};
   competence?:string;sourceLabels?:HistoryLabels;
   sourcePayload?:Record<string,unknown>|null;
  };
  const canonical=categories.get(item.categoryId||'');
  const originalCategory=original.legacyCategoryName?.trim()
   ||(typeof original.sourcePayload?.category==='string'?original.sourcePayload.category.trim():'');
  const hasLegacyLabel=Boolean(originalCategory&&originalCategory.toLocaleLowerCase('pt-BR')!=='sem categoria');
  const category=canonical||originalCategory||'Sem categoria';
  const categoryOrigin:Row['categoryOrigin']=canonical?'canonical':hasLegacyLabel?'historical':'unclassified';
  return {
   id:item.id,date:item.date.slice(0,10),description:item.description,
    accountKind:(accountKinds.get(item.accountId||'')==='benefit'?'benefit':accountKinds.get(item.accountId||'')==='checking'?'monetary':'unknown') as Row['accountKind'],
   category,categoryOrigin,qaUnassignedPending:original.qaUnassignedPending===true,
   account:accounts.get(item.accountId||'')||'Sem conta',
   paymentMethod:readable(original.paymentMethod?.name||original.paymentMethodName||original.sourceDetails?.paymentMethod),
   status:item.status,type:item.type,signedAmount:item.signedAmount,
   notes:original.notes||'',categoryId:item.categoryId||'',accountId:item.accountId||'',
   typeLabel:shortType[item.type]||item.type,
   statusLabel:shortStatus[item.status]||item.status,
   competence:original.competence||'',
   weekday:original.sourceLabels?.weekday||'',
   launchType:original.sourceLabels?.launchType||'',
   expenseClass:original.sourceLabels?.expenseClass||'',
   group:original.sourceLabels?.group||'',
   situation:original.sourceLabels?.situation||'',
   modality:original.sourceLabels?.modality||'',
   historicalNotes:original.sourceLabels?.observations||''
  };
 });
 // Presentation only: card rows have separate identity and never become FinancialEvents.
 const cards:Row[]=(cardHistory??[]).map(row=>({
  id:row.id,date:row.dueDate,description:row.description+' ('+row.installmentNo+'/'+row.installmentQty+')',
  category:row.categoryName||'Sem categoria',categoryOrigin:row.categoryName?'canonical':'unclassified',
  account:row.cardName,accountId:'card:'+row.cardId,accountKind:'unknown',
  paymentMethod:'Cartão de crédito',type:'expense',typeLabel:'Parcela de cartão',
  status:row.displayStatus,statusLabel:({pending:'Pendente',partial:'Parcial',paid:'Pago'})[row.displayStatus],
  signedAmount:displayMoney(row.signedAmountDecimal),notes:row.notes,categoryId:row.categoryId||'',
  competence:row.competence,weekday:'',launchType:'',expenseClass:'',group:'',situation:'',modality:'Crédito',historicalNotes:'',
  cardInstallment:row,
 }));
 return [...events,...cards].sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id));
}
function DemoBreakdown({rows,mode}:{rows:Row[];mode:'preview'|'live'}){
 // Contagem de itens de despesa, não cálculo de gasto nem saldo.
 const segments=useMemo(()=>{
  const counts=new Map<string,number>();
  for(const row of rows)if(row.type==='expense')counts.set(row.category,(counts.get(row.category)||0)+1);
  const total=[...counts.values()].reduce((a,b)=>a+b,0);
  let start=0;
  return [...counts].sort((a,b)=>b[1]-a[1]).map(([category,count],index)=>{
   const percent=total?count/total*100:0;
   const current={category,count,percent,start,color:palette[index%palette.length]};
   start+=percent;return current;
  });
 },[rows]);
 const image=segments.length?'conic-gradient('+segments.map(s=>`${s.color} ${s.start}% ${s.start+s.percent}%`).join(', ')+')':'conic-gradient(#12353d 0 100%)';
 return <>
  <div className="meg-l09-distribution-body">
   <div className="meg-l09-donut" style={{background:image}} role="img" aria-label={segments.length?segments.map(s=>s.category+': '+s.count+' lançamento(s)').join('; '):'Sem despesas no filtro'}>
    <div className="meg-l09-donut-hole"><strong>{rows.filter(row=>row.type==='expense').length}</strong><small>despesas</small></div>
   </div>
   <div className="meg-l09-legend">
    {segments.length?segments.map(s=><div className="meg-l09-legend-item" key={s.category}><span className="meg-l09-swatch" style={{background:s.color}}/><span title={s.category}>{s.category}</span><strong>{s.count}</strong><small>{s.percent.toFixed(0)}%</small></div>):<p>Sem despesas nesta seleção.</p>}
   </div>
  </div>
  <p className="meg-l09-hint">{mode==='preview'?'Prévia: distribuição pela quantidade de registros. Valores financeiros dependem do read model canônico.':'Distribuição por quantidade de registros, não por valores ou saldo financeiro.'}</p>
 </>;
}

/** Detalhes exclusivos da leitura operacional. Não oferece writers financeiros. */
function LaunchDetailModal({row,onClose}:{row:Row;onClose:()=>void}){
 const surfaceRef=useRef<HTMLElement|null>(null);
 const closeRef=useRef<HTMLButtonElement|null>(null);
 useEffect(()=>{
  const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
  const previousOverflow=document.body.style.overflow;
  document.body.style.overflow='hidden';
  closeRef.current?.focus();
  const onKey=(event:KeyboardEvent)=>{
   if(event.key==='Escape'){event.preventDefault();onClose();return;}
   if(event.key!=='Tab')return;
   const focusable=[...(surfaceRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled),[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])')??[])].filter(node=>node.getClientRects().length>0);
   if(!focusable.length){event.preventDefault();surfaceRef.current?.focus();return;}
   const first=focusable[0],last=focusable[focusable.length-1];
   if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
   else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
  };
  document.addEventListener('keydown',onKey);
  return ()=>{document.removeEventListener('keydown',onKey);document.body.style.overflow=previousOverflow;previous?.focus();};
 },[onClose]);

 const main:[string,string][]=[
  ['Data',dateFmt(row.date)],['Competência',/^\d{4}-\d{2}$/.test(row.competence)?row.competence.slice(5,7)+'/'+row.competence.slice(0,4):readable(row.competence)],
  ['Tipo',row.typeLabel],['Status',row.statusLabel],['Categoria',row.category],
  ['Conta / Cartão',row.account],['Forma de pagamento',row.paymentMethod],
  ...(row.cardInstallment?[
   ['Data da compra',dateFmt(row.cardInstallment.purchaseDate)],
   ['Mês de fechamento da fatura',row.cardInstallment.statementMonth],
   ['Parcela',row.cardInstallment.installmentNo+'/'+row.cardInstallment.installmentQty],
   ['Saldo da parcela',currency(displayMoney(row.cardInstallment.remainingDecimal))],
  ] as [string,string][]:[]),
 ];
 const original=([
  ['Tipo de lançamento original',row.launchType],['Classificação original',row.expenseClass],
  ['Grupo original',row.group],['Situação original',row.situation],
  ['Modalidade original',row.modality],['Dia da semana original',row.weekday],
  ['Observações originais',row.historicalNotes]
 ] as [string,string][]).filter(([,value])=>Boolean(value.trim()));
 return createPortal(
  <div className="meg-l09-modal-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)onClose();}}>
   <section className="meg-l09-modal" role="dialog" aria-modal="true" aria-labelledby="meg-l09-dialog-title" aria-describedby="meg-l09-dialog-description" ref={surfaceRef} tabIndex={-1}>
    <header className="meg-l09-modal-header">
     <div><span className="meg-l09-modal-eyebrow">CONSULTA DE LANÇAMENTO</span><h2 id="meg-l09-dialog-title">{row.description}</h2><p id="meg-l09-dialog-description">Dados autenticados da API financeira. Somente leitura.</p></div>
     <button ref={closeRef} type="button" className="meg-l09-modal-close" onClick={onClose} aria-label="Fechar detalhes">×</button>
    </header>
    <div className="meg-l09-modal-scroll">
     <div className="meg-l09-modal-amount">
      <span>Valor do lançamento</span><strong className={row.signedAmount>=0?'is-positive':'is-negative'}>{row.signedAmount>0?'+ ':''}{currency(row.signedAmount)}</strong>
     </div>
     <dl className="meg-l09-modal-fields">{main.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{label==='Categoria'?<LaunchCategoryBadge category={value}/>:label==='Forma de pagamento'?<LaunchPaymentBadge method={value}/>:value}</dd></div>)}</dl>
     {row.notes.trim()&&<div className="meg-l09-modal-note"><strong>Observações</strong><p>{row.notes}</p></div>}
     {original.length>0&&<details className="meg-l09-modal-history"><summary>Dados originais do histórico <span>{original.length}</span></summary>
      <p>Rótulos preservados da importação, sem alterar as classificações atuais.</p>
      <dl className="meg-l09-modal-fields">{original.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
     </details>}
    </div>
    <footer className="meg-l09-modal-footer"><span>Edição, exclusão e baixa permanecem indisponíveis nesta etapa.</span><button type="button" onClick={onClose}>Fechar</button></footer>
   </section>
  </div>,document.body
 );
}
function toQaTarget(row:Row):QaLaunchTarget{return {id:row.id,description:row.description,date:row.date,notes:row.notes,
 type:row.type,status:row.status,categoryId:row.categoryId,category:row.category,
 accountId:row.accountId,account:row.account,accountKind:row.accountKind,
 paymentMethod:row.paymentMethod,signedAmount:row.signedAmount};}
export function LaunchesStage09({data,cardHistory=null,onNew,onHome,mode='preview',periodMonth='2026-10',userId,exportUserName,onRefresh,onPeriodChange,periodSelection,onPeriodSelectionChange,rememberedFilters,globalSearch,onRememberFilters,onFilteredSummary,
 qaActions=false,readOnlyRealData=false,onQaEdit,onQaCardEdit,onQaBenefitEdit,qaBenefitEditIds,qaBenefitReversalIds,onQaBenefitReversal,qaIncomeEditIds,onQaDuplicate,onQaNotice,qaBatchCatalogs}:Props){
 const startOfMonth=periodMonth+'-01';
 const endOfMonth=new Date(Date.UTC(Number(periodMonth.slice(0,4)),Number(periodMonth.slice(5,7)),0)).toISOString().slice(0,10);
 const period=periodSelection??periodForMonth(periodMonth);
 const scopeBounds=periodBounds(period);
 const scopeStart=scopeBounds?.start??'';
 const scopeEnd=scopeBounds?.end??'';
 const [yearDraft,setYearDraft]=useState(period.month.slice(0,4));
 useEffect(()=>setYearDraft(period.month.slice(0,4)),[period.month]);
 const [search,setSearch]=useState(rememberedFilters?.search??globalSearch?.query??'');
 const [kind,setKind]=useState(rememberedFilters?.kind??'all');
 const [category,setCategory]=useState(rememberedFilters?.category??'all');
 const [account,setAccount]=useState(rememberedFilters?.account??'all');
 const [paymentMethod,setPaymentMethod]=useState(rememberedFilters?.paymentMethod??'all');
 const [start,setStart]=useState(rememberedFilters?.start??scopeStart);
 const [end,setEnd]=useState(rememberedFilters?.end??scopeEnd);
 useEffect(()=>{
  if(mode==='live')onRememberFilters?.({search,kind,category,account,paymentMethod,start,end});
 },[search,kind,category,account,paymentMethod,start,end,mode,onRememberFilters]);
 const [advanced,setAdvanced]=useState<DataGridFilterState>({});
 const [applyGridPreset,setApplyGridPreset]=useState<{revision:number;filters:DataGridFilterState}|undefined>();
 const [savedFilters,setSavedFilters]=useState<SavedLaunchesFilter[]>(()=>{
  if(mode!=='live'||!userId||typeof window==='undefined')return [];
  try{return readSavedFilters(window.localStorage.getItem(savedFiltersKey(userId)));}catch{return [];}
 });
 const [selectedFavorite,setSelectedFavorite]=useState('');
 const [topFiltersOpen,setTopFiltersOpen]=useState(mode==='live'&&readOnlyRealData);
 useEffect(()=>{
  if(mode!=='live'||!globalSearch?.revision)return;
  // A busca global desconsidera filtros locais preexistentes do outro periodo.
  // O resumo financeiro continua sendo calculado exclusivamente na API.
  setSearch(globalSearch.query);
  setKind('all');setCategory('all');setAccount('all');setPaymentMethod('all');
  setStart(scopeStart);setEnd(scopeEnd);setAdvanced({});
  setTopFiltersOpen(true);
 },[globalSearch?.revision]);
 const [savingFavorite,setSavingFavorite]=useState(false);
 const [favoriteName,setFavoriteName]=useState('');
 const [confirmDelete,setConfirmDelete]=useState(false);
 const [favoriteMessage,setFavoriteMessage]=useState('');
 const currentCriteria:LaunchesFilterPreset={search,kind,category,account,paymentMethod,start,end};
 const canonicalCriteria:LaunchesFilterPreset={
  ...currentCriteria,
  start:scopeStart&&start?start>scopeStart?start:scopeStart:start||scopeStart,
  end:scopeEnd&&end?end<scopeEnd?end:scopeEnd:end||scopeEnd,
 };
 const invalidIntersection=Boolean(canonicalCriteria.start&&canonicalCriteria.end&&canonicalCriteria.start>canonicalCriteria.end);
 const persistFavorites=(next:SavedLaunchesFilter[]):boolean=>{
  if(mode!=='live'||!userId)return false;
  try{
   window.localStorage.setItem(savedFiltersKey(userId),serializeSavedFilters(next));
   setSavedFilters(next);return true;
  }catch{
   setFavoriteMessage('O navegador não permitiu salvar as preferências neste dispositivo.');
   return false;
  }
 };
 const saveFavorite=()=>{
  try{
   const next=saveNamedFilter(savedFilters,favoriteName,currentCriteria,advanced,periodMonth,
    typeof crypto!=='undefined'&&typeof crypto.randomUUID==='function'?crypto.randomUUID():String(Date.now())+'-'+Math.random().toString(16).slice(2));
   if(!persistFavorites(next))return;
   setSelectedFavorite(next[next.length-1].id);
   setFavoriteMessage('Filtro favorito salvo neste navegador.');
   setSavingFavorite(false);setFavoriteName('');setConfirmDelete(false);
  }catch(error){setFavoriteMessage(error instanceof Error?error.message:'Não foi possível salvar o filtro.');}
 };
 const applyFavorite=(id:string)=>{
  const preset=savedFilters.find(item=>item.id===id);
  if(!preset){setSelectedFavorite('');return;}
  const criteria=applySavedFilter(preset,periodMonth);
  setSearch(criteria.search);setKind(criteria.kind);setCategory(criteria.category);
  setAccount(criteria.account);setPaymentMethod(criteria.paymentMethod);
  setStart(criteria.start);setEnd(criteria.end);
  setAdvanced(preset.gridFilters);
  setApplyGridPreset(previous=>({revision:(previous?.revision||0)+1,filters:preset.gridFilters}));
  setSelectedFavorite(id);setConfirmDelete(false);setSavingFavorite(false);
  setFavoriteMessage('Filtro “'+preset.name+'” aplicado.');
 };
 const removeFavorite=()=>{
  if(!confirmDelete){setConfirmDelete(true);return;}
  const next=savedFilters.filter(item=>item.id!==selectedFavorite);
  if(persistFavorites(next)){
   setSelectedFavorite('');setConfirmDelete(false);
   setFavoriteMessage('Filtro favorito excluído. Os filtros atuais continuam aplicados.');
  }
 };

 const [selectedId,setSelectedId]=useState<string|null>(null);
 const [modalId,setModalId]=useState<string|null>(null);
 const [distributionOpen,setDistributionOpen]=useState(false);
 const [gridFocus,setGridFocus]=useState(false);
 const [headerCompact,setHeaderCompact]=useState(false);
 // O scrollport da Web é .meg-main, não window. A histerese evita
 // alternância constante quando a redução do banner muda sua altura.
 useEffect(()=>{
  if(mode!=='live'||gridFocus)return;
  const main=document.querySelector<HTMLElement>('.meg-main');
  if(!main)return;
  const sync=()=>{
   if(main.scrollTop>=190)setHeaderCompact(true);
   else if(main.scrollTop<=70)setHeaderCompact(false);
  };
  sync();
  main.addEventListener('scroll',sync,{passive:true});
  return ()=>main.removeEventListener('scroll',sync);
 },[mode,gridFocus]);
 const focusScrollRef=useRef(0);
 const wasGridFocused=useRef(false);
 useEffect(()=>{
  if(mode!=='live')return;
  const main=document.querySelector<HTMLElement>('.meg-main');
  if(!main)return;
  if(gridFocus){
   focusScrollRef.current=main.scrollTop;
   wasGridFocused.current=true;
   main.scrollTop=0;
  }else if(wasGridFocused.current){
   wasGridFocused.current=false;
   const position=focusScrollRef.current;
   requestAnimationFrame(()=>{if(main.isConnected)main.scrollTop=position;});
  }
 },[gridFocus,mode]);
 useEffect(()=>{
  if(!gridFocus||mode!=='live')return;
  const onKey=(event:KeyboardEvent)=>{
   if(event.key==='Escape'&&!modalId){event.preventDefault();setGridFocus(false);}
  };
  document.addEventListener('keydown',onKey);
  return ()=>document.removeEventListener('keydown',onKey);
 },[gridFocus,mode,modalId]);
 const [detailsOpen,setDetailsOpen]=useState(false);
 const detailsPanelRef=useRef<HTMLElement|null>(null);
 const closeModal=useCallback(()=>setModalId(null),[]);
 const openDetails=useCallback((id:string)=>{
  if(mode==='live'){setModalId(id);return;}
  setSelectedId(id);
  setDetailsOpen(true);
  window.requestAnimationFrame(()=>detailsPanelRef.current?.scrollIntoView({block:'nearest',behavior:'smooth'}));
 },[mode]);
 const [showNotes,setShowNotes]=useState(false);
 const allRows=useMemo(()=>sourceRows(data,cardHistory),[data,cardHistory]);
 const cardFilterOptions=useMemo(()=>Array.from(new Map((cardHistory??[]).map(row=>['card:'+row.cardId,row.cardName]))),[cardHistory]);
 const [qaSelectedKeys,setQaSelectedKeys]=useState<string[]>([]);
 const [qaBatchOpen,setQaBatchOpen]=useState(false);
 const onQaSelection=useCallback(({selectedKeys}:{selectedKeys:string[];filteredKeys:string[]})=>{
  setQaSelectedKeys(previous=>previous.length===selectedKeys.length&&previous.every(key=>selectedKeys.includes(key))?previous:selectedKeys);
 },[]);
 const qaSelectedRows=useMemo(()=>{
  const chosen=new Set(qaSelectedKeys);
  return allRows.filter(row=>chosen.has(row.id)&&!row.cardInstallment).map(toQaTarget);
 },[qaSelectedKeys,allRows]);
 const qaCategories=useMemo(()=>Array.from(new Map(allRows.filter(row=>row.categoryId).map(row=>[row.categoryId,{id:row.categoryId,name:row.category}])).values()),[allRows]);
 const paymentMethodOptions=useMemo(()=>[...new Set(
   allRows.map(row=>row.paymentMethod).filter(value=>value&&value!=='Não informado')
  )].sort((left,right)=>left.localeCompare(right,'pt-BR')),[allRows]);
 const legacyCategoryOptions=useMemo(()=>[...new Set(
  allRows.filter(row=>!row.categoryId && row.category!=='Sem categoria').map(row=>row.category)
 )].sort((left,right)=>left.localeCompare(right,'pt-BR')),[allRows]);
 const rows=useMemo(()=>allRows.filter(row=>
   (!search||[row.description,row.category,row.account,row.paymentMethod,row.typeLabel,row.statusLabel,row.competence,
    row.weekday,row.launchType,row.expenseClass,row.group,row.situation,row.modality,row.notes,row.historicalNotes]
    .some(value=>value.toLocaleLowerCase('pt-BR').includes(search.toLocaleLowerCase('pt-BR'))))
   &&(kind==='all'||row.type===kind)
   &&(category==='all'||row.categoryId===category
    ||(category.startsWith('legacy:')&&!row.categoryId&&row.category===category.slice(7)))
   &&(account==='all'||row.accountId===account)
   &&(paymentMethod==='all'||row.paymentMethod===paymentMethod)
   &&(!start||row.date>=start)&&(!end||row.date<=end)
 ),[allRows,search,kind,category,account,paymentMethod,start,end]);
 const columns=useMemo<DataGridColumn<Row>[]>(()=>{
 const extraColumns:DataGridColumn<Row>[]=[
  // Somente campos financeiros canônicos no grid principal. Campos legados
  // permanecem íntegros no modal, sem duplicar colunas com semântica distinta.
  {key:'typeLabel',label:'Tipo',type:'enum',width:145,minWidth:110,sortable:true,filterable:true},
  {key:'statusLabel',label:'Status',type:'enum',width:138,minWidth:105,sortable:true,filterable:true},
  {key:'competence',label:'Competência',type:'text',width:144,minWidth:120,sortable:true,filterable:true,
   render:(value)=>/^\d{4}-\d{2}$/.test(String(value))?String(value).slice(5,7)+'/'+String(value).slice(0,4):readable(value)},
 ];
 return [
  ...(mode==='live'?[{key:'id',label:'Ações',type:'text',width:qaActions?78:82,minWidth:qaActions?72:72,sortable:false,filterable:false,
    render:(_value:unknown,row:Row)=>qaActions
     ? <LaunchRowQaActions row={toQaTarget(row)} readOnlyRealData={readOnlyRealData} canEdit={row.cardInstallment?Boolean(onQaCardEdit):(row.type==='income'&&Boolean(onQaEdit)&&qaIncomeEditIds?.has(row.id)===true||row.type==='expense'&&((row.accountKind==='monetary'||row.qaUnassignedPending===true)?Boolean(onQaEdit):row.accountKind==='benefit'&&Boolean(onQaBenefitEdit)&&qaBenefitEditIds?.has(row.id)===true))}
        canReverse={!row.cardInstallment&&row.accountKind==='benefit'&&qaBenefitReversalIds?.has(row.id)===true&&Boolean(onQaBenefitReversal)} onReverse={()=>onQaBenefitReversal?.(toQaTarget(row))}
        canDuplicate={!row.cardInstallment&&row.type==='expense'&&row.accountKind==='monetary'&&Boolean(onQaDuplicate)}
        onView={()=>openDetails(row.id)} onEdit={()=>row.cardInstallment
         ?onQaCardEdit?.({purchaseId:row.cardInstallment.purchaseId,installmentId:row.cardInstallment.installmentId})
         :row.accountKind==='benefit'?onQaBenefitEdit?.(toQaTarget(row)):onQaEdit?.(toQaTarget(row))}
        onDuplicate={()=>onQaDuplicate?.(toQaTarget(row))} onNotice={message=>onQaNotice?.(message)}/>
     : <button className="meg-l09-row-menu meg-l09-row-view" type="button" title="Ver detalhes do lançamento" aria-label={'Ver detalhes de '+row.description} data-tooltip="Ver detalhes" onClick={()=>openDetails(row.id)}><LaunchIcon name="details3d" width={22} height={22}/></button>} as DataGridColumn<Row>]:[]),
  {key:'date',label:'Data',type:'date',width:128,minWidth:100,sortable:true,filterable:true,render:(value)=>dateFmt(String(value))},
  {key:'description',label:'Descrição',type:'text',width:218,minWidth:160,sortable:true,filterable:true,
   render:(_value,row)=><button type="button" className="meg-l09-open-row" onClick={()=>openDetails(row.id)} title={'Abrir detalhes de '+row.description}>{row.description}</button>},
  {key:'category',label:'Categoria',type:'enum',width:160,minWidth:128,sortable:true,filterable:true,
   render:(_value,row)=>mode==='live'
    ? <LaunchCategoryBadge category={row.category} origin={row.categoryOrigin}/>
    : <span className={'meg-l09-chip '+(row.type==='income'?'is-income':row.category==='Supermercado'?'is-food':'')} title={row.category}>
       <LaunchIcon name={launchCategoryIcon(row.category)} width={17} height={17} strokeWidth={1.9}/>
       <span className="meg-l09-chip-label">{row.category}</span>
      </span>},
  {key:'account',label:'Conta / Cartão',type:'enum',width:174,minWidth:135,sortable:true,filterable:true,
   render:(_value,row)=><span className="meg-datagrid-enum-pill meg-l09-account-pill"
    title={row.account} aria-label={row.account}>
    <span className="meg-datagrid-enum-dot" aria-hidden="true"/>
    <span className="meg-l09-account-text">{row.account}</span>
   </span>},
  {key:'paymentMethod',label:'Forma de pagamento',type:'enum',width:182,minWidth:155,sortable:true,filterable:true,
   render:(_value,row)=>mode==='live'?<LaunchPaymentBadge method={row.paymentMethod}/>:row.paymentMethod},
  {key:'signedAmount',label:'Valor',type:'currency',width:142,minWidth:125,sortable:true,filterable:true,
   render:(_value,row)=><strong className={'meg-l09-money '+(row.signedAmount>=0?'is-positive':'is-negative')}>{row.signedAmount>0?'+ ':''}{currency(row.signedAmount)}</strong>},
  ...(mode==='preview'?[{key:'id',label:'Ações',type:'text',width:84,minWidth:72,sortable:false,filterable:false,
   render:(_value:unknown,row:Row)=><button className="meg-l09-row-menu" type="button" title="Ver lançamento" aria-label={'Detalhes de '+row.description} onClick={()=>openDetails(row.id)}>•••</button>} as DataGridColumn<Row>]:[]),
  ...(mode==='live'?extraColumns:[]),
 ];},[openDetails,mode,qaActions,readOnlyRealData,onQaEdit,onQaCardEdit,onQaBenefitEdit,qaBenefitEditIds,qaBenefitReversalIds,onQaBenefitReversal,qaIncomeEditIds,onQaDuplicate,onQaNotice]);
 const onGridFilter=useCallback(({filters}:{filters:DataGridFilterState})=>setAdvanced(filters),[]);
 // Os filtros do formulário e os do DataGrid pertencem à mesma consulta:
 // "Limpar tudo" precisa zerar os dois, inclusive o favorito selecionado.
 const clearAllLaunchFilters=()=>{
  setSearch('');setKind('all');setCategory('all');setAccount('all');
  setPaymentMethod('all');setStart(scopeStart);setEnd(scopeEnd);
  setAdvanced({});
  setApplyGridPreset(current=>({revision:(current?.revision??0)+1,filters:{}}));
  setSelectedFavorite('');setConfirmDelete(false);setSavingFavorite(false);
  setFavoriteMessage('');
 };
 const shownRows=useMemo(()=>applyFilters(rows,columns,advanced),[rows,columns,advanced]);
 const chosen=allRows.find(row=>row.id===selectedId)??shownRows[0]??null;
 const modalRow=mode==='live'?allRows.find(row=>row.id===modalId)??null:null;
 const filtered=Boolean(period.mode!=='month'||search||kind!=='all'||category!=='all'||account!=='all'||paymentMethod!=='all'||start!==scopeStart||end!==scopeEnd||Object.keys(advanced).some(key=>{const f=advanced[key];return Boolean(f?.selected?.length||f?.operator||f?.booleanValue!==undefined&&f?.booleanValue!==null)}));
 // O navegador só encaminha critérios; nenhuma regra monetária é calculada aqui.
 const [filteredSummary,setFilteredSummary]=useState<{key:string;value:CanonicalFilteredHistorySummary}|null>(null);
 const filterKey=JSON.stringify({criteria:canonicalCriteria,grid:advanced});
 useEffect(()=>{
  setFilteredSummary(null);
  if(mode!=='live'||!filtered||!onFilteredSummary||invalidIntersection||account.startsWith('card:'))return;
  const controller=new AbortController();
  const timeout=setTimeout(()=>{
   void onFilteredSummary(canonicalCriteria,advanced,controller.signal)
    .then(value=>{if(!controller.signal.aborted&&value?.kind==='complete')setFilteredSummary({key:filterKey,value});})
    .catch(()=>{if(!controller.signal.aborted)setFilteredSummary(null);});
  },350);
  return ()=>{clearTimeout(timeout);controller.abort()};
 },[filterKey,filtered,onFilteredSummary,mode,invalidIntersection,account]);
 const summary=account.startsWith('card:')?null:filtered
  ? (filteredSummary?.key===filterKey&&filteredSummary.value.kind==='complete'?filteredSummary.value:null)
  : data.summary?.month===periodMonth?data.summary:null;
 const blank=summary===null;
 const stats=[
  {name:mode==='live'?'Resultado projetado':'Total no período',value:summary?.projectedResult,tag:'Resultado canônico',variant:'total'},
  {name:'Entradas',value:summary?.income,tag:mode==='live'?'Resumo da API':'Resumo da API / fixture',variant:'income'},
  {name:'Saídas',value:summary?.expense,tag:mode==='live'?'Resumo da API':'Resumo da API / fixture',variant:'expense'},
  {name:mode==='live'?'Resultado realizado':'Saldo no período',value:mode==='live'?summary?.realizedResult:summary?.projectedResult,tag:mode==='live'?'Consolidado pela API':'Resultado do período',variant:'balance'}
 ];
 const statisticsView=(
  <div className="meg-l09-stats">{stats.map(s=><section key={s.name} className={'meg-l09-stat is-'+s.variant}>
   <span className="meg-l09-stat-icon" aria-hidden="true"><LaunchIcon name={(mode==='live'
    ? ({income:'entry3d',expense:'exit3d',balance:'wallet3d',total:'projection3d'} as Record<string,LaunchIconName>)[s.variant]||'projection3d'
    : ({income:'trendUp',expense:'trendDown',balance:'wallet',total:'chart'} as Record<string,LaunchIconName>)[s.variant]||'chart')} width={25} height={25}/></span>
   <div><h2>{s.name}</h2><strong>{blank?'—':currency(s.value)}</strong><small>{blank?'Aguardando total da autoridade financeira':(cardHistory!==null?'Eventos financeiros da API':s.tag)}</small></div>
  </section>)}</div>
 );
 return <section className={'meg-l09'+(mode==='live'?' is-operational':'')+(gridFocus&&mode==='live'?' is-grid-focus':'')+(headerCompact&&mode==='live'&&!gridFocus?' is-header-compact':'')} aria-label="Lançamentos financeiros" data-icon-pack="phosphor">
  <div className={'meg-l09-hero-frame'+(mode==='live'?' is-sticky':'')}>
  <header className="meg-l09-hero">
   <div className="meg-l09-hero-intro"><h1>Lançamentos</h1><p>Visualize, filtre e gerencie todas as suas movimentações financeiras.</p></div>
   {qaActions?<div className="meg-l09-hero-actions">
      <button type="button" className="meg-l09-add" onClick={onNew}><LaunchIcon name="plus" width={19} height={19}/>Novo lançamento</button>
     </div>:<button type="button" className="meg-l09-add" onClick={onNew} disabled={mode==='live'}
      title={mode==='live'?'Formulário de criação protegido será integrado na etapa própria':undefined}><LaunchIcon name="plus" width={19} height={19}/>Novo lançamento</button>}
    {mode==='live'&&statisticsView}
  </header>
  </div>
  {mode==='preview'&&statisticsView}
  {mode==='live'
   ? <div className="meg-l09-preview-warning meg-l09-verification" role="note">
      <details className="meg-l09-verification-details">
       <summary><span className="meg-l09-verification-icon" aria-hidden="true">✓</span>Histórico verificado <span className="meg-l09-verification-hint">Detalhes da consulta</span></summary>
       <p>{readOnlyRealData?'O escopo foi consultado por rotas autenticadas. Todo o historico considera somente registros ativos, sem arquivados. Nenhuma lista parcial e apresentada como completa.':'Histórico autenticado e verificado integralmente.'} Use o ícone de visualização na primeira coluna para consultar os rótulos originais. Os indicadores vêm da API canônica, inclusive sob filtros personalizados quando o backend confirmar suporte. Se a agregação não for segura, ficam indisponíveis. Nenhum lançamento é alterado.</p>
      </details>
      {cardHistory!==null&&<p role="note">A grade inclui parcelas de cartão por vencimento. Os indicadores consideram apenas eventos financeiros da API, sem somar as parcelas normalizadas novamente. Pagamentos de fatura são registrados separadamente.</p>}
      {onRefresh&&<button type="button" className="meg-l09-refresh" onClick={onRefresh}>Atualizar consulta</button>}
     </div>
   : <p className="meg-l09-preview-warning" role="note">Prévia visual com dados de demonstração já existentes na Home. Não consulta, altera ou grava dados financeiros. Os totais canônicos são ocultados quando filtros personalizados são usados.</p>}
  <div className="meg-l09-workspace">
   <div className="meg-l09-left">
    <form className="meg-l09-filters" id="meg-l09-extra-filters" hidden={mode==='live'&&!topFiltersOpen}
     onSubmit={event=>event.preventDefault()} role="search" aria-label="Filtros complementares de lançamentos">
      {mode==='live'&&readOnlyRealData&&onPeriodSelectionChange?<>
       <label className="meg-l09-period-filter">
        <span className="sr-only">Abrangência do período</span>
        <select aria-label="Abrangência do período" value={period.mode} onChange={event=>{
         const next=event.target.value as LaunchPeriod['mode'];
         if(next==='month')onPeriodSelectionChange(periodForMonth(period.month));
         else if(next==='year')onPeriodSelectionChange({...period,mode:'year'});
         else if(next==='all')onPeriodSelectionChange({...period,mode:'all',start:'',end:''});
         else onPeriodSelectionChange({...period,mode:'range',start:startOfMonth,end:endOfMonth});
        }}>
         <option value="month">Mensal</option><option value="year">Anual</option>
         <option value="range">Intervalo personalizado</option><option value="all">Todo o histórico ativo</option>
        </select>
       </label>
       {period.mode==='month'&&<label className="meg-l09-period-filter">
        <span className="sr-only">Mês de referência</span>
        <input type="month" aria-label="Mês de referência" value={period.month} min="2000-01" max="2100-12"
         onChange={event=>{if(/^\d{4}-(0[1-9]|1[0-2])$/.test(event.target.value))onPeriodSelectionChange(periodForMonth(event.target.value));}}/>
       </label>}
       {period.mode==='year'&&<label className="meg-l09-period-filter">
        <span className="sr-only">Ano de referência</span>
        <input type="text" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} aria-label="Ano de referência"
         value={yearDraft} onChange={event=>{
          const year=event.target.value.replace(/[^0-9]/g,'').slice(0,4);
          setYearDraft(year);
          if(/^\d{4}$/.test(year)&&year!=='0000')
           onPeriodSelectionChange({...period,month:year+period.month.slice(4)});
         }}
         onBlur={()=>{if(yearDraft.length!==4||yearDraft==='0000')setYearDraft(period.month.slice(0,4));}}/>
       </label>}
       {period.mode==='range'&&<fieldset className="meg-l09-date-range" aria-label="Período personalizado">
        <legend className="sr-only">Período personalizado</legend>
        <input type="date" aria-label="Período inicial" value={period.start} onChange={event=>{
         const day=event.target.value;if(validDay(day))
          onPeriodSelectionChange({...period,start:day,end:day>period.end?day:period.end});
        }}/>
        <span aria-hidden="true">a</span>
        <input type="date" aria-label="Período final" value={period.end} onChange={event=>{
         const day=event.target.value;if(validDay(day))
          onPeriodSelectionChange({...period,start:day<period.start?day:period.start,end:day});
        }}/>
       </fieldset>}
      </>:mode==='live'&&readOnlyRealData&&onPeriodChange?
       <label className="meg-l09-period-filter">
        <span className="sr-only">Mês de referência</span>
        <input type="month" aria-label="Mês de referência" value={periodMonth} min="2000-01" max="2100-12"
         onChange={event=>{if(/^\d{4}-(0[1-9]|1[0-2])$/.test(event.target.value))onPeriodChange(event.target.value);}}/>
       </label>:null}
      <label className="meg-l09-search"><LaunchIcon name="search" width={20} height={20}/><span className="sr-only">Buscar lançamentos</span><input value={search} onChange={event=>setSearch(event.target.value)} placeholder="Buscar lançamentos..."/></label>
      <label><span className="sr-only">Tipo</span><select value={kind} onChange={event=>setKind(event.target.value)}><option value="all">Todos os tipos</option>{['income','expense','transfer','investment','redemption','adjustment'].map(k=><option key={k} value={k}>{shortType[k]}</option>)}</select></label>
      <label><span className="sr-only">Categoria</span><select value={category} onChange={event=>setCategory(event.target.value)}><option value="all">Todas as categorias</option>{data.categories.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}{legacyCategoryOptions.length>0&&<optgroup label="Categorias do histórico">{legacyCategoryOptions.map(name=><option key={'legacy:'+name} value={'legacy:'+name}>{name}</option>)}</optgroup>}</select></label>
      <label><span className="sr-only">Conta ou cartão</span><select value={account} onChange={event=>setAccount(event.target.value)}><option value="all">Todas as contas</option>{data.accounts.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}{cardFilterOptions.length>0&&<optgroup label="Cartões">{cardFilterOptions.map(([id,name])=><option key={id} value={id}>{name}</option>)}</optgroup>}</select></label>
      {mode==='live'&&<label className="meg-l09-payment-select"><span className="sr-only">Forma de pagamento</span><select value={paymentMethod} onChange={event=>setPaymentMethod(event.target.value)}><option value="all">Todas as formas de pagamento</option>{paymentMethodOptions.map(name=><option key={name} value={name}>{name}</option>)}</select></label>}
      <fieldset className="meg-l09-date-range"><legend className="sr-only">Intervalo de datas</legend><LaunchIcon name="calendar" width={16} height={16}/><input lang="pt-BR" type="date" min={readOnlyRealData?scopeStart||undefined:undefined} max={readOnlyRealData?scopeEnd||undefined:undefined} value={start} onChange={event=>setStart(event.target.value)} aria-label="Data inicial"/><span aria-hidden="true">–</span><input lang="pt-BR" type="date" min={start||scopeStart||undefined} max={readOnlyRealData?scopeEnd||undefined:undefined} value={end} onChange={event=>setEnd(event.target.value)} aria-label="Data final"/></fieldset>
    </form>
    <aside className={'meg-l09-right '+(mode==='live'?'is-operational':'')} hidden={mode==='live'&&!distributionOpen} aria-label="Painéis complementares da grade">
     <section className={'meg-l09-panel meg-l09-distribution '+(distributionOpen?'is-open':'is-collapsed')} aria-label="Distribuição no período">
      <div className="meg-l09-panel-title">
       <button type="button" className="meg-l09-panel-toggle" aria-controls="meg-l09-distribution-content" aria-expanded={distributionOpen} aria-label={distributionOpen?'Recolher gráfico de distribuição':'Expandir gráfico de distribuição'} onClick={()=>setDistributionOpen(open=>!open)}>
        <LaunchIcon name="chart" width={19} height={19}/><span className="meg-l09-toggle-title">Distribuição no período</span><span className="meg-l09-mini">Por quantidade</span><LaunchIcon name="chevronDown" width={19} height={19} className="meg-l09-panel-chevron"/>
       </button>
      </div>
      <div id="meg-l09-distribution-content" className="meg-l09-panel-content" hidden={!distributionOpen}>{distributionOpen&&<DemoBreakdown rows={shownRows} mode={mode}/>}</div>
     </section>
     {mode==='preview'&&<section ref={detailsPanelRef} className={'meg-l09-panel meg-l09-details '+(detailsOpen?'is-open':'is-collapsed')} aria-label="Lançamento selecionado">
      <div className="meg-l09-panel-title">
       <button type="button" className="meg-l09-panel-toggle" aria-controls="meg-l09-details-content" aria-expanded={detailsOpen} aria-label={detailsOpen?'Recolher detalhes do lançamento':'Expandir detalhes do lançamento'} onClick={()=>setDetailsOpen(open=>!open)}>
        <LaunchIcon name="list" width={19} height={19}/><span className="meg-l09-toggle-title">Lançamento selecionado</span><LaunchIcon name="chevronDown" width={19} height={19} className="meg-l09-panel-chevron"/>
       </button>
      </div>
      <div id="meg-l09-details-content" className="meg-l09-panel-content" hidden={!detailsOpen}>
       <div className="meg-l09-detail-actions"><button type="button" onClick={()=>setShowNotes(value=>!value)} aria-pressed={showNotes}>{showNotes?'Ocultar observações':'Mostrar observações'}</button><button type="button" disabled title="Editar depende de integração financeira protegida" className="meg-l09-edit">Editar</button></div>
       {chosen?<div className="meg-l09-detail-body">
        <div className="meg-l09-selected-head"><span aria-hidden="true" className="meg-l09-detail-illustration"><LaunchIcon name="list" width={25} height={25}/></span><div><strong>{chosen.description}</strong><span>{chosen.category}</span></div><strong className={chosen.signedAmount>=0?'is-positive':'is-negative'}>{currency(chosen.signedAmount)}</strong></div>
        <dl>
         <div><dt>Data</dt><dd>{dateFmt(chosen.date)}</dd></div>
         <div><dt>Conta / Cartão</dt><dd>{chosen.account}</dd></div>
         <div><dt>Forma de pagamento</dt><dd>{chosen.paymentMethod}</dd></div>
         <div><dt>Categoria</dt><dd>{chosen.category}</dd></div>
         <div><dt>Tipo</dt><dd>{shortType[chosen.type]||chosen.type}</dd></div>
         <div><dt>Status</dt><dd>{shortStatus[chosen.status]||chosen.status}</dd></div>
         {showNotes&&<div><dt>Observações</dt><dd>{chosen.notes||'Sem observações cadastradas'}</dd></div>}
        </dl>
        <p className="meg-l09-hint">{mode==='preview'?'Edição, exclusão e baixa indisponíveis na prévia, sem acesso ao writer financeiro.':'Edição, exclusão e baixa indisponíveis nesta etapa; nenhuma operação financeira é executada.'}</p>
       </div>:<p className="meg-l09-empty">Nenhum lançamento selecionado.</p>}
      </div>
     </section>}
    </aside>
    <section className="meg-l09-grid-panel" aria-label="Tabela de lançamentos" id="meg-l09-grid-region">
     {mode==='live'&&<>
      <div className="meg-l09-grid-focus-toolbar">
       <span className="meg-l09-grid-heading"><LaunchIcon name="list" width={17} height={17}/> Grade de lançamentos</span>
       <div className="meg-l09-grid-toolbar-actions">
        {!gridFocus&&<button type="button" className="meg-l09-grid-filter-toggle" aria-controls="meg-l09-extra-filters"
         aria-expanded={topFiltersOpen} onClick={()=>setTopFiltersOpen(open=>!open)}>
         {topFiltersOpen?'Ocultar filtros gerais':'Filtros gerais'}
        </button>}
        {!gridFocus&&<button type="button" className="meg-l09-distribution-action"
         aria-controls="meg-l09-distribution-content" aria-expanded={distributionOpen}
         onClick={()=>setDistributionOpen(open=>!open)}>
         <LaunchIcon name="chart" width={16} height={16}/>Distribuição
        </button>}
        <label className="meg-l09-favorites-select">
         <span className="sr-only">Filtros favoritos</span>
         <select aria-label="Selecionar filtro favorito" value={selectedFavorite} onChange={event=>applyFavorite(event.target.value)}>
          <option value="">Selecionar filtro favorito</option>
          {savedFilters.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
         </select>
        </label>
        <button type="button" className="meg-l09-favorites-save" onClick={()=>{
         setSavingFavorite(open=>!open);setFavoriteMessage('');setConfirmDelete(false);
        }} aria-expanded={savingFavorite} aria-controls="meg-l09-save-favorite">
         Salvar filtros
        </button>
        {selectedFavorite&&<button type="button" className="meg-l09-favorites-remove" onClick={removeFavorite}>
         {confirmDelete?'Confirmar exclusão':'Excluir favorito'}
        </button>}
        {(filtered||selectedFavorite)&&<button type="button" className="meg-l09-clear-filters" onClick={clearAllLaunchFilters}>
         Limpar filtros
        </button>}
        <button type="button" className="meg-l09-grid-focus-button" onClick={()=>setGridFocus(value=>!value)}
         aria-pressed={gridFocus} aria-controls="meg-l09-grid-region" aria-label={gridFocus?'Restaurar tamanho da tabela':'Maximizar tabela na área útil do sistema'}
         title={gridFocus?'Restaurar visualização normal (Esc)':'Maximizar tabela na área útil'}>
         <LaunchIcon name="list" width={18} height={18}/>{gridFocus?'Restaurar visualização':'Maximizar tabela'}
        </button>
       </div>
      </div>
      {savingFavorite&&<form id="meg-l09-save-favorite" className="meg-l09-favorites-form" onSubmit={event=>{event.preventDefault();saveFavorite()}}>
       <label><span>Nome do filtro</span><input value={favoriteName} maxLength={40} minLength={2}
        onChange={event=>setFavoriteName(event.target.value)} placeholder="Ex.: Cartão ML ou Saúde" required/></label>
       <button type="submit" disabled={savedFilters.length>=MAX_SAVED_FILTERS}>Salvar favorito</button>
       <button type="button" onClick={()=>{setSavingFavorite(false);setFavoriteMessage('')}}>Cancelar</button>
      </form>}
      {favoriteMessage&&<p className="meg-l09-favorites-message" role="status">{favoriteMessage}</p>}
     </>}
     <DataGrid<Row> data={rows} columns={columns} pageSize={25} selectable onSelectionChange={qaActions&&!readOnlyRealData?onQaSelection:undefined}
      toolbarAction={qaActions&&!readOnlyRealData?<button data-testid="qa-batch-action" type="button" className="meg-l09-batch-action"
       disabled={qaSelectedRows.length===0} onClick={()=>setQaBatchOpen(true)}>
       <ActionGlyph kind="batch"/> Editar em lote ({qaSelectedRows.length})
      </button>:undefined}
      rowKey="id" persistenceKey={mode==='live'?'stage09-launches-live-v2-'+(userId||'user'):'stage09-launches-demo-only'} ariaLabel="Lançamentos do período"
      footerAggregates={false} filterButtonLabel={mode==='live'?'Filtros da grade':undefined} onFilterChange={onGridFilter} onClearAllFilters={mode==='live'?clearAllLaunchFilters:undefined}
      applySavedFilters={mode==='live'?applyGridPreset:undefined} exportUserName={mode==='live'?exportUserName:undefined}
      exportPeriod={mode==='live'?'Historico autorizado: '+periodLabel(period)+(cardHistory!==null?' (parcelas e eventos financeiros, valores nao somaveis)':''):'Demonstração visual'} />
    </section>
    <div className="meg-l09-grid-summary">{shownRows.length.toLocaleString('pt-BR')} de {allRows.length.toLocaleString('pt-BR')} registros {mode==='live'?'do periodo autorizado':'da amostra de demonstração'}. Ordem cronológica, sem agrupamento por categoria.</div>
   </div>
  </div>
  <button type="button" className="meg-l09-back" onClick={onHome}><LaunchIcon name="chevronLeft" width={18} height={18}/>Voltar à Home</button>
  {modalRow&&<LaunchDetailModal row={modalRow} onClose={closeModal}/>}
   {qaActions&&!readOnlyRealData&&qaBatchOpen&&<QaBatchEditor items={qaSelectedRows} catalogs={qaBatchCatalogs}
    onClose={()=>setQaBatchOpen(false)} onSimulate={count=>{setQaBatchOpen(false);onQaNotice?.('QA: '+count+' lançamento(s) avaliados para edição em lote. Nenhuma alteração foi gravada.');}}/>}
 </section>;
}
