import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {config,publicConfig} from './lib/config.js';
const root=fileURLToPath(new URL('./public/',import.meta.url));
const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'application/javascript; charset=utf-8','.png':'image/png'};
const server=createServer(async(req,res)=>{
 const u=new URL(req.url,'http://localhost');
 if(req.method!=='GET'){res.writeHead(403);return res.end('Demo only');}
 if(u.pathname==='/api/my-look'){
  try{
   const c=config(u.searchParams.get('brand'),{});
   const good=u.searchParams.get('op')==='config';
   res.writeHead(good?200:403,{'Content-Type':'application/json','Cache-Control':'no-store'});
   return res.end(JSON.stringify(good?publicConfig(c):{ok:false,error:'Local demo only.'}));
  }catch{res.writeHead(400,{'Content-Type':'application/json'});return res.end(JSON.stringify({ok:false,error:'Unknown store.'}))}
 }
 try{
  let name=u.pathname==='/'?'/index.html':u.pathname==='/essex-couture'?'/essex-couture.html':u.pathname;
  const path=resolve(root,'.'+decodeURIComponent(name));
  if(!path.startsWith(root)||!types[extname(path)]){res.writeHead(404);return res.end('Not found');}
  const b=await readFile(path);res.writeHead(200,{'Content-Type':types[extname(path)],'X-Content-Type-Options':'nosniff'});res.end(b)
 }catch{res.writeHead(404);res.end('Not found')}
});
server.listen(Number(process.env.PORT||3000),'127.0.0.1',()=>console.log('Demo on http://127.0.0.1:'+server.address().port));
