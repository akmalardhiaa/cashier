// Tes API & keamanan. Jalankan dengan server lokal hidup dan database KOSONG:
//   STAFF_PASSWORD=uji-coba-123 node dev/apitest.mjs
import { chargeRange, bizHour, sessionCalc } from '../api/index.js';
const B='http://localhost:3000/api'; let cookie='';
async function call(op, data={}, ip='1.1.1.1'){ const r=await fetch(B,{method:'POST',headers:{'content-type':'application/json',cookie,'x-forwarded-for':ip},body:JSON.stringify({op,...data})}); const sc=r.headers.get('set-cookie'); if(sc) cookie=sc.split(';')[0]; return {s:r.status, j:await r.json()}; }
let fails=0; const ok=(c,m)=>{ if(!c) fails++; console.log((c?'PASS ':'FAIL ')+m); };
const R0={ pool:[15000,20000,25000], vip:[25000,30000,35000], block:15, minMin:60, grace:5 };

// ---- unit: tarif ----
const wib=(h,m=0)=>Date.UTC(2026,11,3,h-7,m);
ok(bizHour(wib(1))===25 && bizHour(wib(13,30))===13.5, 'jam usaha: 01.00 dihitung jam 25');
ok(chargeRange('pool', wib(13,30), 60, R0)===17500, 'tarif lintas jam 13.30–14.30 = 30 mnt×15rb + 30 mnt×20rb = 17.500');
ok(chargeRange('pool', wib(23), 120, R0)===50000, 'main loss 2 jam malam = 50.000 (sama dengan paket malam)');
ok(chargeRange('vip', wib(12), 60, R0)===25000, 'tarif VIP siang');
const fake={started_at:new Date(wib(20)), paused_ms:0, mode:'loss', kind:'pool', planned_min:0, extra_min:0, extra_charge:0, package_price:0};
ok(sessionCalc(fake,R0,wib(20,10)).charge===25000, 'main loss 10 menit kena minimum 60 menit');
ok(sessionCalc(fake,R0,wib(21,16)).charge===37500, 'main loss 76 menit dibulatkan ke 90 menit = 37.500');
const pk={...fake, mode:'paket', planned_min:120, package_price:50000};
ok(sessionCalc(pk,R0,wib(22,4)).charge===50000, 'paket lewat 4 menit masih dalam toleransi');
ok(sessionCalc(pk,R0,wib(22,20)).charge===50000+12500, 'paket lewat 20 menit → +30 menit tarif malam');
ok(sessionCalc({...pk, paused_ms:30*60000},R0,wib(22,20)).charge===50000, 'jeda 30 menit tidak dihitung');

// ---- keamanan dasar ----
let r=await call('login',{password:'salah-salah'}); ok(r.s===401,'login salah ditolak');
r=await call('board'); ok(r.s===401,'board tanpa login ditolak');
r=await call('sessionStart',{tableId:'x1',mode:'loss'}); ok(r.s===401,'mulai main tanpa login ditolak');
r=await call('login',{password:process.env.STAFF_PASSWORD || 'uji-coba-123'}); ok(r.s===200 && cookie.startsWith('kr_staff='),'login benar');
r=await call('tables'); const T=r.j.tables;
ok(T.filter(t=>t.kind==='pool').length===10 && T.filter(t=>t.kind==='vip').length===2 && T.filter(t=>t.kind==='resto').length===4,'meja awal: 10 pool, 2 VIP, 4 cafe');
const cafe=T.find(t=>t.kind==='resto'), P1=T.find(t=>t.name==='P1'), P2=T.find(t=>t.name==='P2'), P3=T.find(t=>t.name==='P3'), P4=T.find(t=>t.name==='P4'), V1=T.find(t=>t.name==='VIP 1');
r=await call('table',{token:cafe.token}); ok(r.s===200 && r.j.menu.length===12 && r.j.table.kind==='resto' && r.j.play===null,'menu Canon Cafe via token meja cafe');
r=await call('table',{token:'tebaktebak'}); ok(r.s===404,'token asal ditolak');

