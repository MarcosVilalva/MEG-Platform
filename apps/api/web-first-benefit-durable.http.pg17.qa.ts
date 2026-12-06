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
const app=Fastify({logger:false});
try{
 const [target]=await prisma.$queryRaw<Array<{db:string;role:string;version:string;port:string}>>`SELECT current_database()::text AS db,current_user::text AS role,current_setting('server_version_num') AS version,current_setting('port') AS port`;
 assert.equal(target.db,uri.pathname.slice(1));assert.equal(target.role,uri.username);
 assert.equal(target.port,'55459');assert.equal(Math.floor(Number(target.version)/10000),17);
 assert.equal(await prisma.user.count(),0);assert.equal(await prisma.financialEvent.count(),0);
 const tag='webfirst-benefit-durable-'+randomUUID(),password='synthetic-'+randomUUID();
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
 const recharge={workspaceId:workspace.id,operationId:randomUUID(),description:'Synthetic recharge',type:'income',date:'2026-12-01',amountDecimal:'200.03',accountId:benefit.id,paymentMethodId:verocard.id};
 const debit={...recharge,operationId:randomUUID(),description:'Synthetic food',type:'expense',categoryId:food.id,date:'2026-12-02',amountDecimal:'75.01'};
 const gatePath='/app-state/stage10-qa-write-gate';
 const initial=await request(gatePath);assert.equal(initial.status,200,JSON.stringify(initial.body));
 assert.equal(initial.body.benefitReadbackSupported,true);
 assert.equal(initial.body.benefitSupported,true);
 assert.deepEqual(initial.body.benefitBinding,{accountId:benefit.id,paymentMethodId:verocard.id});
 const extra=await prisma.account.create({data:{userId:user.id,name:'Synthetic second benefit',type:'benefit',openingBalance:0,isActive:true}});
 const ambiguous=await request(gatePath);assert.equal(ambiguous.body.benefitSupported,false);assert.equal(ambiguous.body.benefitReadbackSupported,true);
 assert.equal((await request(endpoint,'POST',recharge)).status,409);
 assert.equal(await prisma.financialEvent.count(),0);
 await prisma.account.update({where:{id:extra.id},data:{isActive:false}});
 assert.equal((await request(gatePath)).body.benefitSupported,true);
 const {operationId:rechargeId,...rechargeInput}=recharge;
 const {operationId:debitId,...debitInput}=debit;
 const funded=await request(endpoint,'POST',recharge);
 assert.equal(funded.status,201,JSON.stringify(funded.body));
 const map=new Map<string,string>();
 const storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};
 const key=qaCreateReservationKey(user.id);
 let posts=0,gets=0,session=true,loseAck=true,loseRead=true;
 const ports={
  storage,sessionMatches:()=>session,
  submit:async(input:any)=>{
   posts++;
   const result=await request(endpoint,'POST',input);
   if(result.status!==201)throw {status:result.status,code:result.body.error,...result.body};
   if(loseAck)throw new Error('SIMULATED_ACK_LOSS_AFTER_HTTP_COMMIT');
   return result.body;
  },
  lookup:async(intent:any)=>{
   gets++;
   if(loseRead)throw new Error('SIMULATED_GET_UNAVAILABLE');
   const path=benefitReadbackPath(intent.operationId,{workspaceId:intent.workspaceId,month:intent.month,requestHash:intent.requestHash});
   return (await request(path)).body;
  },
 };
 const pending=await createQaBenefitLocked(ports,user.id,debitInput as any,debitId);
 assert.equal(pending.phase,'pending');
 assert.equal(posts,1);assert.equal(gets,1);assert.equal(await prisma.financialEvent.count(),2);
 assert.ok(isQaBenefitReservation(storage,user.id));
 const reserved=JSON.parse(storage.getItem(key)!);
 assert.deepEqual(Object.keys(reserved).sort(),['month','operationId','protocol','requestHash','userId','workspaceId']);
 assert.equal(reserved.operationId,debitId);
 assert.equal(reserved.requestHash,(await benefitCreateReadbackIdentity(debitInput as any)).requestHash);
 const retry=await createQaBenefitLocked(ports,user.id,{...debitInput,amountDecimal:'1.00'} as any,randomUUID());
 assert.equal(retry.phase,'blocked');assert.equal(posts,1);
 loseRead=false;
 session=false;
 assert.equal((await recoverQaBenefitLocked(ports,user.id)).phase,'blocked');
 assert.equal(posts,1);assert.ok(storage.getItem(key));
 session=true;
 const recovered=await recoverQaBenefitLocked({...ports},user.id);
 assert.equal(recovered.phase,'confirmed');assert.equal(posts,1);assert.equal(storage.getItem(key),null);
 loseAck=false;
 const second=await createQaBenefitLocked(ports,user.id,{...debitInput,description:'Synthetic second food',amountDecimal:'10.02'} as any,randomUUID());
 assert.equal(second.phase,'confirmed',JSON.stringify(second));assert.equal(posts,2);assert.equal(storage.getItem(key),null);
 const rejected=await createQaBenefitLocked(ports,user.id,{...debitInput,description:'Synthetic insufficient',amountDecimal:'115.01'} as any,randomUUID());
 assert.deepEqual(rejected,{phase:'rejected',code:'INSUFFICIENT_BENEFIT_BALANCE'});assert.equal(posts,3);assert.equal(storage.getItem(key),null);
 storage.setItem(key,JSON.stringify({protocol:'meg-stage10-qa-credit-create-durable-v1',operationId:randomUUID()}));
 const otherRaw=storage.getItem(key);
 assert.equal((await createQaBenefitLocked(ports,user.id,debitInput as any,randomUUID())).phase,'blocked');
 assert.equal((await recoverQaBenefitLocked(ports,user.id)).phase,'blocked');assert.equal(posts,3);assert.equal(storage.getItem(key),otherRaw);
 const summary=await request('/finance/benefit-summary?month=2026-12');
 assert.deepEqual(summary.body,{month:'2026-12',balance:115,credits:200.03,used:85.03});
 assert.equal(await prisma.financialEvent.count(),3);assert.equal(await prisma.ledgerEntry.count(),3);assert.equal(await prisma.cloudMutationReceipt.count(),3);
 console.log('WEB_FIRST_BENEFIT_DURABLE_HTTP_JWT_PG17=PASS posts=3 commits=2 benefit=115.00 no_repost catalog_ambiguity');
}finally{await app.close();await prisma.$disconnect();}
