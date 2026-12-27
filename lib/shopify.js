import { allowedImage, GID, cents, insist } from "./core.js";
async function gql(c, query, variables) {
  const r=await fetch("https://"+c.shop+"/api/"+c.version+"/graphql.json",{
    method:"POST",redirect:"error",headers:{"Content-Type":"application/json","X-Shopify-Storefront-Access-Token":c.storefrontToken},
    body:JSON.stringify({query,variables}),signal:AbortSignal.timeout(15000)
  });
  insist(r.ok,502,"Catalogue Shopify indisponible.");
  const result=await r.json();
  insist(!result.errors?.length&&result.data,502,"Catalogue Shopify indisponible.");
  return result.data;
}
const query=`query Catalog($handle:String!,$cursor:String,$country:CountryCode!,$language:LanguageCode!) @inContext(country:$country,language:$language){
  collection(handle:$handle){ products(first:30,after:$cursor){
    pageInfo{hasNextPage endCursor}
    nodes{id title handle featuredImage{url} variants(first:100){nodes{id title availableForSale image{url} price{amount currencyCode} selectedOptions{name value}}}}
  }}
}`;
export async function catalog(c,{includeSoldOut=false}={}) {
  const rows=[];let cursor=null;
  for(let page=0;page<10;page++){
    const data=await gql(c,query,{handle:c.collection,cursor,country:c.country,language:c.language.toUpperCase()});
    const products=data.collection?.products;
    insist(products,503,"Collection My Look introuvable. Contactez la boutique.");
    for(const p of products.nodes){
      const colors=new Set(p.variants.nodes.map(v=>v.selectedOptions.find(o=>/^(color|colour|couleur)$/i.test(o.name))?.value||""));
      for(const v of p.variants.nodes){
        if((!includeSoldOut&&!v.availableForSale)||!GID.test(v.id)||v.id.endsWith("/"+c.passId)||v.price.currencyCode!==c.currency)continue;
        const variation=v.selectedOptions.find(o=>/^(color|colour|couleur)$/i.test(o.name))?.value||"";
        const size=v.selectedOptions.find(o=>/^(size|taille)$/i.test(o.name))?.value||"";
        const sameColour=p.variants.nodes.find(x=>
          (x.selectedOptions.find(o=>/^(color|colour|couleur)$/i.test(o.name))?.value||"")===variation
          &&allowedImage(x.image?.url,"shopify"));
        const img=[v.image?.url,sameColour?.image?.url,colors.size<=1?p.featuredImage?.url:null]
          .find(x=>allowedImage(x,"shopify"))||null;
        if(!img&&(!includeSoldOut||v.availableForSale))continue;
        rows.push({id:v.id,productId:p.id,title:p.title,variantTitle:v.title,color:variation,size,price:v.price.amount,currency:c.currency,image:img,availableForSale:v.availableForSale===true,
          lookKey:p.id+"|"+(variation||img||v.id),productUrl:c.base+"/products/"+encodeURIComponent(p.handle)+"?variant="+v.id.split("/").pop()});
      }
    }
    if(!products.pageInfo.hasNextPage)break;
    cursor=products.pageInfo.endCursor;
  }
  return rows;
}
async function createCart(c, lines) {
  const data=await gql(c,`mutation Cart($input:CartInput!,$country:CountryCode!,$language:LanguageCode!) @inContext(country:$country,language:$language) {
    cartCreate(input:$input){ userErrors{message} cart{checkoutUrl cost{totalAmount{amount currencyCode}}
    lines(first:8){nodes{quantity merchandise{... on ProductVariant{id requiresShipping price{amount currencyCode}}}}}}}
  }`,{input:{lines,buyerIdentity:{countryCode:c.country}},country:c.country,language:c.language.toUpperCase()});
  const cart=data.cartCreate?.cart;
  insist(cart&&!data.cartCreate.userErrors?.length,502,"Impossible de créer le panier Shopify.");
  const u=new URL(cart.checkoutUrl);
  const base=new URL(c.base);
  insist(u.protocol==="https:" && !u.username && !u.password &&
    (u.hostname===c.shop||u.hostname===base.hostname||u.hostname==="checkout.shopify.com"||u.hostname==="shop.app"),502,"Lien de paiement inattendu.");
  return cart;
}
export async function paymentCart(c, ref) {
  const id="gid://shopify/ProductVariant/"+c.passId;
  const cart=await createCart(c,[{merchandiseId:id,quantity:1,attributes:[{key:"_mylook_ref",value:ref}]}]);
  const line=cart.lines.nodes[0];
  insist(cart.lines.nodes.length===1&&line?.quantity===1&&line.merchandise?.id===id&&line.merchandise.requiresShipping===false&&
    cents(line.merchandise.price.amount)===c.priceCents&&line.merchandise.price.currencyCode===c.currency&&
    cents(cart.cost.totalAmount.amount)===c.priceCents&&cart.cost.totalAmount.currencyCode===c.currency,409,"Le pass My Look doit coûter le prix affiché, taxes comprises, sans livraison.");
  return cart.checkoutUrl;
}
export async function clothesCart(c, selected) {
  return (await createCart(c,selected.map(p=>({merchandiseId:p.id,quantity:1})))).checkoutUrl;
}



