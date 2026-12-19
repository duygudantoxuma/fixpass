// Əlaqə və şirkət məlumatı admin panelindəki Ayarlar bölməsindən gəlir
import {$,esc,api} from './app.js';
export const st=api('status').catch(()=>({info:{}}));
st.then(({info:i={},legal})=>{
  if(legal&&$('draft'))$('draft').hidden=true;
  const row=[[i.company],['VÖEN: ',i.voen],['Ünvan: ',i.address],['Telefon: ',i.phone,'tel:'+(i.phone||'').replace(/[^+\d]/g,'')],['E-poçt: ',i.email,'mailto:'+i.email]].map(([t,v,h])=>v===undefined?(t?`<p><strong>${esc(t)}</strong></p>`:''):v?`<p>${t}${h?`<a href="${esc(h)}">${esc(v)}</a>`:esc(v)}</p>`:'').join('');
  if(row&&$('firm'))$('firm').innerHTML=row;
});
