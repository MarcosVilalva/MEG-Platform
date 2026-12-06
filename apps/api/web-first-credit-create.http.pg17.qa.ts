/** Web First: card purchase and exact receipt over HTTP/JWT/PG17, fresh fixtures only. */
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
const {cardRoutes}=await import('./src/modules/cards/routes');
const {appStateRoutes}=await import('./src/modules/app-state/routes');
const app=Fastify({logger:false});
try{
 const [target]=await prisma.$queryRaw<Array<{db:string;role:string;version:string;port:string}>>`SELECT current_database()::text AS db,current_user::text AS role,current_setting('server_version_num') AS version,current_setting('port') AS port`;
 assert.equal(target.db,uri.pathname.slice(1));assert.equal(target.role,uri.username);
 assert.equal(target.port,'55459');assert.equal(Math.floor(Number(target.version)/10000),17);
 assert.equal(await prisma.user.count(),0);assert.equal(await prisma.financialEvent.count(),0);
 const tag='webfirst-credit-create-'+randomUUID(),password='synthetic-'+randomUUID();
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
 await registerAuth(app);await app.register(authRoutes,{prefix:'/auth'});await app.register(cardRoutes,{prefix:'/cards'});
 await app.register(appStateRoutes,{prefix:'/app-state'});
 const base=await app.listen({host:'127.0.0.1',port:0});
 async function login(email:string){
  const result=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});
  assert.equal(result.status,200);const payload=await result.json() as any;
  assert.ok(payload.accessToken);return payload.accessToken as string;
 }
 const token=await login(user.email),otherToken=await login(other.email);
 async function request(path:string,methodName='GET',body?:unknown,jwt=token,workspaceHeader=workspace.id,extraHeaders:Record<string,string>={}){
  const response=await fetch(base+path,{method:methodName,headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json',...(workspaceHeader?{'X-MEG-Expected-Workspace-Id':workspaceHeader}:{}),...extraHeaders},
   ...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:response.status,cache:response.headers.get('cache-control'),body:await response.json() as any};
 }



 const card=await prisma.creditCard.create({data:{
  userId:user.id,name:'Synthetic credit',creditLimit:500,closingDay:25,dueDay:5,isActive:true,
 }});
 const income=await prisma.category.create({data:{userId:user.id,name:'Synthetic income',type:'income',isActive:true}});
 const foreignCard=await prisma.creditCard.create({data:{userId:other.id,name:'Synthetic foreign',creditLimit:500,closingDay:25,dueDay:5,isActive:true}});
 const body={workspaceId:workspace.id,operationId:randomUUID(),cardId:card.id,categoryId:category.id,
  description:'Synthetic purchase',notes:'Synthetic purchase notes',purchaseDate:'2026-11-26',amountDecimal:'100.00',installments:3};
 const path='/cards/stage10-qa-purchases';
 for(const patch of [{amountDecimal:'1.001'},{amountDecimal:'0.00'},{amountDecimal:'-1.00'},
  {categoryId:income.id},{cardId:foreignCard.id},{purchaseDate:'2026-02-30'},{installments:49},
  {notes:'x'.repeat(1001)},{operationId:''}]){
  const rejected=await request(path,'POST',{...body,...patch});
  assert.ok(rejected.status>=400&&rejected.status<500,JSON.stringify({patch,status:rejected.status,body:rejected.body}));
 }
 assert.equal((await request(path,'POST',{...body,workspaceId:randomUUID()})).status,403);
 assert.equal(await prisma.cardPurchase.count(),0);
 const preview=await request('/cards/stage10-qa-purchase-preview?'+new URLSearchParams({
  workspaceId:workspace.id,cardId:card.id,purchaseDate:body.purchaseDate,amountDecimal:body.amountDecimal,installments:'3',
 }));
 assert.equal(preview.status,200);
 const created=await request(path,'POST',body);
 assert.equal(created.status,201,JSON.stringify(created.body));
 const purchase=await prisma.cardPurchase.findUniqueOrThrow({where:{id:created.body.id},include:{entries:true}});
 assert.equal(purchase.userId,user.id);assert.equal(purchase.cardId,card.id);assert.equal(purchase.categoryId,category.id);
 assert.equal(Number(purchase.totalAmount),100);
 assert.equal(purchase.notes,body.notes);
 const entries=purchase.entries.sort((a,b)=>a.number-b.number);
 assert.deepEqual(entries.map(x=>({sequence:x.number,amountDecimal:Number(x.amount).toFixed(2),statementMonth:x.statementMonth})),
  preview.body.rows.map(({dueDate,competence,...row}:any)=>{
   assert.equal(competence,dueDate.slice(0,7));return row;
  }));
 assert.ok(entries.every(x=>x.status==='open'));
 const lookup=path+'/operation/'+body.operationId+'?month=2026-11&workspaceId='+workspace.id;
 const recovered=await request(lookup);assert.equal(recovered.status,200);
 assert.deepEqual(recovered.body,{status:'found',operationId:body.operationId,workspaceId:workspace.id,purchaseId:purchase.id,date:'2026-11-26'});
 assert.equal(recovered.cache,'no-store');
 assert.equal((await request(lookup,'GET',undefined,otherToken)).body.status,'blocked');
 assert.equal((await request(lookup.replace('2026-11','2026-12'))).body.status,'blocked');
 const missing=await request(lookup.replace(body.operationId,randomUUID()));
 assert.equal(missing.body.status,'pending');
 const replay=await request(path,'POST',body);
 assert.equal(replay.status,201);assert.equal(replay.body.id,purchase.id);assert.equal(replay.body.idempotentReplay,true);
 assert.equal((await request(path,'POST',body,otherToken)).status,409);
 assert.equal((await request(path,'POST',{...body,amountDecimal:'99.00'})).status,409);
 assert.equal((await request(path,'POST',{...body,notes:'Changed notes'})).status,409);
 const over=await request(path,'POST',{...body,operationId:randomUUID(),description:'Over limit',amountDecimal:'401.00'});
 assert.equal(over.status,409,JSON.stringify(over.body));assert.equal(over.body.error,'CARD_LIMIT_EXCEEDED');
 const duplicate=await request(path,'POST',{...body,operationId:randomUUID()});
 assert.equal(duplicate.status,409);assert.equal(duplicate.body.error,'POSSIBLE_DUPLICATE');
 assert.equal(await prisma.cardPurchase.count(),1);assert.equal(await prisma.cardInstallment.count(),3);
 assert.equal(await prisma.cloudMutationReceipt.count(),1);
 assert.equal(await prisma.auditLog.count({where:{entity:'CardPurchase',action:'CARD_PURCHASE_CREATED'}}),1);
 assert.equal(await prisma.financialEvent.count(),0);assert.equal(await prisma.ledgerEntry.count(),0);
 assert.equal((await prisma.appState.findUniqueOrThrow({where:{workspaceId:workspace.id}})).revision,1);
 const cards=await request('/cards?month=2026-12');
 assert.equal(cards.status,200);
 const view=cards.body.find((x:any)=>x.id===card.id);
 assert.equal(view.usedLimit,100);assert.equal(view.availableLimit,400);
 assert.equal(view.statementAmount,33.34);
 assert.equal(view.purchases.filter((x:any)=>x.id===purchase.id).length,1);
 assert.equal(view.purchases.find((x:any)=>x.id===purchase.id).notes,body.notes);
 console.log('WEB_FIRST_CREDIT_NOTES_READBACK=PASS');
 // Credit cannot silently reinterpret a benefit or monetary payload.
 for(const extra of [{modality:'alimentacao'},{accountId:account.id},{paymentMethodId:method.id},{requestedStatus:'paid'}]){
  assert.equal((await request(path,'POST',{...body,operationId:randomUUID(),...extra})).status,400);
 }
 assert.equal(await prisma.cardPurchase.count(),1);
 console.log('WEB_FIRST_CREDIT_SCOPE_PAYLOAD_REJECTION=PASS');
 // BLOCK cannot be overridden by a client flag. CONFIRM requires an explicit retry.
 const exception={...body,operationId:randomUUID(),description:'Explicit limit exception',amountDecimal:'401.00',installments:1};
 assert.equal((await request(path,'POST',{...exception,allowOverLimit:true})).body.error,'CARD_LIMIT_EXCEEDED');
 const {putCardLimitMode}=await import('./src/modules/cards/card-limit-policy');
 await prisma.$transaction(tx=>putCardLimitMode(tx,workspace.id,'GLOBAL','CONFIRM',randomUUID()));
 const needsConfirmation=await request(path,'POST',exception);
 assert.equal(needsConfirmation.status,409);
 assert.equal(needsConfirmation.body.error,'CARD_LIMIT_CONFIRMATION_REQUIRED');
 assert.equal(needsConfirmation.body.disposition,'rejected-before-commit');
 assert.equal(needsConfirmation.body.operationId,exception.operationId);
 assert.equal(needsConfirmation.body.workspaceId,workspace.id);
 const reused=await request(path,'POST',{...body,amountDecimal:'99.00'});
 assert.equal(reused.status,409);assert.equal(reused.body.error,'OPERATION_ID_REUSED');
 assert.equal(reused.body.disposition,undefined);
 assert.equal(await prisma.cardPurchase.count(),1);
 assert.equal(await prisma.cloudMutationReceipt.count(),1);
 const confirmed=await request(path,'POST',{...exception,allowOverLimit:true});
 assert.equal(confirmed.status,201,JSON.stringify(confirmed.body));
 const confirmedReplay=await request(path,'POST',{...exception,allowOverLimit:true});
 assert.equal(confirmedReplay.status,201);
 assert.equal(confirmedReplay.body.id,confirmed.body.id);
 assert.equal(confirmedReplay.body.idempotentReplay,true);
 assert.equal(await prisma.cardPurchase.count(),2);
 assert.equal(await prisma.cardInstallment.count(),4);
 assert.equal(await prisma.cloudMutationReceipt.count(),2);
 assert.equal(await prisma.financialEvent.count(),0);
 assert.equal(await prisma.ledgerEntry.count(),0);
 assert.equal((await prisma.appState.findUniqueOrThrow({where:{workspaceId:workspace.id}})).revision,1);
 // Simulate an independent change to a synthetic installment after creation.
 // A stale receipt cannot silently confirm a different schedule.
 await prisma.cardInstallment.update({where:{id:entries[0].id},data:{amount:33.35}});
 assert.equal((await request(lookup)).body.status,'blocked');
 await prisma.cardInstallment.update({where:{id:entries[0].id},data:{amount:entries[0].amount}});
 assert.equal((await request(lookup)).body.status,'found');
 console.log('WEB_FIRST_CREDIT_EXACT_READBACK_CONSISTENCY=PASS');
 console.log('WEB_FIRST_CREDIT_EXPLICIT_LIMIT_CONFIRMATION=PASS');
 // Connect the actual Web durable core to the real synthetic HTTP/JWT/PG17
 // transport. Memory storage models reload; this does not claim Chrome E2E.
 const {createQaCreditLocked,recoverQaCreditLocked}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-credit-durable-create');
 const {qaCreateReservationKey}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-create-reservation-key');
 const recoveryCard=await prisma.creditCard.create({data:{
  userId:user.id,name:'Synthetic recovery credit',creditLimit:1000,closingDay:25,dueDay:5,isActive:true,
 }});
 const recoveryInput={workspaceId:workspace.id,cardId:recoveryCard.id,categoryId:category.id,
  description:'Synthetic lost ACK purchase',notes:'Synthetic recovery notes',
  purchaseDate:'2026-12-04',amountDecimal:'79.34',installments:2};
 const operation=randomUUID(),key=qaCreateReservationKey(user.id),stored=new Map<string,string>();
 const storage={getItem:(k:string)=>stored.get(k)??null,setItem:(k:string,v:string)=>{stored.set(k,v);},removeItem:(k:string)=>{stored.delete(k);}};
 let posts=0,reads=0,committedId='';
 const getReceipt=async(intent:{operationId:string;workspaceId:string;month:string})=>{
  reads++;
  const read=await request(path+'/operation/'+intent.operationId+'?'+new URLSearchParams({month:intent.month,workspaceId:intent.workspaceId}));
  assert.equal(read.status,200);return read.body;
 };
 const first=await createQaCreditLocked({storage,sessionMatches:()=>true,
  submit:async payload=>{
   posts++;
   const response=await request(path,'POST',payload);
   assert.equal(response.status,201,JSON.stringify(response.body));committedId=response.body.id;
   throw new Error('synthetic ACK loss after successful HTTP commit');
  },
  lookup:async()=>{throw new Error('synthetic readback unavailable');},
 },user.id,recoveryInput,operation);
 assert.equal(first.phase,'pending');assert.equal(posts,1);assert.ok(committedId);
 assert.equal(JSON.parse(storage.getItem(key)!).operationId,operation);
 assert.doesNotMatch(storage.getItem(key)!,/Synthetic lost ACK|Synthetic recovery notes|79\.34/);
 const duplicateAttempt=await createQaCreditLocked({storage,sessionMatches:()=>true,
  submit:async()=>{posts++;throw new Error('unexpected POST');},lookup:getReceipt,
 },user.id,{...recoveryInput,amountDecimal:'80.00'},randomUUID());
 assert.equal(duplicateAttempt.phase,'blocked');assert.equal(posts,1);
 const recoveredCredit=await recoverQaCreditLocked({storage,sessionMatches:()=>true,lookup:getReceipt},user.id);
 assert.deepEqual(recoveredCredit,{phase:'confirmed',purchaseId:committedId});
 assert.equal(storage.getItem(key),null);assert.equal(posts,1);assert.equal(reads,1);
 assert.equal(await prisma.cardPurchase.count({where:{cardId:recoveryCard.id}}),1);
 assert.equal(await prisma.cardInstallment.count({where:{purchaseId:committedId}}),2);
 assert.equal(await prisma.cloudMutationReceipt.count({where:{workspaceId:workspace.id,operationId:operation}}),1);
 // A second, ordinary ACK must also be reconciled against the server.
 const secondOperation=randomUUID();
 const second=await createQaCreditLocked({storage,sessionMatches:()=>true,
  submit:async payload=>{
   posts++;const response=await request(path,'POST',payload);
   assert.equal(response.status,201);return response.body;
  },lookup:getReceipt,
 },user.id,{...recoveryInput,description:'Synthetic ordinary ACK',amountDecimal:'20.00',installments:1},secondOperation);
 assert.equal(second.phase,'confirmed');assert.equal(posts,2);assert.equal(reads,2);
 assert.equal(storage.getItem(key),null);
 assert.equal(await prisma.cardPurchase.count({where:{cardId:recoveryCard.id}}),2);
 assert.equal(await prisma.financialEvent.count(),0);assert.equal(await prisma.ledgerEntry.count(),0);
 assert.equal((await prisma.appState.findUniqueOrThrow({where:{workspaceId:workspace.id}})).revision,1);
 console.log('WEB_FIRST_CREDIT_WEB_CORE_HTTP_JWT_PG17_LOST_ACK=PASS');
 // History is a separate card-installment projection, never a FinancialEvent.
 const historyPath='/cards/stage10-qa-installment-history';
 const historyUrl=(start?:string,end?:string)=>historyPath+'?'+new URLSearchParams({
  workspaceId:workspace.id,...(start&&end?{start,end}:{})
 });
 const all=await request(historyUrl());
 assert.equal(all.status,200,JSON.stringify(all.body));
 assert.equal(all.cache,'no-store');
 assert.equal(all.body.kind,'complete');assert.equal(all.body.total,7);
 assert.equal(all.body.basis,'due-date');assert.equal(all.body.monetarySummaryScope,'financial-events-only');
 const {validateCardHistory}=await import('../web/src/meg-web-evolution/launches/qa-card-history-contract');
 assert.equal(validateCardHistory(all.body,workspace.id,null).length,7);
 const creditGate=await request('/app-state/stage10-qa-write-gate');
 assert.equal(creditGate.body.creditHistorySupported,true);
 assert.ok(all.body.items.every((row:any)=>row.source==='card-installment'&&row.monetaryMovement===false));
 assert.equal(new Set(all.body.items.map((row:any)=>row.id)).size,7);
 const january=await request(historyUrl('2027-01-01','2027-01-31'));
 assert.equal(january.body.total,4);
 assert.equal(validateCardHistory(january.body,workspace.id,{start:'2027-01-01',end:'2027-01-31'}).length,4);
 const firstRow=january.body.items.find((row:any)=>row.installmentId===entries[0].id);
 assert.deepEqual([firstRow.purchaseDate,firstRow.dueDate,firstRow.statementMonth,firstRow.competence,
  firstRow.amountDecimal,firstRow.remainingDecimal,firstRow.sourceStatus,firstRow.notes],
  ['2026-11-26','2027-01-05','2026-12','2027-01','33.34','33.34','open',body.notes]);
 assert.equal((await request(historyUrl('2026-11-01','2026-11-30'))).body.total,0);
 assert.equal((await request(historyUrl('2027-01-05','2027-01-05'))).body.total,4);
 assert.equal((await request(historyUrl('2027-01-06','2027-01-06'))).body.total,0);
 assert.equal((await request(historyUrl('2027-03-01','2027-03-31'))).body.total,1);
 assert.equal((await request(historyUrl('2027-02-30','2027-03-01'))).status,400);
 assert.equal((await request(historyUrl().replace(workspace.id,randomUUID()))).status,403);
 assert.equal((await fetch(base+historyUrl())).status,401);
 const foreignPurchase=await prisma.cardPurchase.create({data:{
  userId:other.id,cardId:foreignCard.id,description:'Foreign fixture',totalAmount:1,purchaseDate:new Date('2026-12-04'),
  installments:1,entries:{create:{number:1,amount:1,statementMonth:'2026-12'}}
 }});
 assert.equal((await request(historyUrl())).body.total,7);
 await prisma.creditCard.update({where:{id:card.id},data:{isActive:false}});
 const inactiveHistory=await request(historyUrl());
 assert.equal(inactiveHistory.body.total,7);
 assert.ok(inactiveHistory.body.items.filter((row:any)=>row.cardId===card.id).every((row:any)=>row.cardActive===false));
 await prisma.creditCard.update({where:{id:card.id},data:{isActive:true}});
 await prisma.cardPurchase.update({where:{id:foreignPurchase.id},data:{status:'cancelled'}});
 // Pay in the actual card domain; the projection reflects partial and paid
 // statuses without generating a new debit of its own.
 const {getCanonicalFinancialSummary}=await import('./src/modules/finance/read-model');
 const beforeSummary=await getCanonicalFinancialSummary(user.id,'2026-12');
 assert.equal(beforeSummary.realizedExpense,0);
 const payPath='/cards/'+recoveryCard.id+'/statements/2026-12/pay';
 const payInput={accountId:account.id,paymentMethodId:method.id,paidAt:'2026-12-04',amount:10,operationId:randomUUID()};
 const partial=await request(payPath,'POST',payInput);assert.equal(partial.status,201,JSON.stringify(partial.body));
 assert.equal(partial.body.partial,true);
 const afterPartial=await request(historyUrl('2027-01-01','2027-01-31'));
 const partialRow=afterPartial.body.items.find((row:any)=>row.purchaseId===committedId);
 assert.equal(partialRow.amountDecimal,'39.67');assert.equal(partialRow.remainingDecimal,'29.67');assert.equal(partialRow.sourceStatus,'open');
 assert.equal(partialRow.displayStatus,'partial');assert.equal(partialRow.signedAmountDecimal,'-39.67');
 const partialSummary=await getCanonicalFinancialSummary(user.id,'2026-12');
 assert.equal(partialSummary.realizedExpense,10);
 const settlement=await request(payPath,'POST',{...payInput,amount:29.67,operationId:randomUUID()});
 assert.equal(settlement.status,201,JSON.stringify(settlement.body));
 const afterPaid=await request(historyUrl('2027-01-01','2027-01-31'));
 const paidRow=afterPaid.body.items.find((row:any)=>row.purchaseId===committedId);
 assert.equal(paidRow.amountDecimal,'39.67');assert.equal(paidRow.remainingDecimal,'0.00');assert.equal(paidRow.sourceStatus,'paid');
 assert.equal(paidRow.displayStatus,'paid');
 const paidSummary=await getCanonicalFinancialSummary(user.id,'2026-12');
 assert.equal(paidSummary.realizedExpense,39.67);
 assert.equal(await prisma.financialEvent.count(),2);assert.equal(await prisma.ledgerEntry.count(),2);
 assert.equal((await request(historyUrl())).body.total,7);
 // Explicit imported linkage blocks the merged read; never discard a record.
 const overlap=await prisma.financialEvent.create({data:{userId:user.id,workspaceId:workspace.id,
  description:'Synthetic linked historical row',type:'expense',status:'planned',date:new Date('2027-01-05'),
  competence:'2027-01',amount:33.34,signedAmount:-33.34,sourcePayload:{purchaseId:purchase.id}
 }});
 const blockedHistory=await request(historyUrl('2027-01-01','2027-01-31'));
 assert.deepEqual(blockedHistory.body,{kind:'blocked',reason:'CARD_HISTORY_EXPLICIT_LEGACY_OVERLAP'});
 await prisma.financialEvent.update({where:{id:overlap.id},data:{archivedAt:new Date()}});
 assert.equal((await request(historyUrl())).body.kind,'complete');
 console.log('WEB_FIRST_CARD_HISTORY_DUE_DATE_AND_SETTLEMENT=PASS');
 // Real HTTP sequence using the same controller as the QA form.
 const {toQaCreditPurchase,submitCreditWithConfirmation}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-credit-form-contract');
 const confirmCard=await prisma.creditCard.create({data:{
  userId:user.id,name:'Synthetic confirmation card',creditLimit:100,closingDay:25,dueDay:5,isActive:true,
 }});
 const formDraft={description:'Synthetic confirmation purchase',notes:'Synthetic note',categoryId:category.id,
  creditCardId:confirmCard.id,modality:'credit' as const,accountId:'',paymentMethodId:'',
  requestedStatus:'planned' as const,date:'2026-12-04',amountInput:'60.00',installmentsInput:'2',firstInstallmentDate:''};
 const formInput=toQaCreditPurchase(formDraft,{categories:[{id:category.id,name:category.name,active:true}],
  creditCards:[{id:confirmCard.id,name:confirmCard.name,active:true}],accounts:[],paymentMethods:[]},workspace.id);
 const attempted:string[]=[],prompts:string[]=[];
 const submitForm=async(payload:typeof formInput)=>{
  return createQaCreditLocked({storage,sessionMatches:()=>true,
   submit:async data=>{
    attempted.push(data.operationId);
    const response=await request(path,'POST',data);
    if(response.status!==201)throw Object.assign(new Error(response.body.error),{...response.body,status:response.status,code:response.body.error});
    return response.body;
   },lookup:getReceipt},user.id,payload,randomUUID());
 };
 assert.equal((await submitCreditWithConfirmation(formInput,submitForm,()=>false,()=>true)).phase,'confirmed');
 const rejectedForm=await submitCreditWithConfirmation(formInput,submitForm,code=>{prompts.push(code);return false;},()=>true);
 assert.equal(rejectedForm.phase,'rejected');assert.deepEqual(prompts,['POSSIBLE_DUPLICATE']);
 assert.equal(await prisma.cardPurchase.count({where:{cardId:confirmCard.id}}),1);
 prompts.length=0;
 const acceptedForm=await submitCreditWithConfirmation(formInput,submitForm,code=>{prompts.push(code);return true;},()=>true);
 assert.equal(acceptedForm.phase,'confirmed',JSON.stringify(acceptedForm));
 assert.deepEqual(prompts,['POSSIBLE_DUPLICATE','CARD_LIMIT_CONFIRMATION_REQUIRED']);
 assert.equal(new Set(attempted).size,5);assert.equal(attempted.length,5);
 assert.equal(await prisma.cardPurchase.count({where:{cardId:confirmCard.id}}),2);
 assert.equal(await prisma.cardInstallment.count({where:{purchase:{cardId:confirmCard.id}}}),4);
 assert.equal(storage.getItem(key),null);
 assert.equal(await prisma.financialEvent.count(),3);assert.equal(await prisma.ledgerEntry.count(),2);
 console.log('WEB_FIRST_CREDIT_FORM_HTTP_JWT_PG17_EXPLICIT_CONFIRMATIONS=PASS');
 // Purchase suggestions are not an installment list and disclose no amounts.
 const {validateCreditSuggestions,creditSuggestionPatch}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-credit-autocomplete-contract');
 const suggestPath='/cards/stage10-qa-purchase-suggestions';
 const suggestUrl=(query:string)=>suggestPath+'?'+new URLSearchParams({workspaceId:workspace.id,query});
 const suggestions=await request(suggestUrl('confirmation purchase'));
 assert.equal(suggestions.status,200);assert.equal(suggestions.cache,'no-store');
 assert.equal(suggestions.body.total,1); // two purchases/four installments, same signature
 const [suggestion]=validateCreditSuggestions(suggestions.body,workspace.id,'confirmation purchase');
 assert.equal(suggestion.creditCardId,confirmCard.id);assert.equal(suggestion.categoryId,category.id);
 assert.deepEqual(Object.keys(suggestions.body.items[0]).sort(),['cardId','cardName','categoryId','categoryName','description','purchaseId']);
 const selection=creditSuggestionPatch(suggestion,{creditCards:[{id:confirmCard.id,name:confirmCard.name,active:true}],
  categories:[{id:category.id,name:category.name,active:true}],accounts:[],paymentMethods:[]});
 assert.equal(selection?.creditCardId,confirmCard.id);assert.equal(selection?.installmentsInput,'1');
 assert.ok(selection&&!('amountInput' in selection)&&!('date' in selection)&&!('notes' in selection));
 assert.equal((await request(suggestUrl('does not match'))).body.total,0);
 assert.equal((await request(suggestUrl('x'))).status,400);
 assert.equal((await request(suggestUrl('purchase').replace(workspace.id,randomUUID()))).status,403);
 assert.equal((await fetch(base+suggestUrl('purchase'))).status,401);
 await prisma.creditCard.update({where:{id:confirmCard.id},data:{isActive:false}});
 assert.equal((await request(suggestUrl('confirmation purchase'))).body.total,0);
 await prisma.creditCard.update({where:{id:confirmCard.id},data:{isActive:true}});
 await prisma.category.update({where:{id:category.id},data:{isActive:false}});
 assert.equal((await request(suggestUrl('confirmation purchase'))).body.total,0);
 await prisma.category.update({where:{id:category.id},data:{isActive:true}});
 const recent=await prisma.cardPurchase.findFirstOrThrow({where:{cardId:confirmCard.id}});
 await prisma.cardPurchase.update({where:{id:recent.id},data:{description:'Farmácia São José'}});
 const accented=await request(suggestUrl('FARMACIA SAO'));
 assert.equal(accented.body.total,1);assert.equal(validateCreditSuggestions(accented.body,workspace.id,'FARMACIA SAO')[0].creditCardId,confirmCard.id);
 assert.equal(await prisma.cardPurchase.count({where:{cardId:confirmCard.id}}),2);
 assert.equal(await prisma.financialEvent.count(),3);assert.equal(await prisma.ledgerEntry.count(),2);
 const editCard=await prisma.creditCard.create({data:{userId:user.id,name:'Synthetic edit card',creditLimit:500,closingDay:25,dueDay:5,isActive:true}});
 const editPurchase=await request(path,'POST',{...body,operationId:randomUUID(),cardId:editCard.id,description:'Synthetic edit purchase'});
 assert.equal(editPurchase.status,201,JSON.stringify(editPurchase.body));
 const editId=editPurchase.body.id;
 const snapshotUrl='/cards/stage10-qa-edit-snapshot/'+editId+'?workspaceId='+workspace.id;
 const getSnapshot=async()=>{
  const r=await request(snapshotUrl);assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.cache,'no-store');return r.body;
 };
 const editHeaders={'X-MEG-Stage10-QA-Card-Edit':'v1'};
 const patchEdit=(kind:'purchases'|'installments',id:string,payload:unknown,jwt=token)=>request('/cards/'+kind+'/'+id,'PATCH',payload,jwt,workspace.id,editHeaders);
 const beforeEdit=await getSnapshot();
 assert.equal(beforeEdit.purchase.totalDecimal,'100.00');
 const notesEdit={workspaceId:workspace.id,purchaseId:editId,expectedSnapshot:beforeEdit.snapshot,operationId:randomUUID(),notes:'Edited synthetic notes'};
 const changedNotes=await patchEdit('purchases',editId,notesEdit);
 assert.equal(changedNotes.status,200,JSON.stringify(changedNotes.body));
 assert.equal(changedNotes.body.notes,notesEdit.notes);
 const afterNotes=await getSnapshot();
 assert.notEqual(afterNotes.snapshot,beforeEdit.snapshot);
 assert.deepEqual(afterNotes.purchase.entries,beforeEdit.purchase.entries);
 const receiptUrl='/cards/stage10-qa-edit-operation/'+notesEdit.operationId+'?'+new URLSearchParams({
  workspaceId:workspace.id,purchaseId:editId,targetId:editId,kind:'purchase',expectedSnapshot:beforeEdit.snapshot});
 assert.equal((await request(receiptUrl)).body.status,'found');
 assert.equal((await request(receiptUrl,'GET',undefined,otherToken)).body.status,'blocked');
 assert.equal((await patchEdit('purchases',editId,notesEdit)).body.idempotentReplay,true);
 assert.equal((await patchEdit('purchases',editId,notesEdit,otherToken)).status,409);
 assert.equal((await patchEdit('purchases',editId,{...notesEdit,notes:'Changed payload'})).status,409);
 assert.equal((await patchEdit('purchases',editId,{...notesEdit,operationId:randomUUID()})).body.error,'QA_CARD_EDIT_STALE_SNAPSHOT');
 assert.equal((await patchEdit('purchases',editId,{...notesEdit,operationId:randomUUID(),expectedSnapshot:afterNotes.snapshot,totalAmount:999})).status,400);
 const targetInstallment=afterNotes.purchase.entries[1];
 const installmentEdit={workspaceId:workspace.id,purchaseId:editId,expectedSnapshot:afterNotes.snapshot,
  operationId:randomUUID(),amountDecimal:'40.01',statementMonth:'2027-02'};
 const changed=await patchEdit('installments',targetInstallment.id,installmentEdit);
 assert.equal(changed.status,200,JSON.stringify(changed.body));
 const afterInstallment=await getSnapshot();
 assert.equal(afterInstallment.purchase.totalDecimal,'106.68');
 assert.equal(afterInstallment.purchase.entries[1].amountDecimal,'40.01');
 assert.equal(afterInstallment.purchase.entries[1].statementMonth,'2027-02');
 assert.deepEqual(afterInstallment.purchase.entries[0],afterNotes.purchase.entries[0]);
 assert.deepEqual(afterInstallment.purchase.entries[2],afterNotes.purchase.entries[2]);
 assert.deepEqual(afterInstallment.purchase.entries.map((e:any)=>e.id),beforeEdit.purchase.entries.map((e:any)=>e.id));
 assert.equal((await request(receiptUrl)).body.status,'blocked');
 const installmentReceipt='/cards/stage10-qa-edit-operation/'+installmentEdit.operationId+'?'+new URLSearchParams({
  workspaceId:workspace.id,purchaseId:editId,targetId:targetInstallment.id,kind:'installment',expectedSnapshot:afterNotes.snapshot});
 assert.equal((await request(installmentReceipt)).body.status,'found');
 assert.equal((await patchEdit('installments',targetInstallment.id,installmentEdit)).body.idempotentReplay,true);
 assert.equal((await patchEdit('installments',targetInstallment.id,{...installmentEdit,operationId:randomUUID(),expectedSnapshot:afterInstallment.snapshot,amountDecimal:'0.001'})).status,400);
 // Payment of a sibling locks purchase-wide edit, but not a different unpaid installment.
 const payEdit=await request('/cards/'+editCard.id+'/statements/'+afterInstallment.purchase.entries[0].statementMonth+'/pay','POST',
  {accountId:account.id,paymentMethodId:method.id,paidAt:'2026-12-04',amount:10,operationId:randomUUID()});
 assert.equal(payEdit.status,201,JSON.stringify(payEdit.body));
 const partialEdit=await getSnapshot();
 assert.equal(partialEdit.purchase.editable,false);assert.equal(partialEdit.purchase.entries[0].editable,false);
 assert.equal(partialEdit.purchase.entries[1].editable,true);
 assert.equal((await patchEdit('purchases',editId,{...notesEdit,operationId:randomUUID(),expectedSnapshot:partialEdit.snapshot})).status,409);
 assert.equal((await patchEdit('installments',partialEdit.purchase.entries[0].id,{...installmentEdit,operationId:randomUUID(),expectedSnapshot:partialEdit.snapshot})).status,409);
 const siblingEdit=await patchEdit('installments',targetInstallment.id,{...installmentEdit,operationId:randomUUID(),expectedSnapshot:partialEdit.snapshot,amountDecimal:'41.01'});
 assert.equal(siblingEdit.status,200,JSON.stringify(siblingEdit.body));
 const finalEdit=await getSnapshot();
 assert.equal(finalEdit.purchase.totalDecimal,'107.68');
 assert.deepEqual(finalEdit.purchase.entries[0],partialEdit.purchase.entries[0]);
 assert.equal((await request(installmentReceipt)).body.status,'blocked');
 assert.equal(await prisma.financialEvent.count(),4);assert.equal(await prisma.ledgerEntry.count(),3);
 // Exercise permanent consumed-identity check with a synthetic registry row.
 const {consumedOperationDigest}=await import('./src/modules/app-state/mutation-receipt');
 const {config}=await import('./src/config');
 const consumed=randomUUID();
 await prisma.consumedOperationIdentity.create({data:{workspaceId:workspace.id,
  keyVersion:config.operationIdentityKeyVersion,identityDigest:consumedOperationDigest(workspace.id,consumed)}});
 const reusedConsumed=await patchEdit('installments',targetInstallment.id,{...installmentEdit,operationId:consumed,
  expectedSnapshot:finalEdit.snapshot,amountDecimal:'42.01'});
 assert.equal(reusedConsumed.status,409);assert.equal(reusedConsumed.body.error,'OPERATION_ID_REUSED');
 await prisma.$transaction(tx=>putCardLimitMode(tx,workspace.id,'GLOBAL','BLOCK',randomUUID()));
 const overEdit=await patchEdit('installments',targetInstallment.id,{...installmentEdit,operationId:randomUUID(),
  expectedSnapshot:finalEdit.snapshot,amountDecimal:'600.00',allowOverLimit:true});
 assert.equal(overEdit.status,409);assert.equal(overEdit.body.error,'CARD_LIMIT_EXCEEDED');
 assert.equal((await getSnapshot()).snapshot,finalEdit.snapshot);
 // Fully settle the first installment, then prove it remains uneditable.
 const payRest=await request('/cards/'+editCard.id+'/statements/'+finalEdit.purchase.entries[0].statementMonth+'/pay','POST',
  {accountId:account.id,paymentMethodId:method.id,paidAt:'2026-12-04',amount:23.34,operationId:randomUUID()});
 assert.equal(payRest.status,201,JSON.stringify(payRest.body));
 const fullyPaid=await getSnapshot();
 assert.equal(fullyPaid.purchase.entries[0].status,'paid');assert.equal(fullyPaid.purchase.entries[0].editable,false);
 const paidBlocked=await patchEdit('installments',fullyPaid.purchase.entries[0].id,{...installmentEdit,
  operationId:randomUUID(),expectedSnapshot:fullyPaid.snapshot,amountDecimal:'34.34'});
 assert.equal(paidBlocked.status,409);
 assert.equal((await getSnapshot()).snapshot,fullyPaid.snapshot);
 assert.equal(await prisma.financialEvent.count(),5);assert.equal(await prisma.ledgerEntry.count(),4);
 console.log('WEB_FIRST_CREDIT_EDIT_LIMIT_PAID_CONSUMED_ID=PASS');
 // Ordinary legacy callers still use the same routes without QA metadata.
 const ordinaryPurchase=await request(path,'POST',{...body,operationId:randomUUID(),cardId:editCard.id,description:'Synthetic legacy compatibility'});
 assert.equal(ordinaryPurchase.status,201,JSON.stringify(ordinaryPurchase.body));
 const ordinaryId=ordinaryPurchase.body.id;
 const ordinaryPatch={description:'Synthetic ordinary changed',operationId:randomUUID()};
 const ordinaryResult=await request('/cards/purchases/'+ordinaryId,'PATCH',ordinaryPatch);
 assert.equal(ordinaryResult.status,200,JSON.stringify(ordinaryResult.body));
 assert.equal(ordinaryResult.body.description,ordinaryPatch.description);assert.equal(ordinaryResult.body.qaEdit,undefined);
 assert.equal((await request('/cards/purchases/'+ordinaryId,'PATCH',ordinaryPatch)).body.idempotentReplay,true);
 const ordinaryEntry=ordinaryResult.body.entries.find((e:any)=>e.number===2);
 const ordinaryInstallment=await request('/cards/installments/'+ordinaryEntry.id,'PATCH',{amount:31,operationId:randomUUID()});
 assert.equal(ordinaryInstallment.status,200,JSON.stringify(ordinaryInstallment.body));
 assert.equal(Number(ordinaryInstallment.body.purchase.totalAmount),97.67);
 assert.equal(ordinaryInstallment.body.qaEdit,undefined);
 assert.equal(await prisma.financialEvent.count(),5);assert.equal(await prisma.ledgerEntry.count(),4);
 console.log('WEB_FIRST_CREDIT_EDIT_LEGACY_ROUTE_COMPAT=PASS');
 // Actual durable Web edit core through authenticated HTTP; lose the first ACK deliberately.
 const {submitQaCardEditLocked,recoverQaCardEditLocked,qaCardEditRequestHash}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-credit-durable-edit');
 const {qaEditReservationKey}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-mutation-reservation');
 const editStorageMap=new Map<string,string>();
 const editStorage={getItem:(k:string)=>editStorageMap.get(k)??null,setItem:(k:string,v:string)=>{editStorageMap.set(k,v);},removeItem:(k:string)=>{editStorageMap.delete(k);}};
 const currentForDurable=await getSnapshot();
 const durableTarget={workspaceId:workspace.id,purchaseId:editId,targetId:targetInstallment.id,
  kind:'installment' as const,expectedSnapshot:currentForDurable.snapshot};
 const durableChanges={amountDecimal:'42.01'};
 let editPatches=0,loseEditAck=true,lookupOffline=true;
 const durablePorts={storage:editStorage,sessionMatches:()=>true,
  submit:async(t:any,payload:any)=>{
   editPatches++;
   const response=await patchEdit(t.kind==='purchase'?'purchases':'installments',t.targetId,payload);
   if(response.status!==200)throw Object.assign(new Error(response.body.error),{...response.body,status:response.status,code:response.body.error});
   if(loseEditAck)throw new Error('Synthetic lost edit ACK after commit');
   return response.body;
  },
  lookup:async(i:any)=>{
   if(lookupOffline)throw new Error('Synthetic unavailable readback');
   const url='/cards/stage10-qa-edit-operation/'+i.operationId+'?'+new URLSearchParams({
    workspaceId:i.workspaceId,purchaseId:i.purchaseId,targetId:i.targetId,kind:i.kind,
    expectedSnapshot:i.expectedSnapshot,requestHash:i.requestHash});
   const r=await request(url);assert.equal(r.status,200,JSON.stringify(r.body));return r.body;
  }};
 const durableEditOp=randomUUID();
 const pendingDurable=await submitQaCardEditLocked(durablePorts,user.id,durableTarget,durableChanges,durableEditOp);
 assert.equal(pendingDurable.phase,'pending');assert.equal(editPatches,1);
 const savedEditReservation=editStorage.getItem(qaEditReservationKey(user.id));
 assert.ok(savedEditReservation&&!savedEditReservation.includes('42.01'));
 assert.equal((await submitQaCardEditLocked(durablePorts,user.id,durableTarget,{amountDecimal:'43.01'},randomUUID())).phase,'blocked');
 assert.equal(editPatches,1);
 lookupOffline=false;loseEditAck=false;
 assert.equal((await recoverQaCardEditLocked(durablePorts,user.id)).phase,'confirmed');
 assert.equal(editPatches,1);assert.equal(editStorage.getItem(qaEditReservationKey(user.id)),null);
 const confirmedEdit=await getSnapshot();
 assert.equal(confirmedEdit.purchase.totalDecimal,'108.68');
 assert.equal(confirmedEdit.purchase.entries[1].amountDecimal,'42.01');
 assert.deepEqual(confirmedEdit.purchase.entries[0],currentForDurable.purchase.entries[0]);
 const editAuditCount=await prisma.auditLog.count({where:{userId:user.id,entity:'CardPurchase',entityId:editId,action:'CARD_PURCHASE_UPDATED'}});
 const staleEdit=await submitQaCardEditLocked(durablePorts,user.id,durableTarget,{amountDecimal:'43.01'},randomUUID());
 assert.deepEqual(staleEdit,{phase:'rejected',code:'QA_CARD_EDIT_STALE_SNAPSHOT'});
 assert.equal(editStorage.getItem(qaEditReservationKey(user.id)),null);
 assert.equal((await getSnapshot()).snapshot,confirmedEdit.snapshot);
 assert.equal(await prisma.auditLog.count({where:{userId:user.id,entity:'CardPurchase',entityId:editId,action:'CARD_PURCHASE_UPDATED'}}),editAuditCount);
 const editHash=await qaCardEditRequestHash(user.id,durableTarget,durableChanges);
 const exactLookup='/cards/stage10-qa-edit-operation/'+durableEditOp+'?'+new URLSearchParams({
  workspaceId:workspace.id,purchaseId:editId,targetId:targetInstallment.id,kind:'installment',expectedSnapshot:durableTarget.expectedSnapshot,requestHash:editHash});
 assert.equal((await request(exactLookup)).body.status,'found');
 assert.equal((await request(exactLookup.replace(editHash,'0'.repeat(64)))).body.status,'blocked');
 assert.equal(await prisma.financialEvent.count(),5);assert.equal(await prisma.ledgerEntry.count(),4);
 console.log('WEB_FIRST_CREDIT_DURABLE_EDIT_HTTP_JWT_PG17_LOST_ACK=PASS');
 // Exercise the exact new editor converter and confirmation controller over HTTP.
 const {validateCardEditSnapshot,cardEditDraft,buildCardEditRequest,submitCardEditWithConfirmation}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-credit-editor-contract');
 const destination=await prisma.creditCard.create({data:{userId:user.id,name:'Synthetic destination card',creditLimit:80,closingDay:15,dueDay:25,isActive:true}});
 const editorSelection={purchaseId:ordinaryId,installmentId:ordinaryEntry.id};
 const readEditor=async()=>{
  const r=await request('/cards/stage10-qa-edit-snapshot/'+ordinaryId+'?workspaceId='+workspace.id);
  assert.equal(r.status,200,JSON.stringify(r.body));return validateCardEditSnapshot(r.body,workspace.id,editorSelection);
 };
 const editorBefore=await readEditor(),editorOriginal=cardEditDraft(editorBefore,editorSelection);
 const editorCatalogs={categories:[{id:category.id,name:category.name,active:true}],creditCards:[{id:editCard.id,name:editCard.name,active:true},{id:destination.id,name:destination.name,active:true}],accounts:[],paymentMethods:[]};
 const editorRequest=buildCardEditRequest(editorBefore,editorSelection,'purchase',{...editorOriginal,cardId:destination.id,purchaseDate:'2026-12-26',notes:'Moved with consent'},editorCatalogs)!;
 const editorOps:string[]=[];
 const submitEditor=async(t:any,c:any)=>{const op=randomUUID();editorOps.push(op);return submitQaCardEditLocked(durablePorts,user.id,t,c,op);};
 let editPrompts=0;
 const hardBlock=await submitCardEditWithConfirmation(editorRequest,submitEditor,()=>{editPrompts++;return true;},()=>true);
 assert.deepEqual(hardBlock,{phase:'rejected',code:'CARD_LIMIT_EXCEEDED'});assert.equal(editPrompts,0);
 assert.equal((await readEditor()).snapshot,editorBefore.snapshot);
 await prisma.$transaction(tx=>putCardLimitMode(tx,workspace.id,'GLOBAL','CONFIRM',randomUUID()));
 const refused=await submitCardEditWithConfirmation(editorRequest,submitEditor,()=>{editPrompts++;return false;},()=>true);
 assert.deepEqual(refused,{phase:'rejected',code:'CARD_LIMIT_CONFIRMATION_REQUIRED'});
 assert.equal((await readEditor()).snapshot,editorBefore.snapshot);
 const accepted=await submitCardEditWithConfirmation(editorRequest,submitEditor,()=>{editPrompts++;return true;},()=>true);
 assert.equal(accepted.phase,'confirmed',JSON.stringify(accepted));assert.equal(editPrompts,2);
 assert.equal(editorOps.length,4);assert.equal(new Set(editorOps).size,4);
 const editorAfter=await readEditor();
 assert.equal(editorAfter.purchase.cardId,destination.id);assert.equal(editorAfter.purchase.purchaseDate,'2026-12-26');
 assert.equal(editorAfter.purchase.totalDecimal,'97.67');
 assert.deepEqual(editorAfter.purchase.entries.map(e=>e.id),editorBefore.purchase.entries.map(e=>e.id));
 assert.deepEqual(editorAfter.purchase.entries.map(e=>e.amountDecimal),editorBefore.purchase.entries.map(e=>e.amountDecimal));
 assert.deepEqual(editorAfter.purchase.entries.map(e=>e.statementMonth),['2027-01','2027-02','2027-03']);
 assert.deepEqual(editorAfter.purchase.entries.map(e=>e.dueDate),['2027-01-25','2027-02-25','2027-03-25']);
 const editorHash=await qaCardEditRequestHash(user.id,editorRequest.target,{...editorRequest.changes,allowOverLimit:true});
 const editorLookup='/cards/stage10-qa-edit-operation/'+editorOps[3]+'?'+new URLSearchParams({
  workspaceId:workspace.id,purchaseId:ordinaryId,targetId:ordinaryId,kind:'purchase',expectedSnapshot:editorBefore.snapshot,requestHash:editorHash});
 assert.equal((await request(editorLookup)).body.status,'found');
 // Receipt expiry is simulated only in the disposable database.
 await prisma.cloudMutationReceipt.update({where:{workspaceId_operationId:{workspaceId:workspace.id,operationId:editorOps[3]}},data:{expiresAt:new Date('2000-01-01T00:00:00Z')}});
 assert.equal((await request(editorLookup)).body.status,'pending');
 // Two simultaneous HTTP edits based on one snapshot: only one commits.
 const commonEdit={workspaceId:workspace.id,purchaseId:ordinaryId,expectedSnapshot:editorAfter.snapshot};
 const parallel=await Promise.all([
  patchEdit('purchases',ordinaryId,{...commonEdit,operationId:randomUUID(),notes:'Concurrent A'}),
  patchEdit('purchases',ordinaryId,{...commonEdit,operationId:randomUUID(),notes:'Concurrent B'})
 ]);
 assert.deepEqual(parallel.map(r=>r.status).sort(),[200,409]);
 assert.equal(parallel.find(r=>r.status===409)?.body.error,'QA_CARD_EDIT_STALE_SNAPSHOT');
 const afterParallel=await readEditor();
 assert.ok(['Concurrent A','Concurrent B'].includes(afterParallel.purchase.notes));
 assert.deepEqual(afterParallel.purchase.entries,editorAfter.purchase.entries);
 assert.equal(await prisma.financialEvent.count(),5);assert.equal(await prisma.ledgerEntry.count(),4);
 console.log('WEB_FIRST_CREDIT_EDITOR_HTTP_JWT_PG17_SCOPE_LIMIT_CONCURRENCY=PASS');
 console.log('WEB_FIRST_CREDIT_EDIT_HTTP_JWT_PG17=PASS');
 process.env.MEG_STAGE10_WEB_FIRST_CREDIT_QA='0';
 assert.equal((await request(suggestUrl('purchase'))).status,403);
 assert.equal((await patchEdit('purchases',editId,{...notesEdit,operationId:randomUUID(),expectedSnapshot:finalEdit.snapshot})).status,403);
 console.log('WEB_FIRST_CREDIT_AUTOCOMPLETE_HTTP_JWT_PG17=PASS');
 console.log('WEB_FIRST_CREDIT_CREATE_HTTP_JWT_PG17=PASS');
}finally{await app.close();await prisma.$disconnect();}
