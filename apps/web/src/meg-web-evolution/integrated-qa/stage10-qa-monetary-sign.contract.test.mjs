import test from 'node:test';
import assert from 'node:assert/strict';
import {brlFromCanonicalExpense,brlSignedDecimal} from '../stage10/brl-money-mask.ts';
import {readFileSync} from 'node:fs';
test('canonical expense and refund preserve the exact input sign',()=>{
 assert.equal(brlSignedDecimal(brlFromCanonicalExpense('62','-62.00')),'62.00');
 assert.equal(brlSignedDecimal(brlFromCanonicalExpense('62.00','62')),'-62.00');
 assert.equal(brlSignedDecimal(brlFromCanonicalExpense('0.01','0.01')),'-0.01');
 for(const [a,s] of [['62','61.99'],['62','0'],['62','NaN'],['62','-62.001'],['-62','62'],['10000000000000','10000000000000']])assert.equal(brlFromCanonicalExpense(a,s),null);
});
test('monetary editor reads both canonical decimal fields; historical still protects unsupported negative mutation',()=>{
 const source=readFileSync(new URL('./PrismOperationalLaunches.tsx',import.meta.url),'utf8');
 assert.match(source,/brlFromCanonicalExpense\(event.amount,event.signedAmount\)/);
 assert.match(source,/if\(!Number.isFinite\(amount\)\|\|amount<=0\)/);
});
