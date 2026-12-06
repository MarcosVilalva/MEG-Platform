/** Digitação monetária BRL em centavos, sem cálculos de saldo ou parcelas.
 * Estado de entrada é inteiro decimal em string, jamais float.
 * O sinal negativo representa estorno/reversão e permanece separado dos dígitos.
 */
export type BRLInput={digits:string;negative:boolean};
export const EMPTY_BRL_INPUT:BRLInput={digits:'',negative:false};
export function brlDigit(state:BRLInput,digit:string):BRLInput {
 if(!/^[0-9]$/.test(digit))return state;
 return {...state,digits:(state.digits+digit).replace(/^0+(?=\d)/,'').slice(-13)};
}
export function brlBackspace(state:BRLInput):BRLInput{
 return {...state,digits:state.digits.slice(0,-1)};
}
export function brlToggleSign(state:BRLInput):BRLInput{return {...state,negative:!state.negative};}
export function brlFromPasted(value:string):BRLInput{
 const digits=value.replace(/\D/g,'').replace(/^0+(?=\d)/,'').slice(-13);
 return {digits,negative:/-/.test(value)||/\(/.test(value)&&/\)/.test(value)};
}
/** Valor canônico da API é decimal em REAIS (ex.: "650" ou "650.50").
 * A máscara de digitação, ao contrário, recebe dígitos em CENTAVOS.
 * Conversão estrita em strings, sem float e sem truncamento silencioso.
 * Valores nulos/invalidos ou fora dos limites da máscara falham fechados.
 */
export function brlFromCanonicalDecimal(value:string):BRLInput|null {
 if(!/^\d+(?:\.\d{1,2})?$/.test(value))return null;
 const [whole,fraction='']=value.split('.');
 const digits=(whole+fraction.padEnd(2,'0')).replace(/^0+(?=\d)/,'');
 if(digits.length>13||!/[1-9]/.test(digits))return null;
 return {digits,negative:false};
}
export function brlFormatted(state:BRLInput):string{
 const normalized=state.digits.replace(/^0+(?=\d)/,'');
 const full=(normalized||'0').padStart(3,'0');
 const whole=full.slice(0,-2).replace(/\B(?=(\d{3})+(?!\d))/g,'.');
 return (state.negative?'-':'')+whole+','+full.slice(-2);
}
export function brlSignedDecimal(state:BRLInput):string|null {
 if(!state.digits||!/[1-9]/.test(state.digits))return null;
 const full=state.digits.padStart(3,'0');
 return (state.negative?'-':'')+full.slice(0,-2)+'.'+full.slice(-2);
}

/** Presentation of a stored expense, including a historical positive signed
 * amount (refund). Cross-check both canonical decimal fields before editing.
 * This maps the stored sign to the input convention; it never computes balance. */
export function brlFromCanonicalExpense(amount:string|number,signedAmount:string|number):BRLInput|null{
 const base=brlFromCanonicalDecimal(String(amount)),signed=String(signedAmount);
 if(!base||! /^-?\d+(?:\.\d{1,2})?$/.test(signed))return null;
 const negative=signed.startsWith('-');
 const magnitude=brlFromCanonicalDecimal(negative?signed.slice(1):signed);
 if(!magnitude||magnitude.digits!==base.digits)return null;
 return {...base,negative:!negative};
}
