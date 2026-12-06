import assert from 'node:assert/strict';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { readFileSync } from 'node:fs';
import { isAllowedOrigin, isStage09PreviewRequestAllowed, stage09PreviewOrigin, registerStage09PreviewGuard } from './cors';

const webOrigins = ['https://marcosvilalva.github.io'];

assert.equal(isAllowedOrigin(undefined, webOrigins), true);
assert.equal(isAllowedOrigin('https://marcosvilalva.github.io', webOrigins), true);
assert.equal(isAllowedOrigin('https://localhost', webOrigins), true);
assert.equal(isAllowedOrigin('capacitor://localhost', webOrigins), true);
assert.equal(isAllowedOrigin(stage09PreviewOrigin, webOrigins), false);
assert.equal(isAllowedOrigin(stage09PreviewOrigin, [...webOrigins, stage09PreviewOrigin]), true);
assert.equal(isAllowedOrigin(stage09PreviewOrigin + '.evil.example', webOrigins), false);
assert.equal(isAllowedOrigin('https://site-malicioso.example', webOrigins), false);

assert.equal(isStage09PreviewRequestAllowed(stage09PreviewOrigin,'GET','/finance/events?page=1'),true);
assert.equal(isStage09PreviewRequestAllowed(stage09PreviewOrigin,'GET','/finance/summary?month=2026-11'),true);
assert.equal(isStage09PreviewRequestAllowed(stage09PreviewOrigin,'GET','/auth/me'),true);
assert.equal(isStage09PreviewRequestAllowed(stage09PreviewOrigin,'POST','/auth/login'),true);
assert.equal(isStage09PreviewRequestAllowed(stage09PreviewOrigin,'POST','/auth/refresh'),true);
assert.equal(isStage09PreviewRequestAllowed(stage09PreviewOrigin,'POST','/auth/logout'),true);
assert.equal(isStage09PreviewRequestAllowed(stage09PreviewOrigin,'OPTIONS','/finance/events'),true);
assert.equal(isStage09PreviewRequestAllowed(stage09PreviewOrigin,'POST','/finance/events'),false);
assert.equal(isStage09PreviewRequestAllowed(stage09PreviewOrigin,'PATCH','/finance/events/id'),false);
assert.equal(isStage09PreviewRequestAllowed(stage09PreviewOrigin,'DELETE','/finance/events/id'),false);
assert.equal(isStage09PreviewRequestAllowed(stage09PreviewOrigin,'POST','/finance/transfers'),false);
assert.equal(isStage09PreviewRequestAllowed(stage09PreviewOrigin,'POST','/auth/register'),false);
assert.equal(isStage09PreviewRequestAllowed(stage09PreviewOrigin,'GET','/platform-admin/users'),false);
assert.equal(isStage09PreviewRequestAllowed('https://marcosvilalva.github.io','POST','/finance/events'),true);
assert.equal(isStage09PreviewRequestAllowed(undefined,'POST','/finance/events'),true);

// Exercita o mesmo onRequest + @fastify/cors usados no servidor da API,
// sem banco, login real, escrita ou qualquer informação financeira.
const app=Fastify({logger:false});
registerStage09PreviewGuard(app);
const server = readFileSync(new URL('./server.ts', import.meta.url), 'utf8');
assert.match(server, /registerStage09PreviewGuard\(app\);/);
assert.ok(server.indexOf('registerStage09PreviewGuard(app);') < server.indexOf('await app.register(cors,'));
await app.register(cors,{
 origin(origin,callback){
  if(isAllowedOrigin(origin,[...webOrigins,stage09PreviewOrigin]))callback(null,true);
  else callback(new Error('Origin not allowed by CORS'),false);
 },
 credentials:true,
});
app.get('/finance/events',async()=>({read:true}));
let writerCalls=0;
app.post('/finance/events',async()=>{writerCalls++;return {write:true};});
for (const method of ['PATCH','DELETE','PUT'] as const) app.route({method,url:'/finance/events/:id',handler:async()=>{writerCalls++;return {write:true};}});
app.post('/auth/login',async()=>({session:true}));

const headers={origin:stage09PreviewOrigin};
const preflight=await app.inject({
 method:'OPTIONS',url:'/finance/events',
 headers:{...headers,'access-control-request-method':'GET'},
});
assert.equal(preflight.statusCode,204);
assert.equal(preflight.headers['access-control-allow-origin'],stage09PreviewOrigin);

const read=await app.inject({method:'GET',url:'/finance/events?page=1',headers});
assert.equal(read.statusCode,200);
assert.equal(read.json().read,true);
const denied=await app.inject({method:'POST',url:'/finance/events',headers});
assert.equal(denied.statusCode,405);
assert.equal(denied.json().error,'STAGE09_PREVIEW_READ_ONLY');
assert.equal(writerCalls,0);
const session=await app.inject({method:'POST',url:'/auth/login',headers});
assert.equal(session.statusCode,200);
const production=await app.inject({method:'POST',url:'/finance/events',
 headers:{origin:'https://marcosvilalva.github.io'}});
assert.equal(production.statusCode,200);
assert.equal(writerCalls,1);
// The guard must intercept actual writers, including a URL with a query string.
for (const method of ['PATCH', 'DELETE', 'PUT'] as const) {
  const blocked = await app.inject({method, url:'/finance/events/id?preview=1',headers});
  assert.equal(blocked.statusCode,405);
  assert.equal(blocked.json().error,'STAGE09_PREVIEW_READ_ONLY');
  assert.equal(writerCalls,1);
}
assert.equal(isStage09PreviewRequestAllowed(stage09PreviewOrigin,'GET','/finance/events/other'),false);
assert.equal(isStage09PreviewRequestAllowed(stage09PreviewOrigin,'GET','/finance%2Fevents'),false);
assert.equal(isStage09PreviewRequestAllowed(stage09PreviewOrigin,'HEAD','/finance/events'),false);
assert.equal(isStage09PreviewRequestAllowed('capacitor://localhost','POST','/finance/events'),true);
await app.close();

console.log('MEG CORS tests passed.');
