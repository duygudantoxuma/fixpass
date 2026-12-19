// Usta, admin və izləmə səhifələrinin ortaq hissəsi
export const $=i=>document.getElementById(i);
export const esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
export const SVC=["Santexnika","Elektrik","Kombi və istilik","Kondisioner","Məişət texnikası","Qaz xətti və quraşdırma","FixPass Plus üzvlüyü","Başqa iş"];
export const AREA=["Binəqədi","Xətai","Xəzər","Qaradağ","Nərimanov","Nəsimi","Nizami","Pirallahı","Sabunçu","Səbail","Suraxanı","Yasamal"];
export const ST={nomre:["Nömrə təsdiqi gözlənir","a"],yeni:["Usta axtarılır","a"],admin:["Admin təyin etməlidir","a"],qebul:["Usta təyin olunub",""],qiymet:["Qiymət təsdiqi gözlənir","a"],isde:["İş gedir","g"],elave:["Əlavə iş təsdiqi gözlənir","a"],bitdi:["Tamamlanıb","x"],legv:["Ləğv edilib","x"]};
export const tag=o=>`<span class="tag ${ST[o.status][1]}">${ST[o.status][0]}</span>`;
export const r2=n=>Math.round(n*100)/100;
export const azn=n=>{n=r2(n);return(Number.isInteger(n)?n:n.toFixed(2).replace('.',','))+' AZN'};
export const num=n=>n==null?'yeni':String(n).replace('.',',');
export const when=t=>{const d=new Date(t),p=n=>String(n).padStart(2,'0'),h=p(d.getHours())+':'+p(d.getMinutes());return d.toDateString()===new Date().toDateString()?h:p(d.getDate())+'.'+p(d.getMonth()+1)+' '+h};
export const tel=t=>t?'+'+t.replace(/^(\d{3})(\d{2})(\d{3})(\d{2})(\d{2})$/,'$1 $2 $3 $4 $5'):'silinib';
export const telLink=t=>t?`<a href="tel:+${esc(t)}">${esc(tel(t))}</a>`:'silinib';
export async function api(action,data={}){
  let r,j;try{r=await fetch('/api/app',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...data})});j=await r.json()}catch{throw Object.assign(new Error('Bağlantı alınmadı. İnterneti yoxlayıb yenidən cəhd edin.'),{code:0})}
  if(!r.ok)throw Object.assign(new Error(j.error||'Xəta oldu.'),{code:r.status});return j;
}
let tt;export const toast=t=>{$('toast').textContent=t;$('toast').className='on';clearTimeout(tt);tt=setTimeout(()=>$('toast').className='',5000)};
/* Yazılan mətn və fokus səhifə yenilənəndə itmir */
export const draft={};
document.addEventListener('input',e=>{const t=e.target;if(t.id&&t.type!=='checkbox'&&t.type!=='password')draft[t.id]=t.value});
export function paint(html){
  const a=$('app'),f=document.activeElement,id=f?.id,key=f?.dataset?.a&&`[data-a="${f.dataset.a}"][data-v="${f.dataset.v||''}"]`,op=[...a.querySelectorAll('details[open]')].map(d=>d.dataset.k),pw=[...a.querySelectorAll('input[type=password]')].map(i=>[i.id,i.value]);
  a.innerHTML=html;for(const i in draft)if($(i))$(i).value=draft[i];for(const[i,v]of pw)if($(i))$(i).value=v;
  a.querySelectorAll('details').forEach(d=>d.open=op.includes(d.dataset.k));(id&&$(id)||key&&a.querySelector(key))?.focus({preventScroll:true});
}
export const clear=(...ids)=>ids.forEach(i=>{delete draft[i];if($(i))$(i).value=''});
export const chips=(all,sel,a)=>`<div class="ch">${all.map((s,i)=>`<button type="button" aria-pressed="${sel.includes(i)}" data-a="${a}" data-v="${i}">${s}</button>`).join('')}</div>`;
export const tabs=(a,cur)=>`<div class="sub" role="tablist">${a.map(([id,n,c])=>`<button role="tab" aria-selected="${id===cur}" data-a="tab" data-v="${id}">${n}${c?` <span class="n">${c}</span>`:''}</button>`).join('')}</div>`;
export const tgBox=(link,title,text)=>link?`<div class="side"><div><h3>${title}</h3><p class="s">${text}</p></div><div><a class="btn b tgb" href="${esc(link)}" target="_blank" rel="noopener">Telegram-da aç</a></div></div>`:'';
export const pay=o=>r2(o.price-(o.disc||0)-(o.used||0));
export const rows=a=>a.filter(x=>x[1]).map(([k,v])=>`<div class="kv"><span class="s">${k}</span><b>${v}</b></div>`).join('');
/* Şəkil yalnız istənəndə yüklənir */
export async function showPhoto(b,args){const d=(await api('photo',args)).data,i=new Image();i.src=d;i.alt='Problemin şəkli';i.className='ph';b.replaceWith(i)}
/* Düymələr: [data-a] -> acts; server xətası ekranda göstərilir */
export function wire(acts,submit){
  $('app').addEventListener('click',async e=>{const b=e.target.closest('[data-a]');if(!b||b.disabled)return;b.disabled=true;try{await acts[b.dataset.a](b.dataset.v,b)}catch(x){if(x.code===401&&acts.out401)acts.out401();toast(x.message)}b.disabled=false});
  $('app').addEventListener('submit',async e=>{e.preventDefault();const f=e.target,b=f.querySelector('button:not([type=button])'),er=f.querySelector('.err');if(er)er.textContent='';b.disabled=true;try{await submit[f.id]()}catch(x){if(er)er.textContent=x.message;else toast(x.message)}b.disabled=false});
}
