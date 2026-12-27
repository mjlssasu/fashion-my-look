
const $=id=>document.getElementById(id);
const el=(tag,cls,txt)=>{
 const n=document.createElement(tag);
 if(cls)n.className=cls;
 if(txt!=null)n.textContent=txt;
 return n;
};

const brand=document.documentElement.dataset.brand;
const isUK=brand==='essex';
const compact=isUK&&!!$('product-title');

let focusedProduct=null,initialVariant=null,compactReady=false;
const variantPreferences=new Map();

const ROOM_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HISTORY_KEY='mylook_essex_history_v1';

let room=null,freshNavigation=false,reuseSelection=false,pendingTryRequest=null;
let historyEntries=[];
let historyPanel=null;

function newRoomId(){
 if(typeof crypto.randomUUID==='function')return crypto.randomUUID();
 const bytes=crypto.getRandomValues(new Uint8Array(16));
 bytes[6]=(bytes[6]&15)|64;
 bytes[8]=(bytes[8]&63)|128;
 const h=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
 return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);
}

function initialiseRoom(){
 if(!compact)return;
 const url=new URL(location.href);
 const supplied=url.searchParams.get('room');

 freshNavigation=supplied===null&&url.searchParams.has('variant')&&url.searchParams.get('legacy')!=='1';

 if(supplied&&ROOM_ID.test(supplied)){
  room=supplied.toLowerCase();
  return;
 }

 if(supplied===null&&url.searchParams.get('legacy')==='1')return;
 if(supplied===null&&!url.searchParams.has('variant'))return;

 room=newRoomId();
 url.searchParams.set('room',room);
 url.searchParams.delete('legacy');
 history.replaceState(history.state,'',url.href);
}

function libraryView(){
 return new URLSearchParams(location.search).get('view')==='library';
}

function allLibraryView(){
 return new URLSearchParams(location.search).get('view')==='all-library';
}

function libraryUrl(){
 const url=new URL(location.href);
 if(url.searchParams.get('view')==='library'){
  url.searchParams.set('return-view','library');
 }
 url.searchParams.set('view','all-library');
 return url.href;
}

function libraryReturnUrl(){
 const url=new URL(location.href);
 if(url.searchParams.get('return-view')==='library'){
  url.searchParams.set('view','library');
 }else{
  url.searchParams.delete('view');
 }
 url.searchParams.delete('return-view');
 return url.href;
}

function libraryAnchor(label='View my try-ons',cls='secondary full'){
 const link=el('a',cls,label);
 link.href=libraryUrl();
 link.target='_blank';
 link.rel='noopener';
 return link;
}

function openLibrary(){
 const href=libraryUrl();
 const tab=window.open(href,'_blank');
 if(tab){
  try{tab.opener=null}catch{}
 }else location.assign(href);
}

function passPage(pass,results=false){
 const url=new URL(location.pathname,location.origin);
 const p=pass.session.jobs?.[0]?.product;
 const chosen=requestedProduct()||p;

 if(chosen?.id)url.searchParams.set('variant',chosen.id.split('/').pop());

 if(pass.room)url.searchParams.set('room',pass.room);
 else url.searchParams.set('legacy','1');

 if(results)url.searchParams.set('view','library');
 else if(pass.session.state==='paid'&&paidCredits(pass.session)>0){
  url.searchParams.set('reuse','1');
 }else if(['approved','checkout','checkout_creating'].includes(pass.session.state)){
  url.searchParams.set('newpass','1');
 }

 return url.href;
}

function purchaseNewPass(pass){
 const p=requestedProduct()||[...(pass.session.jobs||[])].reverse().map(j=>{
  const saved=j.product;
  const live=products.find(p=>p.id===saved?.id);
  return saved?.id&&(!live||inStock(live))?(live||saved):null;
 }).find(Boolean);

 if(!p){
  location.assign($('shop-link').href);
  return;
 }

 const url=new URL(location.pathname,location.origin);
 url.searchParams.set('variant',p.id.split('/').pop());
 url.searchParams.set('room',newRoomId());
 url.searchParams.set('newpass','1');
 url.searchParams.set('from',pass.room||'legacy');

 location.assign(url.href);
}

