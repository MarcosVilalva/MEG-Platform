import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

// Unit test of actual auth-client source with mocked sessionStorage/transport.
// This is not a Chrome, network, or production test.
const source=readFileSync(new URL('./auth-client.ts',import.meta.url),'utf8');
const fixture=source.replaceAll('import.meta.env','({VITE_API_URL:"http://127.0.0.1:3333",DEV:true})');
const compiled=ts.transpileModule(fixture,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function memory(){const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)};}
const session=id=>({user:{id},accessToken:'synthetic-token',refreshToken:'synthetic-refresh'});
function setup(respond){
 const sessionStorage=memory(),localStorage=memory(),calls=[];
 const ctx={exports:{},sessionStorage,localStorage,AbortSignal,CustomEvent:class{},
  window:{location:{hostname:'localhost'},dispatchEvent(){}},
  fetch:async(url,init)=>{calls.push({url,method:init.method||'GET'});return respond(url,init,ctx.exports);}};
 vm.runInNewContext(compiled,ctx,{filename:'auth-client.fixture.js'});
 ctx.exports.saveSession(session('user-a'));
 return {api:ctx.exports,calls};
}
const response=(status,body)=>({status,ok:status>=200&&status<300,json:async()=>body});
test('bound POST 401 does not refresh or repeat a financial request',async()=>{
 const {api,calls}=setup(()=>response(401,{error:'UNAUTHORIZED'}));
 await assert.rejects(api.authenticatedRequest('/cards/stage10-qa-purchases',{method:'POST',body:'{}'},
  {expectedUserId:'user-a',retryUnauthorized:false}),/UNAUTHORIZED/);
 assert.equal(calls.length,1);assert.equal(calls[0].method,'POST');
});
test('different session before request means zero network calls',async()=>{
 const {api,calls}=setup(()=>response(200,{}));
 await assert.rejects(api.authenticatedRequest('/cards/stage10-qa-purchases',{method:'POST'},
  {expectedUserId:'user-b',retryUnauthorized:false}),/SESSION_CHANGED/);
 assert.equal(calls.length,0);
});
test('session changed after response or JSON parse rejects ACK',async()=>{
 for(const when of ['response','json']){
  const {api,calls}=setup((_url,_init,api)=>{
   if(when==='response'){api.saveSession(session('user-b'));return response(201,{});}
   return {status:201,ok:true,json:async()=>{api.saveSession(session('user-b'));return {};}};
  });
  await assert.rejects(api.authenticatedRequest('/cards/stage10-qa-purchases',{method:'POST'},
   {expectedUserId:'user-a',retryUnauthorized:false}),/SESSION_CHANGED/);
  assert.equal(calls.length,1);
 }
});
test('bound GET bypasses cached response; normal request keeps existing cache behavior',async()=>{
 const {api,calls}=setup(()=>response(200,{fresh:true}));
 api.primeAuthenticatedCache('/cards/test',{cached:true});
 assert.equal((await api.authenticatedRequest('/cards/test')).cached,true);
 assert.equal(calls.length,0);
 assert.equal((await api.authenticatedRequest('/cards/test',{}, {expectedUserId:'user-a',retryUnauthorized:false})).fresh,true);
 assert.equal(calls.length,1);
 assert.equal((await api.authenticatedRequest('/cards/test')).cached,true);
});
test('legacy default still refreshes once on 401',async()=>{
 let attempts=0;
 const {api,calls}=setup(url=>{
  if(url.endsWith('/auth/refresh'))return response(200,session('user-a'));
  attempts++;return attempts===1?response(401,{error:'UNAUTHORIZED'}):response(200,{ok:true});
 });
 assert.equal((await api.authenticatedRequest('/finance/summary',{cache:'no-store'})).ok,true);
 assert.equal(calls.length,3);assert.ok(calls[1].url.endsWith('/auth/refresh'));
});
