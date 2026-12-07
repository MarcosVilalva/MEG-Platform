/** Etapa 10: adaptação somente leitura do histórico canônico para sugestões.
 * Nunca cria lançamentos, calcula valores ou substitui o catálogo autorizado.
 */
import {rankRelatedHistory,foldHistoryText,type RecommendationDomain} from '../../../../../packages/core/src/insights/history-recommendation';

export type HistoricalAutocompleteRow = {
  id: string;
  description: string;
  type?: string;
  date?: unknown;
  createdAt?: unknown;
  status?: string;
  amount?: unknown;
  signedAmount?: unknown;
  sourcePayload?: {kind?:unknown;[key:string]:unknown}|null;
  categoryId?: string | null;
  accountId?: string | null;
  paymentMethodId?: string | null;
  category?: { id: string; name?: string } | null;
  account?: { id: string; name?: string; type?: string } | null;
  paymentMethod?: { id: string; name?: string } | null;
};

export type HistorySnapshot =
  | { kind: 'complete'; protocol: 'financial-history-v1'; items: HistoricalAutocompleteRow[] }
  | { kind: 'limit-exceeded'; protocol: 'financial-history-v1'; total: number; limit: number };

export type AutocompleteSuggestion = {
  sourceEventId: string;
  recommendation?: {domain:RecommendationDomain;matches:number;categoryMatches:number};
  categoryOnly?: true;
  source?:'card-purchase'|'benefit-event';
  benefitDirection?:'income'|'expense';
  creditCardId?:string;
  creditCardName?:string;
  description: string;
  categoryId: string | null;
  accountId: string | null;
  paymentMethodId: string | null;
  categoryName: string | null;
  accountName: string | null;
  paymentMethodName: string | null;
};

/** Only links from the authorized read; no amount, date, competence, notes or status copied. */
export function suggestionsFromCanonicalHistory(
 snapshot:HistorySnapshot,query:string,limit=8,preferredDomain?:RecommendationDomain
):AutocompleteSuggestion[]{
 if(snapshot.protocol!=='financial-history-v1'||snapshot.kind!=='complete')return [];
 const cappedLimit=Number.isInteger(limit)?Math.max(0,Math.min(limit,20)):8;
 const candidates=snapshot.items.flatMap(row=>{
  if(!row||typeof row.description!=='string'||!row.id||row.status==='archived'||row.status==='draft')return [];
  if(row.type&&row.type!=='income'&&row.type!=='expense')return [];
  const benefit=foldHistoryText(row.account?.type??'')==='benefit'||foldHistoryText(row.paymentMethod?.name??'')==='verocard';
  if(row.sourcePayload?.kind==='meg-stage10-qa-benefit-reversal-v1'||(row.type==='expense'&&Number(row.signedAmount)>0))return [];
  const categoryId=row.categoryId??row.category?.id??null;
  const accountId=row.accountId??row.account?.id??null;
  const paymentMethodId=row.paymentMethodId??row.paymentMethod?.id??null;
  const domain:RecommendationDomain=benefit?'benefit':row.type==='income'?'income':'cash';
  return [{id:row.id,description:row.description.trim(),categoryId,domain,
   linkKey:JSON.stringify([accountId,paymentMethodId,benefit?row.type:null]),occurredAt:row.date??row.createdAt,
   row,benefit,accountId,paymentMethodId}];
 });
 return rankRelatedHistory(candidates,query,{preferredDomain}).slice(0,cappedLimit).map(({row:r,matches,categoryMatches})=>({
  sourceEventId:r.id,
  ...(r.benefit?{source:'benefit-event' as const,...(r.row.type==='income'||r.row.type==='expense'?{benefitDirection:r.row.type}:{})}:{}),
  description:r.description,categoryId:r.categoryId,accountId:r.accountId,paymentMethodId:r.paymentMethodId,
  categoryName:r.row.category?.name??null,accountName:r.row.account?.name??null,paymentMethodName:r.row.paymentMethod?.name??null,
  ...(r.row.type?{recommendation:{domain:r.domain,matches,categoryMatches}}:{})
 }));
}
export function suggestionDomain(s:AutocompleteSuggestion):RecommendationDomain|undefined{
 return s.recommendation?.domain??(s.source==='card-purchase'?'credit':undefined);
}
/** Separate, explicit category-only choices. Active catalog names are the authority. */
export function categoryHistoryChoices(
 suggestions:readonly AutocompleteSuggestion[],categories:readonly {id:string;name:string;active:boolean}[],
 query:string,domain:RecommendationDomain
):AutocompleteSuggestion[]{
 const active=new Map(categories.filter(c=>c.active).map(c=>[c.id,c.name]));
 const found=new Set<string>();
 const result:AutocompleteSuggestion[]=[];
 for(const s of suggestions){
  if(s.categoryOnly||suggestionDomain(s)!==domain||!s.categoryId||!active.has(s.categoryId)||found.has(s.categoryId)||
     (domain==='benefit'&&s.benefitDirection!=='expense'))continue;
  found.add(s.categoryId);
  result.push({sourceEventId:'category:'+s.categoryId,description:query,categoryOnly:true,
    ...(s.source==='card-purchase'?{source:'card-purchase' as const}:{}),
    ...(s.recommendation?{recommendation:s.recommendation}:{}),
    categoryId:s.categoryId,categoryName:active.get(s.categoryId)!,accountId:null,accountName:null,
    paymentMethodId:null,paymentMethodName:null});
 }
 return result.slice(0,2);
}
export function categoryOnlySelection(s:AutocompleteSuggestion,domain:RecommendationDomain,activeIds:readonly string[]):{categoryId:string}|null{
 return s.categoryOnly&&suggestionDomain(s)===domain&&s.categoryId&&activeIds.includes(s.categoryId)?{categoryId:s.categoryId}:null;
}
/** Preserve historical text-only edit lookup, including old inactive category references. */
function legacyFold(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR').trim();
}

