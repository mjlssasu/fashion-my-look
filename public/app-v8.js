const $=id=>document.getElementById(id);
const el=(tag,cls,txt)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(txt!=null)n.textContent=txt;return n};
const brand=document.documentElement.dataset.brand;
const isUK=brand==='essex';
// The new Essex HTML activates this layout. Laura Jane Paris and the old HTML keep their original flow.
const compact=isUK&&!!$('product-title');
let focusedProduct=null,initialVariant=null,compactReady=false;
const variantPreferences=new Map();

// A room is a random cookie namespace, not a credential. It stays in the
// page URL for refreshes, while each new Shopify navigation gets a new room.
const ROOM_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HISTORY_KEY='mylook_essex_history_v1';
let room=null, freshNavigation=false, reuseSelection=false, pendingTryRequest=null;
let historyEntries=[];
let historyPanel=null;
let accountMode=false, accountSignedIn=false, accountBalance=null, accountHadPass=false;
let accountRefreshRunning=false;
function setAccountBalance(value){
 if(!accountMode)return;
 if(!Number.isSafeInteger(value)||value<0)throw new Error('Your credit balance could not be verified. Please refresh before paying.');
 accountBalance=value;
}
function accountLoginUrl(){
 const current=new URL(location.href);
 const route=new URL('/api/customer-auth',location.origin);
 route.searchParams.set('brand',brand);route.searchParams.set('op','login');
 const variant=current.searchParams.get('variant');
 if(variant&&/^\d{1,24}$/.test(variant))route.searchParams.set('variant',variant);
 if(['library','all-library'].includes(current.searchParams.get('view')))route.searchParams.set('view','all-library');
 return route.href;
}
async function accountStatus(){
 const response=await fetch('/api/customer-auth?brand='+encodeURIComponent(brand)+'&op=status',{credentials:'same-origin',cache:'no-store'});
 const data=await response.json().catch(()=>null);
 if(!response.ok||!data?.ok||data.brand!==brand)throw new Error(data?.error||'Could not verify your customer account. Please refresh before paying.');
 accountSignedIn=data.signedIn===true;
 if(accountSignedIn){
  if(data.creditSystemReady!==true)throw new Error('Account credits are not ready. Please contact Essex Couture.');
  setAccountBalance(data.creditsRemaining);
  accountHadPass=accountHadPass||accountBalance>0;
 }
 return data;
}
function accountSignInRequired(redirect=true){
 accountSignedIn=false;accountBalance=null;session=null;reuseSelection=false;
 if(accountMode&&$('paid-photo-img'))$('paid-photo-img').removeAttribute('src');
 $('studio').hidden=true;
 if(allLibraryRoot)allLibraryRoot.replaceChildren();
 const old=$('account-login-panel');if(old)old.remove();
 const panel=el('section','checkout-card');panel.id='account-login-panel';
 panel.append(el('h2','','Sign in to My Look'),el('p','','Sign in or create your Essex Couture account to access your credits and try-ons.'));
 const link=el('a','primary full','Sign in or create an account');link.href=accountLoginUrl();panel.append(link);
 $('app').append(panel);
 if(redirect)location.replace(link.href);
}
function installAccountControls(){
 if(!accountMode)return;
 try{localStorage.removeItem(HISTORY_KEY)}catch{}
 if($('mylook-account-signout'))return;
 const action=el('button','text-button','Sign out of My Look');action.type='button';action.id='mylook-account-signout';
 action.onclick=async()=>{
  if(busy)return;
  action.disabled=true;
  try{
   const r=await fetch('/api/customer-auth?brand='+encodeURIComponent(brand)+'&op=logout',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:'{}'});
   const data=await r.json().catch(()=>null);if(!r.ok||!data?.ok)throw new Error('Could not sign out. Please try again.');
   clearPhoto();session=null;accountBalance=null;accountSignedIn=false;
   if($('paid-photo-img'))$('paid-photo-img').removeAttribute('src');
   $('results').replaceChildren();if(allLibraryRoot)allLibraryRoot.replaceChildren();
   location.replace($('shop-link').href);
  }catch(e){message('global-notice',e.message);action.disabled=false}
 };
 const slot=$('history-slot')||document.querySelector('.brand-right');
 if(slot)slot.append(action);
 // Update only the My Look privacy copy; provider policies remain unchanged.
 document.querySelectorAll('.photo-details p,.photo-guide .fine').forEach(n=>{
  if(n.textContent.includes('24 hours'))n.textContent=n.textContent.replace('24 hours','48 hours');
 });
}
function reusablePhoto(s=session){
 return !!(s?.state==='paid'&&s.hasPhoto&&Date.parse(s.expiresAt)>Date.now()+(accountMode&&accountBalance===0?30:5)*60000);
}
function newAccountRoom(){
 session=null;reuseSelection=false;pendingTryRequest=null;basket.clear();
 adoptRoom(newRoomId(),false);clearNewPassMarker();
}
async function refreshAccountForm(){
 if(!accountMode||!accountSignedIn||busy||accountRefreshRunning)return;
 accountRefreshRunning=true;
 try{
  const old=accountBalance;
  await accountStatus();
  if(!accountSignedIn){accountSignInRequired();return;}
  if(allLibraryView()){await showAllLibrary(true);return;}
  if(old!==accountBalance){
   if(reuseSelection&&!reusablePhoto()){newAccountRoom();initialiseCompactSelection()}
   if(!$('select-stage').hidden){drawProducts();updateVerify()}
   else if(session?.state==='paid'&&!$('results-stage').hidden)drawResults();
   else if(session&&!$('checkout-stage').hidden)showCheckout();
  }
 }catch(e){message('global-notice',e.message)}
 finally{accountRefreshRunning=false}
}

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

 // Existing paid sessions created before the upgrade remain on their legacy
 // cookie and can be reopened via the explicit previous-session link.
 if(supplied===null&&url.searchParams.get('legacy')==='1')return;
 if(supplied===null&&!url.searchParams.has('variant'))return;

 room=newRoomId();
 url.searchParams.set('room',room);
 url.searchParams.delete('legacy');
 history.replaceState(history.state,'',url.href);
}

function libraryView(){return new URLSearchParams(location.search).get('view')==='library'}
function allLibraryView(){return new URLSearchParams(location.search).get('view')==='all-library'}
function libraryUrl(){
 const url=new URL(location.href);
 if(url.searchParams.get('view')==='library')url.searchParams.set('return-view','library');
 url.searchParams.set('view','all-library');
 return url.href;
}
function libraryReturnUrl(){
 const url=new URL(location.href);
 if(url.searchParams.get('return-view')==='library')url.searchParams.set('view','library');else url.searchParams.delete('view');
 url.searchParams.delete('return-view');
 return url.href;
}
function libraryAnchor(label='View my try-ons',cls='secondary full'){
 const link=el('a',cls,label);
 link.href=libraryUrl();
 link.target='_blank';link.rel='noopener';
 return link;
}
function openLibrary(){
 const href=libraryUrl();
 const tab=window.open(href,'_blank');
 if(tab){try{tab.opener=null}catch{}}else location.assign(href);
}
function passPage(pass,results=false){
 const url=new URL(location.pathname,location.origin);
 const p=pass.session.jobs?.[0]?.product;
 const chosen=requestedProduct()||p;
 if(chosen?.id)url.searchParams.set('variant',chosen.id.split('/').pop());
 if(pass.room)url.searchParams.set('room',pass.room);else url.searchParams.set('legacy','1');
 if(results)url.searchParams.set('view','library');
 else if(['approved','checkout','checkout_creating'].includes(pass.session.state))url.searchParams.set('newpass','1');
 return url.href;
}
function purchaseNewPass(pass){
 if(accountMode){
  const p=requestedProduct()||[...(pass?.session?.jobs||[])].reverse().map(j=>products.find(p=>p.id===j.product.id&&inStock(p))).find(Boolean);
  if(!p){location.assign($('shop-link').href);return;}
  const url=new URL(location.pathname,location.origin);
  url.searchParams.set('variant',p.id.split('/').pop());
  if(pass?.room)url.searchParams.set('room',pass.room);
  location.assign(url.href);return;
 }
 const p=requestedProduct()||[...(pass.session.jobs||[])].reverse().map(j=>products.find(p=>p.id===j.product.id&&inStock(p))).find(Boolean);
 if(!p){location.assign($('shop-link').href);return;}
 const url=new URL(location.pathname,location.origin);
 url.searchParams.set('variant',p.id.split('/').pop());
 url.searchParams.set('room',newRoomId());
 url.searchParams.set('newpass','1');
 url.searchParams.set('from',pass.room||'legacy');
 location.assign(url.href);
}
function newPassView(){return new URLSearchParams(location.search).get('newpass')==='1'}
async function beginNewPass(){
 if(accountMode){
  if(busy)return;
  if(requestedProduct()){
   if(reusablePhoto())beginCreditSelection();
   else{newAccountRoom();clearPhoto();initialiseCompactSelection();stage('select');drawProducts();scrollStudio()}
  }else purchaseNewPass({room,session});
  return;
 }
 if(busy||!compact||mode!=='live'||session?.state!=='paid'||paidCredits()>0)return;
 try{
  if(await recoverPaidPass())return;
  const passes=await discoverPasses();
  const waiting=passes.find(p=>isPendingPayment(p.session));
  if(waiting){session=waiting.session;adoptRoom(waiting.room);showCheckout();return;}
  rememberSession(session);purchaseNewPass({room,session});
 }catch(e){message('global-notice',e.message);}
}
async function preloadPreviousPhoto(){
 if(accountMode)return;
 const from=new URLSearchParams(location.search).get('from');
 if(!from||(from!=='legacy'&&!ROOM_ID.test(from)))return;
 const query=new URLSearchParams({brand,op:'source'});
 if(from!=='legacy')query.set('room',from);
 try{
  const response=await fetch('/api/my-look?'+query.toString(),{credentials:'same-origin',cache:'no-store'});
  if(!response.ok)return;
  const file=await response.blob();
  if(!file.type.startsWith('image/'))return;
  await localPhoto(file);
  // The new pass still asks for consent and explicit payment.
  $('adult').checked=false;$('consent').checked=false;
  message('photo-msg','Your saved photo is ready. Change it if you prefer.');
  updateVerify();
 }catch{}
}
function adoptRoom(scope,reuse=false,showLibrary=false){
 room=scope||null;
 const url=new URL(location.href);
 if(room){url.searchParams.set('room',room);url.searchParams.delete('legacy')}
 else{url.searchParams.delete('room');url.searchParams.set('legacy','1')}
 if(reuse)url.searchParams.set('reuse','1');else url.searchParams.delete('reuse');
 if(showLibrary){url.searchParams.set('view','library');url.searchParams.delete('newpass');url.searchParams.delete('from')}else url.searchParams.delete('view');
 history.replaceState(history.state,'',url.href);
}
function requestedProduct(){
 const id=new URLSearchParams(location.search).get('variant')?.trim();
 return products.find(p=>id&&(p.id===id||p.id.endsWith('/'+id)))||null;
}
function paidCredits(s=session){
 if(accountMode)return accountBalance??0;
 return compact&&s?.state==='paid'&&s.hasPhoto===true
  ? Math.max(0,Math.min(3,Number(s.creditsRemaining)||0)):0;
}
function usedKeys(s=session){return new Set((s?.jobs||[]).map(j=>j.product.lookKey))}
function usingCredit(){return compact&&reuseSelection&&session?.state==='paid'}
function selectionLimit(){return accountMode?(paidCredits()>0?Math.min(3,paidCredits()):3):usingCredit()?paidCredits():3}
function existingLook(){
 if(accountMode)return null;
 if(!usingCredit()||selected.size||paidCredits()>0)return null;
 const current=requestedProduct();
 return current?[...(session?.jobs||[])].reverse().find(j=>j.product.lookKey===current.lookKey)||null:null;
}
function isPendingPayment(s){return !!s&&['checkout','checkout_creating'].includes(s.state)}
async function discoverPasses(){
 const {passes}=await api('passes',undefined,null);
 if(!Array.isArray(passes))throw new Error('Could not verify your existing try-on credits. Please refresh before paying.');
 if(accountMode&&passes.some(p=>p?.session?.state==='paid'))accountHadPass=true;
 return passes.filter(p=>p?.session?.brand===brand&&Date.parse(p.session.expiresAt)>Date.now()&&(p.room==null||ROOM_ID.test(p.room)));
}
function choosePass(passes,prior,scope=room,explicitNew=false){
 const current=prior?{room:scope,session:prior}:null;
 if(accountMode){
  // Account balance is independent of the result/session's age.
  // Do not substitute a checkout for a verified available balance.
  const pendingPass=current&&isPendingPayment(prior)?current:passes.find(p=>isPendingPayment(p.session));
  if(paidCredits()===0&&pendingPass)return pendingPass;
  const usable=(current&&reusablePhoto(current.session)?current:null)||passes.find(p=>reusablePhoto(p.session));
  if(usable)return usable;
  if(current?.session.state==='approved')return current;
  if(paidCredits()===0&&current&&isPendingPayment(prior))return current;
  return null;
 }
 // Use the currently authenticated paid pass if it has credits; otherwise another paid pass.
 if(current&&paidCredits(prior)>0)return current;
 const active=passes.find(p=>paidCredits(p.session)>0);
 if(active)return active;
 // Without credits, an existing unconfirmed Shopify checkout must be resolved first.
 if(current&&isPendingPayment(prior))return current;
 const pendingPass=passes.find(p=>isPendingPayment(p.session));
 if(pendingPass)return pendingPass;
 if(explicitNew)return current;
 if(current?.session.state==='paid')return current;
 const product=requestedProduct();
 const paid=passes.filter(p=>p.session.state==='paid');
 return (product&&paid.find(p=>usedKeys(p.session).has(product.lookKey)))||paid[0]||current||
  passes.find(p=>p.session.state==='approved'&&product&&usedKeys(p.session).has(product.lookKey))||null;
}
function clearNewPassMarker(){
 const url=new URL(location.href);
 url.searchParams.delete('newpass');url.searchParams.delete('from');
 history.replaceState(history.state,'',url.href);
}
function usePaidPass(pass){
 if(!pass||pass.session?.state!=='paid'||paidCredits(pass.session)<=0)return false;
 const changed=(pass.room||null)!==room||!usingCredit();
 session=pass.session;
 adoptRoom(pass.room,true);clearNewPassMarker();
 reuseSelection=true;
 if(changed)initialiseCompactSelection();
 rememberSession(session);
 stage('select');drawProducts();updateVerify();
 if(session.jobs.some(j=>pending.has(j.state)))startLoop();
 return true;
}
function showConfirmedPaid(pass){
 if(!pass||pass.session?.state!=='paid')return false;
 if(accountMode){
  if(pass.session.accountCredits!==true)throw new Error('Could not verify your account try-on.');
  setAccountBalance(pass.session.creditsRemaining);accountHadPass=true;
  session=pass.session;adoptRoom(pass.session.room||pass.room,false,true);clearNewPassMarker();basket.clear();drawResults();startLoop();return true;
 }
 if(paidCredits(pass.session)>0)return usePaidPass(pass);
 session=pass.session;adoptRoom(pass.room,false,true);clearNewPassMarker();drawResults();startLoop();return true;
}
async function recoverPaidPass(){
 if(!compact||mode!=='live')return false;
 if(accountMode){
  const latest=(await api('session',undefined,room)).session;
  if(latest?.state==='paid'&&session?.state!=='paid')return showConfirmedPaid({room,session:latest});
  return false;
 }
 const passes=await discoverPasses();
 // Fetch the current session again: Shopify may have confirmed while the page was open.
 const latest=(await api('session',undefined,room)).session;
 const paid=latest?.state==='paid'?{room,session:latest}:null;
 const active=paid&&paidCredits(paid.session)>0?paid:passes.find(p=>paidCredits(p.session)>0);
 if(active)return usePaidPass(active);
 // Recognize a newly confirmed payment even if all 3 slots were reserved on checkout.
 if(paid&&session?.state!=='paid')return showConfirmedPaid(paid);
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
 historyEntries=historyEntries.filter(validHistoryEntry)
  .sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,30);
 return historyEntries;
}

