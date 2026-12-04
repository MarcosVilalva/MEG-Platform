import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
const chunks=[];for await(const c of process.stdin)chunks.push(c);
const cfg=JSON.parse(Buffer.concat(chunks).toString());
for(const url of [cfg.web,cfg.api])assert.equal(new URL(url).hostname,'127.0.0.1');
assert.match(cfg.session.user.email,/@example\.invalid$/);
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'meg-webfirst-edit-browser-'));
let chrome,ws,seq=0,allowRecovery=false,lost=0,recovery=0;
const pending=new Map(),writes=[],errors=[],networkErrors=[];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(label,fn,ms=30000){
 const end=Date.now()+ms;
 while(Date.now()<end){const v=await fn().catch(()=>false);if(v)return v;await sleep(180);}
 let diag={};
 if(ws?.readyState===1){try{diag=await evalJs('({url:location.pathname,mode:document.querySelector("[data-meg-operational-prism]")?.getAttribute("data-meg-operational-prism"),text:document.body.innerText.slice(0,1800)})')}catch{}}
 throw Error('TIMEOUT_'+label+' '+JSON.stringify({diag,errors,networkErrors:networkErrors.slice(-15),writes,lost,recovery}));
}
function send(method,params={}){return new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});}
async function evalJs(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result?.value;}
const q=JSON.stringify;
const mode=cfg.kind==='monetary'?'isolated-qa-financial-write':'isolated-historical-expense-edit';
const patchPath='/finance/events/'+cfg.eventId+(cfg.kind==='monetary'?'/stage10-qa-edit':'/stage10-historical-edit');
const readPath='/finance/events/'+(cfg.kind==='monetary'?'stage10-qa-edit-operation':'stage10-historical-edit-operation')+'/';
const key='meg-stage10-qa-edit-durable-v1:'+cfg.session.user.id;
const description='input[aria-label="Descrição da edição"]';
const save='[data-testid="stage10-edit-preview"] button';
async function clickLabel(label,sel='button'){
 const ok=await evalJs('(()=>{const b=[...document.querySelectorAll('+q(sel)+')].find(x=>x.textContent?.trim()=== '+q(label)+'&&!x.disabled);if(!b)return false;b.click();return true})()');assert.ok(ok,'button '+label);
}
async function openGrid(){
 await until('HOME',()=>evalJs('[...document.querySelectorAll("button")].some(x=>x.textContent?.trim()==="Lançamentos")'));
 await evalJs('(()=>{const b=[...document.querySelectorAll("button")].find(x=>x.textContent?.trim()==="Entendi");if(b)b.click();return true})()');
 await until('GRID_NAVIGATION',async()=>{
  if(await evalJs('Boolean(document.querySelector("[data-meg-operational-prism]"))'))return true;
  const clicked=await evalJs('(()=>{const b=[...document.querySelectorAll("button")].find(x=>x.textContent?.trim()==="Lançamentos"&&!x.disabled);if(!b)return false;b.click();return true})()');
  return clicked;
 });
 await until('MODE',()=>evalJs('document.querySelector("[data-meg-operational-prism]")?.getAttribute("data-meg-operational-prism")==='+q(mode)));
}
async function openEditor(label){
 await until('ROW_'+label,()=>evalJs('[...document.querySelectorAll("tr,[role=row]")].some(x=>x.textContent?.includes('+q(label)+'))'));
 const ok=await evalJs('(()=>{const row=[...document.querySelectorAll("tr,[role=row]")].find(x=>x.textContent?.includes('+q(label)+')&&x.querySelector("button[aria-haspopup=menu]"));const b=row?.querySelector("button[aria-haspopup=menu]");if(!b)return false;b.click();return true})()');
 assert.ok(ok,'row action');
 await until('MENU',()=>evalJs('[...document.querySelectorAll("[role=menuitem]")].some(x=>x.textContent?.includes("Editar lançamento")&&!x.disabled)'));
 await clickLabel('Editar lançamento','[role=menuitem]');
 await until('EDITOR',()=>evalJs('Boolean(document.querySelector('+q(description)+'))'));
}
async function editText(value){
 assert.ok(await evalJs('(()=>{const e=document.querySelector('+q(description)+');if(!e)return false;e.focus();e.select();return true})()'));
 await send('Input.insertText',{text:value});
 await until('DIRTY',()=>evalJs('document.querySelector('+q(description)+')?.value==='+q(value)+'&&[...document.querySelectorAll('+q(save)+')].some(x=>x.textContent?.includes("Salvar alterações")&&!x.disabled)'));
 await clickLabel('Salvar alterações',save);
}
try{
 chrome=spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',['--headless=new','--disable-gpu','--disable-extensions','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-sync','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'--window-size=1440,900','about:blank'],{stdio:'ignore',windowsHide:true});
 await until('CHROME',async()=>fs.existsSync(path.join(profile,'DevToolsActivePort')));
 const port=Number(fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split(/\r?\n/)[0]);
 const tab=await until('TAB',async()=> (await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json())).find(x=>x.type==='page'));
 ws=new WebSocket(tab.webSocketDebuggerUrl);
 await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true});});
 ws.addEventListener('message',e=>{
  const m=JSON.parse(e.data);
  if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result??{});}return;}
  if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);
  if(m.method==='Network.responseReceived'&&m.params.response.status>=400){
   const u=new URL(m.params.response.url);if(u.origin===cfg.api||u.origin===cfg.web)networkErrors.push({path:u.pathname,status:m.params.response.status});
  }
  if(m.method==='Fetch.requestPaused')void (async()=>{
   const p=m.params,u=new URL(p.request.url),method=p.request.method;
   const finish=(name,args={})=>send('Fetch.'+name,{requestId:p.requestId,...args});
   if(![cfg.web,cfg.api].includes(u.origin)){await finish('failRequest',{errorReason:'BlockedByClient'});return;}
   if(p.responseStatusCode!==undefined){
    if(method==='PATCH'&&u.pathname===patchPath&&lost===0){
     assert.equal(p.responseStatusCode,200,'PATCH must commit before lost ACK');lost++;await finish('failRequest',{errorReason:'Failed'});return;
    }
    await finish('continueResponse');return;
   }
   if(u.origin===cfg.api&&['POST','PUT','PATCH','DELETE'].includes(method)){
    if(method==='PATCH'&&u.pathname===patchPath){const body=JSON.parse(p.request.postData||'{}');writes.push({method,path:u.pathname,operationId:body.operationId});}
    else{await finish('failRequest',{errorReason:'BlockedByClient'});return;}
   }
   if(u.origin===cfg.api&&u.pathname.startsWith(readPath)){
    if(!allowRecovery){await finish('failRequest',{errorReason:'Failed'});return;}
    recovery++;
   }
   await finish('continueRequest',method==='PATCH'&&u.pathname===patchPath?{interceptResponse:true}:{});
  })().catch(e=>{
   if(e.message==='Invalid InterceptionId.'&&m.params.request.method!=='PATCH')return;
   errors.push('INTERCEPTION_'+e.message);
  });
 });
 await send('Page.enable');await send('Runtime.enable');await send('Network.enable');
 await send('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]});
 await send('Page.addScriptToEvaluateOnNewDocument',{source:'if(location.origin==='+q(cfg.web)+'){sessionStorage.setItem("meg.auth.session",'+q(JSON.stringify(cfg.session))+');}'});
 await send('Page.navigate',{url:cfg.web+'/web-evolution.html?qa=web-first-edit-readback-chrome'});
 await openGrid();await openEditor(cfg.initialDescription);
 await editText('WEB FIRST EDIT ONE');
 await until('LOST_ACK_RESERVATION',async()=>lost===1&&await evalJs('localStorage.getItem('+q(key)+')!==null'));
 const reserved=await evalJs('JSON.parse(localStorage.getItem('+q(key)+'))');
 assert.equal(reserved.eventId,cfg.eventId);assert.equal(reserved.readback.kind,cfg.kind);assert.equal(reserved.operationId,writes[0].operationId);
 await until('LOCKED',()=>evalJs('[...document.querySelectorAll('+q(save)+')].some(x=>x.textContent?.includes("Salvar alterações")&&x.disabled)'));
 console.log('WEB_FIRST_BROWSER_ACK_LOST_AND_LOCKED_'+cfg.kind.toUpperCase()+'=PASS');
 allowRecovery=true;
 await evalJs('window.__webFirstBeforeReload=true');
 await send('Page.reload',{ignoreCache:true});
 await until('NEW_DOCUMENT',()=>evalJs('window.__webFirstBeforeReload!==true&&document.readyState==="complete"'));
 await openGrid();
 await until('READBACK_CLEARED',async()=>recovery>0&&await evalJs('localStorage.getItem('+q(key)+')===null'));
 assert.equal(writes.length,1,'no second PATCH during recovery');
 await openEditor('WEB FIRST EDIT ONE');
 await editText('WEB FIRST EDIT TWO');
 await until('SECOND_SAVE',async()=>writes.length===2&&await evalJs('localStorage.getItem('+q(key)+')===null&&!document.querySelector('+q(description)+')'));
 assert.notEqual(writes[0].operationId,writes[1].operationId);
 assert.equal(lost,1);assert.equal(errors.length,0,JSON.stringify(errors));
 const shot=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
 fs.writeFileSync(cfg.screenshot,Buffer.from(shot.data,'base64'));
 console.log('WEB_FIRST_BROWSER_RESULT='+JSON.stringify({kind:cfg.kind,lost,recovery,writes,errors,realChrome:true,realReact:true}));
}catch(e){console.error('WEB_FIRST_BROWSER_FAIL '+e.message);process.exitCode=1;}
finally{try{ws?.close()}catch{}try{chrome?.kill()}catch{}await sleep(500);try{fs.rmSync(profile,{recursive:true,force:true,maxRetries:4,retryDelay:200})}catch{}}