function newPassView(){
 return new URLSearchParams(location.search).get('newpass')==='1';
}

async function beginNewPass(){
 if(busy||!compact||mode!=='live'||session?.state!=='paid'||paidCredits()>0)return;

 try{
  if(await recoverPaidPass())return;

  const passes=await discoverPasses();
  const waiting=passes.find(p=>isPendingPayment(p.session));

  if(waiting){
   session=waiting.session;
   adoptRoom(waiting.room);
   showCheckout();
   return;
  }

  rememberSession(session);
  purchaseNewPass({room,session});

 }catch(e){
  message('global-notice',e.message);
 }
}

async function preloadPreviousPhoto(){
 const from=new URLSearchParams(location.search).get('from');

 if(!from||(from!=='legacy'&&!ROOM_ID.test(from)))return;

 const query=new URLSearchParams({brand,op:'source'});
 if(from!=='legacy')query.set('room',from);

 try{
  const response=await fetch('/api/my-look?'+query.toString(),{
   credentials:'same-origin',
   cache:'no-store'
  });

  if(!response.ok)return;

  const file=await response.blob();
  if(!file.type.startsWith('image/'))return;

  await localPhoto(file);

  $('adult').checked=false;
  $('consent').checked=false;

  message('photo-msg','Your saved photo is ready. Change it if you prefer.');
  updateVerify();

 }catch{}
}

function adoptRoom(scope,reuse=false,showLibrary=false){
 room=scope||null;
 const url=new URL(location.href);

 if(room){
  url.searchParams.set('room',room);
  url.searchParams.delete('legacy');
 }else{
  url.searchParams.delete('room');
  url.searchParams.set('legacy','1');
 }

 if(reuse)url.searchParams.set('reuse','1');
 else url.searchParams.delete('reuse');

 if(showLibrary){
  url.searchParams.set('view','library');
  url.searchParams.delete('newpass');
  url.searchParams.delete('from');
 }else url.searchParams.delete('view');

 history.replaceState(history.state,'',url.href);
}

function requestedProduct(){
 const id=new URLSearchParams(location.search).get('variant')?.trim();
 return products.find(p=>id&&(p.id===id||p.id.endsWith('/'+id)))||null;
}

function paidCredits(s=session){
 return compact&&s?.state==='paid'&&s.hasPhoto===true
  ?Math.max(0,Math.min(3,Number(s.creditsRemaining)||0))
  :0;
}

function usedKeys(s=session){
 return new Set((s?.jobs||[]).map(j=>j.product.lookKey));
}

function usingCredit(){
 return compact&&reuseSelection&&session?.state==='paid';
}

function selectionLimit(){
 return usingCredit()?paidCredits():3;
}

function existingLook(){
 if(!usingCredit()||selected.size||paidCredits()>0)return null;

 const current=requestedProduct();

 return current
  ?[...(session?.jobs||[])].reverse().find(j=>j.product.lookKey===current.lookKey)||null
  :null;
}

function isPendingPayment(s){
 return !!s&&['checkout','checkout_creating'].includes(s.state);
}

function shouldOpenCreditSelection(s,current,{library=false,reuse=false,fresh=false}={}){
 return !!(
  !library&&s?.state==='paid'&&s.hasPhoto&&current&&
  (reuse||(fresh&&!usedKeys(s).has(current.lookKey)))
 );
}

async function discoverPasses(){
 const {passes}=await api('passes',undefined,null);

 if(!Array.isArray(passes)){
  throw new Error('Could not verify your existing try-on credits. Please refresh before paying.');
 }

 return passes.filter(p=>
  p?.session?.brand===brand&&
  Date.parse(p.session.expiresAt)>Date.now()&&
  (p.room==null||ROOM_ID.test(p.room))
 );
}

