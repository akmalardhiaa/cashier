"use strict";
/* Canon Billiard · sewa meja billiard + Canon Cafe. Frontend tanpa framework. */
/* ================== Konfigurasi ================== */
const TAX_RATE = 0.10, SERVICE_RATE = 0.05;
const MAX_QTY = 20;
const CAT_ORDER = ["Paket", "Makanan", "Camilan", "Minuman"];
const BEST = new Set(["f01","f02","f10"]);
const ADDRESS = "Margonda Raya No.37, Depok";
const HOURS = "Buka 11.00 – 03.00 WIB";
const KIND_LABEL = {pool:"Pool", vip:"VIP", resto:"Cafe"};
const CALL_LABEL = {pelayan:"memanggil pelayan", mulai:"ingin mulai main", perpanjang:"minta tambah waktu", bill:"minta bill / selesai main"};
const STAFF_VIEWS = ["meja","kasir","dapur","laporan","tarif","qr","menu","akun"];
// Halaman per peran. Server tetap memeriksa izin setiap aksi; ini hanya menyembunyikan yang tidak boleh.
const ROLE_VIEWS = {pemilik:STAFF_VIEWS, kasir:["meja","kasir","dapur","tarif","menu"], dapur:["dapur","menu"]};
const ROLE_LABEL = {pemilik:"Pemilik", kasir:"Kasir", dapur:"Dapur"};
const DAYS = ["Min","Sen","Sel","Rab","Kam","Jum","Sab"];

/* ================== State ================== */
const S = {
  mode:"", loading:true, error:"", net:true, brand:"Canon Billiard", demoPay:true,
  table:null, menu:[], orders:[], calls:[], tables:[], staff:false, staffChecked:false,
  play:null, playAt:0, packages:[], rates:null, bands:[],
  floor:[], sessions:[], sessAt:0, today:null, tarif:null, report:null,
  user:null, setup:false, local:false, publicUrl:"", users:[], log:[]
};
const UI = {
  view:"meja", token:null, cat:"", cart:{}, sheet:false, custName:"", note:"", pay:"", payTouched:false,
  filter:"aktif", floorKind:"semua", open:{}, activeOrderId:null, lastCall:{}, confirm:null, modal:null, busy:false, idem:null,
  brandDraft:null, startName:"", cancelReason:"", repDate:"", warned:{}, seenCalls:null,
  newName:"", newUser:"", newRole:"kasir", newPw:""
};
function myViews(){ return ROLE_VIEWS[S.user && S.user.role] || []; }
function isOwner(){ return !!S.user && S.user.role==="pemilik"; }

