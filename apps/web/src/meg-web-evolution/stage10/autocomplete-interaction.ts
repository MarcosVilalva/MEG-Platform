export type AutocompleteScope={query:string;modality:string;search:unknown};
export function sameAutocompleteScope(a:AutocompleteScope|null|undefined,b:AutocompleteScope):boolean{
 return Boolean(a&&a.query===b.query&&a.modality===b.modality&&a.search===b.search);
}
export function nextAutocompleteIndex(current:number,count:number,direction:1|-1):number{
 if(!Number.isInteger(count)||count<=0)return -1;
 if(!Number.isInteger(current)||current<0||current>=count)return direction===1?0:count-1;
 return (current+direction+count)%count;
}

/** Only describes completion of the current authorized remote query. Never
 * interprets an error or an incomplete local snapshot as an empty history. */
export function autocompleteFeedback(state:{open:boolean;remote:boolean;query:string;resultMatches:boolean;errorMatches:boolean;count:number}):'loading'|'empty'|null{
 if(!state.open||!state.remote||state.query.length<2||state.errorMatches)return null;
 if(!state.resultMatches)return 'loading';
 return state.count===0?'empty':null;
}
