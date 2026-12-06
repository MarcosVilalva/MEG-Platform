import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {filterCategoryOptions,categoryPickerPage} from './category-picker-search.ts';
const catalog=[{id:'1',name:'Sa\u00fade',group:'Contas gerais',active:true},{id:'2',name:'Sa\u00fade animal',group:'Pets',active:false},{id:'3',name:'Transporte p\u00fablico',group:'Contas gerais',active:true}];
test('accent insensitive search includes group and only active authorized catalog',()=>{
 assert.deepEqual(filterCategoryOptions(catalog,'SAUDE gerais').map(x=>x.id),['1']);
 assert.deepEqual(filterCategoryOptions(catalog,'publico').map(x=>x.id),['3']);
 assert.deepEqual(filterCategoryOptions(catalog,'').map(x=>x.id),['1','3']);
 assert.deepEqual(filterCategoryOptions(catalog,'Pets'),[]);
 assert.equal(catalog.length,3);
});
test('page bounds stay valid when results shrink or vanish',()=>{
 assert.deepEqual(categoryPickerPage(0,5),{pages:1,page:0,start:0,end:12});
 assert.deepEqual(categoryPickerPage(13,5),{pages:2,page:1,start:12,end:24});
 assert.equal(categoryPickerPage(40,-2).page,0);
});
test('picker only changes category on explicit selection and restores focus',()=>{
 const src=readFileSync(new URL('./ExpenseForm.tsx',import.meta.url),'utf8');
 for(const marker of ['filterCategoryOptions(categories,categoryQuery)','categorySearch.current?.focus','trigger?.isConnected','setCategoryQuery(e.target.value);setCategoryPage(0)','categoryMatches.length===1','chooseCategory(categoryMatches[0].id)','categoryWindow.start,categoryWindow.end','categoryWindow.page+1>=categoryWindow.pages'])assert.ok(src.includes(marker),marker);
 assert.match(src,/function chooseCategory\(id:string\)\{patch\('categoryId',id\);setCategoryPicker\(false\);\}/);
});
