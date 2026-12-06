type CategoryOption={id:string;name:string;active:boolean;group?:string};

const normalize=(value:string)=>value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('pt-BR').trim();
export function filterCategoryOptions<T extends CategoryOption>(catalog:readonly T[],query:string):T[]{
 const terms=normalize(query).split(/\s+/).filter(Boolean);
 return catalog.filter(option=>option.active&&terms.every(term=>normalize(option.name+' '+(option.group??'')).includes(term)));
}
export function categoryPickerPage(count:number,requested:number,size=12){
 const pages=Math.max(1,Math.ceil(count/size));
 const page=Math.min(pages-1,Math.max(0,Number.isInteger(requested)?requested:0));
 return {pages,page,start:page*size,end:(page+1)*size};
}
