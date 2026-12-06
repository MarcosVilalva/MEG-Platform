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
const app=Fastify({logger:false});
try{
 const [target]=await prisma.$queryRaw<Array<{db:string;role:string;version:string;port:string}>>`SELECT current_database()::text AS db,current_user::text AS role,current_setting('server_version_num') AS version,current_setting('port') AS port`;
 assert.equal(target.db,uri.pathname.slice(1));assert.equal(target.role,uri.username);
 assert.equal(target.port,'55459');assert.equal(Math.floor(Number(target.version)/10000),17);
 assert.equal(await prisma.user.count(),0);assert.equal(await prisma.financialEvent.count(),0);
 const tag='webfirst-benefit-form-'+randomUUID(),password='synthetic-'+randomUUID();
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
 const gate=await request('/app-state/stage10-qa-write-gate');
 assert.equal(gate.status,200);assert.equal(gate.body.benefitSupported,true);
 const binding={workspaceId:workspace.id,...gate.body.benefitBinding};
 const catalogs={accounts:[{id:benefit.id,name:benefit.name,active:true,kind:'benefit' as const}],
  paymentMethods:[{id:verocard.id,name:verocard.name,active:true,kind:'benefit' as const}],
  categories:[{id:food.id,name:food.name,active:true}]};
 const funded=await request(endpoint,'POST',recharge);
 assert.equal(funded.status,201,JSON.stringify(funded.body));
 const draft={description:'Synthetic food form',notes:'Note',categoryId:food.id,date:'2026-12-02',amountInput:'75.01',
   ...benefitDraftPatch(binding)};
 const payload=toQaBenefitConsumption(draft as any,catalogs,binding);
 assert.equal(payload.accountId,benefit.id);assert.equal(payload.paymentMethodId,verocard.id);
 assert.equal(payload.type,'expense');assert.equal(payload.amountDecimal,'75.01');
 const map=new Map<string,string>(),calls:string[]=[];
 const storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};
 const submit=(body:any)=>{
  const operationId=randomUUID();
  calls.push(operationId);
  return createQaBenefitLocked({storage,sessionMatches:()=>true,
   submit:async(input:any)=>{
    const response=await request(endpoint,'POST',input);
    if(response.status!==201)throw {status:response.status,code:response.body.error,...response.body};
    return response.body;
   },
   lookup:async(intent:any)=>(await request(benefitReadbackPath(intent.operationId,
     {workspaceId:intent.workspaceId,month:intent.month,requestHash:intent.requestHash}))).body,
  },user.id,body,operationId);
 };
 let confirmations=0;
 const initial=await submitBenefitWithConfirmation(payload,submit,()=>{throw new Error('unexpected prompt');},()=>true);
 assert.equal(initial.phase,'confirmed',JSON.stringify(initial));
 const declined=await submitBenefitWithConfirmation(payload,submit,()=>{confirmations++;return false;},()=>true);
 assert.deepEqual(declined,{phase:'rejected',code:'POSSIBLE_DUPLICATE'});
 assert.equal(await prisma.financialEvent.count(),2);
 const accepted=await submitBenefitWithConfirmation(payload,submit,()=>{confirmations++;return true;},()=>true);
 assert.equal(accepted.phase,'confirmed',JSON.stringify(accepted));
 const different=await submitBenefitWithConfirmation({...payload,notes:'Other'},submit,
  ()=>{throw new Error('distinct notes cannot trigger a duplicate prompt');},()=>true);
 assert.equal(different.phase,'confirmed',JSON.stringify(different));
 assert.equal(confirmations,2);assert.equal(calls.length,5);assert.equal(new Set(calls).size,5);
 assert.equal(map.size,0);
 const summary=await request('/finance/benefit-summary?month=2026-12');
 assert.deepEqual(summary.body,{month:'2026-12',balance:75,credits:300.03,used:225.03});
 assert.equal(await prisma.financialEvent.count(),4);assert.equal(await prisma.ledgerEntry.count(),4);assert.equal(await prisma.cloudMutationReceipt.count(),4);
 assert.equal(await prisma.cardPurchase.count(),0);
 const monetary=await request('/finance/cashflow?month=2026-12');assert.equal(monetary.body.realizedClosing,500);
 console.log('WEB_FIRST_BENEFIT_FORM_HTTP_JWT_PG17=PASS distinct_confirmed_duplicate different_notes balance=75.00 monetary=500.00 posts=5 commits=3');
}finally{await app.close();await prisma.$disconnect();}