function writeHistory(){
 historyEntries=historyEntries.filter(validHistoryEntry)
  .sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,30);
 try{localStorage.setItem(HISTORY_KEY,JSON.stringify(historyEntries))}catch{}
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
 historyPanel.textContent=allLibraryView()?'Back to fitting room':'My try-on library';
 historyPanel.target=allLibraryView()?'_self':'_blank';
}

function rememberSession(s,scope=room){
 if(!compact||mode!=='live'||!s||s.brand!==brand)return;
 if(accountMode){renderHistory();return;}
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
  key,variant,title,expiresAt,
  updatedAt:previous?.updatedAt||Date.now()
 });
 writeHistory();
 renderHistory();
}

function forgetSession(){
 if(!compact||accountMode)return;
 const key=room||'legacy';
 historyEntries=readHistory().filter(x=>x.key!==key);
 writeHistory();
 renderHistory();
}

const t=(fr,en)=>isUK?en:fr;
const money=p=>new Intl.NumberFormat(isUK?'en-GB':'fr-FR',{style:'currency',currency:isUK?'GBP':'EUR'}).format(Number(p));
const samples=[
 {id:'demo-rose',lookKey:'rose',title:t("Robe Riviera","Riviera Dress"),color:t("Rose poudré","Dusty pink"),size:t("Taille unique","One size"),price:'39.90',demoIndex:0},
 {id:'demo-sable',lookKey:'sable',title:t("Robe Saint-Tropez","Saint-Tropez Dress"),color:t("Sable","Sand"),size:t("Taille unique","One size"),price:'44.90',demoIndex:1},
 {id:'demo-nuit',lookKey:'nuit',title:t("Robe Palm Beach","Palm Beach Dress"),color:t("Bleu nuit","Midnight blue"),size:t("Taille unique","One size"),price:'49.90',demoIndex:2}
];
let mode=null,products=[],selected=new Map(),basket=new Set(),photo=null,session=null,busy=false,loopRunning=false,demoPaid=false;
const pending=new Set(['waiting','queued','submitting','checking']);

// Estimated progress: fal does not report a real percentage.
// Only a successfully loaded result can display 100%.
const lookProgress = new Map();
let progressTicker = null, progressTransportError = false;
const PROGRESS_KEY = 'mylook_progress_v1:';

function readLookProgress(id) {
  if (lookProgress.has(id)) return lookProgress.get(id);
  try {
    const info = JSON.parse(sessionStorage.getItem(PROGRESS_KEY + id) || 'null');
    const now = Date.now();
    if (info && Number.isFinite(info.started) &&
        info.started <= now && now - info.started < 86400000) {
      lookProgress.set(id, info);
      return info;
    }
  } catch {}
  return null;
}

function saveLookProgress(id, info) {
  lookProgress.set(id, info);
  try {
    sessionStorage.setItem(PROGRESS_KEY + id, JSON.stringify(info));
  } catch {}
}

function trackLook(job) {
  const now = Date.now();
  let info = readLookProgress(job.id);
  // A new render of a previously completed look starts at zero again.
  if (!info || info.finished) {
    info = { started: now, last: 0 };
  }
  info.phase = job.state === 'checking' ? 'queued' : job.state;
  info.attempts = Number(job.attempts) || 0;
  saveLookProgress(job.id, info);
  return info;
}

function estimatedLookPercent(info, now = Date.now()) {
  const seconds = Math.max(0, (now - info.started) / 1000);
  const curve = Math.floor(100 * (1 - Math.exp(-seconds / 55)));
  const cap = info.phase === 'waiting' ? 14
    : info.phase === 'submitting' ? 30 : 97;
  // Do not jump backwards during polling or an automatic retry.
  return Math.min(97, Math.max(
    Math.min(97, Math.max(0, Number(info.last) || 0)),
    Math.min(cap, curve)
  ));
}

function updateProgressCard(panel) {
  const id = panel.dataset.mylookProgress;
  const info = readLookProgress(id);
  if (!info) return;
  const percent = estimatedLookPercent(info);
  if (info.last !== percent) {
    info.last = percent;
    saveLookProgress(id, info);
  }

  panel.querySelector('.mylook-progress-percent').textContent = percent + '%';
  panel.querySelector('.mylook-progress-meter').value = percent;

  panel.querySelector('.mylook-progress-status').textContent =
    progressTransportError
      ? t('Reconnexion en cours…', 'Reconnecting…')
      : Date.now() - info.started >= 180000
        ? t('Votre rendu prend plus de temps que prévu…',
            'Taking longer than usual. Still checking…')
        : info.phase === 'waiting'
          ? t('Préparation de votre essayage…', 'Preparing your try-on…')
          : t('Création de votre look…', 'Creating your look…');
}

function drawLookProgress(job, visual) {
  trackLook(job);
  if (visual) visual.classList.add('mylook-progress-host');

  const panel = el('div', 'mylook-progress-panel');
  panel.dataset.mylookProgress = job.id;

  const status = el('p', 'mylook-progress-status');
  const number = el('strong', 'mylook-progress-percent', '0%');
  number.setAttribute('aria-hidden', 'true');

  const meter = el('progress', 'mylook-progress-meter');
  meter.max = 100;
  meter.value = 0;
  meter.setAttribute('aria-label', t(
    'Progression estimée de votre essayage',
    'Estimated try-on progress'
  ));

  const note = el('small', 'mylook-progress-note',
    t('Progression estimée', 'Estimated progress'));

  panel.append(status, number, meter, note);
  updateProgressCard(panel);

  if (progressTicker === null) {
    progressTicker = setInterval(() => {
      const nodes = document.querySelectorAll('[data-mylook-progress]');
      if (!nodes.length) {
        clearInterval(progressTicker);
        progressTicker = null;
        return;
      }
      for (const node of nodes) updateProgressCard(node);
    }, 350);
  }

  return panel;
}