// ---- alur F&B lama (meja cafe) ----
const sid='sess'+Math.random().toString(36).slice(2).padEnd(20,'x');
r=await call('order',{token:cafe.token,session:sid,idem:'idem00000001',pay:'qris',name:'Rina',note:'<img src=x onerror=alert(1)>',items:[{menuId:'f02',qty:2,price:1},{menuId:'f10',qty:1}]});
ok(r.s===200 && r.j.order.subtotal===82000 && r.j.order.total===94710,'harga dihitung server (abaikan price dari klien): '+r.j.order?.total);
const o1=r.j.order;
r=await call('order',{token:cafe.token,session:sid,idem:'idem00000001',pay:'qris',items:[{menuId:'f02',qty:2}]}); ok(r.s===200 && r.j.order.id===o1.id,'idempotency: klik ganda = 1 pesanan');
r=await call('order',{token:cafe.token,session:sid,idem:'idem00000002',pay:'qris',items:[{menuId:'f08',qty:1}]}); ok(r.s===409 && r.j.orderId===o1.id,'pesanan ke-2 diblok sebelum bayar');
r=await call('order',{token:cafe.token,session:sid+'z',idem:'idem0000000t',pay:'tab',items:[{menuId:'f08',qty:1}]}); ok(r.s===409,'meja cafe tidak bisa masuk tagihan meja');
r=await call('status',{id:o1.id,to:'diproses'}); ok(r.s===409,'dapur tidak bisa proses pesanan belum lunas');
r=await call('simpay',{session:'lainlainlainlainlain',id:o1.id}); ok(r.s===409,'sesi lain tidak bisa melunasi pesanan orang');
r=await call('simpay',{session:sid,id:o1.id}); ok(r.s===200,'simulasi bayar QRIS');
r=await call('cancel',{session:sid,id:o1.id}); ok(r.s===409,'pesanan lunas tidak bisa dibatalkan pelanggan');
r=await call('status',{id:o1.id,to:'batal'}); ok(r.s===409,'kasir tidak bisa batalkan pesanan lunas');
r=await call('status',{id:o1.id,to:'constructor'}); ok(r.s===400,'status aneh ditolak');
for (const to of ['diproses','siap','selesai']){ r=await call('status',{id:o1.id,to}); ok(r.s===200,'transisi '+to); }
const sid2='sess2'+Math.random().toString(36).slice(2).padEnd(20,'y');
r=await call('order',{token:cafe.token,session:sid2,idem:'idem00000003',pay:'tunai',items:[{menuId:'f03',qty:1}]}); const o2=r.j.order; ok(r.s===200 && o2.code.startsWith('C-'),'pesanan tunai '+o2.code);
r=await call('menuUpdate',{id:'f03',available:false}); ok(r.s===200,'tandai habis');
r=await call('order',{token:cafe.token,session:'sess3xxxxxxxxxxxxxxxxx',idem:'idem00000004',pay:'tunai',items:[{menuId:'f03',qty:1}]}); ok(r.s===409 && /habis/.test(r.j.error),'menu habis tidak bisa dipesan');
await call('menuUpdate',{id:'f03',available:true});
r=await call('cashpaid',{id:o2.id}); ok(r.s===200,'kasir terima tunai');
r=await call('cashpaid',{id:o2.id}); ok(r.s===409,'terima tunai 2x ditolak');
r=await call('menuUpdate',{id:'f01',price:5}); ok(r.s===400,'harga di luar batas ditolak');

