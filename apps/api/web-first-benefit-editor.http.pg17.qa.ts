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
const app=Fastify({logger:false});
try{
 const [target]=await prisma.$queryRaw<Array<{db:string;role:string;version:string;port:string}>>`SELECT current_database()::text AS db,current_user::text AS role,current_setting('server_version_num') AS version,current_setting('port') AS port`;
 assert.equal(target.db,uri.pathname.slice(1));assert.equal(target.role,uri.username);
 assert.equal(target.port,'55459');assert.equal(Math.floor(Number(target.version)/10000),17);
 assert.equal(await prisma.user.count(),0);assert.equal(await prisma.financialEvent.count(),0);
 const tag='webfirst-benefit-editor-'+randomUUID(),password='synthetic-'+randomUUID();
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
 const income=await prisma.category.create({data:{userId:user.id,name:'Income category',group:'RECEITAS',type:'income',isActive:true}});
 const catalogs={accounts:[{id:benefit.id,name:'Benefit',kind:'benefit' as const,active:true}],paymentMethods:[{id:verocard.id,name:'VEROCARD',kind:'benefit' as const,active:true}],categories:[food,restaurant,income].map(c=>({id:c.id,name:c.name,active:true}))};
 const binding={workspaceId:workspace.id,accountId:benefit.id,paymentMethodId:verocard.id};
 const draft=benefitEditorDraft(snapshot);
 const map=new Map<string,string>(),storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};
 let patches=0;
 const ports={storage,sessionMatches:()=>true,
  submit:async(eventId:string,payload:any)=>{patches++;const r=await request(endpoint+'/'+eventId,'PATCH',payload);if(r.status!==200)throw {status:r.status,code:r.body.error,...r.body};return r.body;},
  lookup:async(i:any)=>(await request(benefitEditReadbackPath(i.operationId,i))).body};
 const baseline=await prisma.financialEvent.findUniqueOrThrow({where:{id},include:{ledgerEntries:true}});
 const invalid=benefitEditorRequest(snapshot,{...draft,categoryId:income.id},catalogs,binding);
 const rejection=await submitQaBenefitEditLocked(ports,user.id,invalid.target,invalid.changes,randomUUID());
 assert.deepEqual(rejection,{phase:'rejected',code:'BENEFIT_CATEGORY_TYPE_MISMATCH'});assert.equal(map.size,0);
 const early=benefitEditorRequest(snapshot,{...draft,date:'2026-11-30'},catalogs,binding);
 const rejected=await submitQaBenefitEditLocked(ports,user.id,early.target,early.changes,randomUUID());
 assert.deepEqual(rejected,{phase:'rejected',code:'INSUFFICIENT_BENEFIT_BALANCE'});assert.equal(map.size,0);
 assert.deepEqual(await prisma.financialEvent.findUniqueOrThrow({where:{id},include:{ledgerEntries:true}}),baseline);
 assert.equal(await prisma.cloudMutationReceipt.count(),3);
 const changed=benefitEditorRequest(snapshot,{...draft,description:'Synthetic edited restaurant',date:'2026-12-04',amountInput:'60.01',categoryId:restaurant.id,notes:'Edited notes'},catalogs,binding);
 const saved=await submitQaBenefitEditLocked(ports,user.id,changed.target,changed.changes,randomUUID());
 assert.equal(saved.phase,'confirmed',JSON.stringify(saved));assert.equal(map.size,0);
 const actual=await prisma.financialEvent.findUniqueOrThrow({where:{id},include:{ledgerEntries:true}});
 assert.equal(actual.description,'Synthetic edited restaurant');assert.equal(actual.date.toISOString().slice(0,10),'2026-12-04');assert.equal(actual.competence,'2026-12');
 assert.equal(actual.categoryId,restaurant.id);assert.equal(actual.accountId,benefit.id);assert.equal(actual.paymentMethodId,verocard.id);assert.equal(actual.status,'paid');
 assert.equal(String(actual.amount),'60.01');assert.equal(String(actual.signedAmount),'-60.01');assert.equal(actual.notes,'Edited notes');
 assert.equal(actual.ledgerEntries.length,1);assert.equal(actual.ledgerEntries[0].date.toISOString(),actual.date.toISOString());assert.equal(String(actual.ledgerEntries[0].credit),'60.01');
 assert.equal(await prisma.financialEvent.count(),3);assert.equal(await prisma.ledgerEntry.count(),3);assert.equal(await prisma.cloudMutationReceipt.count(),4);
 assert.deepEqual((await request('/finance/benefit-summary?month=2026-12')).body,{month:'2026-12',balance:40.02,credits:200.03,used:160.01});
 assert.equal((await request('/finance/cashflow?month=2026-12')).body.realizedClosing,500);
 assert.equal(patches,3);
 console.log('WEB_FIRST_BENEFIT_EDITOR_HTTP_JWT_PG17=PASS date_category_amount_notes early_overdraft income_category_rejected patches=3 commits=1 balance=40.02 monetary=500.00');
}finally{await app.close();await prisma.$disconnect();}