function choosePass(passes,prior,scope=room,explicitNew=false){

 const current=prior?{room:scope,session:prior}:null;

 if(current&&isPendingPayment(prior))return current;
 if(current&&paidCredits(prior)>0)return current;

 const active=passes.find(p=>paidCredits(p.session)>0);
 if(active)return active;

 const pendingPass=passes.find(p=>isPendingPayment(p.session));
 if(pendingPass)return pendingPass;

 if(explicitNew)return current;
 if(current?.session.state==='paid')return current;

 const product=requestedProduct();
 const paid=passes.filter(p=>p.session.state==='paid');

 return (
  (product&&paid.find(p=>usedKeys(p.session).has(product.lookKey)))||
  paid[0]||
  current||
  passes.find(p=>
   p.session.state==='approved'&&
   product&&usedKeys(p.session).has(product.lookKey)
  )||
  null
 );
}

function clearNewPassMarker(){
 const url=new URL(location.href);
 url.searchParams.delete('newpass');
 url.searchParams.delete('from');
 history.replaceState(history.state,'',url.href);
}

function usePaidPass(pass){
 if(!pass||pass.session?.state!=='paid'||paidCredits(pass.session)<=0)return false;

 const changed=(pass.room||null)!==room||!usingCredit();

 session=pass.session;

 adoptRoom(pass.room,true);
 clearNewPassMarker();

 reuseSelection=true;

 if(changed)initialiseCompactSelection();

 rememberSession(session);
 stage('select');
 drawProducts();
 updateVerify();

 if(session.jobs.some(j=>pending.has(j.state)))startLoop();

 return true;
}

function showConfirmedPaid(pass){
 if(!pass||pass.session?.state!=='paid')return false;

 session=pass.session;

 adoptRoom(pass.room,false,true);
 clearNewPassMarker();

 drawResults();
 startLoop();
 scrollStudio();

 return true;
}

async function recoverPaidPass(){
 if(!compact||mode!=='live')return false;

 const scope=room;

 const latest=(await api('session',undefined,scope)).session;

 if(scope!==room)return false;

 const paid=latest?.state==='paid'?{room:scope,session:latest}:null;

 if(paid&&session?.state!=='paid')return showConfirmedPaid(paid);

 if(isPendingPayment(latest)||isPendingPayment(session))return false;

 const passes=await discoverPasses();

 if(scope!==room)return false;

 const active=paid&&paidCredits(paid.session)>0
  ?paid
  :passes.find(p=>paidCredits(p.session)>0);

 if(active)return usePaidPass(active);

 return false;
}

function validHistoryEntry(x){
 return x&&
  (x.key==='legacy'||typeof x.key==='string'&&ROOM_ID.test(x.key))&&
  typeof x.title==='string'&&x.title.length<=150&&
  typeof x.variant==='string'&&(/^\d+$/.test(x.variant)||x.variant==='')&&
  Number.isFinite(x.expiresAt)&&x.expiresAt>Date.now()&&
  Number.isFinite(x.updatedAt);
}

function readHistory(){
 try{
  const saved=JSON.parse(localStorage.getItem(HISTORY_KEY)||'[]');
  if(Array.isArray(saved))historyEntries=saved;
 }catch{}

 historyEntries=historyEntries
  .filter(validHistoryEntry)
  .sort((a,b)=>b.updatedAt-a.updatedAt)
  .slice(0,30);

 return historyEntries;
}

function writeHistory(){
 historyEntries=historyEntries
  .filter(validHistoryEntry)
  .sort((a,b)=>b.updatedAt-a.updatedAt)
  .slice(0,30);

 try{
  localStorage.setItem(HISTORY_KEY,JSON.stringify(historyEntries));
 }catch{}
}