// ---- sesi main billiard ----
r=await call('tarif'); ok(r.s===200 && r.j.packages.length===6 && r.j.rates.pool.length===3,'tarif & 6 paket');
const pkgNow=r.j.packages.find(p=>p.availPool && p.price>0);
r=await call('table',{token:P1.token}); ok(r.j.table.kind==='pool' && r.j.play===null && r.j.packages.length>0,'QR meja pool: belum main + daftar promo');
r=await call('order',{token:P1.token,session:'sessP1xxxxxxxxxxxxxxx',idem:'idemP1tab000',pay:'tab',items:[{menuId:'f08',qty:1}]}); ok(r.s===409,'tagihan meja ditolak saat meja belum main');
r=await call('sessionStart',{tableId:cafe.id,mode:'loss'}); ok(r.s===400,'meja cafe tidak bisa dimulai main');
r=await call('sessionStart',{tableId:P1.id,mode:'paket',packageId:'tidakada'}); ok(r.s===409,'paket tidak dikenal ditolak');
r=await call('sessionStart',{tableId:P1.id,mode:'loss',name:'Jack'}); ok(r.s===200,'mulai main loss di P1'); const s1=r.j.id;
r=await call('sessionStart',{tableId:P1.id,mode:'loss'}); ok(r.s===409,'P1 tidak bisa dimulai dua kali');
r=await call('table',{token:P1.token}); ok(r.j.play && r.j.play.status==='main' && r.j.play.customerName===undefined,'pelanggan lihat timer P1 (tanpa nama pemain)');
const sidP='sessP1'+Math.random().toString(36).slice(2).padEnd(18,'q');
r=await call('order',{token:P1.token,session:sidP,idem:'idemP1tab001',pay:'tab',items:[{menuId:'f02',qty:1},{menuId:'f08',qty:2}]});
ok(r.s===200 && r.j.order.status==='antri' && r.j.order.payStatus==='tab','pesan F&B masuk tagihan meja → langsung antri dapur'); const tabOrder=r.j.order;
r=await call('order',{token:P1.token,session:sidP,idem:'idemP1tab002',pay:'tab',items:[{menuId:'f06',qty:1}]}); ok(r.s===200,'pesanan tagihan ke-2 boleh (tidak perlu bayar dulu)'); const tab2=r.j.order;
r=await call('status',{id:tab2.id,to:'batal'}); ok(r.s===200,'kasir bisa batalkan pesanan tagihan yang belum dibuat');
r=await call('sessionExtend',{id:s1,minutes:60}); ok(r.s===409,'main loss tidak perlu tambah waktu');
r=await call('sessionPause',{id:s1}); ok(r.s===200,'jeda');
r=await call('sessionPause',{id:s1}); ok(r.s===409,'jeda 2x ditolak');
r=await call('sessionResume',{id:s1}); ok(r.s===200,'lanjut');
r=await call('sessionMove',{id:s1,toTableId:P1.id}); ok(r.s===400,'pindah ke meja yang sama ditolak');
r=await call('sessionMove',{id:s1,toTableId:P2.id}); ok(r.s===200,'pindah P1 → P2');
r=await call('table',{token:P1.token}); ok(r.j.play===null,'P1 kosong lagi');
r=await call('table',{token:P2.token}); ok(r.j.play && r.j.play.fnbTotal===tabOrder.total,'P2 membawa tagihan F&B: '+r.j.play?.fnbTotal);
r=await call('sessionCancel',{id:s1,reason:'salah meja'}); ok(r.s===409,'sesi yang punya F&B tidak bisa dibatalkan');
r=await call('sessionStop',{id:s1}); ok(r.s===200,'stop & tagih');
r=await call('sessionDetail',{id:s1}); const det=r.j.session;
const expect=chargeRange('pool', det.startedAt, 60, R0);
ok(det.status==='tagihan' && det.tableCharge===expect,`biaya meja = minimum 60 menit tarif jam mulai (${det.tableCharge} vs ${expect})`);
ok(det.total===det.tableCharge+tabOrder.total && r.j.orders.length===1,'total = meja + F&B (pesanan batal tidak ikut)');
r=await call('sessionStop',{id:s1}); ok(r.s===409,'stop 2x ditolak');
r=await call('order',{token:P2.token,session:sidP,idem:'idemP1tab003',pay:'tab',items:[{menuId:'f08',qty:1}]}); ok(r.s===409,'setelah stop, F&B tidak bisa masuk tagihan lagi');
r=await call('sessionPay',{id:s1,method:'tunai'}); ok(r.s===200 && r.j.total===det.total,'bayar tunai '+r.j.total);
r=await call('sessionPay',{id:s1,method:'tunai'}); ok(r.s===409,'bayar 2x ditolak');
r=await call('board'); const ord=r.j.orders.find(o=>o.id===tabOrder.id);
ok(ord.payStatus==='paid' && ord.payRef==='TUNAI','pesanan F&B ikut lunas');
ok(r.j.today.tableRevenue===det.tableCharge && r.j.today.sessions===1,'ringkasan hari ini mencatat sewa meja');
ok(r.j.today.fnbRevenue===o1.total+o2.total+tabOrder.total,'ringkasan hari ini mencatat F&B: '+r.j.today.fnbRevenue);
ok(r.j.today.total===r.j.today.tunai+r.j.today.qris,'tunai + QRIS = total');