function showLookComplete(visual, job) {
  if (job.state !== 'completed' || !job.resultUrl) return;
  const info = readLookProgress(job.id);
  if (!info || info.finished) return;

  const imageNode = visual.querySelector('img');
  if (!imageNode) return;

  visual.classList.add('mylook-progress-complete-host');

  const overlay = el('div', 'mylook-progress-finish');
  const label = el('strong', 'mylook-progress-finish-number', '99%');
  const status = el('p', 'mylook-progress-finish-status',
    t('Chargement de votre aperçu…', 'Loading your preview…'));
  const meter = el('progress', 'mylook-progress-meter');
  meter.max = 100;
  meter.value = 99;
  meter.setAttribute('aria-label', t(
    'Chargement de votre aperçu',
    'Loading your preview'
  ));

  overlay.append(status, label, meter);
  visual.append(overlay);

  function reveal() {
    if (!imageNode.naturalWidth || !overlay.isConnected) return;
    const current = readLookProgress(job.id);
    if (!current || current.finished) {
      overlay.remove();
      return;
    }

    current.finished = Date.now();
    current.last = 100;
    saveLookProgress(job.id, current);

    label.textContent = '100%';
    status.textContent = t('Votre look est prêt !', 'Your look is ready!');
    meter.value = 100;
    overlay.classList.add('mylook-progress-finish-ready');

    setTimeout(() => {
      overlay.remove();
    }, 3500);
  }

  function imageFailed() {
    overlay.remove();
  }

  imageNode.addEventListener('load', reveal, { once: true });
  imageNode.addEventListener('error', imageFailed, { once: true });

  // Already cached images may complete before handlers are attached.
  // Wait for insertion into the document before setting 100%.
  if (imageNode.complete) {
    if (imageNode.naturalWidth) {
      setTimeout(reveal, 0);
    } else {
      setTimeout(imageFailed, 0);
    }
  }
}