/**
 * A sugestão devolve somente os vínculos históricos; não copia valor, data,
 * competência ou status. Resposta incompleta exige tratamento próprio,
 * não fallback para números inventados ou cache legado.
 */
export function descriptionSuggestionsFromCanonicalHistory(
  snapshot: HistorySnapshot,
  query: string,
  limit = 8,
  _preferredDomain?: RecommendationDomain,
): AutocompleteSuggestion[] {
  if (snapshot.protocol !== 'financial-history-v1' || snapshot.kind !== 'complete') return [];
  const term = legacyFold(query);
  if (term.length < 2) return [];
  const cappedLimit = Number.isInteger(limit) ? Math.max(0, Math.min(limit, 20)) : 8;
  const distinct = new Set<string>();
  const results: AutocompleteSuggestion[] = [];
  for (const row of snapshot.items) {
    if (!row || typeof row.description !== 'string' || !legacyFold(row.description).includes(term)) continue;
    const benefit=legacyFold(row.account?.type??'')==='benefit'||legacyFold(row.paymentMethod?.name??'')==='verocard';
    // A returned benefit expense is a credit, never a new consumption suggestion.
    if(row.sourcePayload?.kind==='meg-stage10-qa-benefit-reversal-v1'||(benefit&&row.type==='expense'&&Number(row.signedAmount)>0))continue;
    const description = row.description.trim();
    if (!description) continue;
    const categoryId = row.categoryId ?? row.category?.id ?? null;
    const accountId = row.accountId ?? row.account?.id ?? null;
    const paymentMethodId = row.paymentMethodId ?? row.paymentMethod?.id ?? null;
    const signature = JSON.stringify([legacyFold(description), categoryId, accountId, paymentMethodId]);
    if (distinct.has(signature)) continue;
    distinct.add(signature);
    results.push({
      sourceEventId: row.id,
      ...(benefit?{source:'benefit-event' as const,...(row.type==='income'||row.type==='expense'?{benefitDirection:row.type}:{})}:{}),
      description,
      categoryId,
      accountId,
      paymentMethodId,
      categoryName: row.category?.name ?? null,
      accountName: row.account?.name ?? null,
      paymentMethodName: row.paymentMethod?.name ?? null,
    });
    if (results.length >= cappedLimit) break;
  }
  return results.slice(0, cappedLimit);
}


export function suggestionLinkLabels(s:AutocompleteSuggestion,catalogs:{
 accounts:readonly {id:string;name:string;active:boolean;kind:string}[];
 paymentMethods:readonly {id:string;name:string;active:boolean;kind:string}[];
 creditCards?:readonly {id:string;name:string;active:boolean}[];
 },status:'paid'|'planned',benefitBinding?:{accountId:string;paymentMethodId:string}|null):string[]{
 if(s.categoryOnly)return [];
 if(s.source==='card-purchase'){
  const card=catalogs.creditCards?.find(c=>c.active&&c.id===s.creditCardId);
  return card?[card.name]:[];
 }
 if(s.source==='benefit-event'){
  if(s.benefitDirection!=='expense'||!benefitBinding||s.accountId!==benefitBinding.accountId||s.paymentMethodId!==benefitBinding.paymentMethodId)return [];
  const account=catalogs.accounts.find(a=>a.active&&a.kind==='benefit'&&a.id===s.accountId);
  const method=catalogs.paymentMethods.find(m=>m.active&&m.kind==='benefit'&&m.id===s.paymentMethodId);
  return account&&method?[account.name,method.name]:[];
 }
 const account=status==='paid'?catalogs.accounts.find(a=>a.active&&a.kind==='monetary'&&a.id===s.accountId):undefined;
 const method=catalogs.paymentMethods.find(m=>m.active&&m.kind==='ordinary'&&m.id===s.paymentMethodId);
 return [account?.name,method?.name].filter((name):name is string=>Boolean(name));
}
export type SuggestionSelection = Pick<AutocompleteSuggestion,
  'description' | 'categoryId' | 'accountId' | 'paymentMethodId'>;

/** Chamador deve conferir os IDs nos catálogos ativos antes de salvar. */
export function selectionFromSuggestion(suggestion: AutocompleteSuggestion): SuggestionSelection {
  return {
    description: suggestion.description,
    categoryId: suggestion.categoryId,
    accountId: suggestion.accountId,
    paymentMethodId: suggestion.paymentMethodId,
  };
}