// sesi dibatalkan (salah input)
r=await call('sessionStart',{tableId:P3.id,mode:'loss'}); const s3=r.j.id;
r=await call('sessionCancel',{id:s3,reason:''}); ok(r.s===400,'batal tanpa alasan ditolak');
r=await call('sessionCancel',{id:s3,reason:'salah pilih meja'}); ok(r.s===200,'batal sesi salah input');
// perawatan
r=await call('tableMaint',{id:P3.id,on:true}); ok(r.s===200,'P3 perawatan');
r=await call('sessionStart',{tableId:P3.id,mode:'loss'}); ok(r.s===409,'meja perawatan tidak bisa dimulai');
await call('tableMaint',{id:P3.id,on:false});
// paket (hanya bila ada paket yang berlaku di jam tes)
if (pkgNow){
  r=await call('sessionStart',{tableId:P4.id,mode:'paket',packageId:pkgNow.id}); ok(r.s===200,'mulai '+pkgNow.name); const s4=r.j.id;
  r=await call('sessionExtend',{id:s4,minutes:60}); ok(r.s===200 && r.j.charge>0,'tambah 1 jam: '+r.j.charge);
  r=await call('sessionDetail',{id:s4}); ok(r.j.session.planSec===(pkgNow.minutes+60)*60 && r.j.session.tableCharge===pkgNow.price+r.j.session.extraCharge,'paket + tambahan waktu');
  r=await call('sessionStart',{tableId:V1.id,mode:'paket',packageId:pkgNow.id}); ok(r.s===409,'paket pool tidak berlaku untuk VIP');
  await call('sessionStop',{id:s4}); r=await call('sessionPay',{id:s4,method:'qris'}); ok(r.s===200,'bayar QRIS di kasir');
} else console.log('SKIP tes paket: tidak ada paket berlaku di jam ini (05.00–11.00 tutup)');
// tarif & laporan
r=await call('ratesSave',{pool:[1,2,3],vip:[25000,30000,35000],block:15,minMin:60}); ok(r.s===400,'tarif tidak masuk akal ditolak');
r=await call('ratesSave',{pool:[15000,20000,25000],vip:[25000,30000,35000],block:7,minMin:60}); ok(r.s===400,'pembulatan aneh ditolak');
r=await call('packageUpdate',{id:'pk1',price:-5}); ok(r.s===400,'harga paket negatif ditolak');
r=await call('report',{date:'2026-13-45'}); ok(r.s===400,'tanggal laporan tidak valid ditolak');
r=await call('board'); r=await call('report',{date:r.j.today.date}); ok(r.s===200 && r.j.report.tables.length===12 && r.j.report.hours.length===24 && r.j.report.topItems.length>0,'laporan harian lengkap');

// ---- panggilan, QR, foto ----
r=await call('call',{token:P2.token,reason:'perpanjang'}); ok(r.s===200,'pemain minta tambah waktu');
r=await call('board'); ok(r.j.calls.some(c=>c.reason==='perpanjang'),'panggilan muncul di kasir dengan alasan');
r=await call('tableRotate',{id:cafe.id}); r=await call('table',{token:cafe.token}); ok(r.s===404,'QR lama mati setelah ganti kode');
const jpg='data:image/jpeg;base64,'+Buffer.from([0xff,0xd8,0xff,0xe0,...Array(200).fill(1)]).toString('base64');
r=await call('menuPhoto',{id:'f01',data:jpg}); ok(r.s===200,'upload foto');
r=await call('menuPhoto',{id:'f01',data:'data:image/svg+xml;base64,PHN2Zz4='}); ok(r.s===400,'foto non-JPEG ditolak');
r=await call('menuAll'); const url=r.j.menu.find(m=>m.id==='f01').photoUrl; const pr=await fetch('http://localhost:3000'+url); ok(pr.status===200 && pr.headers.get('content-type')==='image/jpeg','foto bisa diambil');
let blocked=false; for(let i=0;i<9;i++){ const s='rl'+i+'xxxxxxxxxxxxxxxxxxxx'; const tt=(await call('tables')).j.tables[0]; r=await call('order',{token:tt.token,session:s,idem:'rate000000'+i,pay:'tunai',items:[{menuId:'f08',qty:1}]},'9.9.9.9'); if(r.s===429) blocked=true; } ok(blocked,'rate limit 8 pesanan / 10 menit per IP');
cookie=''; let lim=false; for(let i=0;i<7;i++){ r=await call('login',{password:'x'+i+'zzzzzzz'},'7.7.7.7'); if(r.s===429) lim=true; } ok(lim,'login dikunci setelah 5 kali salah');
r=await call('nonexistent'); ok(r.s===404,'operasi asing ditolak');
r=await call('__proto__'); ok(r.s===404,'__proto__ ditolak');
console.log(fails?`\n${fails} TES GAGAL`:'\nSEMUA TES LULUS');
process.exit(fails?1:0);
