import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const kind=process.env.MEG_WEB_FIRST_EDIT_PROBE_KIND;
assert.equal(kind,'monetary');
assert.equal(process.env.MEG_WEB_FIRST_EDIT_PROBE_DISPOSABLE,'1');
assert.equal(process.env.NODE_ENV,'test');
const uri=new URL(process.env.DATABASE_URL||'https://invalid.invalid');
assert.equal(uri.protocol,'postgresql:');assert.equal(uri.hostname,'127.0.0.1');assert.equal(uri.port,'55459');
assert.equal(uri.pathname,kind==='monetary'?'/meg_stage10_sandbox':'/meg_stage10_pt63_disposable');
assert.equal(uri.username,kind==='monetary'?'meg_stage10_ci':'meg_stage10_pt63_writer');
assert.ok(uri.password.length>=30);
const {default:Fastify}=await import('fastify');
const {default:bcrypt}=await import('bcryptjs');
const {prisma,Prisma,LicenseStatus,UserRole,UserStatus}=await import('@meg/database');
const {registerAuth}=await import('./src/plugins/auth');
const {authRoutes}=await import('./src/modules/auth/routes');
const {financeRoutes}=await import('./src/modules/finance/routes');
const {financeBenefitEventRoutes}=await import('./src/modules/finance/benefit-event-routes');
const {appStateRoutes}=await import('./src/modules/app-state/routes');
const {benefitCreateReadbackIdentity,benefitReadbackPath,benefitReadbackConfirmed}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-benefit-readback-contract');
const {createQaBenefitLocked,recoverQaBenefitLocked,isQaBenefitReservation}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-benefit-durable-create');
const {qaCreateReservationKey}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-create-reservation-key');
const {benefitDraftPatch,toQaBenefitConsumption,submitBenefitWithConfirmation}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-benefit-form-contract');
const {mutationRequestHash}=await import('./src/modules/app-state/mutation-receipt');
const {validateBenefitEditSnapshot,benefitEditReadbackPath}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-benefit-edit-contract');
const {submitQaBenefitEditLocked,recoverQaBenefitEditLocked}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-benefit-durable-edit');
const {qaEditReservationKey}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-mutation-reservation');
const {benefitEditorDraft,benefitEditorRequest}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-benefit-editor-contract');
const {filterEventsForPeriod,periodForMonth}=await import('../web/src/meg-web-evolution/launches/period-scope');
const {readSmartAuthorizedHistory}=await import('../web/src/meg-web-evolution/launches/authorized-history');
const app=Fastify({logger:false});
try{
 const [target]=await prisma.$queryRaw<Array<{db:string;role:string;version:string;port:string}>>`SELECT current_database()::text AS db,current_user::text AS role,current_setting('server_version_num') AS version,current_setting('port') AS port`;
 assert.equal(target.db,uri.pathname.slice(1));assert.equal(target.role,uri.username);
 assert.equal(target.port,'55459');assert.equal(Math.floor(Number(target.version)/10000),17);
 assert.equal(await prisma.user.count(),0);assert.equal(await prisma.financialEvent.count(),0);
 const tag='webfirst-benefit-history-'+randomUUID(),password='synthetic-'+randomUUID();
 const user=await prisma.user.create({data:{email:tag+'@example.invalid',name:'Synthetic owner',passwordHash:await bcrypt.hash(password,10),
  role:UserRole.ADMIN,status:UserStatus.ACTIVE,isActive:true,approvedAt:new Date()}});
 const other=await prisma.user.create({data:{email:tag+'-other@example.invalid',name:'Synthetic second admin',
  passwordHash:await bcrypt.hash(password,10),role:UserRole.ADMIN,status:UserStatus.ACTIVE,isActive:true,approvedAt:new Date()}});
 const plan=await prisma.plan.create({data:{code:tag,name:'Synthetic plan',monthlyPrice:0,maxMembers:2,features:[]}});
 const workspace=await prisma.workspace.create({data:{ownerId:user.id,name:'Synthetic workspace',slug:tag,
  members:{create:[{userId:user.id,role:UserRole.ADMIN,status:UserStatus.ACTIVE,isActive:true},{userId:other.id,role:UserRole.ADMIN,status:UserStatus.ACTIVE,isActive:true}]},
  appState:{create:{userId:user.id,revision:1,state:{transactions:[],budgets:{},__megNormalization:{mode:'normalized-primary'}} as Prisma.InputJsonValue}},
  subscription:{create:{planId:plan.id,status:LicenseStatus.ACTIVE}}}});
 const account=await prisma.account.create({data:{userId:user.id,name:'Synthetic checking',type:'checking',openingBalance:500,isActive:true}});
 const category=await prisma.category.create({data:{userId:user.id,name:'Mercado',group:'CONTAS GERAIS',type:'expense',isActive:true}});
 const method=await prisma.paymentMethod.create({data:{userId:user.id,name:'PIX',type:'instant',isActive:true}});
 await registerAuth(app);await app.register(authRoutes,{prefix:'/auth'});await app.register(financeRoutes,{prefix:'/finance'});
 await app.register(appStateRoutes,{prefix:'/app-state'});
 await app.register(financeBenefitEventRoutes,{prefix:'/finance'});
 const base=await app.listen({host:'127.0.0.1',port:0});
 async function login(email:string){
  const result=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});
  assert.equal(result.status,200);const payload=await result.json() as any;
  assert.ok(payload.accessToken);return payload.accessToken as string;
 }
 const token=await login(user.email),otherToken=await login(other.email);
 async function request(path:string,methodName='GET',body?:unknown,jwt=token,workspaceHeader=workspace.id){
  const response=await fetch(base+path,{method:methodName,headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json',...(workspaceHeader?{'X-MEG-Expected-Workspace-Id':workspaceHeader}:{})},
   ...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:response.status,cache:response.headers.get('cache-control'),body:await response.json() as any};
 }

 const benefit=await prisma.account.create({data:{userId:user.id,name:'Synthetic benefit',type:'benefit',openingBalance:0,isActive:true}});
 const verocard=await prisma.paymentMethod.create({data:{userId:user.id,name:'VEROCARD',type:'benefit',isActive:true}});
 const food=await prisma.category.create({data:{userId:user.id,name:'Alimentação',group:'ALIMENTAÇÃO',type:'expense',isActive:true}});
 const endpoint='/finance/stage10-qa-benefit-events';
 const recharge={workspaceId:workspace.id,operationId:randomUUID(),description:'Synthetic recharge',type:'income',date:'2026-12-01',amountDecimal:'300.03',accountId:benefit.id,paymentMethodId:verocard.id};
 const debit={...recharge,operationId:randomUUID(),description:'Synthetic food',type:'expense',categoryId:food.id,date:'2026-12-02',amountDecimal:'75.01'};
 const funded=await request(endpoint,'POST',{...recharge,amountDecimal:'200.03'});
 assert.equal(funded.status,201,JSON.stringify(funded.body));
 const spent=await request(endpoint,'POST',debit);
 assert.equal(spent.status,201,JSON.stringify(spent.body));
 const later=await request(endpoint,'POST',{...debit,operationId:randomUUID(),description:'Later food',date:'2026-12-05',amountDecimal:'100.00'});
 assert.equal(later.status,201,JSON.stringify(later.body));
 const id=spent.body.id,path=endpoint+'/'+id;
 const snapshotPath=path+'/edit-snapshot?workspaceId='+workspace.id;
 const snap=await request(snapshotPath);
 assert.equal(snap.status,200,JSON.stringify(snap.body));assert.equal(snap.cache,'private, no-store');
 assert.equal(snap.body.eventId,id);assert.equal(snap.body.amountDecimal,'75.01');
 const gate=(await request('/app-state/stage10-qa-write-gate')).body;
 assert.equal(gate.benefitEditSupported,true);assert.equal(gate.benefitEditReadbackSupported,true);
 const snapshot=validateBenefitEditSnapshot(snap.body,workspace.id,id,gate.benefitBinding);
 const restaurant=await prisma.category.create({data:{userId:user.id,name:'Restaurant',group:'ALIMENTAÇÃO',type:'expense',isActive:true}});
 const catalogs={accounts:[{id:benefit.id,name:'Benefit',kind:'benefit' as const,active:true}],paymentMethods:[{id:verocard.id,name:'VEROCARD',kind:'benefit' as const,active:true}],categories:[food,restaurant].map(c=>({id:c.id,name:c.name,active:true}))};
 const binding={workspaceId:workspace.id,accountId:benefit.id,paymentMethodId:verocard.id};
 const draft=benefitEditorDraft(snapshot);
 const monthly=async(month:string)=>{
  const r=await request('/finance/events/month?month='+month);
  assert.equal(r.status,200);assert.equal(r.body.total,r.body.items.length);assert.equal(r.body.pageSize,r.body.items.length);
  assert.equal(new Set(r.body.items.map((x:any)=>x.id)).size,r.body.total);return r.body.items;
 };
 const full=()=>readSmartAuthorizedHistory(async()=>{const r=await request('/finance/events/history-snapshot');assert.equal(r.status,200);return r.body;},async()=>{throw Error('UNEXPECTED_FALLBACK');},new AbortController().signal);
 const filtered=async(start:string,end:string,category:string)=>{
  const query={criteria:{search:'',kind:'expense',category,account:benefit.id,paymentMethod:'VEROCARD',start,end},grid:{statusLabel:{type:'enum',selected:['Pago']}}};
  const r=await request('/finance/events/filtered-summary?filter='+encodeURIComponent(JSON.stringify(query)));assert.equal(r.status,200,JSON.stringify(r.body));return r.body;
 };
 const beforeToken=(await request('/finance/sync-status')).body.token;
 const beforeDec=await monthly('2026-12');assert.equal(beforeDec.length,3);assert.equal((await monthly('2027-01')).length,0);
 assert.equal((await filtered('2026-12-01','2026-12-31',food.id)).filteredCount,2);
 const changed=benefitEditorRequest(snapshot,{...draft,description:'January restaurant',date:'2027-01-02',amountInput:'60.01',categoryId:restaurant.id,notes:'Moved month'},catalogs,binding);
 const map=new Map<string,string>(),storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};
 const ports={storage,sessionMatches:()=>true,submit:async(eventId:string,payload:any)=>{const r=await request(endpoint+'/'+eventId,'PATCH',payload);if(r.status!==200)throw {status:r.status,code:r.body.error,...r.body};return r.body;},lookup:async(i:any)=>(await request(benefitEditReadbackPath(i.operationId,i))).body};
 const saved=await submitQaBenefitEditLocked(ports,user.id,changed.target,changed.changes,randomUUID());assert.equal(saved.phase,'confirmed',JSON.stringify(saved));
 const dec=await monthly('2026-12'),jan=await monthly('2027-01'),history=await full();
 assert.equal(dec.length,2);assert.equal(dec.some((x:any)=>x.id===id),false);assert.equal(jan.length,1);assert.equal(jan[0].id,id);
 assert.equal(jan[0].category.id,restaurant.id);assert.equal(jan[0].category.name,'Restaurant');assert.equal(jan[0].paymentMethod.name,'VEROCARD');assert.equal(jan[0].account.id,benefit.id);assert.equal(jan[0].status,'paid');assert.equal(jan[0].competence,'2027-01');assert.equal(String(jan[0].signedAmount),'-60.01');
 assert.equal(history.length,3);assert.equal(history.filter(x=>x.id===id).length,1);
 assert.deepEqual(filterEventsForPeriod(history,periodForMonth('2026-12')).map(x=>x.id).sort(),dec.map((x:any)=>x.id).sort());
 assert.deepEqual(filterEventsForPeriod(history,periodForMonth('2027-01')).map(x=>x.id),[id]);
 assert.equal(filterEventsForPeriod(history,{mode:'year',month:'2026-12',start:'',end:''}).length,2);
 assert.equal(filterEventsForPeriod(history,{mode:'range',month:'2027-01',start:'2026-12-05',end:'2027-01-02'}).length,2);
 const f=await filtered('2027-01-01','2027-01-31',restaurant.id);assert.equal(f.filteredCount,1);assert.equal(f.expense,0);assert.equal(f.income,0);
 assert.equal((await filtered('2026-12-01','2026-12-31',restaurant.id)).filteredCount,0);
 assert.equal((await filtered('2026-12-01','2026-12-31',food.id)).filteredCount,1);
 assert.deepEqual((await request('/finance/benefit-summary?month=2026-12')).body,{month:'2026-12',balance:100.03,credits:200.03,used:100});
 assert.deepEqual((await request('/finance/benefit-summary?month=2027-01')).body,{month:'2027-01',balance:40.02,credits:0,used:60.01});
 assert.equal((await request('/finance/cashflow?month=2027-01')).body.realizedClosing,500);
 assert.notEqual((await request('/finance/sync-status')).body.token,beforeToken);
 assert.equal(await prisma.financialEvent.count(),3);assert.equal(await prisma.ledgerEntry.count(),3);assert.equal(await prisma.cloudMutationReceipt.count(),4);
 console.log('WEB_FIRST_BENEFIT_HISTORY_HTTP_JWT_PG17=PASS month_move snapshot_unique filter_period category status sync_token dec=100.03 jan=40.02 monetary=500.00');
}finally{await app.close();await prisma.$disconnect();}