function installProgressStyles() {
  if ($('mylook-progress-style')) return;
  const css = el('style');
  css.id = 'mylook-progress-style';
  css.textContent = `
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
 return !e?.status||[408,425,429].includes(e.status)||e.status>=500;
}
const message=(id,msg)=>{const x=$(id);x.textContent=msg||'';x.hidden=!msg};
const run=async(button,callback,err='global-notice')=>{if(busy)return;busy=true;button.disabled=true;message(err,'');try{await callback()}catch(e){message(err,e.message||t("Une erreur est survenue.","Something went wrong."))}finally{busy=false;button.disabled=false;updateVerify();updateBuy()}};
async function api(op,body,scope=room,variantIds=null){
 const query=new URLSearchParams({brand,op});
 if(isUK&&op==='catalog'){
  const ids=variantIds??[new URLSearchParams(location.search).get('variant')];
  for(const id of ids.filter(Boolean))query.append('variant',id);
 }
 if(scope)query.set('room',scope);
 const timeout=op==='advance'?135000:['session','passes'].includes(op)?25000:0;
 const controller=timeout?new AbortController():null;
 const timer=controller?setTimeout(()=>controller.abort(),timeout):null;
 let r,data;
 try{
  r=await fetch('/api/my-look?'+query.toString(),{credentials:'same-origin',cache:'no-store',...(controller?{signal:controller.signal}:{}),...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  data=await r.json().catch(()=>null);
 }finally{if(timer!==null)clearTimeout(timer)}
 if(!r.ok||!data?.ok){
  const error=new Error(data?.error||t("Le service est momentanément indisponible.","The service is temporarily unavailable."));
  error.status=r.ok?502:r.status;
  if(accountMode&&r.status===401){
   try{await accountStatus();if(!accountSignedIn)accountSignInRequired()}catch{}
  }
  throw error;
 }
 if(accountMode){
  if(op==='passes')setAccountBalance(data.creditsRemaining);
  else if(data.session){
   if(data.session.accountCredits!==true)throw new Error('Could not verify the credit account for this fitting session.');
   setAccountBalance(data.session.creditsRemaining);
   if(data.session.state==='paid')accountHadPass=true;
  }
 }
 return data;
}
function stage(name){
 if(compact){
  const formStage=name==='select'||name==='photo';
  if($('tryon-intro'))$('tryon-intro').hidden=!formStage;
  if($('tryon-layout'))$('tryon-layout').hidden=!formStage;
 }
 for(const id of ['select','photo','checkout','results']){
  $(id+'-stage').hidden=compact&&name==='select'
   ? id!=='select'&&(id!=='photo'||!compactReady)
   : id!==name;
 }
 const step=name==='select'?1:name==='photo'||name==='checkout'?2:3;
 document.querySelectorAll('[data-step]').forEach(x=>x.classList.toggle('active',Number(x.dataset.step)===step));
}
function image(p,kind='garment'){
 if(p.demoIndex!==undefined){const n=el('div','sheet');n.style.setProperty('--col',(p.demoIndex*50)+'%');n.style.setProperty('--row',kind==='garment'?'0%':'100%');n.setAttribute('role','img');n.setAttribute('aria-label',p.title+t(" — exemple"," — example"));return n}
 const n=el('img');n.src=p.image;n.alt=p.title+' '+(p.color||'');n.loading='lazy';return n;
}
// Product photos open in an accessible modal. Colour selection is a separate button.
function openProductPhoto(p,kind='product'){
 const dialog=el('dialog','product-photo-dialog');
 if(typeof dialog.showModal!=='function'){
  if(p.image)window.open(p.image,'_blank','noopener,noreferrer');
  return;
 }
 const returnTo=document.activeElement;
 const close=el('button','product-photo-close','×');
 close.type='button';
 close.setAttribute('aria-label','Close enlarged photo');
 const caption=el('p','product-photo-caption',p.title+(p.color?' — '+p.color:''));
 const visual=el('div','product-photo-large');
 const picture=image(p);
 if(picture.tagName==='IMG')picture.loading='eager';
 visual.append(picture);
 dialog.setAttribute('aria-label',kind==='result'?'Enlarged virtual try-on':'Enlarged product photo');
 dialog.append(close,visual,caption);
 close.onclick=()=>dialog.close();
 dialog.addEventListener('click',e=>{
  if(e.target===dialog)dialog.close();
 });
 dialog.addEventListener('close',()=>{
  dialog.remove();
  returnTo?.focus();
 });
 document.body.append(dialog);
 dialog.showModal();
 close.focus();
}
const inStock=p=>p?.availableForSale!==false;
function getSelected(){return [...selected.values()].map(id=>products.find(p=>p.id===id)).filter(Boolean)}
function initialiseCompactSelection(){
 compactReady=false;focusedProduct=null;initialVariant=null;variantPreferences.clear();selected.clear();
 if(mode==='demo'){
  initialVariant=products[0]||null;focusedProduct=null;
 }else{
  const requested=new URLSearchParams(location.search).get('variant')?.trim();
  if(requested)initialVariant=products.find(p=>p.id===requested||p.id.endsWith('/'+requested))||null;
  if(initialVariant)focusedProduct=initialVariant.productId;
 }
 if(initialVariant){
  compactReady=true;
  if(inStock(initialVariant)&&(!usingCredit()||selectionLimit()>0))selected.set(initialVariant.lookKey,initialVariant.id);
  variantPreferences.set(initialVariant.lookKey,initialVariant.id);
 }
}
function drawCompactProducts(){
 const grid=$('products');
 grid.replaceChildren();
 $('selection-count').hidden=!compactReady;
 $('colour-help').hidden=!compactReady;
 $('product-title').hidden=!compactReady;
 $('shop-return').hidden=compactReady;
 if(!compactReady){
  grid.append(el('p','loading-box','Please open an available product on Essex Couture and select “Try it virtually”.'));
  $('photo-stage').hidden=true;
  updateVerify();
  return;
 }
 const relevant=mode==='demo'?products:products.filter(p=>p.productId===focusedProduct);
 const groups=new Map();
 relevant.forEach(p=>{
  if(!groups.has(p.lookKey))groups.set(p.lookKey,[]);
  groups.get(p.lookKey).push(p);
 });
 // Keep the original Shopify colour first. Other colours use the original size where available.
 const ordered=[...groups.entries()].sort(([a],[b])=>Number(b===initialVariant.lookKey)-Number(a===initialVariant.lookKey));
 $('product-title').textContent=mode==='demo'?'Demo collection':initialVariant.title;
 const limit=selectionLimit(),used=usingCredit()?usedKeys():new Set();
 if(accountMode||usingCredit())for(const key of [...selected.keys()].slice(limit))selected.delete(key);
 for(const [key,id] of selected)if(products.find(p=>p.id===id)?.availableForSale===false)selected.delete(key);
 const availableColours=ordered.filter(([,vs])=>vs.some(inStock)).length;
 const count=Math.min(limit,availableColours);
 const previous=existingLook();
 $('colour-help').textContent=mode==='demo'?'Choose up to 3 example looks.':previous?'You have already tried this outfit.':count===0?(availableColours===0?'All colours are currently sold out.':'View your existing try-ons.'):usingCredit()&&used.has(initialVariant.lookKey)?'Try this outfit again or choose another colour.':count===1?'Your selected outfit':'Choose up to '+count+' colours.';
 $('count').textContent=selected.size+' / '+count;
 grid.classList.toggle('single-colour',groups.size===1);
 for(const [key,variants] of ordered){
  const available=variants.filter(inStock);
  const soldOut=!available.length;
  const p=(soldOut?variants:available).find(v=>v.id===selected.get(key))
   ||(soldOut?variants:available).find(v=>v.id===variantPreferences.get(key))
   ||available.find(v=>v.size&&v.size===initialVariant.size)
   ||available[0]||variants[0];
  const active=selected.has(key);
  const colour=p.color||(mode==='demo'?p.title:(active?'Selected outfit':'Select outfit'));
  const card=el('article','colour-card'+(active||previous?.product.lookKey===key?' selected':'')+(soldOut?' sold-out':''));
  const previewButton=el('button','colour-preview');
  previewButton.type='button';
  previewButton.setAttribute('aria-label','Enlarge photo of '+p.title+(p.color?' — '+p.color:''));
  const media=el('div','colour-photo');
  if(p.image||p.demoIndex!==undefined)media.append(image(p));
  else media.append(el('div','loading-box','Photo unavailable'));
  if(soldOut){
   const badge=el('span','sold-out-badge','SOLD OUT');
   Object.assign(badge.style,{position:'absolute',top:'9px',left:'7px',background:'#171717',color:'#fff',padding:'6px 8px',borderRadius:'4px',fontSize:'10px',fontWeight:'700',letterSpacing:'.06em',zIndex:'2'});
   media.append(badge);
  }
  const zoomIcon=el('span','colour-zoom-icon','↗');
  zoomIcon.setAttribute('aria-hidden','true');
  media.append(zoomIcon);
  previewButton.append(media);
  previewButton.disabled=!p.image&&p.demoIndex===undefined;
  previewButton.onclick=()=>openProductPhoto(p);
  card.append(previewButton);

  const button=el('button','colour-option');
  button.type='button';
  button.setAttribute('aria-pressed',String(active));
  button.setAttribute('aria-label',colour+(active?', selected':'')+(p.size?', '+p.size:''));
  const alreadyTried=used.has(key);
  button.disabled=soldOut||limit===0||(!active&&selected.size>=limit);
  const tick=el('span','colour-tick',soldOut?'–':active||alreadyTried?'✓':'+');
  tick.setAttribute('aria-hidden','true');
  button.append(tick,el('span','colour-name',soldOut?(p.color||'Outfit')+' · Sold out':alreadyTried?colour+' · Tried before':colour));
  button.onclick=()=>{
   if(busy||soldOut)return;
   if(selected.has(key))selected.delete(key);
   else if(selected.size<limit)selected.set(key,p.id);
   variantPreferences.set(key,p.id);
   drawCompactProducts();
   // Keep keyboard focus on the corresponding choice after the grid is redrawn.
   const next=[...grid.querySelectorAll('.colour-option')][ordered.findIndex(([k])=>k===key)];
   next?.focus({preventScroll:true});
  };
  card.append(button);
  if(variants.length>1){
   const sizes=el('select','variant colour-size');
   sizes.setAttribute('aria-label','Size for '+colour);
   sizes.disabled=soldOut||limit===0;
   for(const v of variants){
    const opt=el('option','',(v.size||v.variantTitle||'One size')+(inStock(v)?'':' · Sold out'));
    opt.value=v.id;opt.disabled=!inStock(v);sizes.append(opt);
   }
   sizes.value=p.id;
   sizes.onchange=()=>{
    if(busy||!available.some(v=>v.id===sizes.value))return;
    variantPreferences.set(key,sizes.value);
    if(selected.has(key))selected.set(key,sizes.value);
    drawCompactProducts();
    const next=[...grid.children][ordered.findIndex(([k])=>k===key)]?.querySelector('select');
    next?.focus({preventScroll:true});
   };
   card.append(sizes);
  }else if(p.size&&p.size.toLowerCase()!=='one size'){
   card.append(el('span','colour-size-label',p.size));
  }
  grid.append(card);
 }
 if(!$('select-stage').hidden)$('photo-stage').hidden=false;
 $('selected-details').textContent=selected.size
  ?selected.size+' try-on'+(selected.size===1?'':'s')+' selected'
  :previous?'Already tried — no extra credit used':'Select at least one colour';
 renderPassForm();
 updateVerify();
}
function drawProducts(){
 if(compact){drawCompactProducts();return;}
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
function installLibraryStyles(){
 if(!compact||$('mylook-library-style'))return;
 const css=el('style');css.id='mylook-library-style';
 css.textContent=`
 .essex-tryon .mylook-header-library{display:inline-flex!important;align-items:center;justify-content:center;min-height:40px;padding:9px 16px;white-space:nowrap;text-decoration:none;font-weight:600;border:1px solid #ddd;border-radius:10px;background:#fff;color:#171717}
 .essex-tryon .mylook-library-button{display:flex;align-items:center;justify-content:center;box-sizing:border-box;width:100%;min-height:48px;margin:12px 0 0;border:1px solid #ddd;border-radius:10px;color:#171717;background:#fff;font-size:15px;font-weight:600;text-decoration:none}
 .essex-tryon .mylook-credit-panel{min-width:0}
 .essex-tryon .mylook-credit-panel.exhausted{border:1px solid #e3e3e3;border-radius:15px;padding:19px;margin-top:16px;background:white}
 .essex-tryon .mylook-credit-panel.exhausted .tryon-price{display:block;border:0;padding:0;margin:0 0 16px;text-align:left}
 .essex-tryon .mylook-credit-panel.exhausted .tryon-price>div{display:block}
 .essex-tryon .mylook-credit-panel.exhausted #pass-price{display:block;font-size:26px;font-weight:750;line-height:1.2;color:#151515}
 .essex-tryon .mylook-credit-panel.exhausted #pass-description{display:block;font-size:14px;color:#666;margin:7px 0 0}
 .essex-tryon .mylook-credit-panel.exhausted #selected-details{display:none}
 .essex-tryon .mylook-credit-panel.exhausted #verify-photo,.essex-tryon .mylook-library-buy{width:100%;min-height:52px;border-radius:10px;background:#171717;color:#fff;font-weight:650;font-size:15px}
 .essex-tryon #result-pass.mylook-exhausted-result{display:grid;grid-template-columns:1fr;gap:12px;max-width:520px;margin:14px auto 24px!important;border:1px solid #e3e3e3;border-radius:15px;background:white;padding:19px}
 .essex-tryon #result-pass.mylook-exhausted-result #result-credit-text{font-size:26px;color:#171717}
 .essex-tryon #result-pass.mylook-exhausted-result #result-credit-count{font-size:14px;color:#666}
 .essex-tryon #result-pass.mylook-exhausted-result>div:last-child{display:grid;gap:10px}
 .essex-tryon #result-pass.mylook-exhausted-result .mylook-library-button{margin:0}
 .essex-tryon #result-pass.mylook-exhausted-result #buy-more-tryons{width:100%;min-height:52px;border-radius:10px}
 .essex-tryon .mylook-all-library{max-width:1060px;margin:0 auto;padding:20px 0 40px}
 .essex-tryon .mylook-library-header{display:flex;flex-wrap:wrap;justify-content:space-between;gap:16px;align-items:center;margin-bottom:20px}
 .essex-tryon .mylook-library-header h1{font-size:clamp(26px,4vw,38px);margin:0;color:#171717;letter-spacing:-.03em}
 .essex-tryon .mylook-library-header p{margin:7px 0 0;color:#666}
 .essex-tryon .mylook-library-controls{display:grid;gap:10px;border:1px solid #e3e3e3;border-radius:15px;padding:18px;background:white;max-width:520px;margin-bottom:22px}
 .essex-tryon .mylook-library-controls strong{font-size:24px;color:#171717}
 .essex-tryon .mylook-library-controls p{margin:0;color:#666}
 .essex-tryon .mylook-library-group{padding:20px 0;border-top:1px solid #e3e3e3;margin-top:15px}
 .essex-tryon .mylook-library-group h2{font-size:18px;margin:0 0 12px;color:#171717}
 .essex-tryon .mylook-library-group .result-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:16px;justify-content:start}
 .essex-tryon .mylook-library-group .result-card{max-width:360px}
 .essex-tryon .mylook-library-group .result-placeholder{position:relative;aspect-ratio:3/4;height:auto;max-height:420px;background:#fff}
 .essex-tryon .mylook-library-group .result-preview-button{position:absolute;inset:0;border:0;background:transparent;width:100%;height:100%;padding:0;cursor:zoom-in}
 .essex-tryon .mylook-library-group .result-preview-button img{display:block;width:100%;height:100%;object-fit:contain}
 .essex-tryon .mylook-library-group .bottom-action{margin-top:14px}
 @media(max-width:600px){.essex-tryon .mylook-header-library{padding:8px 9px;font-size:12px;min-height:36px}.essex-tryon .mylook-library-group .result-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.essex-tryon .mylook-library-group .result-card{min-width:0}.essex-tryon .mylook-library-group .card-body{padding:10px}.essex-tryon .mylook-credit-panel.exhausted #pass-price{font-size:23px}.essex-tryon .mylook-library-group .result-basket-button{font-size:12px;padding:9px 6px}}
 `;
 document.head.append(css);
}
function arrangeCreditPanel(exhausted){
 const price=$('pass-price')?.closest('.tryon-price'),buy=$('verify-photo'),view=$('view-paid-results'),note=$('payment-note');
 if(!price||!buy||!view||!note)return;
 let panel=$('mylook-credit-panel');
 if(!panel){
  panel=el('div','mylook-credit-panel');panel.id='mylook-credit-panel';
  price.before(panel);
  const msg=$('photo-msg');
  panel.append(price);if(msg)panel.append(msg);
  panel.append(buy,view,note);
 }
 panel.classList.toggle('exhausted',exhausted);
 view.className='secondary full mylook-library-button';
}
function renderPassForm(){
 if(!compact||!$('paid-photo'))return;
 const reuse=usingCredit(),previous=existingLook(),hasResult=!!previous?.resultUrl;
 const replacing=reuse&&!!photo;
 if(!$('change-paid-photo')){
  const change=el('button','text-button','Change my picture');change.id='change-paid-photo';change.type='button';
  Object.assign(change.style,{margin:'12px auto 0'});
  change.onclick=()=>{if(!busy){$('photo-file').value='';$('photo-file').click()}};
  const row=el('div');row.append(change);$('paid-photo').append(row);
  const cancel=el('button','text-button','Use my saved picture instead');cancel.id='cancel-photo-change';cancel.type='button';
  Object.assign(cancel.style,{margin:'10px auto 0'});
  cancel.onclick=()=>{if(!busy){clearPhoto();message('photo-msg','');renderPassForm();updateVerify()}};
  const cancelRow=el('div');cancelRow.append(cancel);$('photo-preview').append(cancelRow);
 }
 $('change-paid-photo').hidden=!!previous||!reuse||(!accountMode&&paidCredits()===0);
 $('cancel-photo-change').hidden=!replacing;
 $('paid-photo').hidden=!reuse||replacing;
 $('photo-guidance').textContent=previous?(hasResult?'You have already tried this outfit. Here is your saved result.':pending.has(previous.state)?'Your try-on is being created. View its progress in your library.':'A try-on for this outfit already exists in your library.'):replacing?'Your new photo will be checked before the try-on. Your remaining credits and previous results are kept.':reuse?'Use your saved photo or change it for this try-on.':'For best results, upload a clear, full-length photo of yourself, facing the camera in good lighting.';
 $('photo-title').textContent=previous?'Your try-on':reuse?'Your photo':'Upload your photo';
 $('consent-area').hidden=reuse&&!replacing;
 $('upload-placeholder').hidden=reuse||!!photo;
 $('photo-preview').hidden=!photo;
 const exhausted=accountMode?accountHadPass&&paidCredits()===0:reuse&&paidCredits()===0;
 arrangeCreditPanel(exhausted);
 $('pass-price').textContent=exhausted?'0 try-ons left':reuse?paidCredits()+' left':'£1.99';
 $('pass-description').textContent=exhausted?'All 3 try-ons used':reuse?'Pass paid · '+(3-paidCredits())+' of 3 used':'3 virtual try-ons';
 const remaining=paidCredits(),repeat=reuse&&[...selected.keys()].some(key=>usedKeys().has(key));
 $('verify-photo').textContent=reuse&&remaining===0?'Buy 3 more try-ons — £1.99':reuse?(repeat?'Try again':'Try it on')+' — '+remaining+' try-on'+(remaining===1?'':'s')+' left':'Try it on — £1.99';
 $('payment-note').textContent=reuse&&remaining===0?'All 3 try-ons used. Your existing try-ons stay in your library.':reuse?(repeat?'Trying this garment again uses one of your remaining credits.':'Use your remaining try-ons within your 24-hour session.'):'One payment for 3 try-ons. Your photo is checked before payment.';
 if(accountMode){
  const remaining=paidCredits();
  $('pass-price').textContent=remaining>0?remaining+' try-on'+(remaining===1?'':'s')+' left':exhausted?'0 try-ons left':'£1.99';
  $('pass-description').textContent=remaining>0?'Available in your account · No payment needed':exhausted?'Buy 3 more for £1.99':'3 virtual try-ons';
  $('verify-photo').textContent=remaining>0?(repeat?'Try again':'Try it on')+' — '+remaining+' try-on'+(remaining===1?'':'s')+' left':exhausted?'Buy 3 more try-ons — £1.99':'Try it on — £1.99';
  $('payment-note').textContent=remaining>0?(repeat?'Trying the same garment again uses one available credit.':'No further payment. Unused credits stay in your account.'):'One payment for 3 try-ons. Unused credits stay in your account.';
  if(accountBalance===null){$('verify-photo').textContent='Checking your credits…';$('pass-price').textContent='—'}
 }
 $('view-paid-results').hidden=mode!=='live';
 $('view-paid-results').textContent='View my try-ons';
 if(reuse){
  const q=new URLSearchParams({brand,op:'source'});if(room)q.set('room',room);
  const url=hasResult?resultLink(previous.resultUrl)+'&v='+previous.attempts:'/api/my-look?'+q.toString()+'&v='+session.jobs.length;
  const img=$('paid-photo-img');
  if(img.getAttribute('src')!==url)img.src=url;
  img.alt=hasResult?'Your saved virtual try-on':'Your previously uploaded photo';
  const caption=$('paid-photo').querySelector('small');if(caption)caption.textContent=hasResult?'Your saved try-on':'Your saved photo';
 }else $('paid-photo-img').removeAttribute('src');
}
function updateVerify(){
 const validPhoto=!!photo&&$('adult').checked&&$('consent').checked&&$('preview').width>=400&&$('preview').height>=400;
 const allowed=usingCredit()?selected.size<=paidCredits()&&paidCredits()>0&&(!photo||validPhoto):validPhoto;
 if(accountMode){
  const valid=usingCredit()&&reusablePhoto()?(!photo||validPhoto):validPhoto;
  $('verify-photo').disabled=busy||!accountSignedIn||accountBalance===null||!selected.size||selected.size>selectionLimit()||!valid;
 }else $('verify-photo').disabled=busy||!mode||(!(usingCredit()&&paidCredits()===0)&&(!selected.size||!allowed));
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
 if(usingCredit()){$('adult').checked=false;$('consent').checked=false;renderPassForm()}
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
 rememberSession(session);
 reuseSelection=false;
 stage('checkout');const items=session?session.jobs.map(j=>j.product):getSelected();
 drawSummary($('checkout-looks'),items);$('checkout-quantity').textContent=items.length;
 message('checkout-message',mode==='demo'?t("Photo prête pour la démonstration. Aucun paiement réel ni contrôle IA ne sera effectué.","Photo ready for the demo. No real payment or AI check will take place."):session.check?.message||t("Votre photo a passé la vérification initiale.","Your photo passed the initial check."));
 if(compact&&mode==='live'){
  if(!$('view-checkout-library')){
   const link=libraryAnchor('View my try-ons','secondary full mylook-library-button');link.id='view-checkout-library';
   $('check-payment').after(link);
  }
  $('view-checkout-library').href=libraryUrl();
  const awaiting=isPendingPayment(session);
  message('checkout-message',session?.state==='checkout_creating'
   ?'Preparing secure checkout. Please wait.'
   :awaiting?'Already paid? Check your payment below. Your try-ons will start automatically once Shopify confirms. Do not pay again.'
   :'Your photo is checked. We will check your existing credits before opening Shopify checkout.');
  const title=$('checkout-stage').querySelector('h2');
  if(title)title.textContent=awaiting?'Check your payment':'Secure payment';
 }
 $('pay').textContent=mode==='demo'?t("Simuler le pass (0 €)","Simulate pass (£0)"):compact?'Continue to payment ↗':t("Préparer mon paiement Shopify ↗","Prepare my Shopify checkout ↗");
 $('payment-url').hidden=!session?.checkoutUrl;$('check-payment').hidden=!session?.checkoutUrl;$('pay').hidden=!!session?.checkoutUrl||session?.state==='checkout_creating';
 if(compact&&mode==='live'){
  $('check-payment').hidden=!isPendingPayment(session);
  $('reset-checkout').hidden=accountMode||isPendingPayment(session);
  $('check-payment').className='primary full';$('check-payment').textContent='Check my payment';
  $('payment-url').className='secondary full';
  $('payment-url').textContent='Continue to Shopify checkout if unpaid ↗';
  if($('view-checkout-library'))$('payment-url').after($('check-payment'),$('view-checkout-library'));
  // Keep the check action first on already-created checkouts.
  $('payment-url').before($('check-payment'));
 }
 if(accountMode){
  const positive=paidCredits()>0;
  if(positive){
   $('pay').textContent='Use my '+paidCredits()+' remaining try-on'+(paidCredits()===1?'':'s');
   $('payment-url').hidden=true;
   message('checkout-message',isPendingPayment(session)?'You have credits in your account. Do not pay again. Check this payment or go back to the selected garment.':'Your photo is ready. Use your existing credits — no additional payment.');
  }
  if(!$('account-checkout-back')){
   const back=el('button','secondary full','Back to selected garment');back.type='button';back.id='account-checkout-back';
   back.onclick=()=>{if(busy)return;newAccountRoom();clearPhoto();location.assign(new URL(location.pathname+'?variant='+encodeURIComponent(requestedProduct()?.id?.split('/').pop()||''),location.origin).href)};
   $('view-checkout-library').after(back);
  }
  $('account-checkout-back').hidden=!positive||!isPendingPayment(session)||!requestedProduct();
 }
 if(session?.checkoutUrl){$('payment-url').href=session.checkoutUrl;startLoop()}else if(session?.state==='checkout_creating')startLoop();
 scrollStudio();
}
function checkoutWindow(){
 // Open in the click gesture, before async verification, so popup blockers
 // do not force a second click. Keep My Look open for automatic polling.
 try{
  const w=window.open('about:blank','_blank');
  if(w){
   try{w.opener=null;w.document.title='My Look — Preparing checkout';
    w.document.body.textContent='Checking your photo and preparing secure Shopify checkout…';}catch{}
  }
  return w;
 }catch{return null}
}
async function goCheckout(tab){
 if(!accountMode&&compact&&mode==='live'&&await recoverPaidPass())return false;
 let r;
 try{r=await api('checkout',{});}
 catch(e){if(compact&&mode==='live'&&await recoverPaidPass())return false;throw e;}
 if(accountMode&&r.session?.state==='paid'){acceptSession(r.session);scrollStudio();return false;}
 if(!r.checkoutUrl)throw new Error('The payment link could not be verified.');
 session.checkoutUrl=r.checkoutUrl;session.state='checkout';
 showCheckout();
 if(tab&&!tab.closed){tab.location.replace(r.checkoutUrl);return true}
 // If a browser blocked the tab, showCheckout supplies a direct payment link.
 return false;
}
function beginCreditSelection(){
 if(!requestedProduct()||session?.state!=='paid'||!session.hasPhoto)return;
 if(accountMode&&!reusablePhoto()){newAccountRoom();clearPhoto();initialiseCompactSelection();stage('select');drawProducts();scrollStudio();return;}
 clearPhoto();
 reuseSelection=true;
 adoptRoom(room,true);
 initialiseCompactSelection();
 stage('select');
 drawProducts();
 scrollStudio();
}
function resultLink(value,scope=room){
 const url=new URL(value,location.origin);
 // Private result endpoints must use the current room cookie.
 if(url.origin===location.origin&&url.pathname==='/api/my-look'){
  if(scope)url.searchParams.set('room',scope);else url.searchParams.delete('room');
 }
 return url.href;
}
// Share an actual image file, never a private result URL or session token.
// Native file sharing is available on some mobile/desktop browsers. The
// download-and-attach links are always available as the fallback.
function resultShare(job,scope=room){
 const details=el('details','result-share');
 details.append(el('summary','','Share photo'));
 const panel=el('div','result-share-panel');
 const filename='my-look-'+String(job.id).replace(/[^a-zA-Z0-9_-]/g,'').slice(0,40)+'.jpg';
 const url=resultLink(job.resultUrl,scope);
 const nativeAvailable=typeof navigator!=='undefined'&&typeof navigator.share==='function'&&typeof File==='function';
 if(nativeAvailable){
  const share=el('button','secondary full result-native-share','Share image…');share.type='button';
  share.disabled=true;
  const status=el('p','fine result-share-status','Preparing photo…');status.setAttribute('role','status');
  let file=null,loading=false;
  details.addEventListener('toggle',async()=>{
   if(!details.open||file||loading)return;
   loading=true;share.disabled=true;status.textContent='Preparing photo…';
   try{
    const response=await fetch(url,{credentials:'same-origin',cache:'no-store'});
    if(!response.ok)throw new Error('Photo is unavailable.');
    const blob=await response.blob();
    if(!blob.type.startsWith('image/'))throw new Error('Photo is unavailable.');
    const next=new File([blob],filename,{type:blob.type});
    if(typeof navigator.canShare==='function'&&!navigator.canShare({files:[next]})){
     share.hidden=true;status.textContent='Use the download and app links below.';return;
    }
    file=next;share.disabled=false;status.textContent='Choose WhatsApp, email, Instagram or another available app.';
   }catch{status.textContent='Could not prepare sharing. Download the photo instead.'}
   finally{loading=false}
  });
  share.onclick=async()=>{
   if(!file||share.disabled)return;
   try{await navigator.share({files:[file],title:'My Look — Essex Couture'});}
   catch(e){if(e?.name!=='AbortError')status.textContent='Sharing is unavailable. Download the photo and attach it manually.'}
  };
  panel.append(share,status);
 }
 const instruction=el('p','fine','To share manually, download the photo, then attach it in your preferred app.');
 const download=el('a','secondary full result-share-download','Download photo to share');
 download.href=url;download.download=filename;
 const links=el('div','result-share-links');
 const text='My virtual try-on from Essex Couture';
 const email=el('a','text-button','Email');email.href='mailto:?subject='+encodeURIComponent(text)+'&body='+encodeURIComponent('See my virtual try-on from Essex Couture! (Attach the downloaded photo.)');
 const whatsapp=el('a','text-button','WhatsApp');whatsapp.href='https://wa.me/?text='+encodeURIComponent(text);whatsapp.target='_blank';whatsapp.rel='noopener noreferrer';
 const instagram=el('a','text-button','Instagram');instagram.href='https://www.instagram.com/';instagram.target='_blank';instagram.rel='noopener noreferrer';
 links.append(email,whatsapp,instagram);
 panel.append(instruction,download,links);details.append(panel);
 return details;
}
function toggleBasketProduct(p){
 if(busy||products.find(v=>v.id===p.id)?.availableForSale===false)return;
 if(basket.has(p.id))basket.delete(p.id);
 else{
  // The Shopify cart accepts only one size per look; repeated previews
  // of the same variant must not add the same item twice.
  for(const j of session?.jobs||[])if(j.product.lookKey===p.lookKey)basket.delete(j.product.id);
  basket.add(p.id);
 }
 updateBuy();
}
function drawResults(){
 rememberSession(session);
 reuseSelection=false;
 if(compact)adoptRoom(room,false,true);
 stage('results');
 if(compact&&$('result-pass')){
  const credits=paidCredits();
  $('result-pass').hidden=mode!=='live';
  $('result-pass').classList.toggle('mylook-exhausted-result',credits===0);
  $('result-credit-text').textContent=credits===0?'0 try-ons left':(session.jobs.length)+' of 3 try-ons used';
  $('result-credit-count').textContent=credits?credits+' remaining · £1.99 already paid':'All 3 try-ons used';
  if(accountMode){
   $('result-credit-text').textContent=credits+' try-on'+(credits===1?'':'s')+' left';
   $('result-credit-count').textContent=credits?'Available in your account · No payment needed':'No credits remaining';
   $('reset-results').hidden=true;
  }
  $('browse-more').href=$('shop-link').href;
  $('browse-more').textContent='Back to shop ↗';
  const current=requestedProduct(),used=usedKeys();
  $('try-more-colours').textContent='Back to selected product';
  $('try-more-colours').hidden=accountMode?!current:!(current&&session.hasPhoto&&credits>0);
  if(!$('buy-more-tryons')){
   const more=el('button','primary','Buy 3 more try-ons — £1.99');more.id='buy-more-tryons';more.type='button';more.onclick=beginNewPass;
   $('try-more-colours').parentElement.prepend(more);
  }
  $('buy-more-tryons').hidden=mode!=='live'||credits>0;
  if(!$('view-all-results')){
   const link=libraryAnchor('View my try-ons','secondary full mylook-library-button');link.id='view-all-results';
   $('buy-more-tryons').after(link);
  }
  $('view-all-results').href=libraryUrl();
  $('browse-more').hidden=!accountMode&&credits===0;
  $('view-all-results').hidden=mode!=='live';
 }
 const root=$('results');root.replaceChildren();
 for(const job of session.jobs){
  const p=job.product;const card=el('article','result-card');const visual=el('div','result-placeholder');
  if(mode==='demo'){visual.append(image(p,'result'));visual.append(el('span','demo-mark',t("Exemple · mannequin fictive","Example · fictional model")))}
  else if(pending.has(job.state))visual.append(drawLookProgress(job,visual));
  else if(job.resultUrl){
   const img=el('img');img.src=resultLink(job.resultUrl)+'&v='+job.attempts;img.alt=t("Essayage virtuel de ","Virtual try-on of ")+p.title;
   if(compact){
    const preview=el('button','result-preview-button');preview.type='button';preview.setAttribute('aria-label','Enlarge your try-on of '+p.title);
    const zoom=el('span','colour-zoom-icon','↗');zoom.setAttribute('aria-hidden','true');
    preview.append(img,zoom);preview.onclick=()=>openProductPhoto({...p,image:img.src,demoIndex:undefined},'result');visual.append(preview);
   }else visual.append(img);
  }
  else visual.append(el('span','',t("Rendu indisponible","Preview unavailable")));
  showLookComplete(visual,job);
  const body=el('div','card-body');body.append(el('h3','',p.title),el('p','muted',[p.color,p.size,money(p.price)].filter(Boolean).join(' · ')));
  const detail=el('p','fine',job.message||'');body.append(detail);
  if(job.state==='completed'){
   if(compact){
    const add=el('button','primary full result-basket-button');add.type='button';add.setAttribute('data-basket-id',p.id);add.onclick=()=>toggleBasketProduct(p);
    body.append(add);
   }
   if(mode==='live'&&job.resultUrl){
    const actions=el('div','result-actions');const download=el('a','text-button',t("Télécharger","Download"));download.href=resultLink(job.resultUrl);download.download='my-look.jpg';
    const product=el('a','text-button',t("Voir le vêtement ↗","View garment ↗"));product.href=p.productUrl;product.target='_blank';product.rel='noopener';actions.append(download,product);body.append(actions);
    if(compact)body.append(resultShare(job));
    else if(job.attempts===1){const redo=el('button','secondary full',t("Améliorer une fois ce rendu","Improve this result once"));redo.onclick=()=>run(redo,async()=>{session=(await api('redo',{jobId:job.id})).session;drawResults();startLoop()},'results-notice');body.append(redo)}
   }
   if(!compact){
    const label=el('label','basket-check');const checkbox=el('input');checkbox.type='checkbox';checkbox.checked=basket.has(p.id);checkbox.onchange=()=>{if(checkbox.checked)basket.add(p.id);else basket.delete(p.id);updateBuy()};label.append(checkbox,el('span','',t("Ajouter à mon panier","Add to my basket")));body.append(label);
   }
  }
  card.append(visual,body);root.append(card);
 }
 message('results-notice',mode==='demo'?t("Ces exemples sont des photos fictives, et non des transformations de votre photo.","These are fictional sample photos, not transformations of your photo."):session.jobs.some(j=>['failed','unknown'].includes(j.state))?t("Un rendu nécessite notre aide. Contactez la boutique avec votre confirmation de paiement.","A result needs our help. Contact the shop with your payment confirmation."):t("Les essayages sont des aperçus visuels. La taille et la coupe réelles peuvent différer.","Try-ons are visual previews. Actual size and fit may differ."));
 updateBuy();
}
let allLibraryRoot=null;
const librarySelections=new Map();
let allLibraryTimer=null,allLibraryPollRunning=false,allLibraryCursor=null;
let allLibrarySignature='',allLibraryVersion=0;
function libraryStateSignature(passes){
 return JSON.stringify([accountMode?accountBalance:null,passes.map(p=>[p.room,p.session?.state,p.session?.creditsRemaining,
  (p.session?.jobs||[]).map(j=>[j.id,j.state,j.attempts,j.resultUrl,j.message])])]);
}
function scheduleLibraryPoll(){
 if(allLibraryTimer!==null||allLibraryPollRunning)return;
 allLibraryTimer=setTimeout(pollAllLibrary,8000);
}
async function pollAllLibrary(){
 allLibraryTimer=null;
 if(!allLibraryView()||mode!=='live'||allLibraryPollRunning)return;
 allLibraryPollRunning=true;
 let again=true;
 try{
  const {passes}=await api('passes',undefined,null);
  if(!Array.isArray(passes))throw new Error('Could not refresh try-ons');
  const paid=passes.filter(p=>p.session?.brand===brand&&p.session.state==='paid'&&Date.parse(p.session.expiresAt)>Date.now()&&(p.room==null||ROOM_ID.test(p.room)));
  const queue=paid.flatMap(p=>(p.session.jobs||[]).filter(j=>pending.has(j.state)).map(job=>({pass:p,job})));
  if(queue.length){
   const waiting=queue.find(x=>x.job.state==='waiting');
   const index=queue.findIndex(x=>x.job.id===allLibraryCursor);
   const target=waiting||queue[(index+1)%queue.length];
   allLibraryCursor=target.job.id;
   const fresh=(await api('advance',{jobId:target.job.id},target.pass.room||null)).session;
   if(fresh?.brand===brand)target.pass.session=fresh;
  }
  progressTransportError=false;
  if(libraryStateSignature(passes)!==allLibrarySignature)await showAllLibrary(true,passes);
  again=passes.some(p=>p.session?.brand===brand&&p.session.state==='paid'&&p.session.jobs?.some(j=>pending.has(j.state)));
 }catch(e){
  progressTransportError=transientPollError(e);
  again=progressTransportError;
  if(!again&&allLibraryRoot)allLibraryRoot.append(el('p','error-notice',e.message||'Could not refresh your try-ons. Please refresh the library.'));
 }finally{
  allLibraryPollRunning=false;
  if(again)scheduleLibraryPoll();
 }
}
async function showAllLibrary(quiet=false,preloaded=null){
 if(!compact||mode!=='live')return;
 const version=++allLibraryVersion;
 $('studio').hidden=true;
 renderHistory();
 if(!allLibraryRoot){
  allLibraryRoot=el('section','mylook-all-library');
  allLibraryRoot.id='all-tryon-library';
  $('app').append(allLibraryRoot);
 }
 const header=el('div','mylook-library-header');
 const heading=el('div');
 heading.append(el('h1','','My try-on library'),el('p','','Your saved virtual try-ons, all in one place.'));
 const refresh=el('button','secondary','Refresh library');refresh.type='button';refresh.disabled=true;
 refresh.onclick=()=>showAllLibrary();
 header.append(heading,refresh);
 if(!quiet)allLibraryRoot.replaceChildren(header,el('p','loading-box','Loading your try-ons…'));
 try{
  const passes=preloaded||(await api('passes',undefined,null)).passes;
  if(version!==allLibraryVersion)return;
  if(!Array.isArray(passes))throw new Error('Could not load your try-on library.');
  allLibrarySignature=libraryStateSignature(passes);
  const valid=Array.isArray(passes)?passes.filter(p=>p?.session?.brand===brand&&Date.parse(p.session.expiresAt)>Date.now()&&(p.room===null||p.room===undefined||ROOM_ID.test(p.room))):[];
  const paid=valid.filter(p=>p.session.state==='paid');
  const libraryVariantIds=[...new Set(paid.flatMap(p=>(p.session.jobs||[]).map(j=>j.product?.id).filter(id=>typeof id==='string'&&/^gid:\/\/shopify\/ProductVariant\/\d{1,20}$/.test(id))))];
  if(isUK&&libraryVariantIds.length&&!quiet){
   const found=new Map(products.map(p=>[p.id,p]));
   for(let i=0;i<libraryVariantIds.length;i+=20){
    try{
     const catalogue=await api('catalog',undefined,null,libraryVariantIds.slice(i,i+20));
     for(const item of catalogue.products)found.set(item.id,item);
    }catch{}
   }
   if(version!==allLibraryVersion)return;
   products=[...found.values()];
  }
  if(paid.some(p=>p.session.jobs?.some(j=>pending.has(j.state))))scheduleLibraryPoll();
  const active=paid.find(p=>accountMode?reusablePhoto(p.session)&&paidCredits()>0:paidCredits(p.session)>0);
  const waiting=valid.find(p=>['approved','checkout','checkout_creating'].includes(p.session.state));
  const count=paid.reduce((n,p)=>n+(p.session.jobs||[]).filter(j=>j.resultUrl).length,0);
  heading.lastChild.textContent=count?count+' saved try-on'+(count===1?'':'s')+' · Available until your sessions expire.':'Your saved try-ons will appear here.';
  if(accountMode&&paid.length)accountHadPass=true;
  const controls=el('div','mylook-library-controls');
  if(accountMode){
   const credits=paidCredits();
   controls.append(el('strong','',credits+' try-on'+(credits===1?'':'s')+' left'),el('p','',credits?'Credits stay in your account even after your photos expire.':'No credits remaining'));
   if(credits===0&&waiting&&isPendingPayment(waiting.session)){
    controls.append(el('p','','Already paid? Check your pending payment before buying again.'));
    const link=el('a','primary full','Check my payment');link.href=passPage(waiting);controls.append(link);
   }else if(credits>0){
    const link=el('a','primary full','Use my remaining try-ons');
    link.href=requestedProduct()?(active?passPage(active):libraryReturnUrl()):$('shop-link').href;
    controls.append(link);
   }else{
    const more=el('button','primary full mylook-library-buy','Buy 3 more try-ons — £1.99');more.type='button';more.onclick=()=>purchaseNewPass(paid[0]);controls.append(more);
   }
  }else if(active){
   controls.append(el('strong','',paidCredits(active.session)+' try-on'+(paidCredits(active.session)===1?'':'s')+' left'),el('p','','Your £1.99 pass is already paid.'));
   const link=el('a','primary full','Use my remaining try-ons');link.href=passPage(active);controls.append(link);
  }else if(waiting){
   controls.append(el('strong','','Payment awaiting confirmation'),el('p','','Already paid? Check your payment. Do not pay a second time.'));
   const link=el('a','primary full','Check my payment');link.href=passPage(waiting);controls.append(link);
  }else if(paid.length){
   controls.append(el('strong','','0 try-ons left'),el('p','','All 3 try-ons used'));
   const more=el('button','primary full mylook-library-buy','Buy 3 more try-ons — £1.99');more.type='button';more.onclick=()=>purchaseNewPass(paid[0]);controls.append(more);
  }else{
   const link=el('a','primary full','Choose a product');link.href=$('shop-link').href;controls.append(link);
  }
  const back=el('a','secondary full','Back to fitting room');back.href=libraryReturnUrl();controls.append(back);
  allLibraryRoot.replaceChildren(header,controls);
  if(!paid.length){
   allLibraryRoot.append(el('p','loading-box',accountMode?'No saved try-ons in your account. Photos expire after 48 hours; unused credits are kept.':'No saved try-ons are available in this browser. Photos expire after 24 hours.'));
   return;
  }
  for(const pass of paid){
   const jobs=Array.isArray(pass.session.jobs)?pass.session.jobs:[];
   if(!jobs.length)continue;
   const scope=pass.room||null,key=scope||'legacy';
   let chosen=librarySelections.get(key);
   if(!chosen){chosen=new Set();librarySelections.set(key,chosen)}
   const group=el('section','mylook-library-group');
   const stamp=new Date(accountMode?pass.session.createdAt:Date.parse(pass.session.expiresAt)-24*60*60*1000);
   const date=Number.isFinite(stamp.getTime())?stamp.toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}):'';
   group.append(el('h2','',date?'Try-ons · '+date:'Saved try-ons'));
   const grid=el('div','result-grid');
   const action=el('div','bottom-action');
   const summary=el('div');
   const label=el('strong','','Your basket');summary.append(label);
   const buy=el('button','primary','View my basket ↗');buy.type='button';
   const status=el('p','fine');status.setAttribute('role','status');
   let buying=false;
   const cards=[];
   function updateGroup(){
    for(const id of chosen){
     const j=jobs.find(j=>j.product.id===id&&j.state==='completed'&&j.resultUrl);
     if(!j||products.find(p=>p.id===id)?.availableForSale===false)chosen.delete(id);
    }
    label.textContent=chosen.size?chosen.size+' garment'+(chosen.size===1?'':'s')+' selected':'Your basket';
    buy.disabled=buying||chosen.size===0;
    for(const {button,p} of cards){
     const sold=products.find(v=>v.id===p.id)?.availableForSale===false;
     button.disabled=buying||sold;
     button.setAttribute('aria-pressed',String(chosen.has(p.id)));
     button.textContent=sold?'Sold out':chosen.has(p.id)?'✓ Selected · Remove':'Add to my basket';
    }
   }
   for(const job of jobs){
    const p=job.product;
    if(!p)continue;
    const card=el('article','result-card');
    const visual=el('div','result-placeholder');
    if(pending.has(job.state))visual.append(drawLookProgress(job,visual));
    else if(job.resultUrl){
     const url=resultLink(job.resultUrl,scope);
     const img=el('img');img.src=url;img.alt='Virtual try-on of '+p.title;img.loading='lazy';
     const preview=el('button','result-preview-button');preview.type='button';preview.setAttribute('aria-label','Enlarge your try-on of '+p.title);
     const zoom=el('span','colour-zoom-icon','↗');zoom.setAttribute('aria-hidden','true');
     preview.append(img,zoom);preview.onclick=()=>openProductPhoto({...p,image:url,demoIndex:undefined},'result');visual.append(preview);
    }else visual.append(el('span','','Preview unavailable'));
    showLookComplete(visual,job);
    const body=el('div','card-body');body.append(el('h3','',p.title),el('p','muted',[p.color,p.size,money(p.price)].filter(Boolean).join(' · ')));
    if(job.state==='completed'&&job.resultUrl){
     const add=el('button','primary full result-basket-button','Add to my basket');add.type='button';
     add.onclick=()=>{
      if(buying||products.find(v=>v.id===p.id)?.availableForSale===false)return;
      if(chosen.has(p.id))chosen.delete(p.id);
      else{for(const j of jobs)if(j.product.lookKey===p.lookKey)chosen.delete(j.product.id);chosen.add(p.id)}
      updateGroup();
     };
     cards.push({button:add,p});body.append(add);
     const links=el('div','result-actions');
     const download=el('a','text-button','Download');download.href=resultLink(job.resultUrl,scope);download.download='my-look.jpg';
     const garment=el('a','text-button','View garment ↗');garment.href=p.productUrl;garment.target='_blank';garment.rel='noopener';
     links.append(download,garment);body.append(links,resultShare(job,scope));
    }else if(pending.has(job.state)){
     const continueLink=el('a','secondary full','Open this try-on');continueLink.href=passPage(pass,true);body.append(continueLink);
    }else if(job.message)body.append(el('p','fine',job.message));
    card.append(visual,body);grid.append(card);
   }
   buy.onclick=async()=>{
    if(buying||!chosen.size)return;
    buying=true;status.textContent='Preparing your basket…';updateGroup();
    try{const r=await api('buy',{variantIds:[...chosen]},scope);location.assign(r.checkoutUrl)}
    catch(e){status.textContent=e.message||'Could not open your basket.'}
    finally{buying=false;updateGroup()}
   };
   action.append(summary,buy);
   group.append(grid);
   if(cards.length)group.append(action,status);
   allLibraryRoot.append(group);
   updateGroup();
  }
  allLibraryRoot.append(el('p','fine',accountMode?'Virtual previews only. Actual size and fit may differ. Photos are kept in your account for up to 48 hours from the original upload.':'Virtual previews only. Actual size and fit may differ. Photos are available in this browser until your sessions expire.'));
 }catch(e){
  if(version===allLibraryVersion)allLibraryRoot.replaceChildren(header,el('p','error-notice',e.message||'Could not load your library. Please try again.'));
 }finally{refresh.disabled=false}
}
function updateBuy(){
 if(compact)for(const id of basket)if(products.find(p=>p.id===id)?.availableForSale===false)basket.delete(id);
 $('buy').disabled=busy||!basket.size;
 $('basket-summary').textContent=basket.size?basket.size+t(" vêtement(s) choisi(s)"," garment(s) selected"):t("Votre sélection boutique","Your shopping selection");
 if(compact){
  for(const button of $('results').querySelectorAll('.result-basket-button')){
   const selected=basket.has(button.getAttribute('data-basket-id'));
   button.setAttribute('aria-pressed',String(selected));
   const soldOut=products.find(v=>v.id===button.getAttribute('data-basket-id'))?.availableForSale===false;
   button.disabled=busy||soldOut;
   button.textContent=soldOut?'Sold out':selected?'✓ Selected for basket · Remove':'Add to my basket';
  }
 }
}
function acceptSession(s){
 if(s&&s.brand!==brand)throw new Error(t('Boutique incorrecte.','Incorrect store.'));
 session=s;
 if(!s)return;
 if(accountMode){
  if(s.accountCredits!==true||!ROOM_ID.test(s.room||''))throw new Error('Could not verify your account session.');
  setAccountBalance(s.creditsRemaining);
  if(s.room!==room)adoptRoom(s.room,false,s.state==='paid');
  basket.clear();
 }
 if(s.state==='paid'){drawResults();startLoop()}
 else if(['approved','checkout','checkout_creating'].includes(s.state))showCheckout();
}
async function startLoop(){
 if(loopRunning||mode!=='live')return;
 loopRunning=true;
 let failures=0,lastJob=null,reconnectMessage=null;
 try{
  while(session&&['checkout_creating','checkout','paid'].includes(session.state)){
   await new Promise(r=>setTimeout(r,failures?Math.min(30000,7000*2**Math.min(failures,3)):7000));if(!session||busy)continue;
   try{
    const scope=room;
    let next=(await api('session',undefined,scope)).session;
    if(scope!==room)continue;
    if(!accountMode&&compact&&isPendingPayment(next)&&await recoverPaidPass())continue;
    if(scope!==room)continue;
    if(!next){session=null;message('global-notice',(accountMode?"Your photos have expired. Your unused credits remain in your account. Return to your selected garment to upload another photo.":t("La session a expiré. Contactez la boutique si vous avez payé.","Your session has expired. Contact the shop if you paid.")));break}
    if(next.brand!==brand)throw new Error(t('Boutique incorrecte.','Incorrect store.'));
    if(next.state==='paid'){
     const jobs=next.jobs.filter(j=>pending.has(j.state));
     if(jobs.length&&!busy){
      const target=nextPendingJob(jobs,lastJob);
      lastJob=target.id;
      next=(await api('advance',{jobId:target.id},scope)).session;
     }
     failures=0;progressTransportError=false;
     if(reconnectMessage&&$('global-notice').textContent===reconnectMessage)message('global-notice','');
     reconnectMessage=null;
     if(scope!==room)continue;
     session=next;
     // An old generation may finish in the background. Don't interrupt
     // someone who is selecting another item on their same paid pass.
     if(!reuseSelection)drawResults();
     else {drawProducts();updateVerify()}
     if(!next.jobs.some(j=>pending.has(j.state)))break;
    }else{session=next;if(next.state==='approved'){showCheckout();break}if(!['checkout_creating','checkout'].includes(next.state))break;if(next.state==='checkout'&&$('payment-url').hidden)showCheckout()}
   }catch(e){
    if(session?.state==='paid'&&transientPollError(e)){
     failures++;progressTransportError=true;
     reconnectMessage=t("Connexion temporairement interrompue. Nous vérifions à nouveau vos essayages automatiquement.","Temporary connection issue. Automatically checking your try-ons again.");
     message('global-notice',reconnectMessage);
     continue;
    }
    message('global-notice',e.message+t(" Les résultats déjà obtenus restent disponibles. Réessayez avec Actualiser."," Your existing results remain available. Try Refresh."));
    break;
   }
  }
 }finally{loopRunning=false;progressTransportError=false}
}
async function reset(button){
 if(mode==='live'&&session&&!confirm(t("Supprimer les photos et la séance ? Cette action ne déclenche pas de remboursement automatique.","Delete photos and session? This does not automatically issue a refund.")))return;
 await run(button,async()=>{if(mode==='live'&&session){await api('delete',{});forgetSession()}session=null;reuseSelection=false;pendingTryRequest=null;demoPaid=false;basket.clear();selected.clear();clearPhoto();if(compact){adoptRoom(room,false);initialiseCompactSelection()}stage('select');drawProducts();scrollStudio()});
}
if($('begin'))$('begin').onclick=scrollStudio;
if($('search'))$('search').oninput=drawProducts;
if($('to-photo'))$('to-photo').onclick=()=>{drawSummary($('look-summary'),getSelected());stage('photo');scrollStudio()};
if($('back-to-looks'))$('back-to-looks').onclick=()=>{stage('select');scrollStudio()};
$('choose-file').onclick=$('replace-file').onclick=()=>{if(!busy)$('photo-file').click()};
$('photo-file').onchange=async()=>{message('photo-msg','');try{await localPhoto($('photo-file').files[0])}catch(e){message('photo-msg',e.message||t("Format non reconnu. Essayez JPG, PNG ou WebP.","Unrecognised format. Try JPG, PNG or WebP."))}};
for(const id of ['crop','zoom','pan-x','pan-y'])$(id).oninput=renderPhoto;
$('consent').onchange=$('adult').onchange=updateVerify;
$('verify-photo').onclick=()=>{
 if(busy||$('verify-photo').disabled)return;
 if(accountMode){
  const buyMore=paidCredits()===0;
  const saved=usingCredit();
  const tab=buyMore?checkoutWindow():null;
  let navigated=false;
  return run($('verify-photo'),async()=>{
   try{
    await accountStatus();
    if(!accountSignedIn){accountSignInRequired();return;}
    if(!buyMore&&paidCredits()===0)throw new Error('Your credits were used in another device. No payment has been opened. Please refresh to buy more.');
    if(!selected.size||selected.size>selectionLimit())throw new Error('Select within your available try-ons.');
    const variantIds=[...selected.values()];
    const replacement=photo?encodedPhoto():null;
    const validPhoto=!!replacement&&$('adult').checked&&$('consent').checked;
    if(!saved&&!validPhoto||replacement&&!validPhoto)throw new Error('Upload your photo and confirm both statements.');
    if(saved&&!replacement&&!reusablePhoto())throw new Error('Your saved photo has expired or will expire soon. Choose a new photo.');
    let result;
    if(saved){
     const signature=JSON.stringify([room,variantIds,replacement,buyMore]);
     if(pendingTryRequest?.signature!==signature)pendingTryRequest={signature,id:newRoomId()};
     if(replacement)message('photo-msg','Checking your new photo…');
     result=await api('add-looks',{variantIds,repeat:true,buyMore,requestId:pendingTryRequest.id,
      ...(replacement?{photo:replacement,adult:true,consent:true}:{})});
    }else{
     if(!room||session)newAccountRoom();
     message('photo-msg','Checking your photo…');
     result=await api('prepare',{adult:true,consent:true,buyMore,variantIds,photo:replacement});
    }
    if(result.accepted===false){message('photo-msg',result.message);return;}
    if(!result.session)throw new Error('Could not verify your fitting session. Refresh before trying again.');
    pendingTryRequest=null;clearPhoto();message('photo-msg','');reuseSelection=false;
    acceptSession(result.session);
    if(result.session.state!=='paid'&&buyMore){
     try{navigated=await goCheckout(tab)}catch(e){message('checkout-message',e.message);showCheckout();message('checkout-message',e.message)}
    }else if(result.session.state!=='paid'){
     // A positive-credit submission must not open a paid checkout.
     message('checkout-message','Your credits have changed. Check your balance before proceeding.');
    }
    scrollStudio();
   }catch(e){
    try{await accountStatus();if(accountSignedIn&&!$('select-stage').hidden)drawProducts()}catch{}
    throw e;
   }finally{if(tab&&!navigated&&!tab.closed)tab.close()}
  },'photo-msg');
 }
 if(usingCredit()&&paidCredits()===0){beginNewPass();return;}
 const credit=usingCredit();
 const tab=compact&&mode==='live'&&!credit?checkoutWindow():null;
 let navigated=false;
 return run($('verify-photo'),async()=>{
  try{
   if(credit){
    if(!selected.size||selected.size>paidCredits())throw new Error('Select within your remaining try-ons.');
    const variantIds=[...selected.values()];
    const replacement=photo?encodedPhoto():null;
    const signature=JSON.stringify([room,variantIds,replacement]);
    if(pendingTryRequest?.signature!==signature)pendingTryRequest={signature,id:newRoomId()};
    // A new intentional click can repeat an outfit. A retry after a lost
    // response reuses the action ID, so it cannot spend the same credit twice.
    if(replacement)message('photo-msg','Checking your new photo…');
    const result=await api('add-looks',{variantIds,repeat:true,requestId:pendingTryRequest.id,
      ...(replacement?{photo:replacement,adult:$('adult').checked,consent:$('consent').checked}:{})});
    if(result.accepted===false){message('photo-msg',result.message);return;}
    session=result.session;
    pendingTryRequest=null;
    clearPhoto();message('photo-msg','');
    reuseSelection=false;drawResults();startLoop();scrollStudio();return;
   }
   if(compact&&mode==='live'&&await recoverPaidPass()){
    message('global-notice','You already have a paid pass. Use your remaining try-ons — no new payment is required.');return;
   }
   if(!selected.size||!photo||!$('adult').checked||!$('consent').checked)throw new Error(t("Veuillez compléter votre sélection et votre photo.","Choose a colour, upload your photo and confirm the two statements."));
   if(mode==='demo'){showCheckout();return}
   message('photo-msg',t("Vérification en cours…","Checking your photo…"));
   let r;
   try{r=await api('prepare',{adult:true,consent:true,variantIds:[...selected.values()],photo:encodedPhoto()});}
   catch(e){if(compact&&mode==='live'&&await recoverPaidPass())return;throw e;}
   if(!r.accepted){message('photo-msg',r.message);return}
   clearPhoto();acceptSession(r.session);
   if(compact){
    try{navigated=await goCheckout(tab)}
    catch(e){message('checkout-message',e.message);$('pay').hidden=false}
   }
  }finally{if(tab&&!navigated&&!tab.closed)tab.close()}
 },'photo-msg');
};
$('pay').onclick=()=>{
 if(busy)return;
 const tab=compact&&mode==='live'&&(!accountMode||paidCredits()===0)?checkoutWindow():null;
 let navigated=false;
 return run($('pay'),async()=>{
  try{
   if(mode==='demo'){clearPhoto();demoPaid=true;session={state:'paid',jobs:getSelected().map((product,i)=>({id:'demo-'+i,product,state:'completed',attempts:2,message:t("Rendu fictif de démonstration","Fictional demo preview")}))};drawResults();scrollStudio();return}
   navigated=await goCheckout(tab);
  }finally{if(tab&&!navigated&&!tab.closed)tab.close()}
 },'checkout-message');
};
if(compact){
 $('payment-url').onclick=e=>{
  if(mode!=='live')return;
  e.preventDefault();if(busy)return;
  const tab=!accountMode||paidCredits()===0?checkoutWindow():null;let navigated=false;
  return run($('payment-url'),async()=>{
   try{navigated=await goCheckout(tab)}
   finally{if(tab&&!navigated&&!tab.closed)tab.close()}
  },'checkout-message');
 };
}
if($('try-more-colours'))$('try-more-colours').onclick=beginCreditSelection;
if($('view-paid-results'))$('view-paid-results').onclick=()=>{if(!busy)openLibrary()};
$('check-payment').onclick=()=>run($('check-payment'),async()=>{
 if(compact&&mode==='live'&&await recoverPaidPass()){scrollStudio();return;}
 const r=await api('session');
 if(!r.session)throw new Error(t("Session expirée. Contactez la boutique.","Session expired. Contact the shop with your payment confirmation."));
 if(r.session.state==='paid'){acceptSession(r.session);return;}
 session=r.session;
 if(compact){showCheckout();message('checkout-message','Shopify has not confirmed this payment yet. If you have already paid, do not pay again. Check again shortly or contact the shop.');}
 else{acceptSession(r.session);message('checkout-message',t("Paiement pas encore confirmé. Réessayez dans quelques instants.","Payment is not yet confirmed. Try again shortly."));}
},'checkout-message');
$('refresh-results').onclick=()=>run($('refresh-results'),async()=>{if(mode==='live'){const r=await api('session');if(!r.session)throw new Error(t("Session expirée.","Session expired."));acceptSession(r.session)}else if(demoPaid)drawResults()},'results-notice');
$('reset-checkout').onclick=()=>reset($('reset-checkout'));
$('reset-results').onclick=()=>reset($('reset-results'));
$('buy').onclick=()=>run($('buy'),async()=>{
 if(mode==='demo'){message('results-notice',t("Démonstration : aucun article réel n’a été ajouté au panier.","Demo: no real item was added to your basket."));return}
 const r=await api('buy',{variantIds:[...basket]});location.assign(r.checkoutUrl)
},'results-notice');
(async()=>{
 try{
  initialiseRoom();
  const c=await api('config');if(c.brand!==brand)throw new Error(t('Boutique incorrecte.','Incorrect store.'));mode=c.mode;
  $('shop-link').href=c.shopUrl;
  $('privacy-link').href=c.privacyUrl;
  $('support-link').href=c.supportUrl;
  $('demo-notice').hidden=mode!=='demo';
  installProgressStyles();
  if(compact)installLibraryStyles();
  accountMode=isUK&&mode==='live'&&c.accountCreditsEnabled===true;
  if(accountMode){
   if(!compact)throw new Error('Please refresh the updated Essex Couture fitting-room page.');
   await accountStatus();
   if(!accountSignedIn){
    accountSignInRequired(new URLSearchParams(location.search).get('auth_error')!=='1');
    return;
   }
   const currentUrl=new URL(location.href);
   currentUrl.searchParams.delete('auth_error');history.replaceState(history.state,'',currentUrl.href);
   installAccountControls();
   document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshAccountForm()});
  }
  if(compact&&mode==='live'&&allLibraryView()){
   try{products=(await api('catalog')).products}catch{}
   await showAllLibrary();
   return;
  }
  let prior=null;
  if(mode==='demo')products=samples;
  else {
   prior=(await api('session')).session;
   products=(await api('catalog')).products;
   if(compact&&!libraryView()&&requestedProduct()){
    const pass=choosePass(await discoverPasses(),prior,room,newPassView());
    if(pass){
     freshNavigation=true;adoptRoom(pass.room,false);prior=pass.session;
     if(prior.state==='paid')clearNewPassMarker();
    }else if(accountMode){
     // No usable saved photo: a new batch can still use the account balance.
     if(prior||!room)newAccountRoom();
     prior=null;
    }
   }
   if(prior&&!compact)acceptSession(prior);
  }
  if(compact){
   $('shop-return').href=c.shopUrl;
   session=prior;
   if(mode==='live')renderHistory();
   const current=requestedProduct();
   // A Shopify link opens its selected product, never the library by default.
   // A previously tried item stays on its product page with its saved result.
   reuseSelection=!!(!libraryView()&&prior?.state==='paid'&&prior.hasPhoto&&current&&(!accountMode||reusablePhoto(prior)));
   if(reuseSelection)adoptRoom(room,true);
   initialiseCompactSelection();
   if(prior){
    if(reuseSelection){rememberSession(prior);stage('select');if(prior.jobs.some(j=>pending.has(j.state)))startLoop()}
    else acceptSession(prior);
   }
   if(mode==='live'){
    if(libraryView()&&!prior){
     if(accountMode){location.replace(libraryUrl());return;}
     compactReady=false;message('global-notice','This try-on library is no longer available. Return to the shop to start a new session.')
    }
    renderHistory();
    // One legacy lookup preserves access to sessions from before this upgrade.
    if(room&&!accountMode)api('session',undefined,null).then(r=>{
     if(r.session)rememberSession(r.session,null);
    }).catch(()=>{});
    if(!accountMode)window.addEventListener('storage',e=>{
     if(e.key===HISTORY_KEY)renderHistory();
    });
   }
  }else{
   const variant=new URLSearchParams(location.search).get('variant');
   if(variant){const p=products.find(p=>p.id===variant||p.id.endsWith('/'+variant));if(p)selected.set(p.lookKey,p.id)}
  }
  drawProducts();
  if(compact&&mode==='live'&&!accountMode&&newPassView()&&!prior&&compactReady)await preloadPreviousPhoto();
 }catch(e){
  message('global-notice',e.message);
  $('products').replaceChildren(el('p','loading-box',t("La boutique est momentanément indisponible.","The shop is temporarily unavailable.")));
  if($('to-photo'))$('to-photo').disabled=true;
  if(compact){compactReady=false;$('photo-stage').hidden=true;$('shop-return').hidden=false;updateVerify()}
 }
})();
