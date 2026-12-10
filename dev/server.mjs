import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url';
const ROOT=path.resolve(fileURLToPath(new URL('..', import.meta.url)));   // aman di Windows & Linux
const PORT=Number(process.env.PORT)||3000;
const { default: handler } = await import(pathToFileURL(path.join(ROOT, 'api', 'index.js')).href);
http.createServer(async (req,res)=>{
  const u=new URL(req.url,'http://localhost');
  res.status=(c)=>{res.statusCode=c; return res}; res.json=(o)=>{ res.setHeader('Content-Type','application/json'); res.end(JSON.stringify(o)); return res; };
  if (u.pathname==='/api'){
    let body=''; for await (const c of req) body+=c;
    try { req.body = body ? JSON.parse(body) : {}; } catch { req.body = {}; }
    req.query=Object.fromEntries(u.searchParams);
    return handler(req,res);
  }
  const f=(u.pathname==='/'||u.pathname==='/staf'||u.pathname.startsWith('/m/'))?'index.html':u.pathname.slice(1);
  const p=path.join(ROOT,f); if(!p.startsWith(ROOT + path.sep)||!fs.existsSync(p)){res.statusCode=404; return res.end('404');}
  res.setHeader('Content-Type', p.endsWith('.html')?'text/html; charset=utf-8':p.endsWith('.css')?'text/css':p.endsWith('.js')?'text/javascript':'application/octet-stream'); fs.createReadStream(p).pipe(res);
}).listen(PORT, ()=>console.log('DEV READY http://localhost:'+PORT));
