import { insist, allowedImage } from "./core.js";
const MAX_INPUT=2_200_000, MAX_RESULT=14_000_000;
export const dataUrl=bytes=>"data:image/jpeg;base64,"+Buffer.from(bytes).toString("base64");
export async function normalize(bytes, min=400) {
  const sharp=(await import("sharp")).default;
  insist(bytes.length>0&&bytes.length<=MAX_RESULT,400,"Image trop volumineuse.");
  let m;try{m=await sharp(bytes,{limitInputPixels:25_000_000}).metadata();}catch{insist(false,400,"Format de photo non reconnu.");}
  insist(["jpeg","png","webp"].includes(m.format)&&m.width>=min&&m.height>=min&&(m.pages||1)===1,400,"Choisissez une photo JPG, PNG ou WebP suffisamment nette.");
  return sharp(bytes,{limitInputPixels:25_000_000}).rotate().resize({width:1600,height:1600,fit:"inside",withoutEnlargement:true}).jpeg({quality:86}).toBuffer();
}
export async function decodePhoto(url) {
  insist(typeof url==="string"&&url.length<Math.ceil(MAX_INPUT*4/3)+100&&/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(url),400,"Photo invalide ou trop volumineuse.");
  const bytes=Buffer.from(url.slice(url.indexOf(",")+1),"base64");
  insist(bytes.length<=MAX_INPUT,400,"Photo trop volumineuse.");
  return normalize(bytes);
}
export async function privatePut(key,bytes) {
  const {put}=await import("@vercel/blob");
  return (await put(key,bytes,{access:"private",contentType:"image/jpeg",addRandomSuffix:false,allowOverwrite:true})).pathname;
}
export async function privateRead(key) {
  const {get}=await import("@vercel/blob");
  const b=await get(key,{access:"private"});
  insist(b?.stream,410,"Cette photo a expiré.");
  return Buffer.from(await new Response(b.stream).arrayBuffer());
}
export async function privateDelete(keys) {
  const clean=[...new Set(keys.filter(Boolean))];
  if(clean.length){const {del}=await import("@vercel/blob");await del(clean);}
}
export async function downloadImage(url,source) {
  insist(allowedImage(url,source),502,"Source d’image non autorisée.");
  const r=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(20000)});
  insist(r.ok&&r.body&&Number(r.headers.get("content-length")||0)<=MAX_RESULT,502,"Impossible de récupérer l’image.");
  const reader=r.body.getReader(),chunks=[];let size=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;insist(size<=MAX_RESULT,502,"Image trop volumineuse.");chunks.push(value);}}
  finally{await reader.cancel().catch(()=>{});}
  return normalize(Buffer.concat(chunks.map(x=>Buffer.from(x))),300);
}