function renderHistory(){
 if(!compact||mode!=='live')return;

 if(!historyPanel){
  historyPanel=libraryAnchor('My try-on library','secondary mylook-header-library');

  const slot=$('history-slot');

  if(slot)slot.append(historyPanel);
  else $('app').insertBefore(historyPanel,$('studio'));
 }

 historyPanel.hidden=false;

 historyPanel.href=allLibraryView()?libraryReturnUrl():libraryUrl();

 historyPanel.textContent=allLibraryView()
  ?'Back to fitting room'
  :'My try-on library';

 historyPanel.target=allLibraryView()?'_self':'_blank';
}

function rememberSession(s,scope=room){
 if(!compact||mode!=='live'||!s||s.brand!==brand)return;

 const expiresAt=Date.parse(s.expiresAt);

 if(!Number.isFinite(expiresAt)||expiresAt<=Date.now())return;

 const key=scope||'legacy';
 const first=s.jobs?.[0]?.product;
 const raw=String(first?.id||'').split('/').pop();
 const variant=/^\d+$/.test(raw)?raw:'';
 const title=String(first?.title||'My Look session').slice(0,150);

 const previous=readHistory().find(x=>x.key===key);

 historyEntries=historyEntries.filter(x=>x.key!==key);

 historyEntries.push({
  key,
  variant,
  title,
  expiresAt,
  updatedAt:previous?.updatedAt||Date.now()
 });

 writeHistory();
 renderHistory();
}

function forgetSession(){
 if(!compact)return;
 const key=room||'legacy';
 historyEntries=readHistory().filter(x=>x.key!==key);
 writeHistory();
 renderHistory();
}

const t=(fr,en)=>isUK?en:fr;

const money=p=>new Intl.NumberFormat(
 isUK?'en-GB':'fr-FR',
 {style:'currency',currency:isUK?'GBP':'EUR'}
).format(Number(p));

const samples=[
 {
  id:'demo-rose',lookKey:'rose',
  title:t("Robe Riviera","Riviera Dress"),
  color:t("Rose poudré","Dusty pink"),
  size:t("Taille unique","One size"),
  price:'39.90',demoIndex:0
 },
 {
  id:'demo-sable',lookKey:'sable',
  title:t("Robe Saint-Tropez","Saint-Tropez Dress"),
  color:t("Sable","Sand"),
  size:t("Taille unique","One size"),
  price:'44.90',demoIndex:1
 },
 {
  id:'demo-nuit',lookKey:'nuit',
  title:t("Robe Palm Beach","Palm Beach Dress"),
  color:t("Bleu nuit","Midnight blue"),
  size:t("Taille unique","One size"),
  price:'49.90',demoIndex:2
 }
];

let mode=null,products=[],selected=new Map(),basket=new Set(),photo=null,
 session=null,busy=false,loopRunning=false,demoPaid=false;

const pending=new Set(['waiting','queued','submitting','checking']);

const lookProgress=new Map();

let progressTicker=null,progressTransportError=false;

const PROGRESS_KEY='mylook_progress_v1:';

function readLookProgress(id){

 if(lookProgress.has(id))return lookProgress.get(id);

 try{
  const info=JSON.parse(
   sessionStorage.getItem(PROGRESS_KEY+id)||'null'
  );

  const now=Date.now();

  if(info&&Number.isFinite(info.started)&&
     info.started<=now&&now-info.started<86400000){

   lookProgress.set(id,info);
   return info;
  }
 }catch{}

 return null;
}

function saveLookProgress(id,info){
 lookProgress.set(id,info);

 try{
  sessionStorage.setItem(PROGRESS_KEY+id,JSON.stringify(info));
 }catch{}
}

function trackLook(job){
 const now=Date.now();

 let info=readLookProgress(job.id);

 if(!info||info.finished){
  info={started:now,last:0};
 }

 info.phase=job.state==='checking'?'queued':job.state;
 info.attempts=Number(job.attempts)||0;

 saveLookProgress(job.id,info);

 return info;
}

