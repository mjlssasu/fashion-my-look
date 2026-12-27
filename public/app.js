const $=id=>document.getElementById(id);
const el=(tag,cls,txt)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(txt!=null)n.textContent=txt;return n};
const brand=document.documentElement.dataset.brand;
const isUK=brand==='essex';
const t=(fr,en)=>isUK?en:fr;
const money=p=>new Intl.NumberFormat(isUK?'en-GB':'fr-FR',{style:'currency',currency:isUK?'GBP':'EUR'}).format(Number(p));
const samples=[
 {id:'demo-rose',lookKey:'rose',title:t("Robe Riviera","Riviera Dress"),color:t("Rose poudré","Dusty pink"),size:t("Taille unique","One size"),price:'39.90',demoIndex:0},
 {id:'demo-sable',lookKey:'sable',title:t("Robe Saint-Tropez","Saint-Tropez Dress"),color:t("Sable","Sand"),size:t("Taille unique","One size"),price:'44.90',demoIndex:1},
 {id:'demo-nuit',lookKey:'nuit',title:t("Robe Palm Beach","Palm Beach Dress"),color:t("Bleu nuit","Midnight blue"),size:t("Taille unique","One size"),price:'49.90',demoIndex:2}
];
let mode=null,products=[],selected=new Map(),basket=new Set(),photo=null,session=null,busy=false,loopRunning=false,demoPaid=false;
const pending=new Set(['waiting','queued','submitting','checking']);
const message=(id,msg)=>{const x=$(id);x.textContent=msg||'';x.hidden=!msg};
const run=async(button,callback,err='global-notice')=>{if(busy)return;busy=true;button.disabled=true;message(err,'');try{await callback()}catch(e){message(err,e.message||t("Une erreur est survenue.","Something went wrong."))}finally{busy=false;button.disabled=false;updateVerify();updateBuy()}};
async function api(op,body){
 const r=await fetch('/api/my-look?brand='+encodeURIComponent(brand)+'&op='+encodeURIComponent(op),{credentials:'same-origin',cache:'no-store',...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
 const data=await r.json().catch(()=>null);
 if(!r.ok||!data?.ok)throw new Error(data?.error||t("Le service est momentanément indisponible.","The service is temporarily unavailable."));
 return data;
}
function stage(name){
 for(const id of ['select','photo','checkout','results'])$(id+'-stage').hidden=id!==name;
 const step=name==='select'?1:name==='photo'||name==='checkout'?2:3;
 document.querySelectorAll('[data-step]').forEach(x=>x.classList.toggle('active',Number(x.dataset.step)===step));
}
function image(p,kind='garment'){
 if(p.demoIndex!==undefined){const n=el('div','sheet');n.style.setProperty('--col',(p.demoIndex*50)+'%');n.style.setProperty('--row',kind==='garment'?'0%':'100%');n.setAttribute('role','img');n.setAttribute('aria-label',p.title+t(" — exemple"," — example"));return n}
 const n=el('img');n.src=p.image;n.alt=p.title+' '+(p.color||'');n.loading='lazy';return n;
}
function getSelected(){return [...selected.values()].map(id=>products.find(p=>p.id===id)).filter(Boolean)}
function drawProducts(){
 const term=$('search').value.toLowerCase().trim();const groups=new Map();
 products.forEach(p=>{if(!groups.has(p.lookKey))groups.set(p.lookKey,[]);groups.get(p.lookKey).push(p)});
 const grid=$('products');grid.replaceChildren();
 let count=0;
 for(const [key,variants] of groups){
  const p=variants.find(v=>v.id===selected.get(key))||variants[0];
  if(!variants.some(v=>[v.title,v.color,v.variantTitle,v.size].join(' ').toLowerCase().includes(term)))continue;
  count++;
  const card=el('article','product-card'+(selected.has(key)?' selected':''));
  const media=el('div','product-media');media.append(image(p));
  const body=el('div','card-body');const title=el('div','card-title',p.title);
  const row=el('div','card-row');row.append(el('span','muted',p.color||p.variantTitle||''),el('strong','',money(p.price)));
  const variant=el('select','variant');variant.setAttribute('aria-label',t("Taille de ","Size of ")+p.title);
  variants.forEach(v=>{const opt=el('option','',v.size||v.variantTitle||t("Taille unique","One size"));opt.value=v.id;variant.append(opt)});variant.value=p.id;
  const button=el('button','select-look',selected.has(key)?t("✓ Sélectionné","✓ Selected"):t("+ Choisir ce look","+ Choose this look"));
  button.disabled=!selected.has(key)&&selected.size>=3;
  variant.addEventListener('change',()=>{if(selected.has(key)){selected.set(key,variant.value);drawProducts()}else{const v=variants.find(v=>v.id===variant.value);media.replaceChildren(image(v));row.lastChild.textContent=money(v.price)}});
  button.addEventListener('click',()=>{if(selected.has(key))selected.delete(key);else if(selected.size<3)selected.set(key,variant.value);drawProducts()});
  body.append(title,row,variant,button);card.append(media,body);grid.append(card);
 }
 if(!count)grid.append(el('p','loading-box',t("Aucun vêtement disponible pour cette recherche.","No garments match your search.")));
 $('product-count').textContent=count+' look'+(count===1?'':'s');
 $('count').textContent=selected.size+' / 3';
 $('selection-text').firstElementChild.textContent=selected.size?selected.size+t(" look(s) sélectionné(s)"," look(s) selected"):t("Choisissez jusqu’à 3 looks","Choose up to 3 looks");
 $('to-photo').disabled=selected.size===0;
}
function scrollStudio(){$('studio').scrollIntoView({behavior:'smooth',block:'start'})}
function drawSummary(root,items){
 root.replaceChildren();
 for(const p of items){const r=el('div','mini-look');const thumb=el('div','mini-thumb');thumb.append(image(p));const text=el('div');text.append(el('strong','',p.title),el('small','muted',[p.color,p.size].filter(Boolean).join(' · ')));r.append(thumb,text);root.append(r)}
}
function renderPhoto(){
 if(!photo)return;
 const canvas=$('preview'),w=photo.width||photo.naturalWidth,h=photo.height||photo.naturalHeight;
 let sw=w,sh=h,sx=0,sy=0;
 if($('crop').checked){
  const zoom=Number($('zoom').value),ratio=4/5;
  sw=Math.min(w,h*ratio)/zoom;sh=sw/ratio;
  sx=(w-sw)*(Number($('pan-x').value)+1)/2;sy=(h-sh)*(Number($('pan-y').value)+1)/2;
 }
 const scale=Math.min(1,1600/Math.max(sw,sh));canvas.width=Math.round(sw*scale);canvas.height=Math.round(sh*scale);
 const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(photo,sx,sy,sw,sh,0,0,canvas.width,canvas.height);
 $('crop-options').hidden=!$('crop').checked;
 updateVerify();
}
function updateVerify(){
 $('verify-photo').disabled=busy||!mode||!photo||!$('adult').checked||!$('consent').checked||$('preview').width<400||$('preview').height<400;
}
async function localPhoto(file){
 if(!file)return;
 if(file.size>15*1024*1024)throw new Error(t("Choisissez une photo de moins de 15 Mo.","Choose a photo smaller than 15 MB."));
 let decoded;
 try{decoded=await createImageBitmap(file,{imageOrientation:'from-image'})}catch{
  const url=URL.createObjectURL(file);try{decoded=new Image();decoded.src=url;await decoded.decode()}finally{URL.revokeObjectURL(url)}
 }
 if((decoded.width||decoded.naturalWidth)<400||(decoded.height||decoded.naturalHeight)<400){decoded.close?.();throw new Error(t("La photo doit mesurer au moins 400 × 400 pixels.","The photo must be at least 400 × 400 pixels."))}
 photo?.close?.();photo=decoded;
 $('crop').checked=false;$('zoom').value=1;$('pan-x').value=0;$('pan-y').value=0;
 $('upload-placeholder').hidden=true;$('photo-preview').hidden=false;renderPhoto();
}
function encodedPhoto(){
 const c=$('preview');
 for(const q of [.90,.8,.65,.5]){const a=c.toDataURL('image/jpeg',q);if(a.length<2_900_000)return a}
 throw new Error(t("Image trop volumineuse. Choisissez une autre photo.","Image is too large. Choose another photo."));
}
function clearPhoto(){photo?.close?.();photo=null;$('photo-file').value='';$('photo-preview').hidden=true;$('upload-placeholder').hidden=false;$('preview').width=1;$('preview').height=1;$('adult').checked=false;$('consent').checked=false;updateVerify()}
function showCheckout(){
 stage('checkout');const items=session?session.jobs.map(j=>j.product):getSelected();
 drawSummary($('checkout-looks'),items);$('checkout-quantity').textContent=items.length;
 message('checkout-message',mode==='demo'?t("Photo prête pour la démonstration. Aucun paiement réel ni contrôle IA ne sera effectué.","Photo ready for the demo. No real payment or AI check will take place."):session.check?.message||t("Votre photo a passé la vérification initiale.","Your photo passed the initial check."));
 $('pay').textContent=mode==='demo'?t("Simuler le pass (0 €)","Simulate pass (£0)"):t("Préparer mon paiement Shopify ↗","Prepare my Shopify checkout ↗");
 $('payment-url').hidden=!session?.checkoutUrl;$('check-payment').hidden=!session?.checkoutUrl;$('pay').hidden=!!session?.checkoutUrl;
 if(session?.checkoutUrl){$('payment-url').href=session.checkoutUrl;startLoop()}
 scrollStudio();
}
function drawResults(){
 stage('results');
 const root=$('results');root.replaceChildren();
 for(const job of session.jobs){
  const p=job.product;const card=el('article','result-card');const visual=el('div','result-placeholder');
  if(mode==='demo'){visual.append(image(p,'result'));visual.append(el('span','demo-mark',t("Exemple · mannequin fictive","Example · fictional model")))}
  else if(job.resultUrl){const img=el('img');img.src=job.resultUrl+'&v='+job.attempts;img.alt=t("Essayage virtuel de ","Virtual try-on of ")+p.title;visual.append(img)}
  else {visual.append(el('span','',pending.has(job.state)?t("Création en cours…","Creating your look…"):t("Rendu indisponible","Preview unavailable")))}
  const body=el('div','card-body');body.append(el('h3','',p.title),el('p','muted',[p.color,p.size,money(p.price)].filter(Boolean).join(' · ')));
  const detail=el('p','fine',job.message||'');body.append(detail);
  if(job.state==='completed'){
   if(mode==='live'){
    const actions=el('div','result-actions');const download=el('a','text-button',t("Télécharger","Download"));download.href=job.resultUrl;download.download='my-look.jpg';
    const product=el('a','text-button',t("Voir le vêtement ↗","View garment ↗"));product.href=p.productUrl;product.target='_blank';product.rel='noopener';actions.append(download,product);body.append(actions);
    if(job.attempts===1){const redo=el('button','secondary full',t("Améliorer une fois ce rendu","Improve this result once"));redo.onclick=()=>run(redo,async()=>{session=(await api('redo',{jobId:job.id})).session;drawResults();startLoop()},'results-notice');body.append(redo)}
   }
   const label=el('label','basket-check');const checkbox=el('input');checkbox.type='checkbox';checkbox.checked=basket.has(p.id);checkbox.onchange=()=>{if(checkbox.checked)basket.add(p.id);else basket.delete(p.id);updateBuy()};label.append(checkbox,el('span','',t("Ajouter à mon panier","Add to my basket")));body.append(label);
  }
  card.append(visual,body);root.append(card);
 }
 message('results-notice',mode==='demo'?t("Ces exemples sont des photos fictives, et non des transformations de votre photo.","These are fictional sample photos, not transformations of your photo."):session.jobs.some(j=>['failed','unknown'].includes(j.state))?t("Un rendu nécessite notre aide. Contactez la boutique avec votre confirmation de paiement.","A result needs our help. Contact the shop with your payment confirmation."):t("Les essayages sont des aperçus visuels. La taille et la coupe réelles peuvent différer.","Try-ons are visual previews. Actual size and fit may differ."));
 updateBuy();
}
function updateBuy(){$('buy').disabled=busy||!basket.size;$('basket-summary').textContent=basket.size?basket.size+t(" vêtement(s) choisi(s)"," garment(s) selected"):t("Votre sélection boutique","Your shopping selection")}
function acceptSession(s){
 if(s&&s.brand!==brand)throw new Error(t('Boutique incorrecte.','Incorrect store.'));
 session=s;
 if(!s)return;
 if(s.state==='paid'){drawResults();startLoop()}
 else if(['approved','checkout','checkout_creating'].includes(s.state))showCheckout();
}
async function startLoop(){
 if(loopRunning||mode!=='live')return;
 loopRunning=true;
 try{
  while(session&&['checkout','paid'].includes(session.state)){
   await new Promise(r=>setTimeout(r,7000));if(!session||busy)continue;
   try{
    let next=(await api('session')).session;
    if(!next){session=null;message('global-notice',t("La session a expiré. Contactez la boutique si vous avez payé.","Your session has expired. Contact the shop if you paid."));break}
    if(next.brand!==brand)throw new Error(t('Boutique incorrecte.','Incorrect store.'));
    if(next.state==='paid'){
     const jobs=next.jobs.filter(j=>pending.has(j.state));
     if(jobs.length&&!busy){const target=jobs.find(j=>j.state==='waiting')||jobs[0];next=(await api('advance',{jobId:target.id})).session}
     session=next;drawResults();
     if(!next.jobs.some(j=>pending.has(j.state)))break;
    }else{session=next;if(next.state!=='checkout')break}
   }catch(e){message('global-notice',e.message+t(" Les résultats déjà obtenus restent disponibles. Réessayez avec Actualiser."," Your existing results remain available. Try Refresh."));break}
  }
 }finally{loopRunning=false}
}
async function reset(button){
 if(mode==='live'&&session&&!confirm(t("Supprimer les photos et la séance ? Cette action ne déclenche pas de remboursement automatique.","Delete photos and session? This does not automatically issue a refund.")))return;
 await run(button,async()=>{if(mode==='live'&&session)await api('delete',{});session=null;demoPaid=false;basket.clear();selected.clear();clearPhoto();stage('select');drawProducts();scrollStudio()});
}
$('begin').onclick=scrollStudio;
$('search').oninput=drawProducts;
$('to-photo').onclick=()=>{drawSummary($('look-summary'),getSelected());stage('photo');scrollStudio()};
$('back-to-looks').onclick=()=>{stage('select');scrollStudio()};
$('choose-file').onclick=$('replace-file').onclick=()=>$('photo-file').click();
$('photo-file').onchange=async()=>{message('photo-msg','');try{await localPhoto($('photo-file').files[0])}catch(e){message('photo-msg',e.message||t("Format non reconnu. Essayez JPG, PNG ou WebP.","Unrecognised format. Try JPG, PNG or WebP."))}};
for(const id of ['crop','zoom','pan-x','pan-y'])$(id).oninput=renderPhoto;
$('consent').onchange=$('adult').onchange=updateVerify;
$('verify-photo').onclick=()=>run($('verify-photo'),async()=>{
 if(mode==='demo'){showCheckout();return}
 message('photo-msg',t("Vérification en cours…","Checking your photo…"));
 const r=await api('prepare',{adult:true,consent:true,variantIds:[...selected.values()],photo:encodedPhoto()});
 if(!r.accepted){message('photo-msg',r.message);return}
 clearPhoto();acceptSession(r.session);
},'photo-msg');
$('pay').onclick=()=>run($('pay'),async()=>{
 if(mode==='demo'){clearPhoto();demoPaid=true;session={state:'paid',jobs:getSelected().map((product,i)=>({id:'demo-'+i,product,state:'completed',attempts:2,message:t("Rendu fictif de démonstration","Fictional demo preview")}))};drawResults();scrollStudio();return}
 const r=await api('checkout',{});session.checkoutUrl=r.checkoutUrl;session.state='checkout';showCheckout()
});
$('check-payment').onclick=()=>run($('check-payment'),async()=>{const r=await api('session');if(!r.session)throw new Error(t("Session expirée. Contactez la boutique.","Session expired. Contact the shop."));acceptSession(r.session);if(session.state!=='paid')message('checkout-message',t("Paiement pas encore confirmé. Réessayez dans quelques instants.","Payment is not yet confirmed. Try again shortly."))},'checkout-message');
$('refresh-results').onclick=()=>run($('refresh-results'),async()=>{if(mode==='live'){const r=await api('session');if(!r.session)throw new Error(t("Session expirée.","Session expired."));acceptSession(r.session)}else if(demoPaid)drawResults()},'results-notice');
$('reset-checkout').onclick=()=>reset($('reset-checkout'));
$('reset-results').onclick=()=>reset($('reset-results'));
$('buy').onclick=()=>run($('buy'),async()=>{
 if(mode==='demo'){message('results-notice',t("Démonstration : aucun article réel n’a été ajouté au panier.","Demo: no real item was added to your basket."));return}
 const r=await api('buy',{variantIds:[...basket]});location.assign(r.checkoutUrl)
},'results-notice');
(async()=>{
 try{
  const c=await api('config');if(c.brand!==brand)throw new Error(t('Boutique incorrecte.','Incorrect store.'));mode=c.mode;
  $('shop-link').href=c.shopUrl;
  $('privacy-link').href=c.privacyUrl;
  $('support-link').href=c.supportUrl;
  $('demo-notice').hidden=mode!=='demo';
  if(mode==='demo')products=samples;
  else {const prior=await api('session');if(prior.session){acceptSession(prior.session)}products=(await api('catalog')).products}
  const variant=new URLSearchParams(location.search).get('variant');
  if(variant){const p=products.find(p=>p.id.endsWith('/'+variant));if(p)selected.set(p.lookKey,p.id)}
  drawProducts();
 }catch(e){message('global-notice',e.message);$('products').replaceChildren(el('p','loading-box',t("La boutique est momentanément indisponible.","The shop is temporarily unavailable.")));$('to-photo').disabled=true}
})();
