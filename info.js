// Əlaqə və şirkət məlumatı admin panelindəki Ayarlar bölməsindən gəlir
import {$,esc,api} from './app.js';
export const st=api('status').catch(()=>({info:{}}));
st.then(({info:i={},legal})=>{
  if(legal&&$('draft'))$('draft').hidden=true;
  const p=(t,v,h)=>v?`<p>${t}${h?`<a href="${esc(h)}">${esc(v)}</a>`:esc(v)}</p>`:'';
  const row=(i.company?`<p><strong>${esc(i.company)}</strong></p>`:'')+p('VÖEN: ',i.voen)+p('Ünvan: ',i.address)+p('Telefon: ',i.phone,'tel:'+(i.phone||'').replace(/[^+\d]/g,''))+p('E-poçt: ',i.email,'mailto:'+i.email);
  if(row&&$('firm'))$('firm').innerHTML=row;
});