function estimatedLookPercent(info,now=Date.now()){

 const seconds=Math.max(0,(now-info.started)/1000);

 const curve=Math.floor(100*(1-Math.exp(-seconds/55)));

 const cap=info.phase==='waiting'
  ?14
  :info.phase==='submitting'
   ?30
   :97;

 return Math.min(
  97,
  Math.max(
   Math.min(97,Math.max(0,Number(info.last)||0)),
   Math.min(cap,curve)
  )
 );
}

function updateProgressCard(panel){

 const id=panel.dataset.mylookProgress;

 const info=readLookProgress(id);

 if(!info)return;

 const percent=estimatedLookPercent(info);

 if(info.last!==percent){
  info.last=percent;
  saveLookProgress(id,info);
 }

 panel.querySelector('.mylook-progress-percent').textContent=percent+'%';

 panel.querySelector('.mylook-progress-meter').value=percent;

 panel.querySelector('.mylook-progress-status').textContent=
  progressTransportError
   ?t('Reconnexion en cours…','Reconnecting…')
   :Date.now()-info.started>=180000
    ?t(
     'Votre rendu prend plus de temps que prévu…',
     'Taking longer than usual. Still checking…'
    )
    :info.phase==='waiting'
     ?t('Préparation de votre essayage…','Preparing your try-on…')
     :t('Création de votre look…','Creating your look…');
}

function drawLookProgress(job,visual){

 trackLook(job);

 if(visual)visual.classList.add('mylook-progress-host');

 const panel=el('div','mylook-progress-panel');

 panel.dataset.mylookProgress=job.id;

 const status=el('p','mylook-progress-status');

 const number=el('strong','mylook-progress-percent','0%');

 number.setAttribute('aria-hidden','true');

 const meter=el('progress','mylook-progress-meter');

 meter.max=100;
 meter.value=0;

 meter.setAttribute(
  'aria-label',
  t('Progression estimée de votre essayage','Estimated try-on progress')
 );

 const note=el(
  'small','mylook-progress-note',
  t('Progression estimée','Estimated progress')
 );

 panel.append(status,number,meter,note);

 updateProgressCard(panel);

 if(progressTicker===null){

  progressTicker=setInterval(()=>{

   const nodes=document.querySelectorAll('[data-mylook-progress]');

   if(!nodes.length){
    clearInterval(progressTicker);
    progressTicker=null;
    return;
   }

   for(const node of nodes)updateProgressCard(node);

  },350);
 }

 return panel;
}

function showLookComplete(visual,job){

 if(job.state!=='completed'||!job.resultUrl)return;

 const info=readLookProgress(job.id);

 if(!info||info.finished)return;

 const imageNode=visual.querySelector('img');

 if(!imageNode)return;

 visual.classList.add('mylook-progress-complete-host');

 const overlay=el('div','mylook-progress-finish');

 const label=el('strong','mylook-progress-finish-number','99%');

 const status=el(
  'p','mylook-progress-finish-status',
  t('Chargement de votre aperçu…','Loading your preview…')
 );

 const meter=el('progress','mylook-progress-meter');

 meter.max=100;
 meter.value=99;

 meter.setAttribute(
  'aria-label',
  t('Chargement de votre aperçu','Loading your preview')
 );

 overlay.append(status,label,meter);
 visual.append(overlay);

 function reveal(){

  if(!imageNode.naturalWidth||!overlay.isConnected)return;

  const current=readLookProgress(job.id);

  if(!current||current.finished){
   overlay.remove();
   return;
  }

  current.finished=Date.now();
  current.last=100;

  saveLookProgress(job.id,current);

  label.textContent='100%';

  status.textContent=t('Votre look est prêt !','Your look is ready!');

  meter.value=100;

  overlay.classList.add('mylook-progress-finish-ready');

  setTimeout(()=>overlay.remove(),3500);
 }

 function imageFailed(){
  overlay.remove();
 }

 imageNode.addEventListener('load',reveal,{once:true});
 imageNode.addEventListener('error',imageFailed,{once:true});

 if(imageNode.complete){
  if(imageNode.naturalWidth)setTimeout(reveal,0);
  else setTimeout(imageFailed,0);
 }
}