/* ================== Util ================== */
function rid(n){ const a="ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789"; const b=new Uint8Array(n); crypto.getRandomValues(b); let s=""; for(const x of b) s+=a[x%a.length]; return s; }
let SID=null;
try { SID=localStorage.getItem("kr_sid"); } catch(e) {}
if (!SID || !/^[A-Za-z0-9_-]{16,64}$/.test(SID)) { SID=rid(24); try { localStorage.setItem("kr_sid", SID); } catch(e) {} }
function esc(v){ return String(v==null?"":v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function rp(n){ return "Rp" + Math.round(Number(n)||0).toLocaleString("id-ID"); }
function rpk(n){ n=Number(n)||0; return n>=1000 && n%1000===0 ? (n/1000)+"K" : rp(n); }
function ago(ts){ if(!ts) return ""; const m=Math.floor((Date.now()-ts)/60000); if(m<1) return "baru saja"; if(m<60) return m+" mnt lalu"; return Math.floor(m/60)+" jam lalu"; }
function mins(ts){ return ts ? Math.max(0,Math.floor((Date.now()-ts)/60000)) : 0; }
function clock(ts){ return ts ? new Date(ts).toLocaleTimeString("id-ID",{hour:"2-digit",minute:"2-digit"}) : ""; }
function dateTime(ts){ return ts ? new Date(ts).toLocaleString("id-ID",{day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit"}) : ""; }
function dur(sec){ sec=Math.max(0,Math.floor(sec)); const h=Math.floor(sec/3600), m=Math.floor(sec%3600/60), s=sec%60; return h+":"+String(m).padStart(2,"0")+":"+String(s).padStart(2,"0"); }
function durText(min){ min=Math.round(min); const h=Math.floor(min/60), m=min%60; return h?(h+" jam"+(m?" "+m+" mnt":"")):(m+" mnt"); }
function hh(h){ return String(h%24).padStart(2,"0")+".00"; }
function bizDate(){ return new Date(Date.now()+7*3600e3-5*3600e3).toISOString().slice(0,10); }
function menuById(id){ return S.menu.find(m=>m.id===id); }
function calc(items){
  const subtotal=items.reduce((s,i)=>s+i.price*i.qty,0);
  const service=Math.round(subtotal*SERVICE_RATE);
  const tax=Math.round((subtotal+service)*TAX_RATE);
  return {subtotal, service, tax, total:subtotal+service+tax};
}
function qrText(t){ return (S.publicUrl || location.origin) + "/m/" + t.token; }
function isExpired(o){ return o.status==="menunggu_bayar" && o.payMethod==="qris" && o.expiresAt && Date.now()>o.expiresAt; }
function payLabel(o){ return o.payMethod==="tab" ? (o.payStatus==="paid"?"Tagihan meja · lunas":"Tagihan meja") : o.payMethod==="qris" ? "QRIS" : "Tunai"; }
function stateOf(o){
  if (isExpired(o)) return {label:"QR kedaluwarsa", tone:"crit"};
  return ({
    menunggu_bayar:{label:o.payMethod==="tunai"?"Menunggu bayar di kasir":"Menunggu bayar QRIS", tone:"warn"},
    antri:{label:"Antri di dapur", tone:"info"}, diproses:{label:"Sedang dibuat", tone:"info"},
    siap:{label:"Siap diantar", tone:"ok"}, selesai:{label:"Selesai", tone:"muted"},
    batal:{label:o.cancelledBy==="sistem"?"Batal otomatis":"Dibatalkan", tone:"crit"}
  })[o.status] || {label:o.status, tone:"muted"};
}
function toast(msg, tone){
  const el=document.createElement("div"); el.className="toast"+(tone?" "+tone:""); el.textContent=msg;
  document.getElementById("toast").appendChild(el); setTimeout(()=>el.remove(), 5000);
}
function slug(s){ return String(s).toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,""); }
function saveBlob(name, blob){
  const u=URL.createObjectURL(blob); const a=document.createElement("a"); a.href=u; a.download=name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(u), 5000);
}
function cats(){ const seen=[...new Set(S.menu.map(m=>m.cat))]; return seen.sort((a,b)=>((CAT_ORDER.indexOf(a)+1)||99)-((CAT_ORDER.indexOf(b)+1)||99)); }
const isLive = s => s && (s.status==="main" || s.status==="jeda");
function liveEl(s, at){ return s.elapsedSec + (s.status==="main" ? (Date.now()-at)/1000 : 0); }

/* ================== Logo ================== */
// Emblem geometris "C" bergaya logo Canon. Ganti dengan file logo resmi bila tersedia.
function emblem(size){
  return `<svg class="emblem" viewBox="0 0 100 100" width="${size}" height="${size}" aria-hidden="true">
    <g fill="none" stroke="currentColor" stroke-width="2.4">
      <rect x="22" y="22" width="56" height="56" transform="rotate(45 50 50)"/>
      <rect x="25" y="25" width="50" height="50"/>
      <circle cx="50" cy="50" r="19" stroke-width="1.4"/>
    </g>
    <text x="50" y="59" text-anchor="middle" font-family="Cinzel, Georgia, serif" font-size="27" font-weight="700" fill="currentColor">C</text>
  </svg>`;
}
function lockup(size){
  const parts=String(S.brand||"Canon Billiard").trim().split(/\s+/);
  const a=parts[0]||"", b=parts.slice(1).join(" ");
  return `<div class="lockup ${size||""}">${emblem(size==="lg"?64:size==="sm"?34:44)}<div class="wm"><b>${esc(a)}</b>${b?`<span>${esc(b)}</span>`:""}</div></div>`;
}

/* ================== API ================== */
async function api(op, data){
  let r;
  try {
    r = await fetch("/api", {method:"POST", headers:{"Content-Type":"application/json"}, credentials:"same-origin", body:JSON.stringify({op, ...(data||{})})});
  } catch(e) {
    if (S.net) { S.net=false; render(); }
    throw Object.assign(new Error("Koneksi ke server terputus. Periksa WiFi/internet lalu coba lagi."), {net:true});
  }
  if (!S.net) { S.net=true; render(); }
  let j={}; try { j=await r.json(); } catch(e) {}
  if (!r.ok) {
    const err=new Error(j.error || ("Gagal ("+r.status+")")); err.status=r.status; err.data=j;
    if (j.code==="auth" && S.mode==="staff") { S.staff=false; S.user=null; stopPoll(); UI.modal=null; renderModal(); render(); }
    throw err;
  }
  return j;
}
async function attempt(p, okMsg){ try { const v=await p; if(okMsg) toast(okMsg); return v; } catch(e) { toast(e.message,"crit"); return null; } }

/* ================== Loaders & polling ================== */
// Polling tiap 3–4 detik tidak menggambar ulang layar kalau datanya sama, supaya scroll & ketikan tidak terganggu.
const seen={};
function changed(key, data){ const k=JSON.stringify(data); if(seen[key]===k) return false; seen[key]=k; return true; }
const calm=p=>p?{...p, elapsedSec:undefined, tableCharge:undefined, total:undefined}:p;
const calmSessions=a=>(a||[]).map(x=>({...x, elapsedSec:undefined}));
function setPlay(p){ S.play=p||null; S.playAt=Date.now(); if(!UI.payTouched) UI.pay = isLive(S.play) ? "tab" : (S.demoPay ? "qris" : "tunai"); if(UI.pay==="tab" && !isLive(S.play)) UI.pay=S.demoPay?"qris":"tunai"; }
async function loadTable(){
  try {
    const j=await api("table",{token:UI.token});
    if (!changed("table",[j.table,j.menu,j.brand,j.demoPay,j.packages,j.rates,calm(j.play)]) && !S.loading) return;
    S.table=j.table; S.menu=j.menu; S.brand=j.brand; S.demoPay=j.demoPay; S.packages=j.packages||[]; S.rates=j.rates; S.bands=j.bands||[]; S.error="";
    if (!UI.cat || !cats().includes(UI.cat)) UI.cat=cats()[0]||"";
    if (!S.demoPay && UI.pay==="qris") UI.pay="tunai";
    setPlay(j.play);
  }
  catch(e) { if(e.status===404) S.error="notfound"; else if(!S.table) S.error=e.message; }
  S.loading=false; render();
}
async function loadMine(){ if(!S.table) return; try { const j=await api("mine",{token:UI.token, session:SID}); if(!changed("mine",[j.orders,calm(j.play),j.play&&Math.floor(j.play.tableCharge/500)])) return; S.orders=j.orders; setPlay(j.play); render(); } catch(e) {} }
async function loadBoard(){
  try {
    const j=await api("board");
    if (!changed("board",[j.orders,j.calls,j.brand,j.demoPay,j.floor,calmSessions(j.sessions),j.today]) && !S.loading) return;
    S.orders=j.orders; S.calls=j.calls; S.brand=j.brand; S.demoPay=j.demoPay; S.floor=j.floor; S.sessions=j.sessions; S.today=j.today; S.sessAt=Date.now(); S.loading=false;
    notifyStaff(); render();
  } catch(e) {}
}
async function loadMenuAll(){ try { const j=await api("menuAll"); if(!changed("menuAll",j.menu)) return; S.menu=j.menu; render(); } catch(e) {} }
async function loadTables(){ if(!isOwner()) return; try { const j=await api("tables"); if(!changed("tables",j.tables)) return; S.tables=j.tables; render(); } catch(e) {} }
async function loadUsers(){ if(!isOwner()) return; try { const [a,b]=await Promise.all([api("users"),api("auditLog")]); S.users=a.users; S.log=b.log; render(); } catch(e) { toast(e.message,"crit"); } }
async function loadTarif(){ if(S.user && S.user.role==="dapur") return; try { S.tarif=await api("tarif"); render(); } catch(e) {} }
async function loadReport(){ UI.repDate=UI.repDate||bizDate(); try { const j=await api("report",{date:UI.repDate}); S.report=j.report; render(); } catch(e) { toast(e.message,"crit"); } }
// Peringatan untuk operator: panggilan baru dan paket yang hampir habis.
function notifyStaff(){
  if (S.user && S.user.role==="dapur") return;
  const keys=new Set(S.calls.map(c=>c.tableId+"|"+c.reason+"|"+c.at));
  if (UI.seenCalls) for (const c of S.calls) if (!UI.seenCalls.has(c.tableId+"|"+c.reason+"|"+c.at)) toast(c.tableName+" "+(CALL_LABEL[c.reason]||"memanggil"), "warn");
  UI.seenCalls=keys;
  for (const s of S.sessions){
    if (s.status!=="main" || s.mode!=="paket") continue;
    const rem=s.planSec-s.elapsedSec, key=s.id+"|"+s.planSec;
    if (rem<=600 && rem>0 && !UI.warned[key]) { UI.warned[key]=1; toast(`${s.tableName}: sisa waktu ${Math.ceil(rem/60)} menit`, "warn"); }
  }
}

let pollT=null, menuT=0;
function stopPoll(){ clearTimeout(pollT); pollT=null; }
function schedule(){
  stopPoll();
  if (S.mode==="customer" && S.table) pollT=setTimeout(async()=>{ if(document.visibilityState==="visible"){ await loadMine(); if(Date.now()-menuT>60000){ menuT=Date.now(); await loadTable(); } } schedule(); }, 4000);
  if (S.mode==="staff" && S.staff) pollT=setTimeout(async()=>{ if(document.visibilityState==="visible") await loadBoard(); schedule(); }, 3000);
}
document.addEventListener("visibilitychange", ()=>{
  if (document.visibilityState!=="visible") return;
  if (S.mode==="customer" && S.table) loadMine();
  if (S.mode==="staff" && S.staff) loadBoard();
});
async function enterStaff(){
  if (!myViews().includes(UI.view)) UI.view=myViews()[0]||"meja";
  await loadBoard();
  await Promise.all([loadMenuAll(), loadTables(), loadTarif()]);
  if (UI.view==="laporan") loadReport();
  if (UI.view==="akun") loadUsers();
  menuT=Date.now(); schedule();
}

/* ================== QR ================== */
const qrCache = new Map();
function qrCanvas(text, size){
  if (typeof QRCode==="undefined") return null;
  const div=document.createElement("div");
  new QRCode(div,{text, width:size, height:size, colorDark:"#000000", colorLight:"#ffffff", correctLevel:QRCode.CorrectLevel.M});
  return div.querySelector("canvas");
}
function qrUrl(text, size){
  const k=size+"|"+text; if(qrCache.has(k)) return qrCache.get(k);
  const c=qrCanvas(text,size); const u=c?c.toDataURL("image/png"):"";
  qrCache.set(k,u); return u;
}
function qrImg(text,size,alt){
  const u=qrUrl(text,size);
  return u ? `<img src="${u}" alt="${esc(alt)}" width="${size}" height="${size}">` : `<div class="small muted" style="width:150px;height:150px;display:grid;place-items:center;line-height:1.3">Pustaka QR gagal dimuat</div>`;
}

/* ================== Ilustrasi menu (digambar di canvas) ================== */
const AW=480, AH=360;
function rng(seed){ let s=(seed>>>0)||1; return ()=>((s=(Math.imul(s,1664525)+1013904223)>>>0)/4294967296); }
function grad(x,x0,y0,x1,y1,st){ const g=x.createLinearGradient(x0,y0,x1,y1); for(const [o,c] of st) g.addColorStop(o,c); return g; }
function rgrad(x,cx,cy,r0,r1,st){ const g=x.createRadialGradient(cx,cy,r0,cx,cy,r1); for(const [o,c] of st) g.addColorStop(o,c); return g; }
function paint(x,fill,stroke,lw){ if(fill){ x.fillStyle=fill; x.fill(); } if(stroke){ x.strokeStyle=stroke; x.lineWidth=lw||2; x.stroke(); } }
function E(x,cx,cy,rx,ry,fill,stroke,lw,rot){ x.beginPath(); x.ellipse(cx,cy,rx,ry,rot||0,0,Math.PI*2); paint(x,fill,stroke,lw); }
function R(x,X,Y,w,h,r,fill,stroke,lw){ x.beginPath(); if(x.roundRect) x.roundRect(X,Y,w,h,r); else x.rect(X,Y,w,h); paint(x,fill,stroke,lw); }
function P(x,pts,fill,stroke,lw){ x.beginPath(); pts.forEach(([a,b],i)=>i?x.lineTo(a,b):x.moveTo(a,b)); x.closePath(); paint(x,fill,stroke,lw); }
function shade(x,cx,cy,rx,ry){ E(x,cx,cy,rx,ry,"rgba(70,45,20,.16)"); }
function steam(x,xs,y0){ x.save(); x.strokeStyle="rgba(255,255,255,.8)"; x.lineWidth=6; x.lineCap="round"; for(const sx of xs){ x.beginPath(); x.moveTo(sx,y0); x.bezierCurveTo(sx-16,y0-24,sx+16,y0-44,sx,y0-70); x.stroke(); } x.restore(); }
function iceCube(x,cx,cy,s,a){ x.save(); x.translate(cx,cy); x.rotate(a); R(x,-s/2,-s/2,s,s,7,"rgba(255,255,255,.34)","rgba(255,255,255,.75)",2); E(x,-s/5,-s/5,s/6,s/10,"rgba(255,255,255,.5)"); x.restore(); }
function heart(x,cx,cy,s,fill){ x.beginPath(); x.moveTo(cx,cy+s*.95); x.bezierCurveTo(cx-s*1.5,cy+s*.05,cx-s*.85,cy-s*1.05,cx,cy-s*.35); x.bezierCurveTo(cx+s*.85,cy-s*1.05,cx+s*1.5,cy+s*.05,cx,cy+s*.95); x.closePath(); paint(x,fill); }
function glassPath(x,cx,y0,y1,wt,wb){ x.beginPath(); x.moveTo(cx-wt/2,y0); x.lineTo(cx-wb/2,y1-14); x.quadraticCurveTo(cx-wb/2,y1,cx-wb/2+14,y1); x.lineTo(cx+wb/2-14,y1); x.quadraticCurveTo(cx+wb/2,y1,cx+wb/2,y1-14); x.lineTo(cx+wt/2,y0); x.closePath(); }
function drink(x,o){
  const {cx=240,y0=74,y1=300,wt=150,wb=118,layers=[],ice=0,seed=3,straw=null,extra=null}=o;
  shade(x,cx,y1+6,wb/2+34,14);
  if(straw){ x.save(); x.strokeStyle=straw; x.lineWidth=13; x.lineCap="round"; x.beginPath(); x.moveTo(cx+40,y0-56); x.lineTo(cx+12,y1-40); x.stroke(); x.restore(); }
  x.save(); glassPath(x,cx,y0,y1,wt,wb); x.clip();
  x.fillStyle="rgba(255,255,255,.22)"; x.fillRect(0,0,AW,AH);
  for(const [ly,fill] of layers){ x.fillStyle=fill; x.fillRect(0,ly,AW,AH-ly); }
  if(extra) extra(x);
  const r=rng(seed), top=layers.length?layers[0][0]:y0;
  for(let i=0;i<ice;i++) iceCube(x,cx-wt/2+34+r()*(wt-68),top+14+r()*56,34+r()*10,r()*1.2-.6);
  x.fillStyle="rgba(255,255,255,.28)"; x.fillRect(cx-wt/2+12,y0,14,y1-y0);
  x.restore();
  glassPath(x,cx,y0,y1,wt,wb); paint(x,null,"rgba(255,255,255,.9)",4);
  E(x,cx,y0,wt/2,9,null,"rgba(255,255,255,.95)",3);
}
function plate(x){ shade(x,244,258,190,66); E(x,240,232,186,98,grad(x,0,134,0,330,[[0,"#ffffff"],[1,"#e9e4dc"]])); E(x,240,228,152,76,"#f6f3ee"); }
const DRAW = {
  espresso(x){
    shade(x,240,298,150,20);
    E(x,240,288,136,30,grad(x,0,258,0,318,[[0,"#ffffff"],[1,"#e4ded5"]]),"rgba(0,0,0,.05)",2); E(x,240,282,82,14,"rgba(0,0,0,.07)");
    x.save(); x.strokeStyle="#ece7df"; x.lineWidth=15; x.lineCap="round"; x.beginPath(); x.arc(320,214,26,-1.2,1.3); x.stroke(); x.restore();
    x.beginPath(); x.moveTo(160,170); x.bezierCurveTo(164,252,192,284,240,284); x.bezierCurveTo(288,284,316,252,320,170); x.closePath();
    paint(x,grad(x,160,0,320,0,[[0,"#ffffff"],[.65,"#f3efe9"],[1,"#d6cec2"]]));
    E(x,240,170,80,18,"#f8f5f0","rgba(0,0,0,.05)",2); E(x,240,172,70,13,rgrad(x,236,170,4,70,[[0,"#d39a5e"],[.55,"#93582a"],[1,"#3d2210"]]));
    steam(x,[218,256],140);
  },
  americano(x){ drink(x,{ice:4,seed:7,layers:[[118,grad(x,0,118,0,300,[[0,"#6a4026"],[1,"#21130b"]])]]}); },
  kopisusu(x){ drink(x,{y0:66,wt:164,wb:126,straw:"#1c6a50",ice:3,seed:11,layers:[
    [100,grad(x,0,100,0,160,[[0,"#a86f40"],[1,"#c99a6c"]])],[150,grad(x,0,150,0,250,[[0,"#d8b58b"],[1,"#ecd8bb"]])],[248,grad(x,0,248,0,300,[[0,"#8a4a1a"],[1,"#5c2d0c"]])]]}); },
  cappuccino(x){
    E(x,250,206,138,124,"rgba(70,45,20,.14)");
    E(x,240,190,134,122,rgrad(x,220,170,20,140,[[0,"#ffffff"],[1,"#e8e2d9"]])); E(x,240,190,112,102,null,"rgba(0,0,0,.05)",2);
    R(x,326,172,64,34,17,"#efe9e1");
    E(x,240,190,98,92,"#fbfaf8","rgba(0,0,0,.05)",2); E(x,240,190,86,80,"#ece5db");
    E(x,240,190,78,72,rgrad(x,240,190,10,78,[[0,"#c38a54"],[1,"#7d4720"]])); E(x,240,190,74,68,null,"#e7cfae",5);
    heart(x,240,198,40,"#f7ebd9"); heart(x,240,196,24,"#c38a54"); heart(x,240,194,12,"#f7ebd9");
    x.save(); x.translate(150,282); x.rotate(-.6); E(x,0,0,16,11,"#d3d7da"); R(x,12,-3,70,6,3,"#c6cbcf"); x.restore();
  },
  latte(x){
    drink(x,{y0:100,wt:140,wb:136,seed:2,layers:[[120,"#fbf6ee"],[146,grad(x,0,146,0,300,[[0,"#c08c5a"],[.5,"#d9b48c"],[1,"#efe2cf"]])]]});
    x.save(); x.strokeStyle="rgba(255,255,255,.9)"; x.lineWidth=11; x.beginPath(); x.arc(312,205,40,-1.25,1.25); x.stroke(); x.restore();
  },
  v60(x){
    shade(x,240,306,120,16);
    const sp=()=>{ x.beginPath(); x.moveTo(180,206); x.bezierCurveTo(160,252,172,302,240,304); x.bezierCurveTo(308,302,320,252,300,206); x.closePath(); };
    x.save(); sp(); x.clip(); x.fillStyle="rgba(255,255,255,.25)"; x.fillRect(0,0,AW,AH);
    x.fillStyle=grad(x,0,246,0,304,[[0,"#7b4521"],[1,"#3b1f0d"]]); x.fillRect(0,246,AW,80);
    x.fillStyle="rgba(255,255,255,.3)"; x.fillRect(190,206,10,100); x.restore();
    sp(); paint(x,null,"rgba(255,255,255,.9)",4);
    R(x,196,192,88,16,6,"#e7e1d8");
    P(x,[[156,96],[324,96],[270,194],[210,194]],grad(x,156,0,324,0,[[0,"#fbf9f6"],[1,"#d9d1c6"]]));
    x.save(); x.strokeStyle="rgba(0,0,0,.07)"; x.lineWidth=3; for(let i=0;i<5;i++){ x.beginPath(); x.moveTo(186+i*27,104); x.lineTo(222+i*9,188); x.stroke(); } x.restore();
    P(x,[[172,96],[308,96],[300,74],[180,74]],"#fbf5ea","rgba(0,0,0,.05)",2);
    R(x,148,90,184,14,7,"#ffffff","rgba(0,0,0,.05)",2);
    E(x,240,216,4,7,"#5a3218"); steam(x,[226,256],70);
  },
  matcha(x){ drink(x,{straw:"#2d6a4f",ice:4,seed:5,layers:[[112,grad(x,0,112,0,200,[[0,"#7fae55"],[1,"#a6c97f"]])],[196,grad(x,0,196,0,300,[[0,"#e9efd8"],[1,"#f7f5ec"]])]]}); },
  cokelat(x){
    shade(x,236,302,120,16);
    x.save(); x.strokeStyle="#2c5a4b"; x.lineWidth=18; x.beginPath(); x.arc(312,220,38,-1.15,1.15); x.stroke(); x.restore();
    R(x,158,146,156,156,24,grad(x,158,0,314,0,[[0,"#4b8a74"],[1,"#2c5a4b"]]));
    E(x,236,148,78,14,"#285043"); E(x,236,150,68,10,"#6b3a1f");
    for(const [a,b,r] of [[204,136,28],[236,124,32],[268,136,28],[220,110,22],[252,106,22],[236,90,18]]) E(x,a,b,r,r*.85,rgrad(x,a-r/3,b-r/3,2,r,[[0,"#ffffff"],[1,"#f1e6d8"]]));
    x.save(); x.strokeStyle="#5a2e14"; x.lineWidth=5; x.lineCap="round"; x.beginPath(); x.moveTo(196,118); x.bezierCurveTo(215,96,230,140,248,108); x.bezierCurveTo(262,86,272,128,282,116); x.stroke(); x.restore();
    const r=rng(8); for(let i=0;i<22;i++) E(x,204+r()*66,92+r()*50,2.2,2.2,"#7a4022");
  },
  teh(x){
    drink(x,{ice:3,seed:9,layers:[[116,grad(x,0,116,0,300,[[0,"#f3b862"],[1,"#d0701f"]])]],extra:(x)=>{
      for(const [a,b] of [[205,268],[250,280],[282,262],[228,240]]) E(x,a,b,17,16,rgrad(x,a-5,b-5,2,18,[[0,"#ffffff"],[1,"#f1d9dc"]]),"rgba(255,255,255,.7)",2);
    }});
    E(x,312,76,22,20,rgrad(x,306,70,3,24,[[0,"#e2556a"],[1,"#9e2236"]]));
    const r=rng(4); for(let i=0;i<14;i++) E(x,300+r()*24,66+r()*20,2,2,"rgba(255,255,255,.35)");
    E(x,178,70,22,9,"#4f9a5a",null,0,-.5);
  },
  nasgor(x){
    plate(x); const r=rng(21);
    for(let i=0;i<260;i++){ const a=r()*Math.PI*2, d=Math.sqrt(r()); E(x,228+Math.cos(a)*d*108,222+Math.sin(a)*d*58,8+r()*4,6+r()*3,["#c98a43","#d89a52","#b97a38","#e3ad66"][i%4],null,0,r()*3); }
    for(let i=0;i<40;i++){ const a=r()*Math.PI*2, d=Math.sqrt(r()); E(x,228+Math.cos(a)*d*100,222+Math.sin(a)*d*52,3,3,i%2?"#5d9a3a":"#d24b2e"); }
    for(const [a,b,q] of [[200,170,34],[226,162,26],[184,186,24],[214,190,26]]) E(x,a,b,q,q*.8,"#fffdf6");
    E(x,204,172,17,15,rgrad(x,199,167,2,18,[[0,"#ffd75a"],[1,"#f0a01a"]])); E(x,198,166,5,3,"rgba(255,255,255,.7)");
    for(const [a,b,rot] of [[338,246,.3],[356,212,-.2]]){ x.save(); x.translate(a,b); x.rotate(rot); x.beginPath(); for(let k=0;k<=24;k++){ const t=k/24*Math.PI*2, q=40+(k%2?4:-2); x.lineTo(Math.cos(t)*q,Math.sin(t)*q*.62); } x.closePath(); paint(x,"#f8eed9","#e8d4ad",2); x.restore(); }
    for(let i=0;i<10;i++) R(x,120+r()*50,244+r()*30,10,10,2,["#f2d04a","#f08a2a","#9cc56a"][i%3]);
  },
  mie(x){
    plate(x); const r=rng(33); x.save(); x.lineCap="round";
    for(let i=0;i<80;i++){ const a=r()*Math.PI*2, d=Math.sqrt(r())*.85, sx=236+Math.cos(a)*d*112, sy=222+Math.sin(a)*d*58; x.strokeStyle=["#c98a3a","#b8772c","#dba15a"][i%3]; x.lineWidth=6; x.beginPath(); x.moveTo(sx,sy); x.bezierCurveTo(sx+(r()-.5)*70,sy+(r()-.5)*40,sx+(r()-.5)*70,sy+(r()-.5)*40,sx+(r()-.5)*60,sy+(r()-.5)*30); x.stroke(); }
    x.restore();
    for(let i=0;i<18;i++){ const a=r()*Math.PI*2, d=Math.sqrt(r())*.7; E(x,236+Math.cos(a)*d*110,220+Math.sin(a)*d*55,12,5,"#ecc895",null,0,r()*3); }
    for(let i=0;i<14;i++){ const a=r()*Math.PI*2, d=Math.sqrt(r())*.75; E(x,236+Math.cos(a)*d*110,220+Math.sin(a)*d*55,11,6,i%2?"#4f8f37":"#6fb04d",null,0,r()*3); }
    for(let i=0;i<30;i++) E(x,170+r()*140,190+r()*60,3,2.5,"#8a4a1c");
    for(let i=0;i<5;i++) E(x,190+r()*110,200+r()*40,5,5,"#d8402b");
  },
  roti(x){
    shade(x,244,300,170,22);
    R(x,96,214,290,92,16,grad(x,0,214,0,306,[[0,"#c38f5b"],[1,"#9b6a3e"]]));
    x.save(); x.strokeStyle="rgba(0,0,0,.08)"; x.lineWidth=2; for(let i=0;i<4;i++){ x.beginPath(); x.moveTo(110,236+i*18); x.lineTo(372,232+i*18); x.stroke(); } x.restore();
    R(x,140,178,200,76,24,"#e8b56e","#b8742f",8);
    R(x,142,160,196,24,12,"#8fb34e"); for(const a of [170,214,262,300]) E(x,a,186,9,12,"#8fb34e");
    R(x,140,92,200,76,24,"#f0c47f","#c07d36",8);
    x.save(); x.strokeStyle="rgba(150,85,30,.45)"; x.lineWidth=6; x.lineCap="round"; for(let i=0;i<4;i++){ x.beginPath(); x.moveTo(176+i*40,108); x.lineTo(156+i*40,152); x.stroke(); } x.restore();
    R(x,212,74,58,28,6,"#fff2bd","rgba(0,0,0,.05)",2); E(x,226,82,10,4,"rgba(255,255,255,.7)");
  },
  pisang(x){
    plate(x); const r=rng(17);
    for(const [a,b,rot] of [[176,214,-.45],[248,198,.15],[312,224,-.25],[204,256,.3],[286,264,-.1]]){ x.save(); x.translate(a,b); x.rotate(rot); E(x,0,0,54,23,grad(x,0,-23,0,23,[[0,"#f2bd5c"],[1,"#c97f22"]]),"#a8611a",3); for(let k=0;k<12;k++) E(x,(r()-.5)*84,(r()-.5)*30,3,2,"rgba(140,80,20,.5)"); x.restore(); }
    x.save(); x.lineCap="round"; x.strokeStyle="#fffaf0"; x.lineWidth=5; x.beginPath(); x.moveTo(140,200); x.bezierCurveTo(200,170,220,280,280,230); x.bezierCurveTo(320,200,330,270,350,250); x.stroke();
    x.lineWidth=4; for(let i=0;i<70;i++){ const px=150+r()*190, py=190+r()*90, a=r()*Math.PI; x.strokeStyle=i%3?"#f7dc6f":"#f2c94c"; x.beginPath(); x.moveTo(px,py); x.lineTo(px+Math.cos(a)*12,py+Math.sin(a)*12); x.stroke(); }
    x.restore();
  },
  kentang(x){
    shade(x,240,304,170,18);
    E(x,112,286,40,16,"#ffffff","rgba(0,0,0,.06)",2); E(x,112,282,32,10,"#d8352a");
    E(x,368,288,40,16,"#ffffff","rgba(0,0,0,.06)",2); E(x,368,284,32,10,"#fff3cf");
    const r=rng(5); for(let i=0;i<20;i++){ const fx=180+r()*120, h=110+r()*50, a=(r()-.5)*.5; x.save(); x.translate(fx,212); x.rotate(a); R(x,-9,-h,18,h+20,3,grad(x,-9,0,9,0,[[0,"#f8d468"],[1,"#e5a63a"]]),"#d18e2a",1.5); x.restore(); }
    const box=[[166,190],[314,190],[292,302],[188,302]];
    P(x,box,"#c8402e"); x.save(); P(x,box); x.clip(); x.fillStyle="#f6efe4"; for(const sx of [200,240,280]){ P(x,[[sx-8,190],[sx+8,190],[sx+5,302],[sx-5,302]]); x.fill(); } x.restore();
    R(x,160,182,160,16,5,"#b23526");
  },
  croissant(x){
    x.save(); x.translate(240,214); x.rotate(.12); R(x,-150,-108,300,216,8,"#f4ede1","#e3d6c1",2); x.restore();
    shade(x,240,262,140,22);
    const segs=[-3,3,-2,2,-1,1,0];
    for(const i of segs){ const t=i*.36, cx=240+Math.sin(t)*104, cy=292-Math.cos(t)*104, rx=48-Math.abs(i)*7, ry=36-Math.abs(i)*5;
      E(x,cx,cy,rx,ry,grad(x,0,cy-ry,0,cy+ry,[[0,"#f4bf68"],[1,"#c4762b"]]),"#a85f1f",2.5,t);
      x.save(); x.strokeStyle="rgba(255,225,160,.75)"; x.lineWidth=3; x.beginPath(); x.ellipse(cx,cy-4,rx*.6,ry*.45,t,Math.PI*1.1,Math.PI*1.9); x.stroke(); x.restore(); }
  }
};
const ART_BG = {espresso:["#f3e6d6","#dcc3a2"],americano:["#e2ecef","#b7cfd6"],kopisusu:["#f3e2cd","#ddb98c"],cappuccino:["#efe5d8","#d6bea2"],latte:["#ebe4da","#cdbfa9"],v60:["#e6ede4","#c2d1bd"],matcha:["#e7f0de","#bdd6a5"],cokelat:["#f2e1d8","#d8b5a1"],teh:["#f7e8d6","#ebc394"],nasgor:["#f5e4cd","#e4c08a"],mie:["#f4e7d2","#dfc293"],roti:["#eef0de","#d2d9ad"],pisang:["#f7ebd2","#e9cc8e"],kentang:["#f9e6d8","#ecbd9b"],croissant:["#f5e8d8","#e2c49b"]};
const KIND_RULES = [[/paket/,"nasgor"],[/air mineral|lemon/,"teh"],[/espresso/,"espresso"],[/americano|long black/,"americano"],[/aren|kopi susu/,"kopisusu"],[/cappuccino|flat white/,"cappuccino"],[/matcha|green tea/,"matcha"],[/latte/,"latte"],[/v60|single origin|manual|tubruk/,"v60"],[/cokelat|coklat|chocolate/,"cokelat"],[/teh|tea|leci/,"teh"],[/nasi/,"nasgor"],[/mie|bakmi|kwetiau|pasta/,"mie"],[/roti|toast|sandwich/,"roti"],[/pisang/,"pisang"],[/kentang|fries/,"kentang"],[/croissant|pastry|donat|kue/,"croissant"]];
function kindOf(m){ const n=String(m.name||"").toLowerCase(); for(const [re,k] of KIND_RULES) if(re.test(n)) return k; return ({"Kopi":"latte","Non-Kopi":"teh","Minuman":"teh","Paket":"nasgor","Makanan":"nasgor","Camilan":"kentang"})[m.cat]||"latte"; }
function d2b(d){
  try{ const i=d.indexOf(","); const mime=(d.slice(0,i).match(/^data:(image\/(?:jpeg|png|webp));base64$/)||[])[1]; if(!mime) return null;
    const bin=atob(d.slice(i+1)); const u=new Uint8Array(bin.length); for(let k=0;k<bin.length;k++) u[k]=bin.charCodeAt(k);
    return URL.createObjectURL(new Blob([u],{type:mime})); } catch(e){ return null; }
}
const artCache=new Map();
function artUrl(k){
  if (artCache.has(k)) return artCache.get(k);
  const c=document.createElement("canvas"); c.width=AW; c.height=AH; const x=c.getContext("2d");
  const [a,b]=ART_BG[k]||["#eeeeee","#cccccc"]; x.fillStyle=rgrad(x,240,140,20,340,[[0,a],[1,b]]); x.fillRect(0,0,AW,AH);
  try{ DRAW[k](x); }catch(e){ console.warn(k,e); }
  const u=d2b(c.toDataURL("image/jpeg",.9))||""; artCache.set(k,u); return u;
}
async function shrinkPhoto(file){
  if (!file || !/^image\//.test(file.type)) throw new Error("Pilih file gambar (JPG atau PNG).");
  if (file.size>15*1024*1024) throw new Error("Foto terlalu besar, maksimal 15 MB.");
  const url=URL.createObjectURL(file);
  try{
    const img=await new Promise((res,rej)=>{ const i=new Image(); i.onload=()=>res(i); i.onerror=()=>rej(new Error("Format foto tidak bisa dibaca di browser ini. Coba JPG atau PNG.")); i.src=url; });
    const c=document.createElement("canvas"); c.width=AW; c.height=AH; const x=c.getContext("2d");
    const s=Math.max(AW/img.naturalWidth, AH/img.naturalHeight), w=img.naturalWidth*s, h=img.naturalHeight*s;
    x.drawImage(img,(AW-w)/2,(AH-h)/2,w,h);
    let q=.8, d=c.toDataURL("image/jpeg",q); while(d.length>180000 && q>.4){ q-=.1; d=c.toDataURL("image/jpeg",q); }
    return d;
  } finally { URL.revokeObjectURL(url); }
}

/* ================== Hero billiard (canvas) ================== */
function ball(x,cx,cy,r,color,num,stripe){
  x.save();
  E(x,cx+r*.18,cy+r*.9,r*.95,r*.28,"rgba(0,0,0,.35)");
  x.beginPath(); x.arc(cx,cy,r,0,Math.PI*2); x.clip();
  x.fillStyle=stripe?"#f7f4ec":color; x.fillRect(cx-r,cy-r,r*2,r*2);
  if (stripe){ x.fillStyle=color; x.fillRect(cx-r,cy-r*.52,r*2,r*1.04); }
  x.fillStyle=rgrad(x,cx-r*.35,cy-r*.4,r*.05,r*1.3,[[0,"rgba(255,255,255,.55)"],[.35,"rgba(255,255,255,0)"],[1,"rgba(0,0,0,.45)"]]); x.fillRect(cx-r,cy-r,r*2,r*2);
  x.restore();
  if (num){ E(x,cx,cy,r*.42,r*.42,"#fbfaf5"); x.fillStyle="#111"; x.font=`700 ${Math.round(r*.5)}px "Plus Jakarta Sans", sans-serif`; x.textAlign="center"; x.textBaseline="middle"; x.fillText(String(num),cx,cy+1); }
}
function drawHero(x){
  const W=960,H=400;
  x.fillStyle=grad(x,0,0,W,H,[[0,"#04061f"],[.55,"#0d1170"],[1,"#2329c9"]]); x.fillRect(0,0,W,H);
  x.save(); x.globalCompositeOperation="lighter";
  for (const [a,b,w,al] of [[300,-40,180,.10],[520,-40,140,.08],[700,-40,200,.07]]){
    x.fillStyle=grad(x,0,0,0,H,[[0,`rgba(246,205,90,${al})`],[1,"rgba(246,205,90,0)"]]);
    P(x,[[a,b],[a+w,b],[a+w*1.6,H],[a-w*.6,H]]); x.fill();
  }
  const r=rng(77);
  for (let i=0;i<70;i++){ const px=r()*W, py=r()*H*.75, s=r()*2.4+.4; x.shadowColor="rgba(255,214,110,.9)"; x.shadowBlur=8; E(x,px,py,s,s,`rgba(255,${200+Math.floor(r()*40)},120,${.4+r()*.5})`); }
  x.restore();
  // meja: rail kayu + felt biru
  P(x,[[250,250],[W+40,232],[W+40,H],[180,H]],grad(x,0,232,0,260,[[0,"#3b230f"],[1,"#1c1006"]]));
  P(x,[[270,262],[W+40,246],[W+40,H],[205,H]],grad(x,0,246,0,H,[[0,"#2b6df0"],[1,"#0f3aa8"]]));
  E(x,290,268,13,7,"#05091c");
  ball(x,700,318,46,"#f2c21b",9,true);
  ball(x,812,338,40,"#111111",8,false);
  ball(x,598,350,32,"#c8231d",3,false);
  ball(x,505,330,30,"#fbfaf3",0,false);
  // stik
  x.save(); x.lineCap="round";
  x.strokeStyle=grad(x,240,200,470,322,[[0,"#2a1406"],[.55,"#b9864a"],[.9,"#efe2c4"],[1,"#2a6cf0"]]); x.lineWidth=12;
  x.beginPath(); x.moveTo(170,214); x.lineTo(472,322); x.stroke(); x.restore();
}
let heroCache=null;
function heroUrl(){
  if (heroCache) return heroCache;
  const c=document.createElement("canvas"); c.width=960; c.height=400; drawHero(c.getContext("2d"));
  heroCache=d2b(c.toDataURL("image/jpeg",.88))||""; return heroCache;
}

/* ================== Actions ================== */
function myOrders(){ return S.orders.slice().sort((a,b)=>b.createdAt-a.createdAt); }
function cartItems(){
  return Object.entries(UI.cart).filter(([,q])=>q>0).map(([id,qty])=>{ const m=menuById(id); return m?{menuId:id,name:m.name,price:m.price,qty}:null; }).filter(Boolean);
}
function sessOf(tableId){ return S.sessions.find(s=>s.tableId===tableId && isLive(s)); }
function billOf(tableId){ return S.sessions.filter(s=>s.tableId===tableId && s.status==="tagihan"); }
async function custCall(reason, msg){
  if (Date.now()-(UI.lastCall[reason]||0)<60000) return toast("Sudah dipanggil. Tunggu sebentar ya.");
  if (await attempt(api("call",{token:UI.token, session:SID, reason}))) { UI.lastCall[reason]=Date.now(); toast(msg); }
}
const A = {
  nav(d){ go(d.v); },
  cat(d){ UI.cat=d.v; render(); },
  inc(d){ const m=menuById(d.id); if(!m||m.available===false) return; UI.cart[d.id]=Math.min(MAX_QTY,(UI.cart[d.id]||0)+1); render(); },
  dec(d){ UI.cart[d.id]=Math.max(0,(UI.cart[d.id]||0)-1); render(); },
  sheet(){ UI.sheet=true; UI.sheetAnim=true; render(); UI.sheetAnim=false; },
  closeSheet(){ UI.sheet=false; render(); },
  pay(d){ UI.pay=d.v; UI.payTouched=true; render(); },
  async place(){
    const items=cartItems(); if(!items.length) return toast("Keranjang masih kosong.");
    UI.busy=true; render();
    UI.idem = UI.idem || rid(20);
    try {
      const j=await api("order",{token:UI.token, session:SID, idem:UI.idem, pay:UI.pay, name:UI.custName, note:UI.note, items:items.map(i=>({menuId:i.menuId, qty:i.qty}))});
      UI.idem=null; UI.cart={}; UI.note=""; UI.sheet=false;
      S.orders=[j.order, ...S.orders.filter(o=>o.id!==j.order.id)]; UI.activeOrderId=j.order.id; toTop();
      if (j.order.payMethod==="tab") { toast("Pesanan masuk ke dapur dan ditambahkan ke tagihan meja."); loadMine(); }
    } catch(e) {
      if (!e.net) UI.idem=null;
      if (e.data && e.data.orderId){ UI.sheet=false; UI.activeOrderId=e.data.orderId; await loadMine(); }
      if (e.data && e.data.refresh) { UI.payTouched=false; await loadTable(); }
      toast(e.message,"crit");
    } finally { UI.busy=false; render(); }
  },
  async simPaid(d){ if(await attempt(api("simpay",{session:SID,id:d.id}),"Pembayaran diterima. Pesanan masuk ke dapur.")) await loadMine(); },
  async renewQr(d){ if(await attempt(api("renew",{session:SID,id:d.id}))) await loadMine(); },
  async custCancel(d){ if(await attempt(api("cancel",{session:SID,id:d.id}),"Pesanan dibatalkan.")){ await loadMine(); } },
  viewOrder(d){ UI.activeOrderId=d.id; toTop(); render(); },
  backMenu(){ UI.activeOrderId=null; toTop(); render(); },
  callWaiter(){ custCall("pelayan", "Pelayan sedang menuju "+(S.table?S.table.name:"mejamu")+"."); },
  callStart(){ custCall("mulai", "Operator sudah dipanggil untuk menyalakan meja."); },
  callExtend(){ custCall("perpanjang", "Permintaan tambah waktu dikirim ke operator."); },
  callBill(){ custCall("bill", "Operator akan menghentikan waktu dan menyiapkan bill."); },
  // staf
  async logout(){ await attempt(api("logout")); S.staff=false; S.user=null; for(const k in seen) delete seen[k]; S.orders=[]; S.sessions=[]; S.today=null; stopPoll(); UI.modal=null; renderModal(); render(); },
  // akun
  reloadLog(){ loadUsers(); },
  openPw(){ UI.modal={type:"pw"}; renderModal(); setTimeout(()=>{ const el=document.getElementById("pwOld"); if(el) el.focus(); },30); },
  async doPw(){
    const v=id=>(document.getElementById(id)||{}).value||"";
    if (v("pwNew")!==v("pwNew2")) return toast("Ulangi password baru belum sama.","crit");
    if (await attempt(api("passwordChange",{old:v("pwOld"), password:v("pwNew")}),"Password diganti. Perangkat lain yang memakai akun ini otomatis keluar.")){ UI.modal=null; renderModal(); }
  },
  openReset(d){ const u=S.users.find(x=>x.id===d.id); if(!u) return; UI.modal={type:"reset", u}; renderModal(); setTimeout(()=>{ const el=document.getElementById("rsPw"); if(el) el.focus(); },30); },
  async doReset(){
    const m=UI.modal; if(!m) return; const v=id=>(document.getElementById(id)||{}).value||"";
    if (v("rsPw")!==v("rsPw2")) return toast("Ulangi password belum sama.","crit");
    if (await attempt(api("userResetPassword",{id:m.u.id, password:v("rsPw")}),`Password ${m.u.name} diganti. Berikan langsung ke orangnya, jangan lewat grup chat.`)){ UI.modal=null; renderModal(); loadUsers(); }
  },
  async toggleUser(d){ const u=S.users.find(x=>x.id===d.id); if(!u) return; if(await attempt(api("userUpdate",{id:u.id, active:!u.active}), u.active?`${u.name} dinonaktifkan dan langsung keluar dari semua perangkat.`:`${u.name} aktif lagi.`)) loadUsers(); },
  async addUser(){
    const body={name:UI.newName, username:UI.newUser.trim().toLowerCase(), role:UI.newRole, password:UI.newPw};
    if (await attempt(api("userAdd",body),`Akun ${body.username} dibuat.`)){ UI.newName=""; UI.newUser=""; UI.newPw=""; loadUsers(); }
  },
  async doneCall(d){ if(await attempt(api("resolveCall",{id:d.id}))) loadBoard(); },
  filter(d){ UI.filter=d.v; render(); },
  floorKind(d){ UI.floorKind=d.v; render(); },
  toggleOpen(d){ UI.open[d.id]=!UI.open[d.id]; render(); },
  async cashPaid(d){ if(await attempt(api("cashpaid",{id:d.id}),"Pembayaran tunai dicatat. Pesanan masuk ke dapur.")) loadBoard(); },
  async qrisPaid(d){ if(await attempt(api("cashpaid",{id:d.id, method:"qris"}),"Pembayaran QRIS dicatat. Pesanan masuk ke dapur.")) loadBoard(); },
  async status(d){ await attempt(api("status",{id:d.id,to:d.v})); loadBoard(); },
  askCancel(d){ UI.confirm={kind:"cancel", id:d.id}; render(); },
  askRotate(d){ UI.confirm={kind:"rotate", id:d.id}; render(); },
  noConfirm(){ UI.confirm=null; render(); },
  async yesConfirm(){
    const c=UI.confirm; UI.confirm=null; render();
    if (c.kind==="cancel"){ await attempt(api("status",{id:c.id,to:"batal"}),"Pesanan dibatalkan."); loadBoard(); }
    if (c.kind==="rotate"){ if(await attempt(api("tableRotate",{id:c.id}),"Kode QR diganti. Cetak ulang kartu meja ini; QR lama sudah tidak berlaku.")) { qrCache.clear(); loadTables(); } }
  },
  // sesi main
  async openStart(d){ UI.startName=""; await loadTarif(); const t=S.floor.find(x=>x.id===d.id); if(!t) return; UI.modal={type:"start", t, pick:"loss"}; renderModal(); setTimeout(()=>{ const el=document.getElementById("startName"); if(el) el.focus(); },30); },
  pickStart(d){ if(UI.modal) { UI.modal.pick=d.v; renderModal(); } },
  async doStart(){
    const m=UI.modal; if(!m||UI.busy) return; UI.busy=true; renderModal();
    const isPkg=m.pick!=="loss";
    const ok=await attempt(api("sessionStart",{tableId:m.t.id, mode:isPkg?"paket":"loss", packageId:isPkg?m.pick:undefined, name:UI.startName}), m.t.name+" mulai main.");
    UI.busy=false; if(ok){ UI.modal=null; } renderModal(); loadBoard();
  },
  async extend(d){ if(await attempt(api("sessionExtend",{id:d.id, minutes:Number(d.v)}))) { toast("Waktu ditambah "+durText(Number(d.v))+"."); loadBoard(); } },
  async pause(d){ if(await attempt(api("sessionPause",{id:d.id}),"Waktu main dijeda.")) loadBoard(); },
  async resume(d){ if(await attempt(api("sessionResume",{id:d.id}),"Waktu main dilanjutkan.")) loadBoard(); },
  openMove(d){ const s=S.sessions.find(x=>x.id===d.id); if(!s) return; UI.modal={type:"move", s}; renderModal(); },
  async doMove(d){ const m=UI.modal; if(!m) return; if(await attempt(api("sessionMove",{id:m.s.id,toTableId:d.id}),"Pindah ke meja baru. Waktu & tagihan ikut pindah.")){ UI.modal=null; renderModal(); loadBoard(); } },
  async stop(d){
    const s=S.sessions.find(x=>x.id===d.id);
    const j=await attempt(api("sessionStop",{id:d.id}));
    if (j){ await loadBoard(); A.openBill({id:d.id}); }
    else if (s) loadBoard();
  },
  openCancelSess(d){ UI.cancelReason=""; const s=S.sessions.find(x=>x.id===d.id); if(!s) return; UI.modal={type:"cancel", s}; renderModal(); },
  async doCancelSess(){ const m=UI.modal; if(!m) return; if(await attempt(api("sessionCancel",{id:m.s.id, reason:UI.cancelReason}),"Sesi dibatalkan dan dicatat di audit log.")){ UI.modal=null; renderModal(); loadBoard(); } },
  async openBill(d){
    try { const j=await api("sessionDetail",{id:d.id}); UI.modal={type:"bill", data:j}; renderModal(); }
    catch(e){ toast(e.message,"crit"); }
  },
  async payBill(d){
    const m=UI.modal; if(!m||UI.busy) return; UI.busy=true; renderModal();
    const ok=await attempt(api("sessionPay",{id:m.data.session.id, method:d.v}), "Lunas. Terima kasih!");
    UI.busy=false;
    if (ok) { try { UI.modal={type:"bill", data:await api("sessionDetail",{id:m.data.session.id})}; } catch(e){} }
    renderModal(); loadBoard();
  },
  printReceipt(){
    const r=UI.modal && UI.modal.type==="bill";
    if (r) document.body.classList.add("pr");
    window.print();
    if (r) setTimeout(()=>document.body.classList.remove("pr"), 500);
  },
  async maint(d){ if(await attempt(api("tableMaint",{id:d.id,on:d.v==="1"}), d.v==="1"?"Meja ditandai perawatan.":"Meja siap dipakai lagi.")) loadBoard(); },
  // tarif & paket
  async saveRates(){
    const v=id=>Math.round(Number((document.getElementById(id)||{}).value));
    const body={pool:[0,1,2].map(i=>v("rate-pool-"+i)), vip:[0,1,2].map(i=>v("rate-vip-"+i)), block:v("rate-block"), minMin:v("rate-min"), grace:v("rate-grace")};
    if (await attempt(api("ratesSave",body),"Tarif disimpan. Berlaku untuk sesi yang sedang berjalan juga.")) loadTarif();
  },
  async togglePkg(d){ const p=(S.tarif?.packages||[]).find(x=>x.id===d.id); if(!p) return; if(await attempt(api("packageUpdate",{id:d.id, active:!p.active}))) loadTarif(); },
  // laporan
  async repShift(d){ const t=new Date((UI.repDate||bizDate())+"T00:00:00Z"); t.setUTCDate(t.getUTCDate()+Number(d.v)); UI.repDate=t.toISOString().slice(0,10); S.report=null; render(); loadReport(); },
  // menu & meja
  async toggleMenu(d){ const m=menuById(d.id); if(!m) return; if(await attempt(api("menuUpdate",{id:d.id, available:m.available===false}))) loadMenuAll(); },
  async resetPhoto(d){ if(await attempt(api("menuResetPhoto",{id:d.id}),"Kembali memakai ilustrasi.")) loadMenuAll(); },
  async addTable(d){ if(await attempt(api("tableAdd",{kind:d.v}),"Meja ditambahkan.")) { loadTables(); loadBoard(); } },
  async saveBrand(){ const v=(UI.brandDraft??S.brand).trim(); if(await attempt(api("settingsSave",{brand:v}),"Nama tempat disimpan.")){ UI.brandDraft=null; loadBoard(); } },
  async copy(d){ try { await navigator.clipboard.writeText(d.v); toast("Tautan disalin."); } catch(e) { toast("Tidak bisa menyalin. Salin manual dari teks di bawah QR."); } },
  openLink(d){ window.open(d.v, "_blank", "noopener"); },
  async preview(d){
    const t=S.tables.find(x=>x.id===d.id); if(!t) return;
    const blob=await cardBlob(t); UI.modal={type:"card", t, url:URL.createObjectURL(blob), blob}; renderModal();
  },
  closeModal(){ if(UI.modal && UI.modal.url) URL.revokeObjectURL(UI.modal.url); UI.modal=null; UI.busy=false; renderModal(); },
  dlCard(){ const m=UI.modal; if(m && m.blob) saveBlob("kartu-"+slug(m.t.name)+".png", m.blob); },
  async dlAll(){
    if (typeof JSZip==="undefined") return toast("Pustaka ZIP gagal dimuat.","crit");
    UI.busy=true; render();
    try { const zip=new JSZip(); for (const t of S.tables) zip.file("kartu-"+slug(t.name)+".png", await cardBlob(t)); saveBlob("kartu-qr-canon.zip", await zip.generateAsync({type:"blob"})); }
    finally { UI.busy=false; render(); }
  }
};

/* Kartu QR meja siap cetak (A6, 300 dpi) — gaya poster Canon: navy, emas, huruf tebal */
async function cardBlob(t){
  try { await document.fonts.ready; } catch(e) {}
  const W=1240,H=1748, c=document.createElement("canvas"); c.width=W; c.height=H; const x=c.getContext("2d");
  x.fillStyle=grad(x,0,0,W,H,[[0,"#04061f"],[.6,"#0d1170"],[1,"#2329c9"]]); x.fillRect(0,0,W,H);
  const hero=document.createElement("canvas"); hero.width=960; hero.height=400; drawHero(hero.getContext("2d"));
  x.globalAlpha=.55; x.drawImage(hero,0,H-W*400/960,W,W*400/960); x.globalAlpha=1;
  const gold=grad(x,0,0,0,H,[[0,"#f8dc7a"],[.5,"#d9a521"],[1,"#b07c10"]]);
  x.textAlign="center"; x.fillStyle=gold;
  x.font='700 120px "Cinzel", Georgia, serif'; x.fillText(String(S.brand||"Canon Billiard").split(/\s+/)[0].toUpperCase(), W/2, 190);
  x.font='600 36px "Plus Jakarta Sans", sans-serif'; x.save(); x.letterSpacing="18px"; x.fillText(String(S.brand||"").split(/\s+/).slice(1).join(" ").toUpperCase(), W/2+9, 250); x.restore();
  // pita emas dengan nama meja
  x.fillStyle=gold; P(x,[[120,300],[W-120,300],[W-160,470],[160,470]]); x.fill();
  x.fillStyle="#0b0e3c"; x.font='400 150px "Anton", Impact, sans-serif'; x.fillText((t.kind==="resto"?"":"MEJA ")+t.name.toUpperCase(), W/2, 440);
  x.fillStyle="#ffffff"; x.font='600 40px "Plus Jakarta Sans", sans-serif';
  x.fillText(t.kind==="resto"?"Scan untuk pesan makanan & minuman":"Scan: cek waktu main · pesan F&B · panggil operator", W/2, 550);
  const q=qrCanvas(qrText(t), 640);
  x.fillStyle="#ffffff"; x.strokeStyle="#d9a521"; x.lineWidth=10;
  x.beginPath(); if(x.roundRect) x.roundRect(W/2-360, 600, 720, 720, 36); else x.rect(W/2-360,600,720,720); x.fill(); x.stroke();
  if (q) x.drawImage(q, W/2-320, 640, 640, 640);
  x.fillStyle=gold; x.font='400 56px "Anton", Impact, sans-serif'; x.fillText("ALL TIME GET FREE ICE TEA", W/2, 1440);
  x.fillStyle="#ffffff"; x.font='500 34px "Plus Jakarta Sans", sans-serif'; x.fillText(ADDRESS+" · "+HOURS, W/2, 1510);
  x.fillStyle="rgba(255,255,255,.6)"; x.font='500 28px "Plus Jakarta Sans", sans-serif'; x.fillText(location.host+"/m/"+t.token.slice(0,4)+"••••", W/2, 1690);
  return new Promise(r=>c.toBlob(r,"image/png"));
}

/* ================== Routing ================== */
function go(h){ applyHash(h); try { if(location.hash.slice(1)!==h) history.replaceState(null,"","#"+h); } catch(e) {} }
function applyHash(h){
  const v=myViews(); UI.view=v.includes(h)?h:(v[0]||"meja"); toTop(); render();
  if (S.staff && UI.view==="laporan") loadReport();
  if (S.staff && UI.view==="tarif") loadTarif();
  if (S.staff && UI.view==="akun") loadUsers();
}
window.addEventListener("hashchange", ()=>{ if(S.mode==="staff" && S.staff) applyHash(location.hash.slice(1)); });

/* ================== Render: staff ================== */
function netPill(){ return S.net ? `<span class="pill t-ok">Tersambung</span>` : `<span class="pill t-crit">Offline</span>`; }
function staffTop(){
  const unpaid=S.orders.filter(o=>o.status==="menunggu_bayar"&&!isExpired(o)).length;
  const bills=S.sessions.filter(s=>s.status==="tagihan").length;
  const kitchen=S.orders.filter(o=>o.status==="antri"||o.status==="diproses").length;
  const hot=S.sessions.filter(s=>s.status==="main"&&s.mode==="paket"&&s.planSec-liveEl(s,S.sessAt)<=600).length;
  const tab=(v,l,b,cls)=>`<button class="tab" data-act="nav" data-v="${v}" ${UI.view===v?'aria-current="page"':""}>${l}${b?`<span class="badge ${cls||""}">${b}</span>`:""}</button>`;
  return `<header class="top"><div class="top-in">
    ${lockup("sm")}
    <nav class="tabs" aria-label="Halaman staf">${[["meja","Meja billiard",hot+S.calls.length,"warn"],["kasir","Kasir",unpaid+bills],["dapur","Dapur",kitchen,"info"],["laporan","Laporan"],["tarif","Tarif & paket"],["qr","QR meja"],["menu","Menu"],["akun","Akun staf"]].filter(x=>myViews().includes(x[0])).map(x=>tab(...x)).join("")}</nav>
    <div class="grow"></div>${netPill()}
    <button class="btn who" data-act="openPw" title="Ganti password"><span>${esc(S.user?S.user.name:"")}</span><span class="pill t-muted">${esc(S.user?ROLE_LABEL[S.user.role]:"")}</span></button>
    <button class="btn" data-act="logout">Keluar</button>
  </div></header>`;
}
function confirmBar(id, kind){
  if (!UI.confirm || UI.confirm.id!==id || UI.confirm.kind!==kind) return "";
  const msg = kind==="cancel" ? "Batalkan pesanan ini?" : "Ganti kode QR? Kartu lama di meja langsung tidak berlaku.";
  return `<div class="banner t-crit"><span class="grow">${msg}</span><button class="btn" data-act="noConfirm">Tidak</button><button class="btn dangerfill" data-act="yesConfirm">Ya, lanjutkan</button></div>`;
}
function callsBlock(){
  if (!S.calls.length) return "";
  return `<section class="calls" aria-label="Panggilan dari meja">${S.calls.map(c=>`<div class="card call ${c.reason}"><b>${esc(c.tableName)}</b><span class="grow">${CALL_LABEL[c.reason]||"memanggil"} · ${ago(c.at)}</span><button class="btn" data-act="doneCall" data-id="${esc(c.tableId)}">Sudah ditangani</button></div>`).join("")}</section>`;
}
function todayTiles(){
  const t=S.today||{};
  const live=S.sessions.filter(isLive).length, total=S.floor.filter(f=>f.kind!=="resto").length;
  return `<section class="tiles" aria-label="Ringkasan hari ini">
    <div class="card tile gold"><span class="k">Pendapatan hari ini</span><span class="v num">${rp(t.total)}</span><span class="s num">Tunai ${rp(t.tunai)} · QRIS ${rp(t.qris)}</span></div>
    <div class="card tile"><span class="k">Sewa meja</span><span class="v num">${rp(t.tableRevenue)}</span><span class="s num">${t.sessions||0} sesi lunas · rata-rata ${durText(t.avgMin||0)}</span></div>
    <div class="card tile"><span class="k">Canon Cafe (F&B)</span><span class="v num">${rp(t.fnbRevenue)}</span><span class="s num">${t.fnbOrders||0} pesanan lunas</span></div>
    <div class="card tile"><span class="k">Meja dipakai</span><span class="v num">${live}<small>/${total}</small></span><span class="s">${S.sessions.filter(s=>s.status==="tagihan").length} tagihan menunggu bayar</span></div>
  </section>`;
}
function timerHtml(s, at, big){
  const plan=s.mode==="paket"?s.planSec:0;
  return `<span class="timer ${big?"big":""}" data-el="${s.elapsedSec}" data-at="${at}" data-run="${s.status==="main"?1:0}" data-plan="${plan}">${dur(plan?plan-s.elapsedSec:s.elapsedSec)}</span>`;
}
function tableCard(t){
  const s=sessOf(t.id), bills=billOf(t.id);
  const billChip=bills.map(b=>`<button class="chip billchip" data-act="openBill" data-id="${esc(b.id)}">Tagihan ${esc(b.code)} · ${rp(b.total)}</button>`).join("");
  if (t.maint) return `<article class="card tcard maint"><div class="th"><h3>${esc(t.name)}</h3><span class="pill t-muted">${KIND_LABEL[t.kind]}</span></div>
    <div class="tstate">Perawatan</div><div class="tfoot">${billChip}<button class="btn block" data-act="maint" data-id="${esc(t.id)}" data-v="0">Selesai perawatan</button></div></article>`;
  if (!s) return `<article class="card tcard free"><div class="th"><h3>${esc(t.name)}</h3><span class="pill t-muted">${KIND_LABEL[t.kind]}</span></div>
    <div class="tstate">Kosong</div>
    <div class="tfoot">${billChip}<button class="btn primary block" data-act="openStart" data-id="${esc(t.id)}">Mulai main</button>
    <button class="btn ghost small" data-act="maint" data-id="${esc(t.id)}" data-v="1">Tandai perawatan</button></div></article>`;
  const rem=s.mode==="paket"?s.planSec-liveEl(s,S.sessAt):1e9;
  const cls=s.status==="jeda"?"pause":rem<0?"over":rem<=600?"warn":"play";
  return `<article class="card tcard ${cls}" data-sid="${esc(s.id)}"><div class="th"><h3>${esc(t.name)}</h3><span class="pill t-muted">${KIND_LABEL[t.kind]}</span></div>
    <div class="tmode">${s.mode==="paket"?esc(s.packageName):"Main loss · per menit"}${s.customerName?` · ${esc(s.customerName)}`:""}</div>
    <div class="tclock"><span class="tlabel">${s.status==="jeda"?"Dijeda":s.mode==="paket"?(rem<0?"Lewat waktu":"Sisa waktu"):"Lama main"}</span>${timerHtml(s,S.sessAt,true)}</div>
    <div class="tmoney num"><span>Meja ${rp(s.tableCharge)}</span><span>F&B ${rp(s.fnbTotal)}</span><b>${rp(s.total)}</b></div>
    ${s.overtime?`<div class="small crit-text">Termasuk kelebihan waktu ${rp(s.overtime)}</div>`:""}
    <div class="tfoot">
      ${s.mode==="paket"?`<div class="row2"><button class="btn" data-act="extend" data-id="${esc(s.id)}" data-v="30">+30 mnt</button><button class="btn" data-act="extend" data-id="${esc(s.id)}" data-v="60">+1 jam</button></div>`:""}
      <div class="row2">${s.status==="jeda"?`<button class="btn" data-act="resume" data-id="${esc(s.id)}">Lanjutkan</button>`:`<button class="btn" data-act="pause" data-id="${esc(s.id)}">Jeda</button>`}<button class="btn" data-act="openMove" data-id="${esc(s.id)}">Pindah meja</button></div>
      <button class="btn primary block" data-act="stop" data-id="${esc(s.id)}">Stop & tagih</button>
      ${billChip}
      <button class="btn ghost small" data-act="openCancelSess" data-id="${esc(s.id)}">Batalkan sesi (salah input)</button>
    </div></article>`;
}
function renderFloor(){
  const kinds=UI.floorKind==="semua"?["pool","vip"]:[UI.floorKind];
  const chip=(v,l)=>`<button class="chip" data-act="floorKind" data-v="${v}" aria-pressed="${UI.floorKind===v}">${l}</button>`;
  const groups=kinds.map(k=>{ const ts=S.floor.filter(t=>t.kind===k); if(!ts.length) return "";
    return `<section class="fgroup"><h2>${k==="vip"?"VIP Room":"Meja pool"}</h2><div class="floor">${ts.map(tableCard).join("")}</div></section>`; }).join("");
  return `${todayTiles()}${callsBlock()}
    <div class="row"><h1 class="grow">Meja billiard</h1><div class="chips">${chip("semua","Semua")}${chip("pool","Pool")}${chip("vip","VIP")}</div></div>
    <p class="small muted">Kuning = sisa 10 menit, merah = lewat waktu (kelebihan dihitung per ${S.tarif?.rates?.block||15} menit). F&B yang dipesan dari QR meja otomatis masuk tagihan meja.</p>
    ${groups || `<div class="empty">${S.loading?"Memuat meja…":"Belum ada meja billiard. Tambah di menu QR meja."}</div>`}`;
}
function billsBlock(){
  const bills=S.sessions.filter(s=>s.status==="tagihan");
  if (!bills.length) return "";
  return `<section style="display:grid;gap:10px"><h2>Tagihan meja menunggu bayar</h2>${bills.map(s=>`<article class="card order"><div class="stripe warn"></div><div class="body"><div class="head">
    <div><div class="code">${esc(s.tableName)}</div><div class="small muted">${esc(s.code)} · selesai ${clock(s.endedAt)}</div></div>
    <div class="small">${s.mode==="paket"?esc(s.packageName):"Main loss"} · ${durText(s.elapsedSec/60)}${s.customerName?` · ${esc(s.customerName)}`:""}<br><span class="muted">Meja ${rp(s.tableCharge)} · F&B ${rp(s.fnbTotal)}</span></div>
    <div class="num" style="font-weight:800;font-size:18px">${rp(s.total)}</div>
    <button class="btn primary" data-act="openBill" data-id="${esc(s.id)}">Bayar</button></div></div></article>`).join("")}</section>`;
}
function renderKasir(){
  const F={aktif:o=>!["selesai","batal"].includes(o.status), bayar:o=>o.status==="menunggu_bayar", dapur:o=>["antri","diproses","siap"].includes(o.status), tab:o=>o.payMethod==="tab", selesai:o=>o.status==="selesai", batal:o=>o.status==="batal", semua:()=>true};
  const list=S.orders.filter(F[UI.filter]||F.aktif).sort((a,b)=>b.createdAt-a.createdAt);
  const chip=(v,l)=>`<button class="chip" data-act="filter" data-v="${v}" aria-pressed="${UI.filter===v}">${l}</button>`;
  return `${todayTiles()}${callsBlock()}${billsBlock()}
  <section style="display:grid;gap:12px">
    <div class="row"><h2 class="grow">Pesanan F&B</h2><div class="chips">${chip("aktif","Aktif")}${chip("bayar","Menunggu bayar")}${chip("tab","Tagihan meja")}${chip("dapur","Di dapur")}${chip("selesai","Selesai")}${chip("batal","Batal")}${chip("semua","Semua")}</div></div>
    <div class="orders">${list.length?list.map(orderRow).join(""):`<div class="empty">${S.loading?"Memuat pesanan…":"Belum ada pesanan di filter ini. Scan salah satu QR meja dengan HP untuk mencoba."}</div>`}</div>
  </section>`;
}
function orderRow(o){
  const st=stateOf(o); const open=UI.open[o.id];
  const n=(o.items||[]).reduce((s,i)=>s+i.qty,0);
  let acts="";
  if (o.status==="menunggu_bayar"){
    if (o.payMethod==="tunai") acts+=`<button class="btn primary" data-act="cashPaid" data-id="${esc(o.id)}">Terima tunai ${rp(o.total)}</button><button class="btn" data-act="qrisPaid" data-id="${esc(o.id)}" title="Tekan setelah notifikasi dana masuk terlihat di HP/EDC kasir">Sudah bayar QRIS</button>`;
    acts+=`<button class="btn danger" data-act="askCancel" data-id="${esc(o.id)}">Batalkan</button>`;
  }
  if (o.status==="antri" && o.payStatus==="tab") acts+=`<button class="btn danger" data-act="askCancel" data-id="${esc(o.id)}">Batalkan</button>`;
  if (o.status==="siap") acts+=`<button class="btn primary" data-act="status" data-v="selesai" data-id="${esc(o.id)}">Sudah diantar</button>`;
  return `<article class="card order"><div class="stripe ${st.tone}"></div><div class="body">
    <div class="head">
      <div><div class="code">${esc(o.code)}</div><div class="small muted">${esc(o.tableName)} · ${clock(o.createdAt)}</div></div>
      <button class="btn ghost" style="justify-content:flex-start;text-align:left;padding:4px 0" data-act="toggleOpen" data-id="${esc(o.id)}" aria-expanded="${!!open}">
        <span>${esc(o.customerName||"Tanpa nama")} · ${n} item<br><span class="small muted">${open?"Sembunyikan rincian":"Lihat rincian"}</span></span></button>
      <div style="text-align:right"><div class="num" style="font-weight:700">${rp(o.total)}</div><div class="small muted">${payLabel(o)}</div></div>
      <span class="pill t-${st.tone}">${st.label}</span>
    </div>
    ${open?`<div class="items">${(o.items||[]).map(i=>`<div><span>${i.qty}× ${esc(i.name)}</span><span class="num">${rp(i.price*i.qty)}</span></div>`).join("")}
      <div class="small muted"><span>Subtotal ${rp(o.subtotal)} · Layanan ${rp(o.service)} · PB1 ${rp(o.tax)}</span><span class="mono">${esc(o.payRef||"")}</span></div></div>`:""}
    ${o.note?`<div class="note"><b>Catatan:</b> ${esc(o.note)}</div>`:""}
    ${acts?`<div class="row">${acts}</div>`:""}
    ${confirmBar(o.id,"cancel")}
  </div></article>`;
}
function renderDapur(){
  const col=(st,title,next,label)=>{
    const rows=S.orders.filter(o=>o.status===st).sort((a,b)=>(a.paidAt||a.createdAt)-(b.paidAt||b.createdAt));
    return `<section class="col" aria-label="${title}"><div class="col-h"><h2>${title}</h2><span class="pill t-muted num">${rows.length}</span></div>
      ${rows.length?rows.map(o=>{ const m=mins(o.paidAt||o.createdAt); const tone=m>=15?"crit":m>=8?"warn":"";
        return `<article class="card kcard"><div class="kh ${tone}"><div><div class="code">${esc(o.tableName)}</div><div class="small muted">${esc(o.code)} · ${esc(o.customerName||"Tanpa nama")}${o.payMethod==="tab"?" · tagihan meja":""}</div></div>
          <span class="pill ${tone?"t-"+tone:"t-ok"} num">${m} mnt</span></div>
          <div class="kb">${(o.items||[]).map(i=>`<div><span class="qty num">${i.qty}×</span> ${esc(i.name)}</div>`).join("")}${o.note?`<div class="note">${esc(o.note)}</div>`:""}</div>
          <div class="kf">${next==="selesai" && S.user && S.user.role==="dapur" ? `<div class="small muted" style="text-align:center">Menunggu diantar kasir/pelayan</div>` : `<button class="btn primary block" data-act="status" data-v="${next}" data-id="${esc(o.id)}">${label}</button>`}</div></article>`;}).join("")
      :`<div class="empty">Kosong</div>`}</section>`;
  };
  return `<div class="row"><h1 class="grow">Dapur & bar Canon Cafe</h1><span class="small muted">Muncul: pesanan lunas dan pesanan yang masuk tagihan meja. Kuning setelah 8 menit, merah setelah 15 menit.</span></div>
  <div class="kds">${col("antri","Antrian","diproses","Mulai buat")}${col("diproses","Sedang dibuat","siap","Tandai siap")}${col("siap","Siap diantar","selesai","Sudah diantar")}</div>`;
}
function renderLaporan(){
  const r=S.report; const d=UI.repDate||bizDate();
  const head=`<div class="row"><h1 class="grow">Laporan harian</h1>
    <button class="btn" data-act="repShift" data-v="-1" aria-label="Hari sebelumnya">‹</button>
    <input type="date" id="repDate" value="${esc(d)}" data-change="repDate" style="width:auto">
    <button class="btn" data-act="repShift" data-v="1" aria-label="Hari berikutnya">›</button>
    <button class="btn no-print" data-act="printReceipt">Cetak</button></div>
    <p class="small muted">Satu hari usaha = 05.00 sampai 05.00 besoknya, jadi pemain sampai jam 03.00 tetap masuk ke tanggal yang sama.</p>`;
  if (!r || r.date!==d) return head+`<div class="empty">Memuat laporan…</div>`;
  const maxH=Math.max(1,...r.hours.map(h=>h.n));
  const hours=[...r.hours.slice(11),...r.hours.slice(0,4)];
  return `${head}
  <section class="tiles printable">
    <div class="card tile gold"><span class="k">Total pendapatan</span><span class="v num">${rp(r.total)}</span><span class="s num">Tunai ${rp(r.tunai)} · QRIS ${rp(r.qris)}</span></div>
    <div class="card tile"><span class="k">Sewa meja</span><span class="v num">${rp(r.tableRevenue)}</span><span class="s">${r.sessions} sesi · rata-rata ${durText(r.avgMin)}</span></div>
    <div class="card tile"><span class="k">F&B Canon Cafe</span><span class="v num">${rp(r.fnbRevenue)}</span><span class="s">${r.fnbOrders} pesanan</span></div>
    <div class="card tile"><span class="k">Porsi pendapatan</span><span class="v num">${r.total?Math.round(r.tableRevenue/r.total*100):0}<small>% meja</small></span><span class="s">${r.total?Math.round(r.fnbRevenue/r.total*100):0}% dari F&B</span></div>
  </section>
  <div class="split">
    <section class="card panel"><h2>Pemakaian meja</h2><p class="small muted">Persentase dari 16 jam buka (11.00–03.00).</p>
      <div class="hbars">${r.tables.map(t=>`<div class="hbar"><span class="lbl">${esc(t.name)}</span><span class="track"><i style="width:${Math.round(t.util*100)}%"></i></span><span class="val num">${Math.round(t.util*100)}% · ${durText(t.minutes)} · ${rp(t.revenue)}</span></div>`).join("")}</div>
    </section>
    <aside class="card panel"><h2>Menu terlaris</h2>
      ${r.topItems.length?`<ol class="top">${r.topItems.map(i=>`<li><span class="grow">${esc(i.name)}</span><b class="num">${i.qty}×</b><span class="num muted">${rp(i.amount)}</span></li>`).join("")}</ol>`:`<p class="small muted">Belum ada penjualan F&B.</p>`}
    </aside>
  </div>
  <section class="card panel"><h2>Jam ramai (sesi dimulai)</h2>
    <div class="vbars">${hours.map(h=>`<div class="vbar" title="${hh(h.h)}: ${h.n} sesi"><span class="num">${h.n||""}</span><i style="height:${Math.round(h.n/maxH*100)}%"></i><small>${String(h.h).padStart(2,"0")}</small></div>`).join("")}</div>
  </section>`;
}
function renderTarif(){
  const T=S.tarif; if(!T) return `<div class="empty">Memuat tarif…</div>`;
  const R=T.rates;
  const opt=(vals,cur,fmt)=>vals.map(v=>`<option value="${v}" ${Number(cur)===v?"selected":""}>${fmt(v)}</option>`).join("");
  const ro=!isOwner(), dis=ro?"disabled":"";
  const row=(k,l)=>`<tr><th scope="row">${l}</th>${[0,1,2].map(i=>`<td><input type="number" id="rate-${k}-${i}" min="1000" max="1000000" step="500" value="${Number(R[k][i])}" aria-label="Tarif ${l} ${T.bands[i][0]}" ${dis}></td>`).join("")}</tr>`;
  return `<div class="row"><h1 class="grow">Tarif & paket</h1></div>
  <div class="split">
  <section class="card panel"><h2>Tarif main loss (per jam)</h2>
    <p class="small muted">Dipakai untuk main loss, tambah waktu, dan kelebihan waktu paket. Dihitung per menit mengikuti jam berjalan.</p>
    <div class="scroll-x"><table class="mtable"><thead><tr><th></th>${T.bands.map(b=>`<th>${b[0]} ${hh(b[1])}–${hh(b[2])}</th>`).join("")}</tr></thead>
    <tbody>${row("pool","Meja pool")}${row("vip","VIP Room")}</tbody></table></div>
    <div class="row">
      <label class="f">Pembulatan<select id="rate-block" ${dis}>${opt([1,5,10,15,30,60],R.block,v=>"per "+v+" menit")}</select></label>
      <label class="f">Minimum main loss<select id="rate-min" ${dis}>${opt([0,15,30,60,120],R.minMin,v=>v?durText(v):"tanpa minimum")}</select></label>
      <label class="f">Toleransi lewat paket<select id="rate-grace" ${dis}>${opt([0,2,5,10,15],R.grace,v=>v+" menit")}</select></label>
    </div>
    ${ro?`<p class="small muted">Hanya akun pemilik yang bisa mengubah tarif dan paket.</p>`:`<button class="btn primary" data-act="saveRates">Simpan tarif</button>`}
  </section>
  <aside class="card panel"><h2>Cara hitung</h2><ul class="small" style="margin:0;padding-left:18px;display:grid;gap:6px">
    <li><b>Paket</b>: harga tetap. Lewat waktu lebih dari toleransi → kelebihan dihitung tarif per jam, dibulatkan per ${R.block} menit.</li>
    <li><b>Main loss</b>: bayar sesuai lama main, minimal ${durText(R.minMin)}.</li>
    <li><b>Tambah waktu</b> (+30 mnt / +1 jam) memakai tarif jam saat tambahan itu berjalan.</li>
    <li>Jeda menghentikan timer, misalnya saat lampu mati.</li></ul></aside>
  </div>
  <section class="card scroll-x"><table class="mtable"><thead><tr><th>Paket</th><th>Berlaku</th><th>Durasi</th><th>Harga</th><th>Status</th></tr></thead><tbody>
  ${T.packages.map(p=>`<tr><td><b>${esc(p.name)}</b><div class="small muted">${esc(p.note)}</div></td>
    <td class="small">${p.days.length===7?"Setiap hari":esc(p.days.split("").map(d=>DAYS[d]).join(", "))}<br>Mulai ${hh(p.fromH)}–${hh(p.toH)} · ${KIND_LABEL[p.kind]||"Semua"}${p.availPool||p.availVip?`<br><span class="pill t-ok">Berlaku sekarang</span>`:""}</td>
    <td>${durText(p.minutes)}</td>
    <td>${ro?`<span class="num">${rp(p.price)}</span>`:`<input type="number" min="0" max="2000000" step="500" value="${p.price}" data-change="pkgPrice" data-id="${esc(p.id)}" aria-label="Harga ${esc(p.name)}">`}</td>
    <td>${ro?`<span class="pill ${p.active?"t-ok":"t-muted"}">${p.active?"Aktif":"Nonaktif"}</span>`:`<button class="toggle ${p.active?"on":"off"}" data-act="togglePkg" data-id="${esc(p.id)}">${p.active?"Aktif":"Nonaktif"}</button>`}</td></tr>`).join("")}
  </tbody></table></section>`;
}
function renderQr(){
  const group=k=>{ const ts=S.tables.filter(t=>t.kind===k); return `<section style="display:grid;gap:10px"><div class="row"><h2 class="grow">${k==="pool"?"Meja pool":k==="vip"?"VIP Room":"Canon Cafe"}</h2><button class="btn" data-act="addTable" data-v="${k}">Tambah meja</button></div>
    <div class="qrgrid">${ts.map(t=>`<article class="card qcard">
      <div class="row" style="width:100%;justify-content:space-between"><h3>${esc(t.name)}</h3><span class="pill t-muted">${esc(t.area||"")}</span></div>
      <div class="qbox">${qrImg(qrText(t),300,"QR "+t.name)}</div>
      <div class="mono muted" style="word-break:break-all">/m/${esc(t.token)}</div>
      <div class="actions">
        <button class="btn" data-act="openLink" data-v="${esc(qrText(t))}">Buka</button>
        <button class="btn" data-act="preview" data-id="${esc(t.id)}">Kartu cetak</button>
        <button class="btn" data-act="copy" data-v="${esc(qrText(t))}">Salin tautan</button>
        <button class="btn danger" data-act="askRotate" data-id="${esc(t.id)}">Ganti kode</button>
      </div>${confirmBar(t.id,"rotate")}</article>`).join("")||`<div class="empty">Belum ada meja.</div>`}</div></section>`; };
  return `<div class="split">
    <section style="display:grid;gap:18px">
      <div class="row"><h1 class="grow">QR per meja</h1><button class="btn primary" data-act="dlAll" ${UI.busy?"disabled":""}>Unduh semua kartu (ZIP)</button></div>
      ${group("pool")}${group("vip")}${group("resto")}
    </section>
    <aside class="card panel">
      <h2>Pengaturan</h2>
      <div class="note small"><b>Alamat di QR:</b> <span class="mono">${esc(S.publicUrl||location.origin)}</span>${S.local?`<br>Server lokal: HP pelanggan harus tersambung ke WiFi kafe. Atur router supaya IP komputer server tetap, lalu cetak ulang kartu kalau alamat ini berubah.`:""}${/localhost|127\.0\.0\.1/.test(S.publicUrl||location.origin)?`<br><b class="crit-text">Alamat ini tidak bisa dibuka HP lain. Sambungkan server ke WiFi dulu.</b>`:""}</div>
      <hr>
      <label class="f" for="brandIn">Nama tempat<input type="text" id="brandIn" maxlength="40" data-bind="brandDraft" value="${esc(UI.brandDraft??S.brand)}"></label>
      <button class="btn primary" data-act="saveBrand">Simpan nama</button>
      <hr>
      <p class="small muted">QR di meja billiard: pemain bisa cek sisa waktu & tagihan, pesan F&B ke tagihan meja, minta tambah waktu, atau minta bill. QR di meja cafe: pesan & bayar seperti biasa.</p>
      <h3>Tips pemasangan</h3>
      <ul class="small" style="margin:0;padding-left:18px;display:grid;gap:4px">
        <li>Tempel di bibir meja atau standing akrilik di dekat lampu meja, bukan di atas felt.</li>
        <li>Cetak minimal 4×4 cm untuk QR, laminasi doff agar tidak memantul.</li>
        <li>Cek tiap buka: stiker QR palsu yang ditempel di atasnya adalah modus penipuan yang umum.</li>
      </ul>
    </aside>
  </div>`;
}
function renderMenu(){
  return `<div class="row"><h1 class="grow">Menu Canon Cafe</h1><span class="small muted">Tandai “Habis” agar menu langsung tidak bisa dipesan di HP pelanggan.</span></div>
  <p class="small muted">${isOwner()?"Gambar bawaan adalah ilustrasi. Ganti dengan foto asli; foto otomatis dipotong 4:3 dan dikecilkan.":"Harga dan foto hanya bisa diubah akun pemilik."}</p>
  <div class="card scroll-x"><table class="mtable"><thead><tr><th>Foto</th><th>Menu</th><th>Kategori</th><th>Harga</th><th>Status</th></tr></thead><tbody>
  ${S.menu.map(m=>`<tr>
    <td style="min-width:120px"><img class="athumb" src="${imgOf(m)}" alt="${esc(m.name)}">
      ${isOwner()?`<div class="row small" style="margin-top:6px;gap:10px"><label class="btn" style="min-height:30px;padding:2px 10px;font-size:12.5px" for="up-${esc(m.id)}">Ganti foto</label><input class="sr" type="file" accept="image/*" id="up-${esc(m.id)}" data-change="photo" data-id="${esc(m.id)}">
      ${m.photoUrl?`<button class="btn ghost" style="min-height:30px;padding:2px 4px;font-size:12.5px" data-act="resetPhoto" data-id="${esc(m.id)}">Pakai ilustrasi</button>`:""}</div>`:""}</td>
    <td><b>${esc(m.name)}</b><div class="small muted">${esc(m.desc||"")}</div></td>
    <td>${esc(m.cat)}</td>
    <td>${isOwner()?`<input type="number" id="price-${esc(m.id)}" min="1000" max="1000000" step="500" value="${Number(m.price)||0}" data-change="price" data-id="${esc(m.id)}" aria-label="Harga ${esc(m.name)}">`:`<span class="num">${rp(m.price)}</span>`}</td>
    <td><button class="toggle ${m.available===false?"off":"on"}" data-act="toggleMenu" data-id="${esc(m.id)}">${m.available===false?"Habis":"Tersedia"}</button></td>
  </tr>`).join("")}
  </tbody></table></div>`;
}
function renderLogin(){
  if (S.setup) return `<main class="login-wrap"><form class="card panel login" id="setupForm">
    ${lockup("lg")}
    <h1>Buat akun pemilik</h1>
    <p class="small muted">Sekali saja, untuk pemasangan pertama. ${S.local?"Kode setup tampil di jendela server pada komputer kafe.":"Kode setup = nilai STAFF_PASSWORD di Environment Variables Vercel."}</p>
    <label class="f" for="suCode">Kode setup<input type="text" id="suCode" inputmode="numeric" autocomplete="one-time-code" required></label>
    <label class="f" for="suName">Nama<input type="text" id="suName" maxlength="40" autocomplete="name" required placeholder="mis. Akmal"></label>
    <label class="f" for="suUser">Username<input type="text" id="suUser" maxlength="30" autocomplete="username" autocapitalize="none" spellcheck="false" required placeholder="huruf kecil, mis. akmal"></label>
    <label class="f" for="suPw">Password<input type="password" id="suPw" autocomplete="new-password" required minlength="8"></label>
    <label class="f" for="suPw2">Ulangi password<input type="password" id="suPw2" autocomplete="new-password" required minlength="8"></label>
    <button class="btn primary block lg" type="submit">Buat akun & masuk</button>
    <p class="small muted">Setelah masuk, buat akun untuk tiap kasir dan dapur di menu “Akun staf”. Jangan berbagi satu akun.</p>
  </form></main>`;
  return `<main class="login-wrap"><form class="card panel login" id="loginForm">
    ${lockup("lg")}
    <h1>Masuk staf</h1>
    <label class="f" for="lgUser">Username<input type="text" id="lgUser" maxlength="30" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
    <label class="f" for="pw">Password<input type="password" id="pw" autocomplete="current-password" required></label>
    <button class="btn primary block lg" type="submit">Masuk</button>
    <p class="small muted">Akun dibuat oleh pemilik. Lupa password? Minta pemilik meresetnya. Sesi berlaku 12 jam di perangkat ini.</p>
  </form></main>`;
}
const ACTION_LABEL={login:"Masuk",login_gagal:"Gagal masuk",setup_gagal:"Kode setup salah",buat_pemilik:"Buat akun pemilik",tambah_akun:"Tambah akun",ubah_akun:"Ubah akun",reset_password:"Reset password",ganti_password:"Ganti password sendiri",
  terima_tunai:"Terima tunai",terima_qris_kasir:"Terima QRIS di kasir",status_diproses:"Pesanan dibuat",status_siap:"Pesanan siap",status_selesai:"Pesanan diantar",status_batal:"Pesanan dibatalkan",
  mulai_main:"Mulai main",tambah_waktu:"Tambah waktu",jeda_main:"Jeda",lanjut_main:"Lanjut main",pindah_meja:"Pindah meja",stop_main:"Stop & tagih",bayar_meja:"Bayar tagihan meja",batal_main:"Batalkan sesi",
  meja_perawatan:"Meja perawatan",meja_siap:"Meja siap",ubah_tarif:"Ubah tarif",ubah_harga_paket:"Ubah harga paket",paket_aktif:"Paket aktif",paket_nonaktif:"Paket nonaktif",
  ubah_harga:"Ubah harga menu",menu_tersedia:"Menu tersedia",menu_habis:"Menu habis",ganti_foto:"Ganti foto menu",hapus_foto:"Hapus foto menu",tambah_meja:"Tambah meja",ganti_qr:"Ganti kode QR",ubah_nama:"Ubah nama tempat"};
function detailText(d){
  if (!d || typeof d!=="object") return "";
  return Object.entries(d).filter(([,v])=>v!==null&&v!==undefined).map(([k,v])=>{
    if (v && typeof v==="object" && "dari" in v) return `${k}: ${typeof v.dari==="object"?"…":v.dari} → ${typeof v.ke==="object"?"…":v.ke}`;
    if (typeof v==="number" && /total|rp|biaya/.test(k)) return `${k} ${rp(v)}`;
    return `${k}: ${typeof v==="object"?JSON.stringify(v):v}`;
  }).join(" · ");
}
function renderAkun(){
  const roleSel=(id,cur,disabled)=>`<select data-change="role" data-id="${esc(id)}" ${disabled?"disabled":""} aria-label="Peran">${["pemilik","kasir","dapur"].map(r=>`<option value="${r}" ${cur===r?"selected":""}>${ROLE_LABEL[r]}</option>`).join("")}</select>`;
  const me=S.user&&S.user.id;
  return `<div class="row"><h1 class="grow">Akun staf</h1><span class="small muted">Tiap orang punya akun sendiri, jadi semua aksi tercatat atas namanya.</span></div>
  <div class="split">
  <section class="card scroll-x"><table class="mtable"><thead><tr><th>Nama</th><th>Username</th><th>Peran</th><th>Status</th><th>Terakhir masuk</th><th></th></tr></thead><tbody>
    ${(S.users||[]).map(u=>`<tr class="${u.active?"":"muted"}">
      <td><b>${esc(u.name)}</b>${u.id===me?` <span class="pill t-info">Anda</span>`:""}</td>
      <td class="mono">${esc(u.username)}</td>
      <td>${roleSel(u.id,u.role,u.id===me)}</td>
      <td><span class="pill ${u.active?"t-ok":"t-muted"}">${u.active?"Aktif":"Nonaktif"}</span></td>
      <td class="small">${u.lastLogin?dateTime(u.lastLogin):"Belum pernah"}</td>
      <td><div class="row" style="gap:6px;flex-wrap:nowrap"><button class="btn" data-act="openReset" data-id="${esc(u.id)}">Reset password</button>
        ${u.id===me?"":`<button class="btn ${u.active?"danger":""}" data-act="toggleUser" data-id="${esc(u.id)}">${u.active?"Nonaktifkan":"Aktifkan"}</button>`}</div></td></tr>`).join("")||`<tr><td colspan="6"><div class="empty">Memuat akun…</div></td></tr>`}
  </tbody></table></section>
  <aside class="card panel">
    <h2>Tambah akun</h2>
    <label class="f" for="newName">Nama<input type="text" id="newName" maxlength="40" data-bind="newName" value="${esc(UI.newName)}" placeholder="mis. Budi"></label>
    <label class="f" for="newUser">Username<input type="text" id="newUser" maxlength="30" autocapitalize="none" spellcheck="false" data-bind="newUser" value="${esc(UI.newUser)}" placeholder="mis. budi"></label>
    <label class="f" for="newRole">Peran<select id="newRole" data-bind="newRole">${["kasir","dapur","pemilik"].map(r=>`<option value="${r}" ${UI.newRole===r?"selected":""}>${ROLE_LABEL[r]}</option>`).join("")}</select></label>
    <label class="f" for="newPw">Password awal (min. 8 karakter)<input type="text" id="newPw" maxlength="128" autocomplete="off" data-bind="newPw" value="${esc(UI.newPw)}"></label>
    <button class="btn primary" data-act="addUser">Tambah akun</button>
    <hr>
    <ul class="small" style="margin:0;padding-left:18px;display:grid;gap:4px">
      <li><b>Pemilik</b>: semua, termasuk laporan, tarif, harga, QR meja, dan akun.</li>
      <li><b>Kasir</b>: meja billiard, kasir, dapur, tandai menu habis. Tidak bisa ubah harga/tarif atau lihat laporan.</li>
      <li><b>Dapur</b>: layar dapur dan tandai menu habis saja.</li>
      <li>Nonaktifkan akun orang yang berhenti kerja. Dia langsung keluar dari semua perangkat.</li>
    </ul>
  </aside>
  </div>
  <section class="card scroll-x"><div class="row" style="padding:12px 14px 0"><h2 class="grow">Aktivitas terbaru</h2><button class="btn" data-act="reloadLog">Muat ulang</button></div>
    <table class="mtable"><thead><tr><th>Waktu</th><th>Siapa</th><th>Aksi</th><th>Rincian</th></tr></thead><tbody>
    ${(S.log||[]).map(x=>`<tr><td class="small num" style="white-space:nowrap">${dateTime(x.at)}</td><td class="mono small">${esc(x.actor||"—")}</td>
      <td><span class="${/gagal|batal/.test(x.action)?"crit-text":""}">${esc(ACTION_LABEL[x.action]||x.action)}</span></td><td class="small muted">${esc([x.entity && !/^[0-9a-f-]{36}$/.test(x.entity)?x.entity:"", detailText(x.detail)].filter(Boolean).join(" · "))}</td></tr>`).join("")||`<tr><td colspan="4"><div class="empty">Belum ada aktivitas.</div></td></tr>`}
    </tbody></table></section>`;
}

/* ================== Modal ================== */
function receiptHtml(j){
  const s=j.session, o=j.orders||[];
  const tableLines = s.mode==="paket"
    ? `<div class="line"><span>${esc(s.packageName)}</span><span>${rp(s.packagePrice)}</span></div>
       ${s.extraMin?`<div class="line"><span>Tambah waktu ${durText(s.extraMin)}</span><span>${rp(s.extraCharge)}</span></div>`:""}
       ${s.overtime||(s.tableCharge-s.packagePrice-s.extraCharge)>0?`<div class="line"><span>Kelebihan waktu</span><span>${rp(s.tableCharge-s.packagePrice-s.extraCharge)}</span></div>`:""}`
    : `<div class="line"><span>Main loss ${durText(s.elapsedSec/60)}${(()=>{ const R=S.tarif&&S.tarif.rates; if(!R) return ""; const b=Math.max(R.minMin,Math.ceil(s.elapsedSec/60/R.block)*R.block); return b>Math.round(s.elapsedSec/60)?` <span class="small">(ditagih ${durText(b)})</span>`:""; })()}</span><span>${rp(s.tableCharge)}</span></div>`;
  const items=new Map(); for (const ord of o) for (const i of ord.items) { const k=i.name+"|"+i.price; const v=items.get(k)||{...i,qty:0}; v.qty+=i.qty; items.set(k,v); }
  const sub=o.reduce((a,x)=>a+x.subtotal,0), svc=o.reduce((a,x)=>a+x.service,0), tax=o.reduce((a,x)=>a+x.tax,0);
  return `<div class="receipt num">
    <div class="rc-h">${emblem(42)}<b>${esc(j.brand||S.brand)}</b><span>${esc(ADDRESS)}</span></div>
    <div class="line"><span>${esc(s.tableName)} · ${esc(s.code)}</span><span>${s.paidAt?dateTime(s.paidAt):dateTime(s.endedAt||Date.now())}</span></div>
    <div class="line small"><span>Mulai ${clock(s.startedAt)}${s.endedAt?" · selesai "+clock(s.endedAt):""}</span><span>${durText(s.elapsedSec/60)}</span></div>
    ${s.customerName?`<div class="small">Pemain: ${esc(s.customerName)}</div>`:""}
    <hr><b>Sewa meja</b>${tableLines}
    ${items.size?`<hr><b>Canon Cafe</b>${[...items.values()].map(i=>`<div class="line"><span>${i.qty}× ${esc(i.name)}</span><span>${rp(i.price*i.qty)}</span></div>`).join("")}
      <div class="line small"><span>Layanan 5% + PB1 10%</span><span>${rp(svc+tax)}</span></div>`:""}
    <hr><div class="line total"><span>TOTAL</span><span>${rp(s.total)}</span></div>
    ${s.status==="lunas"?`<div class="line"><span>Dibayar ${s.payMethod==="qris"?"QRIS":"tunai"}</span><span class="mono">${esc(s.payRef)}</span></div><div class="paid-stamp">LUNAS</div>`:""}
    <p class="rc-f">Terima kasih! All time get FREE ICE TEA.<br>${esc(HOURS)} · IG @canon_billiard</p>
  </div>`;
}
function renderModal(){
  const box=document.getElementById("modal"); const m=UI.modal;
  if (!m){ box.innerHTML=""; return; }
  let title="", body="";
  if (m.type==="card"){
    title="Kartu "+m.t.name;
    body=`<img src="${m.url}" alt="Pratinjau kartu meja ${esc(m.t.name)}"><p class="small muted">Ukuran A6 (10,5 × 14,8 cm) pada 300 dpi.</p><button class="btn primary block" data-act="dlCard">Unduh PNG</button>`;
  }
  if (m.type==="start"){
    const kind=m.t.kind, R=S.tarif?.rates;
    const pk=(S.tarif?.packages||[]).filter(p=>p.active && (kind==="vip"?p.availVip:p.availPool));
    const now=R?R[kind][(()=>{ const d=new Date(Date.now()+7*3600e3); let h=d.getUTCHours(); if(h<5) h+=24; return h>=11&&h<14?0:h>=14&&h<17?1:2; })()]:0;
    const opt=(v,l,s)=>`<label class="radio ${m.pick===v?"sel":""}"><input type="radio" name="pk" ${m.pick===v?"checked":""} data-act="pickStart" data-v="${esc(v)}"><span><b>${l}</b><br><span class="small muted">${s}</span></span></label>`;
    title="Mulai main · "+m.t.name;
    body=`<label class="f" for="startName">Nama pemain (opsional)<input type="text" id="startName" maxlength="40" data-bind="startName" value="${esc(UI.startName)}" placeholder="mis. Bang Jack"></label>
      <div style="display:grid;gap:8px">${pk.map(p=>opt(p.id, esc(p.name)+" · "+rp(p.price), durText(p.minutes)+" · "+esc(p.note))).join("")}
      ${opt("loss","Main loss · "+rp(now)+"/jam", `Bayar sesuai lama main, dibulatkan per ${R?.block||15} menit, minimal ${durText(R?.minMin||60)}.`)}</div>
      ${pk.length?"":`<p class="small muted">Tidak ada paket yang berlaku di jam ini untuk meja ${KIND_LABEL[kind]}.</p>`}
      <button class="btn primary block lg" data-act="doStart" ${UI.busy?"disabled":""}>${UI.busy?"Menyalakan…":"Mulai sekarang"}</button>`;
  }
  if (m.type==="move"){
    const free=S.floor.filter(t=>t.kind!=="resto" && !t.maint && !sessOf(t.id) && t.id!==m.s.tableId);
    title="Pindah meja · "+m.s.tableName;
    body=`<p class="small muted">Waktu main, paket, dan pesanan F&B ikut pindah. Pindah ke VIP/pool memakai tarif meja baru untuk sisa perhitungan.</p>
      <div class="movegrid">${free.map(t=>`<button class="btn" data-act="doMove" data-id="${esc(t.id)}">${esc(t.name)}<span class="small muted">${KIND_LABEL[t.kind]}</span></button>`).join("")||`<div class="empty">Tidak ada meja kosong.</div>`}</div>`;
  }
  if (m.type==="cancel"){
    title="Batalkan sesi · "+m.s.tableName;
    body=`<p class="small muted">Hanya untuk salah input (misalnya salah meja). Sesi batal tidak ditagih dan tercatat di audit log beserta alasannya.</p>
      <label class="f" for="cancelReason">Alasan<input type="text" id="cancelReason" maxlength="120" data-bind="cancelReason" value="${esc(UI.cancelReason)}" placeholder="mis. salah pilih meja"></label>
      <button class="btn dangerfill block" data-act="doCancelSess">Batalkan sesi</button>`;
  }
  if (m.type==="pw"){
    title="Ganti password · "+(S.user?S.user.name:"");
    body=`<p class="small muted">Masuk sebagai <b>${esc(S.user?S.user.username:"")}</b> (${esc(S.user?ROLE_LABEL[S.user.role]:"")}). Setelah diganti, perangkat lain yang memakai akun ini otomatis keluar.</p>
      <label class="f" for="pwOld">Password sekarang<input type="password" id="pwOld" autocomplete="current-password"></label>
      <label class="f" for="pwNew">Password baru (min. 8 karakter)<input type="password" id="pwNew" autocomplete="new-password"></label>
      <label class="f" for="pwNew2">Ulangi password baru<input type="password" id="pwNew2" autocomplete="new-password"></label>
      <button class="btn primary block" data-act="doPw">Simpan password baru</button>`;
  }
  if (m.type==="reset"){
    title="Reset password · "+m.u.name;
    body=`<p class="small muted">Untuk akun <b class="mono">${esc(m.u.username)}</b> yang lupa password. Semua sesi lama akun ini langsung keluar. Sampaikan password baru langsung ke orangnya.</p>
      <label class="f" for="rsPw">Password baru (min. 8 karakter)<input type="text" id="rsPw" autocomplete="off"></label>
      <label class="f" for="rsPw2">Ulangi password baru<input type="text" id="rsPw2" autocomplete="off"></label>
      <button class="btn primary block" data-act="doReset">Simpan password baru</button>`;
  }
  if (m.type==="bill"){
    const s=m.data.session;
    title=(s.status==="lunas"?"Struk ":"Tagihan ")+s.tableName;
    body=`${receiptHtml(m.data)}
      <div class="no-print" style="display:grid;gap:8px">
      ${s.status==="tagihan"?`<div class="row2"><button class="btn primary lg" data-act="payBill" data-v="tunai" ${UI.busy?"disabled":""}>Terima tunai</button><button class="btn primary lg" data-act="payBill" data-v="qris" ${UI.busy?"disabled":""}>Sudah bayar QRIS</button></div>
        <p class="small muted">“Sudah bayar QRIS” hanya ditekan setelah notifikasi dana masuk terlihat di HP/EDC kasir.</p>`:""}
      ${isLive(s)?`<p class="small muted">Meja masih berjalan. Tekan “Stop & tagih” dulu untuk mengunci tagihan.</p>`:""}
      <button class="btn block" data-act="printReceipt">Cetak struk</button></div>`;
  }
  box.innerHTML=`<div class="modal-bg" data-act="closeModal" data-self="1"><div class="modal ${m.type}" role="dialog" aria-modal="true" aria-labelledby="mT">
    <div class="row no-print"><h2 id="mT" class="grow">${esc(title)}</h2><button class="btn ghost" data-act="closeModal">Tutup</button></div>${body}</div></div>`;
}

/* ================== Render: customer ================== */
function imgOf(m){ return (m && m.photoUrl) ? m.photoUrl : artUrl(kindOf(m||{})); }
function playCard(t){
  if (t.kind==="resto") return "";
  const p=S.play;
  if (t.maint && !isLive(p)) return `<section class="card playcard"><h2>Meja sedang perawatan</h2><p class="small muted">Silakan pilih meja lain atau hubungi operator.</p></section>`;
  if (isLive(p)){
    const plan=p.mode==="paket"?p.planSec:0, el=liveEl(p,S.playAt), rem=plan-el;
    const warn=plan && p.status==="main" && rem<=600;
    return `<section class="card playcard live ${warn?(rem<0?"over":"warn"):""}">
      <div class="row"><span class="kicker grow">${p.status==="jeda"?"Waktu dijeda":"Sedang main"} · ${p.mode==="paket"?esc(p.packageName):"Main loss"}</span></div>
      <div class="tclock"><span class="tlabel">${p.mode==="paket"?(rem<0?"Lewat waktu":"Sisa waktu"):"Lama main"}</span>${timerHtml(p,S.playAt,true)}</div>
      ${plan?`<div class="prog"><i style="width:${Math.min(100,Math.round(el/plan*100))}%"></i></div>`:""}
      ${warn?`<div class="banner ${rem<0?"t-crit":"t-warn"}">${rem<0?"Waktu paket sudah habis. Kelebihan dihitung per "+(S.rates?.block||15)+" menit.":"Waktu hampir habis. Mau tambah waktu?"}</div>`:""}
      <div class="tmoney num"><span>Meja ${rp(p.tableCharge)}</span><span>F&B ${rp(p.fnbTotal)}</span><b>${rp(p.total)}</b></div>
      <p class="small muted">Tagihan sementara, diperbarui otomatis. Bayar sekalian di kasir setelah selesai main.</p>
      ${p.mode==="paket"?`<div class="row2"><button class="btn" data-act="callExtend">Tambah waktu</button><button class="btn primary" data-act="callBill">Selesai & minta bill</button></div>`:`<button class="btn primary block" data-act="callBill">Selesai & minta bill</button>`}
      <p class="freetea">ALL TIME GET <b>FREE ICE TEA</b> · minta ke pelayan</p>
    </section>`;
  }
  if (p && p.status==="tagihan") return `<section class="card playcard live"><span class="kicker">Main selesai</span><div class="amount num">${rp(p.total)}</div>
      <div class="tmoney num"><span>Meja ${rp(p.tableCharge)}</span><span>F&B ${rp(p.fnbTotal)}</span></div><p class="small muted">Silakan bayar di kasir. Terima kasih sudah main di ${esc(S.brand)}!</p></section>`;
  const R=S.rates, k=t.kind;
  return `<section class="card playcard"><span class="kicker">Meja belum aktif</span><h2>Mau mulai main?</h2>
    <p class="small muted">Panggil operator untuk menyalakan meja. Pilih paket atau main loss.</p>
    <button class="btn primary block lg" data-act="callStart">Panggil operator</button>
    <div class="promos">${S.packages.map(pk=>`<div class="promo ${pk.availableNow?"now":""}"><b>${esc(pk.name)}</b><span class="price">${pk.price?rpk(pk.price):"FREE"}<small>/${durText(pk.minutes)}</small></span><span class="small">${esc(pk.note)}</span>${pk.availableNow?`<span class="pill t-ok">Berlaku sekarang</span>`:""}</div>`).join("")}</div>
    ${R?`<div class="ratebox"><b>Main loss per jam</b>${S.bands.map((b,i)=>`<div class="line"><span>${hh(b[1])}–${hh(b[2])}</span><span>${rp(R[k][i])}</span></div>`).join("")}<span class="small muted">Dibulatkan per ${R.block} menit, minimal ${durText(R.minMin)}.</span></div>`:""}
  </section>`;
}
function renderCustomer(){
  if (S.loading) return phone(`<div class="cpad" style="padding-top:48px;text-align:center"><p class="muted">Memuat…</p></div>`);
  if (S.error==="notfound") return phone(`<div class="cpad" style="padding-top:48px;text-align:center">${lockup("lg")}<h1>QR tidak dikenali</h1><p class="muted">Kode QR ini sudah tidak berlaku atau bukan milik ${esc(S.brand)}. Minta bantuan kasir, dan jangan membayar ke QR lain.</p></div>`);
  if (S.error) return phone(`<div class="cpad" style="padding-top:48px;text-align:center"><h1>Belum bisa dimuat</h1><p class="muted">${esc(S.error)}</p><button class="btn primary" data-act="reload">Coba lagi</button></div>`);
  const t=S.table;
  const mine=myOrders();
  const ao=UI.activeOrderId && S.orders.find(o=>o.id===UI.activeOrderId);
  if (ao) return phone(head(t)+orderScreen(ao,t));
  const items=cartItems(); const tot=calc(items); const n=items.reduce((s,i)=>s+i.qty,0);
  const activeMine=mine.filter(o=>!["selesai","batal"].includes(o.status));
  const list=S.menu.filter(m=>m.cat===UI.cat);
  const body = `${head(t)}
    ${!S.net?`<div class="banner t-crit" style="margin:12px 14px 0">Koneksi terputus. Pesanan akan dikirim setelah internet kembali.</div>`:""}
    ${playCard(t)}
    ${activeMine.slice(0,2).map(o=>`<button class="card mystrip" data-act="viewOrder" data-id="${esc(o.id)}"><span><b>Pesanan ${esc(o.code)}</b><br><span class="small">${stateOf(o).label}</span></span><span aria-hidden="true">›</span></button>`).join("")}
    <div class="sect"><h2>Canon Cafe</h2><span class="small muted">Diantar ke ${esc(t.name)}</span></div>
    <nav class="cats" aria-label="Kategori">${cats().map(c=>`<button class="chip" data-act="cat" data-v="${esc(c)}" aria-pressed="${UI.cat===c}">${esc(c)}</button>`).join("")}</nav>
    <div class="mgrid">${list.length?list.map(m=>{ const q=UI.cart[m.id]||0; const so=m.available===false;
      return `<article class="card mc ${so?"so":""}"><div class="ph"><img src="${imgOf(m)}" alt="${esc(m.name)}" width="480" height="360">${so?`<span class="flag out">Habis</span>`:BEST.has(m.id)?`<span class="flag">Terlaris</span>`:""}</div>
      <div class="mb"><div class="nm">${esc(m.name)}</div><div class="ds">${esc(m.desc||"")}</div>
      <div class="pb"><span class="num price">${rp(m.price)}</span>${so?"":q?`<div class="step"><button data-act="dec" data-id="${esc(m.id)}" aria-label="Kurangi ${esc(m.name)}">−</button><span class="num">${q}</span><button data-act="inc" data-id="${esc(m.id)}" aria-label="Tambah ${esc(m.name)}">+</button></div>`:`<button class="plus" data-act="inc" data-id="${esc(m.id)}" aria-label="Tambah ${esc(m.name)}">+</button>`}</div></div></article>`;}).join(""):`<div class="empty" style="grid-column:1/-1">Belum ada menu di kategori ini.</div>`}</div>
    <footer class="cfoot small muted">${esc(ADDRESS)} · ${esc(HOURS)}<br>IG @canon_billiard</footer>
    ${n?`<div class="cartbar"><button class="btn primary block lg" data-act="sheet"><span>${n} item</span><span>Lihat pesanan · ${rp(tot.total)}</span></button></div>`:""}`;
  return phone(body) + (UI.sheet?cartSheet(t,items,tot):"");
}
function head(t){
  return `<header class="hero"><img src="${heroUrl()}" alt="" width="960" height="400"><div class="hero-t">${lockup()}<span class="tbl">${t.kind==="resto"?"":"Meja "}${esc(t.name)} · ${KIND_LABEL[t.kind]||""}</span></div></header>
    <div class="subhead"><p class="small muted grow">${t.kind==="resto"?"Pesan dari HP, bayar "+(S.demoPay?"pakai QRIS atau ":"")+"di kasir.":"Cek waktu main, pesan makanan & minuman, panggil operator."}</p><button class="btn" style="min-height:34px;padding:4px 10px;font-size:13px;flex:none" data-act="callWaiter">Panggil pelayan</button></div>`;
}
function cartSheet(t,items,tot){
  const tabOk=isLive(S.play);
  const radio=(v,title,sub)=>`<label class="radio ${UI.pay===v?"sel":""}" for="pay-${v}"><input type="radio" id="pay-${v}" name="pay" ${UI.pay===v?"checked":""} data-act="pay" data-v="${v}"><span><b>${title}</b><br><span class="small muted">${sub}</span></span></label>`;
  return `<div class="sheet-bg" data-act="closeSheet" data-self="1"><div class="sheet${UI.sheetAnim?" anim":""}" role="dialog" aria-modal="true" aria-labelledby="sheetT">
    <div class="row"><h2 id="sheetT" class="grow">Pesanan ${esc(t.name)}</h2><button class="btn ghost" data-act="closeSheet" aria-label="Tutup">Tutup</button></div>
    <div style="display:grid;gap:10px">${items.map(i=>`<div class="row" style="flex-wrap:nowrap"><img class="cthumb" src="${imgOf(menuById(i.menuId))}" alt=""><div class="grow"><b>${esc(i.name)}</b><div class="small muted num">${rp(i.price)}</div></div>
      <div class="step"><button data-act="dec" data-id="${esc(i.menuId)}" aria-label="Kurangi">−</button><span class="num">${i.qty}</span><button data-act="inc" data-id="${esc(i.menuId)}" aria-label="Tambah">+</button></div>
      <div class="num" style="min-width:84px;text-align:right;font-weight:700">${rp(i.price*i.qty)}</div></div>`).join("")}</div>
    <label class="f" for="custName">Nama (untuk dipanggil)<input type="text" id="custName" maxlength="40" data-bind="custName" value="${esc(UI.custName)}" placeholder="mis. Jack"></label>
    <label class="f" for="note">Catatan untuk dapur<textarea id="note" maxlength="200" data-bind="note" placeholder="mis. nasi goreng pedas, es teh less sugar">${esc(UI.note)}</textarea></label>
    <div style="display:grid;gap:8px"><b class="small">Cara bayar</b>
      ${tabOk?radio("tab","Masukkan ke tagihan meja","Bayar sekalian dengan sewa meja setelah selesai main. Pesanan langsung dibuat."):""}
      ${S.demoPay?radio("qris","QRIS sekarang","Semua m-banking & e-wallet. Pesanan dibuat setelah bayar."):""}
      ${radio("tunai","Bayar di kasir","Tunai atau debit. Pesanan dibuat setelah kasir menerima pembayaran.")}
    </div>
    <div style="display:grid;gap:4px" class="num">
      <div class="line"><span class="muted">Subtotal</span><span>${rp(tot.subtotal)}</span></div>
      <div class="line"><span class="muted">Biaya layanan ${SERVICE_RATE*100}%</span><span>${rp(tot.service)}</span></div>
      <div class="line"><span class="muted">PB1 ${TAX_RATE*100}%</span><span>${rp(tot.tax)}</span></div>
      <div class="line total"><span>Total</span><span>${rp(tot.total)}</span></div>
    </div>
    <button class="btn primary block lg" data-act="place" ${UI.busy||!UI.pay?"disabled":""}>${UI.busy?"Mengirim…":UI.pay==="tab"?"Pesan, masuk tagihan meja":UI.pay==="qris"?"Pesan & bayar QRIS":"Pesan, bayar di kasir"}</button>
  </div></div>`;
}
function orderScreen(o,t){
  const st=stateOf(o);
  const back=`<button class="btn ghost" data-act="backMenu" style="justify-self:start;padding-left:0">‹ Kembali</button>`;
  const summary=`<div class="card cpad" style="gap:8px"><div class="row"><b class="grow">Rincian</b><span class="pill t-${st.tone}">${st.label}</span></div>
    ${(o.items||[]).map(i=>`<div class="line"><span>${i.qty}× ${esc(i.name)}</span><span class="num">${rp(i.price*i.qty)}</span></div>`).join("")}
    <div class="line small muted num"><span>Layanan + PB1</span><span>${rp((o.service||0)+(o.tax||0))}</span></div>
    <div class="line total num"><span>Total</span><span>${rp(o.total)}</span></div>
    ${o.payMethod==="tab"?`<div class="small muted">${o.payStatus==="paid"?"Sudah dibayar bersama tagihan meja.":"Masuk tagihan "+esc(o.tableName)+". Dibayar setelah selesai main."}</div>`:""}
    ${o.payRef?`<div class="small muted">Ref. pembayaran <span class="mono">${esc(o.payRef)}</span></div>`:""}</div>`;
  if (o.status==="batal") return `<div class="cpad">${back}<div class="card cpad" style="text-align:center"><h2>Pesanan ${esc(o.code)} dibatalkan</h2><p class="muted small">${o.cancelledBy==="sistem"?"Pesanan dibatalkan otomatis karena tidak dibayar tepat waktu. ":""}Tidak ada dana yang ditarik untuk pesanan yang belum dibayar.</p></div>${summary}</div>`;
  if (o.status==="menunggu_bayar"){
    if (o.payMethod==="tunai") return `<div class="cpad">${back}<div class="card paybox"><span class="small muted">Tunjukkan kode ini ke kasir</span><div class="amount" style="font-size:52px">${esc(o.code)}</div><div class="amount num" style="font-size:26px">${rp(o.total)}</div><p class="small muted">Pesanan dibuat setelah kasir menerima pembayaran. Bayar dalam 30 menit.</p></div>${summary}<button class="btn danger" data-act="custCancel" data-id="${esc(o.id)}">Batalkan pesanan</button></div>`;
    if (isExpired(o)) return `<div class="cpad">${back}<div class="card paybox"><h2>QR pembayaran kedaluwarsa</h2><p class="small muted">QRIS dinamis hanya berlaku 10 menit agar tidak bisa dipakai ulang.</p><button class="btn primary block lg" data-act="renewQr" data-id="${esc(o.id)}">Buat QR baru</button></div>${summary}<button class="btn danger" data-act="custCancel" data-id="${esc(o.id)}">Batalkan pesanan</button></div>`;
    const payload=`DEMO-QRIS|${S.brand}|${o.code}|${o.total}|${o.id}`;
    return `<div class="cpad">${back}<div class="card paybox">
      <span class="sim">Simulasi · bukan QRIS sungguhan</span>
      <span class="small muted">Bayar pesanan ${esc(o.code)}</span>
      <div class="amount num">${rp(o.total)}</div>
      <div class="qbox">${qrImg(payload,440,"QR pembayaran")}</div>
      <div class="small">Berlaku <b class="num" id="countdown" data-exp="${o.expiresAt}">--:--</b> lagi</div>
      <p class="small muted">Buka m-banking atau e-wallet, pilih Scan/QRIS, lalu bayar. Halaman ini berubah sendiri setelah pembayaran masuk.</p>
      ${S.demoPay?`<button class="btn primary block lg" data-act="simPaid" data-id="${esc(o.id)}">Simulasikan pembayaran berhasil</button>
      <p class="small muted">Tombol ini hanya untuk masa uji coba. Setelah payment gateway tersambung, status lunas datang otomatis dari server.</p>`:""}
    </div>${summary}<button class="btn danger" data-act="custCancel" data-id="${esc(o.id)}">Batalkan pesanan</button></div>`;
  }
  const step={antri:1,diproses:2,siap:3,selesai:4}[o.status]||0;
  const labels=[o.payMethod==="tab"?"Diterima":"Dibayar","Dibuat","Siap","Diantar"];
  return `<div class="cpad">${back}<div class="card paybox"><span class="small muted">Nomor pesanan</span><div class="amount" style="font-size:52px">${esc(o.code)}</div>
    <div class="tracker" style="width:100%">${labels.map((l,i)=>`<div class="${i<step?"done":""}"><i></i>${l}</div>`).join("")}</div>
    <p class="small muted">${o.status==="selesai"?"Selamat menikmati!":o.status==="siap"?"Pesanan sedang diantar ke "+esc(t.name)+".":"Kami kabari di halaman ini saat pesananmu siap."}</p></div>
    ${summary}<button class="btn" data-act="backMenu">Pesan lagi</button></div>`;
}
function phone(inner){ return `<div class="cust-wrap"><div class="phone">${inner}</div></div>`; }
function renderLanding(){
  return `<main class="login-wrap"><div class="card panel login" style="text-align:center;justify-items:center">
    ${lockup("lg")}
    <img src="${heroUrl()}" alt="" style="width:100%;border-radius:10px">
    <p class="muted">Scan QR di meja billiard atau meja Canon Cafe untuk cek waktu main dan pesan makanan & minuman.</p>
    <p class="small muted">${esc(ADDRESS)} · ${esc(HOURS)}</p>
    <a class="btn" href="/staf">Masuk dashboard staf</a>
  </div></main>`;
}

/* ================== Render root ================== */
const SCROLLERS=[".phone",".sheet",".scroll-x",".cats",".modal",".tabs"];
let keepScroll=true;
function toTop(){ keepScroll=false; }
function saveScroll(){ const m=[]; for(const sel of SCROLLERS) document.querySelectorAll(sel).forEach((el,i)=>{ if(el.scrollTop||el.scrollLeft) m.push([sel,i,el.scrollTop,el.scrollLeft]); }); return m; }
function restoreScroll(m){ for(const [sel,i,t,l] of m){ const el=document.querySelectorAll(sel)[i]; if(el){ el.scrollTop=t; el.scrollLeft=l; } } }
function render(){
  const sc=keepScroll?saveScroll():[]; const wy=window.scrollY; const jump=!keepScroll; keepScroll=true;
  const ae=document.activeElement; const fid=ae&&ae.id; let ss=null,se=null;
  try { if(fid&&ae.selectionStart!=null){ ss=ae.selectionStart; se=ae.selectionEnd; } } catch(e) {}
  const app=document.getElementById("app");
  if (S.mode==="customer") app.innerHTML=renderCustomer();
  else if (S.mode==="staff") {
    if (!S.staffChecked) app.innerHTML=`<main class="login-wrap"><p class="muted">Memuat…</p></main>`;
    else if (!S.staff) { const want=S.setup?"setupForm":"loginForm"; if(!document.getElementById(want)) app.innerHTML=renderLogin(); return; }
    else { if(!myViews().includes(UI.view)) UI.view=myViews()[0]||"meja";
      const v={meja:renderFloor,kasir:renderKasir,dapur:renderDapur,laporan:renderLaporan,tarif:renderTarif,qr:renderQr,menu:renderMenu,akun:renderAkun}[UI.view]||renderFloor; app.innerHTML=staffTop()+`<main class="staff">${v()}</main>`; }
  }
  else app.innerHTML=renderLanding();
  if (fid){ const el=document.getElementById(fid); if(el && el!==document.activeElement){ el.focus({preventScroll:true}); try{ if(ss!=null) el.setSelectionRange(ss,se); }catch(e){} } }
  if (jump) window.scrollTo(0,0); else { restoreScroll(sc); if(window.scrollY!==wy) window.scrollTo(0,wy); }
  tick();
}
function tick(){
  const el=document.getElementById("countdown");
  if (el){
    const left=Number(el.dataset.exp)-Date.now();
    if (left<=0){ render(); return; }
    const m=Math.floor(left/60000), s=Math.floor(left%60000/1000);
    el.textContent=String(m).padStart(2,"0")+":"+String(s).padStart(2,"0");
  }
  // Timer meja: dihitung dari data server + waktu sejak data diterima.
  for (const t of document.querySelectorAll(".timer[data-el]")){
    const base=Number(t.dataset.el), at=Number(t.dataset.at), run=t.dataset.run==="1", plan=Number(t.dataset.plan);
    const elapsed=base+(run?(Date.now()-at)/1000:0);
    if (plan){
      const rem=plan-elapsed; t.textContent=rem>=0?dur(rem):"+"+dur(-rem);
      const card=t.closest(".tcard,.playcard");
      if (card && run){ card.classList.toggle("warn", rem<=600 && rem>=0); card.classList.toggle("over", rem<0); if(card.classList.contains("tcard")) card.classList.toggle("play", rem>600); }
      const lbl=t.parentElement&&t.parentElement.querySelector(".tlabel"); if(lbl && run) lbl.textContent=rem<0?"Lewat waktu":"Sisa waktu";
    } else t.textContent=dur(elapsed);
  }
}
setInterval(tick,1000);
setInterval(()=>{ if(S.mode==="staff" && S.staff && (UI.view==="dapur"||UI.view==="kasir")) render(); },30000);

/* ================== Events ================== */
A.reload=()=>{ S.loading=true; S.error=""; render(); loadTable().then(()=>{ loadMine(); schedule(); }); };
document.addEventListener("click", e=>{
  const el=e.target.closest("[data-act]"); if(!el) return;
  if (el.dataset.self && e.target!==el) return;
  if (el.tagName==="A") e.preventDefault();
  const f=A[el.dataset.act]; if(f) f(el.dataset, el, e);
});
document.addEventListener("input", e=>{ const b=e.target.dataset&&e.target.dataset.bind; if(b) UI[b]=e.target.value; });
document.addEventListener("submit", async e=>{
  const id=e.target.id; if (id!=="loginForm" && id!=="setupForm") return;
  e.preventDefault();
  const v=x=>(document.getElementById(x)||{}).value||"";
  const btn=e.target.querySelector("button[type=submit]");
  let body, op;
  if (id==="setupForm"){
    if (v("suPw")!==v("suPw2")) return toast("Ulangi password belum sama.","crit");
    op="setup"; body={code:v("suCode").trim(), name:v("suName"), username:v("suUser").trim().toLowerCase(), password:v("suPw")};
  } else { op="login"; body={username:v("lgUser").trim().toLowerCase(), password:v("pw")}; }
  btn.disabled=true; btn.textContent="Memeriksa…";
  try {
    const j=await api(op,body);
    for (const f of e.target.querySelectorAll("input[type=password]")) f.value="";
    S.staff=true; S.user=j.user; S.setup=false;
    if (!myViews().includes(UI.view)) UI.view=myViews()[0]||"meja";
    render(); enterStaff();
  } catch(err) {
    btn.disabled=false; btn.textContent=id==="setupForm"?"Buat akun & masuk":"Masuk"; toast(err.message,"crit");
    if (err.status===409 && id==="setupForm"){ S.setup=false; render(); return; }
    const pw=document.getElementById(id==="setupForm"?"suPw":"pw"); if(pw) pw.select();
  }
});
document.addEventListener("keydown", e=>{
  if (e.key==="Enter" && UI.modal && e.target.id==="startName") { e.preventDefault(); A.doStart(); }
  if (e.key==="Enter" && UI.modal && e.target.id==="cancelReason") { e.preventDefault(); A.doCancelSess(); }
  if (e.key==="Enter" && UI.modal && UI.modal.type==="pw" && e.target.tagName==="INPUT") { e.preventDefault(); A.doPw(); }
  if (e.key==="Enter" && UI.modal && UI.modal.type==="reset" && e.target.tagName==="INPUT") { e.preventDefault(); A.doReset(); }
});
document.addEventListener("change", e=>{
  const c=e.target.dataset&&e.target.dataset.change; if(!c) return;
  if (c==="price"){
    const v=Math.round(Number(e.target.value));
    if (!(v>=1000 && v<=1000000)) { toast("Harga harus antara Rp1.000 dan Rp1.000.000.","crit"); render(); return; }
    attempt(api("menuUpdate",{id:e.target.dataset.id, price:v}),"Harga diperbarui.").then(()=>loadMenuAll());
  }
  if (c==="pkgPrice"){
    const v=Math.round(Number(e.target.value));
    if (!(v>=0 && v<=2000000)) { toast("Harga paket Rp0–Rp2.000.000.","crit"); render(); return; }
    attempt(api("packageUpdate",{id:e.target.dataset.id, price:v}),"Harga paket diperbarui.").then(()=>loadTarif());
  }
  if (c==="role"){
    const u=S.users.find(x=>x.id===e.target.dataset.id); const to=e.target.value; if(!u||u.role===to) return;
    attempt(api("userUpdate",{id:u.id, role:to}),`${u.name} sekarang ${ROLE_LABEL[to]}. Sesi lamanya keluar, dia perlu masuk lagi.`).then(r=>{ if(!r) render(); loadUsers(); });
  }
  if (c==="repDate"){ if(e.target.value){ UI.repDate=e.target.value; S.report=null; render(); loadReport(); } }
  if (c==="photo"){
    const id=e.target.dataset.id, f=e.target.files&&e.target.files[0]; e.target.value="";
    if (!f) return;
    shrinkPhoto(f).then(d=>attempt(api("menuPhoto",{id, data:d}),"Foto menu diperbarui.")).then(()=>loadMenuAll(), err=>toast(err.message,"crit"));
  }
});
document.addEventListener("keydown", e=>{ if(e.key==="Escape"){ if(UI.modal) A.closeModal(); else if(UI.sheet) A.closeSheet(); } });

/* ================== Start ================== */
(function start(){
  const p=location.pathname.replace(/\/+$/,"");
  const m=p.match(/^\/m\/([A-Za-z0-9_-]{6,40})$/);
  if (m){ S.mode="customer"; UI.token=m[1]; render(); loadTable().then(()=>{ menuT=Date.now(); loadMine(); schedule(); }); return; }
  if (p==="/staf"){ S.mode="staff"; UI.view=STAFF_VIEWS.includes(location.hash.slice(1))?location.hash.slice(1):"meja"; render();
    api("me").then(j=>{ S.staff=!!j.staff; S.user=j.user||null; S.setup=!!j.setup; S.local=!!j.local; S.publicUrl=j.publicUrl||""; if(j.brand) S.brand=j.brand;
      if (S.staff && !myViews().includes(UI.view)) UI.view=myViews()[0]||"meja"; })
      .catch(e=>{ if(e.status>=500) toast(e.message,"crit"); }).finally(()=>{ S.staffChecked=true; render(); if(S.staff) enterStaff(); }); return; }
  S.mode="landing"; render();
})();
