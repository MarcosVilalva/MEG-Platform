/** Read-only recommendation ranking. Scores are relevance, never financial amounts. */
export type RecommendationDomain='cash'|'credit'|'benefit'|'income';
export type RelatedHistoryRow={
 id:string;description:string;categoryId:string|null;domain:RecommendationDomain;
 linkKey:string;occurredAt?:unknown;
};
export const foldHistoryText=(v:string)=>v.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('pt-BR').trim();
function time(value:unknown,now:number){
 const t=value instanceof Date?value.getTime():typeof value==='string'?Date.parse(value):NaN;
 return Number.isFinite(t)&&t<=now?t:null;
}
function similarity(text:string,query:string){
 if(text===query)return 4;
 if(text.startsWith(query))return 3;
 if(text.split(/[^\p{L}\p{N}]+/u).includes(query))return 2;
 return 1;
}
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
export function rankRelatedHistory<T extends RelatedHistoryRow>(
 rows:readonly T[],query:string,options:{now?:number;preferredDomain?:RecommendationDomain}={}
){
 const term=foldHistoryText(query);
 if(term.length<2)return [];
 const now=Number.isFinite(options.now)?options.now!:Date.now();
 const unique=new Map<string,{row:T;desc:string;at:number|null;signature:string}>();
 const conflict=new Set<string>();
 for(const row of rows){
  if(!row||!row.id||typeof row.description!=='string'||conflict.has(row.id))continue;
  const desc=foldHistoryText(row.description),at=time(row.occurredAt,now);
  if(!desc.includes(term))continue;
  const signature=JSON.stringify([row.domain,desc,row.categoryId,row.linkKey]);
  const prior=unique.get(row.id);
  if(prior){
   if(prior.signature!==signature||prior.at!==at){unique.delete(row.id);conflict.add(row.id);}
   continue;
  }
  unique.set(row.id,{row,desc,at,signature});
 }
 const groups=new Map<string,{row:T;desc:string;at:number|null;matches:number}>();
 const counts=new Map<string,number>();
 const catKey=(row:T)=>JSON.stringify([row.domain,row.categoryId]);
 for(const entry of unique.values()){
  const {row,desc,at,signature}=entry;
  if(row.categoryId)counts.set(catKey(row),(counts.get(catKey(row))??0)+1);
  const old=groups.get(signature);
  if(!old){groups.set(signature,{row,desc,at,matches:1});continue;}
  old.matches++;
  if((at??-Infinity)>(old.at??-Infinity)||((at??-Infinity)===(old.at??-Infinity)&&cmp(row.id,old.row.id)<0)){
   old.row=row;old.at=at;
  }
 }
 return [...groups.values()].map(g=>{
  const categoryMatches=g.row.categoryId?counts.get(catKey(g.row))??0:0;
  const recency=g.at===null?0:Math.pow(0.5,(now-g.at)/(90*86400000));
  // Similarity first, then confirmed repetition and recency. No random/model scores.
  const score=similarity(g.desc,term)*100+12*Math.log2(1+g.matches)+6*Math.log2(1+categoryMatches)+12*recency;
  return {row:g.row,matches:g.matches,categoryMatches,score};
 }).sort((a,b)=>Number(b.row.domain===options.preferredDomain)-Number(a.row.domain===options.preferredDomain)||
   b.score-a.score||cmp(a.row.id,b.row.id));
}