function installProgressStyles(){

 if($('mylook-progress-style'))return;

 const css=el('style');

 css.id='mylook-progress-style';

 css.textContent=`
    .result-placeholder.mylook-progress-host,
    .result-placeholder:has(.mylook-progress-panel){
      display:grid!important;
      place-items:center!important;
      background:#fafafa!important;
      padding:16px!important;
      box-sizing:border-box;
    }
    .mylook-progress-panel{
      box-sizing:border-box;
      width:min(100%,280px);
      padding:16px 6px;
      text-align:center;
      color:#171717;
    }
    .mylook-progress-panel .mylook-progress-status{
      font-size:14px;
      line-height:1.45;
      font-weight:500;
      color:#555;
      margin:0 0 12px;
    }
    .mylook-progress-panel .mylook-progress-percent{
      display:block!important;
      color:#111!important;
      font-size:clamp(36px,7vw,56px)!important;
      font-weight:700;
      font-variant-numeric:tabular-nums;
      letter-spacing:-.05em;
      line-height:1.1;
      margin:0 0 15px;
    }
    .mylook-progress-meter{
      display:block!important;
      width:100%!important;
      height:10px!important;
      background:#dedede;
      border:0;
      border-radius:99px;
      overflow:hidden;
      accent-color:#111;
      appearance:none;
      -webkit-appearance:none;
    }
    .mylook-progress-meter::-webkit-progress-bar{
      background:#dedede;
      border-radius:99px;
    }
    .mylook-progress-meter::-webkit-progress-value{
      background:#111;
      border-radius:99px;
      transition:width .35s linear;
    }
    .mylook-progress-meter::-moz-progress-bar{
      background:#111;
      border-radius:99px;
      transition:width .35s linear;
    }
    .mylook-progress-note{
      display:block;
      color:#666;
      font-size:11px;
      margin-top:10px;
    }
    .result-placeholder.mylook-progress-complete-host{
      position:relative!important;
    }
    .mylook-progress-finish{
      position:absolute;
      z-index:5;
      bottom:10px;
      left:10px;
      right:10px;
      padding:12px;
      background:#fff;
      color:#111;
      border:1px solid #e5e5e5;
      border-radius:10px;
      text-align:center;
      pointer-events:none;
      box-shadow:0 2px 14px #0002;
    }
    .mylook-progress-finish .mylook-progress-finish-status{
      color:#111!important;
      font-size:12px;
      margin:0 0 4px;
    }
    .mylook-progress-finish .mylook-progress-finish-number{
      display:block!important;
      color:#111!important;
      font-size:28px!important;
      margin:0 0 8px;
      font-variant-numeric:tabular-nums;
    }
    @media(prefers-reduced-motion:reduce){
      .mylook-progress-meter::-webkit-progress-value,
      .mylook-progress-meter::-moz-progress-bar{
        transition:none;
      }
    }
 `;

 document.head.append(css);
}

function nextPendingJob(jobs,cursor){

 const waiting=jobs.find(j=>j.state==='waiting');

 if(waiting)return waiting;

 const index=jobs.findIndex(j=>j.id===cursor);

 return jobs[(index+1)%jobs.length];
}

function transientPollError(e){

 return !e?.status||
  [408,425,429].includes(e.status)||
  e.status>=500;
}

const message=(id,msg)=>{
 const x=$(id);
 x.textContent=msg||'';
 x.hidden=!msg;
};
