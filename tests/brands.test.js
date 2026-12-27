import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {config,publicConfig,assertReady} from '../lib/config.js';
import {cookie,getToken,token,parsePayment,verifyHmac,digest} from '../lib/core.js';
import {session,viewSession} from '../lib/db.js';
import {catalog,paymentCart,clothesCart} from '../lib/shopify.js';
import api from '../api/my-look.js';
import webhook from '../api/shopify-paid.js';
const env={MYLOOK_LIVE:'true',LJP_LIVE:'true',ESSEX_LIVE:'true',APP_ORIGIN:'https://mylook.test',APP_SESSION_SECRET:'x'.repeat(32),DATABASE_URL:'test',BLOB_READ_WRITE_TOKEN:'test',FAL_KEY:'test',OPENAI_API_KEY:'test',CRON_SECRET:'test',LJP_SHOP_DOMAIN:'ljp-test.myshopify.com',ESSEX_SHOP_DOMAIN:'essex-test.myshopify.com',LJP_PASS_VARIANT_ID:'10',ESSEX_PASS_VARIANT_ID:'20',LJP_STOREFRONT_ACCESS_TOKEN:'ljp-token',ESSEX_STOREFRONT_ACCESS_TOKEN:'essex-token',LJP_WEBHOOK_SECRET:'ljp-secret',ESSEX_WEBHOOK_SECRET:'essex-secret'};
const fr=config('ljp',env),uk=config('essex',env);
const ref='12a34567-b890-4c12-8def-123456789abc';
function order(c){return {id:100,financial_status:'paid',currency:c.currency,presentment_currency:c.currency,line_items:[{variant_id:Number(c.passId),quantity:1,requires_shipping:false,price:'1.99',total_discount:'0.00',properties:[{name:'_mylook_ref',value:ref}]}]};}
test('correct brand, currency, country, price, language, credentials',()=>{
 assert.deepEqual([fr.brand,fr.currency,fr.country,fr.language,fr.priceCents,fr.storefrontToken],['ljp','EUR','FR','fr',199,'ljp-token']);
 assert.deepEqual([uk.brand,uk.currency,uk.country,uk.language,uk.priceCents,uk.storefrontToken],['essex','GBP','GB','en',199,'essex-token']);
 assertReady(fr,env);assertReady(uk,env);
 for(const value of ['unknown','__proto__','constructor',undefined,['essex','ljp']])assert.throws(()=>config(value,env));
 for(const c of [fr,uk]){const p=publicConfig(c);assert.equal(p.price,1.99);assert(!JSON.stringify(p).includes(c.storefrontToken));assert(!JSON.stringify(p).includes(c.webhookSecret));}
});
test('master switch and independent store switches fail closed',()=>{
 assert.equal(config('ljp',{}).live,false);assert.equal(config('essex',{}).live,false);
 const e={...env,ESSEX_LIVE:'false'};
 assertReady(config('ljp',e),e);assert.throws(()=>assertReady(config('essex',e),e));
 assert.equal(config('ljp',{...env,MYLOOK_LIVE:'false'}).live,false);
 for(const key of ['ESSEX_SHOP_DOMAIN','ESSEX_WEBHOOK_SECRET','ESSEX_STOREFRONT_ACCESS_TOKEN']){
  const e={...env,[key]:env[key.replace('ESSEX','LJP')]};assert.throws(()=>assertReady(config('essex',e),e));
 }
});
test('two distinct cookies and brand-scoped database lookup',async()=>{
 const a=token(),b=token(),req={headers:{cookie:'mylook_session_ljp='+a+'; mylook_session_essex='+b}};
 assert.equal(getToken(req,'ljp'),a);assert.equal(getToken(req,'essex'),b);
 let header;cookie({setHeader:(n,v)=>header=v},'essex','',0);assert.match(header,/^mylook_session_essex=;/);assert.match(header,/HttpOnly; Secure; SameSite=Lax/);
 const sql=async(strings,...params)=>{
  assert.match(strings.join('?'),/WHERE brand=\? AND token_hash=\?/);
  assert.deepEqual(params,['essex',digest(b)]);
  return [{brand:'essex'}];
 };
 assert.equal((await session(sql,req,'essex')).brand,'essex');
 const cross={headers:{cookie:'mylook_session_ljp='+a}};
 assert.equal(await session(()=>{throw Error('should not query')},cross,'essex',false),null);
});
test('currency and pass variant must match, audit order IDs can overlap',()=>{
 assert.deepEqual(parsePayment(order(fr),fr.passId,fr.currency,fr.priceCents),{ref,orderId:'100'});
 assert.deepEqual(parsePayment(order(uk),uk.passId,uk.currency,uk.priceCents),{ref,orderId:'100'});
 assert.equal(parsePayment(order(fr),uk.passId,uk.currency,uk.priceCents),null);
 const fake=order(uk);fake.presentment_currency='EUR';assert.equal(parsePayment(fake,uk.passId,uk.currency,uk.priceCents),null);
 const body=Buffer.from(JSON.stringify(order(fr))),signature=createHmac('sha256',fr.webhookSecret).update(body).digest('base64');
 assert(verifyHmac(body,signature,fr.webhookSecret));assert(!verifyHmac(body,signature,uk.webhookSecret));
});
test('store-specific catalogue and payment & clothing carts with mocked Shopify',async()=>{
 const original=globalThis.fetch;
 try{
  for(const c of [fr,uk]){
   const calls=[];
   globalThis.fetch=async(u,o)=>{
    const {query,variables}=JSON.parse(o.body);
    calls.push({query,variables});
    assert.match(u,new RegExp('https://'+c.shop.replaceAll('.','\\.')+'/'));
    assert.equal(o.headers['X-Shopify-Storefront-Access-Token'],c.storefrontToken);
    assert.equal(variables.country,c.country);assert.equal(variables.language,c.language.toUpperCase());
    if(query.includes('query Catalog')){
     const variant=(id,currency)=>({id:'gid://shopify/ProductVariant/'+id,title:'Pink / M',availableForSale:true,image:{url:'https://cdn.shopify.com/product.jpg'},price:{amount:'39.90',currencyCode:currency},selectedOptions:[{name:'Color',value:'Pink'},{name:'Size',value:'M'}]});
     return Response.json({data:{collection:{products:{pageInfo:{hasNextPage:false},nodes:[{id:'gid://shopify/Product/1',title:'Dress',handle:'dress',variants:{nodes:[variant('999',c.currency),variant('998',c===fr?'GBP':'EUR')]}}]}}}});
    }
    assert.equal(variables.input.buyerIdentity.countryCode,c.country);
    const id=variables.input.lines[0].merchandiseId;
    return Response.json({data:{cartCreate:{userErrors:[],cart:{checkoutUrl:c.base+'/checkouts/mock',cost:{totalAmount:{amount:'1.99',currencyCode:c.currency}},lines:{nodes:[{quantity:1,merchandise:{id,requiresShipping:false,price:{amount:'1.99',currencyCode:c.currency}}}]}}}}});
   };
   const rows=await catalog(c);assert.equal(rows.length,1);assert.equal(rows[0].currency,c.currency);assert(rows[0].productUrl.startsWith(c.base));
   assert.equal(await paymentCart(c,ref),c.base+'/checkouts/mock');
   assert.equal(calls[1].variables.input.lines[0].merchandiseId,'gid://shopify/ProductVariant/'+c.passId);
   assert.equal(calls[1].variables.input.lines[0].attributes[0].value,ref);
   assert.equal(await clothesCart(c,rows),c.base+'/checkouts/mock');
   assert.equal(calls[2].variables.input.lines[0].merchandiseId,rows[0].id);
  }
 }finally{globalThis.fetch=original}
});
function response(){return {statusCode:0,body:null,setHeader(){},status(n){this.statusCode=n;return this},json(v){this.body=v;return this}};}
test('actual API demo config, invalid brand and paid endpoints blocked',async()=>{
 for(const brand of ['ljp','essex']){
  const res=response();await api({method:'GET',query:{brand,op:'config'},headers:{}},res);
  assert.equal(res.statusCode,200);assert.equal(res.body.brand,brand);assert.equal(res.body.mode,'demo');
  const pay=response();await api({method:'POST',query:{brand,op:'checkout'},headers:{}},pay);assert.equal(pay.statusCode,403);
 }
 const res=response();await api({method:'GET',query:{brand:'arbitrary',op:'config'},headers:{}},res);assert.equal(res.statusCode,400);
 const w=response();await webhook({method:'POST',query:{brand:'ljp'},headers:{}},w);assert.equal(w.statusCode,403);
});
test('session result URL always carries its own brand and English messages localise',async()=>{
 const data=await viewSession(async()=>[{id:ref,product:{title:'Dress'},state:'completed',attempts:1,result_key:'private/path',message:'Aperçu virtuel prêt.'}],{id:ref,brand:'essex',state:'paid'});
 assert.match(data.session.jobs[0].resultUrl,/brand=essex/);assert.equal(data.session.jobs[0].message,'Virtual preview ready.');
});
test('both brand pages have same functional controls and correct branding/currency',async()=>{
 const a=await readFile(new URL('../public/index.html',import.meta.url),'utf8'),b=await readFile(new URL('../public/essex-couture.html',import.meta.url),'utf8');
 const ids=s=>[...s.matchAll(/\bid="([^"]+)"/g)].map(x=>x[1]).sort();
 assert.deepEqual(ids(a),ids(b));assert.match(a,/data-brand="ljp"/);assert.match(a,/1,99 €/);assert.match(b,/data-brand="essex"/);assert.match(b,/£1.99/);assert(!b.includes('Laura Jane Paris'));assert(!b.includes('1,99 €'));
});
