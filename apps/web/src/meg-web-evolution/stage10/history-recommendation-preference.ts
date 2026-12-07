/** Only a display preference. No descriptions, category/account IDs or financial fields are stored. */
export type SuggestionPreferenceScope={userId:string;workspaceId:string};
export type PreferenceStorage=Pick<Storage,'getItem'|'setItem'>;
export function recommendationPreferenceKey(scope:SuggestionPreferenceScope|undefined):string|null{
 if(!scope||typeof scope.userId!=='string'||typeof scope.workspaceId!=='string'||
    !scope.userId.trim()||!scope.workspaceId.trim()||scope.userId.length>128||scope.workspaceId.length>128)return null;
 return 'meg.stage10.recommendation-display.v1:'+encodeURIComponent(scope.userId)+':'+encodeURIComponent(scope.workspaceId);
}
export function readRecommendationPreference(storage:PreferenceStorage|null,key:string|null):boolean{
 if(!key||!storage)return true;
 try{return storage.getItem(key)!=='hidden';}catch{return true;}
}
export function writeRecommendationPreference(storage:PreferenceStorage|null,key:string|null,enabled:boolean):void{
 if(!key||!storage)return;
 try{storage.setItem(key,enabled?'shown':'hidden');}catch{/* unavailable storage is not a financial failure */}
}
export function browserRecommendationStorage():PreferenceStorage|null{
 try{return typeof window==='undefined'?null:window.localStorage;}catch{return null;}
}
