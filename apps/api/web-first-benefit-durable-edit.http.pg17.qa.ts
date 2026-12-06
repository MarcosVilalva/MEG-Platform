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
const app=Fastify({logger:false});
try{
 const [target]=await prisma.$queryRaw<Array<{db:string;role:string;version:string;port:string}>>`SELECT current_database()::text AS db,current_user::text AS role,current_setting('server_version_num') AS version,current_setting('port') AS port`;
 assert.equal(target.db,uri.pathname.slice(1));assert.equal(target.role,uri.username);
 assert.equal(target.port,'55459');assert.equal(Math.floor(Number(target.version)/10000),17);
 assert.equal(await prisma.user.count(),0);assert.equal(await prisma.financialEvent.count(),0);
 const tag='webfirst-benefit-durable-edit-'+randomUUID(),password='synthetic-'+randomUUID();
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
 const {type,status,description,date,amountDecimal,categoryId,notes,...editTarget}=snapshot;
 const fields={description:'Edited food durable',date,amountDecimal:'60.01',categoryId,notes:'Synthetic note'};
 const map=new Map<string,string>(),storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};
 let patches=0,gets=0,session=true,loseAck=true,loseRead=true;
 const ports={storage,sessionMatches:()=>session,
  submit:async(eventId:string,payload:any)=>{patches++;const r=await request(endpoint+'/'+eventId,'PATCH',payload);if(r.status!==200)throw {status:r.status,code:r.body.error,...r.body};if(loseAck)throw Error('ACK_LOST_AFTER_COMMIT');return r.body;},
  lookup:async(i:any)=>{gets++;if(loseRead)throw Error('GET_UNAVAILABLE');return (await request(benefitEditReadbackPath(i.operationId,i))).body;}
 };
 const operationId=randomUUID(),key=qaEditReservationKey(user.id);
 const pending=await submitQaBenefitEditLocked(ports,user.id,editTarget,fields,operationId);
 assert.equal(pending.phase,'pending',JSON.stringify(pending));assert.equal(patches,1);
 const raw=map.get(key)!;assert.ok(raw);assert.equal(raw.includes('Synthetic note'),false);assert.equal(raw.includes('60.01'),false);
 const receipt=await prisma.cloudMutationReceipt.findUniqueOrThrow({where:{workspaceId_operationId:{workspaceId:workspace.id,operationId}}});
 assert.equal(JSON.parse(raw).requestHash,receipt.requestHash);
 assert.equal((await submitQaBenefitEditLocked(ports,user.id,editTarget,fields,randomUUID())).phase,'blocked');assert.equal(patches,1);
 loseRead=false;session=false;assert.equal((await recoverQaBenefitEditLocked(ports,user.id)).phase,'blocked');assert.equal(map.get(key),raw);
 session=true;
 const recovered=await recoverQaBenefitEditLocked({...ports},user.id);
 assert.equal(recovered.phase,'confirmed',JSON.stringify(recovered));assert.equal(patches,1);assert.equal(map.size,0);
 loseAck=false;
 const fresh=validateBenefitEditSnapshot((await request(snapshotPath)).body,workspace.id,id,gate.benefitBinding);
 const {type:t2,status:s2,description:d2,date:date2,amountDecimal:a2,categoryId:c2,notes:n2,...freshTarget}=fresh;
 const rejected=await submitQaBenefitEditLocked(ports,user.id,freshTarget,{...fields,amountDecimal:'100.04'},randomUUID());
 assert.deepEqual(rejected,{phase:'rejected',code:'INSUFFICIENT_BENEFIT_BALANCE'});assert.equal(map.size,0);
 const second=await submitQaBenefitEditLocked(ports,user.id,freshTarget,{...fields,amountDecimal:'55.01'},randomUUID());
 assert.equal(second.phase,'confirmed',JSON.stringify(second));assert.equal(map.size,0);
 assert.equal(patches,3);assert.equal(await prisma.financialEvent.count(),3);assert.equal(await prisma.ledgerEntry.count(),3);assert.equal(await prisma.cloudMutationReceipt.count(),5);
 assert.deepEqual((await request('/finance/benefit-summary?month=2026-12')).body,{month:'2026-12',balance:45.02,credits:200.03,used:155.01});
 assert.equal((await request('/finance/cashflow?month=2026-12')).body.realizedClosing,500);
 console.log('WEB_FIRST_BENEFIT_DURABLE_EDIT_HTTP_JWT_PG17=PASS lost_ack no_repatch hash session precommit_rejection balance=45.02 monetary=500.00 patches=3 commits=2');
}finally{await app.close();await prisma.$disconnect();}
