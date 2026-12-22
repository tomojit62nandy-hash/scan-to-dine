import http from 'node:http';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const production = process.env.NODE_ENV === 'production';
const demoPassword = production ? undefined : process.env.SCAN_DEMO_PASSWORD;
const databasePath = process.env.SCAN_DB;
const originSetting = process.env.SCAN_ORIGIN;
const publicUrl = URL.canParse(originSetting ?? '') ? new URL(originSetting) : null;
if ((production || originSetting) && (!publicUrl || !['http:', 'https:'].includes(publicUrl.protocol) ||
    publicUrl.href !== publicUrl.origin + '/' || (production && publicUrl.protocol !== 'https:'))) {
  throw new Error(production
    ? 'SCAN_ORIGIN must be the public HTTPS origin (e.g. https://menu.example.com).'
    : 'SCAN_ORIGIN must be an HTTP or HTTPS origin.');
}
if (production && (!databasePath || !isAbsolute(databasePath))) {
  throw new Error('SCAN_DB must be an absolute SQLite file path on a persistent volume.');
}
const publicOrigin = publicUrl?.origin;
const secureCookies = publicUrl?.protocol === 'https:';
const seed = [
  {slug:'spice-corner',name:'Spice Corner',items:[
    {id:'paneer',names:['Paneer Tikka','পনির টিক্কা','पनीर टिक्का'],price:22000,active:true},
    {id:'rice',names:['Jeera Rice','জিরা ভাত','जीरा चावल'],price:12000,active:true},
    {id:'lassi',names:['Mango Lassi','আম লস্যি','आम लस्सी'],price:9000,active:true}]},
  {slug:'bengal-kitchen',name:'Bengal Kitchen',items:[
    {id:'dal',names:['Dal and Rice','ডাল ভাত','दाल चावल'],price:15000,active:true}]}
];
const secret = () => randomBytes(32).toString('hex');
const digest = (password,salt) => scryptSync(password,salt,32);
function productionPassword(slug) {
  const key = 'SCAN_OWNER_PASSWORD_' + slug.replaceAll('-', '_').toUpperCase();
  const password = process.env[key];
  if (!password || password.trim().length < 20) {
    throw new Error(`${key} must contain a unique generated password of at least 20 characters.`);
  }
  return password;
}
function productionPasswords(restaurants) {
  const passwords = new Map(restaurants.map(({slug}) => [slug, productionPassword(slug)]));
  if (new Set(passwords.values()).size !== passwords.size) {
    throw new Error('Set a different production owner password for each restaurant.');
  }
  return passwords;
}
function passwordMatches(restaurant, password) {
  const hash = Buffer.from(restaurant.hash ?? '', 'hex');
  return hash.length === 32 && timingSafeEqual(digest(password, restaurant.salt), hash);
}

const seedPasswords = production ? productionPasswords(seed) : null;
const db = new DatabaseSync(databasePath || '.scan-data.sqlite');
db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, body TEXT NOT NULL)');
const readState = db.prepare('SELECT body FROM state WHERE id=1');
const writeState = db.prepare('INSERT INTO state VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body');
const save = state => writeState.run(JSON.stringify(state));
const existing = readState.get();
if (production || demoPassword || !existing) {
  const restaurants = existing ? JSON.parse(existing.body) : seed.map(restaurant => ({...restaurant, orders:[]}));
  const passwords = production && existing ? productionPasswords(restaurants) : seedPasswords;
  let changed = !existing;
  for (const restaurant of restaurants) {
    const password = production ? passwords.get(restaurant.slug) : demoPassword || secret();
    if (passwordMatches(restaurant, password)) continue;
    restaurant.salt = secret();
    restaurant.hash = digest(password, restaurant.salt).toString('hex');
    changed = true;
  }
  if (changed) save(restaurants);
}
const load = () => enrich(JSON.parse(readState.get().body));
const sessions = new Map();
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || (production ? '0.0.0.0' : '127.0.0.1');
const currency = n => new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'}).format(n/100);
const day = (date = new Date()) => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(date);
const esc = s => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const commons = (file, creator) => ({
  url: 'https://commons.wikimedia.org/wiki/Special:FilePath/'+encodeURIComponent(file)+'?width=960',
  source: 'https://commons.wikimedia.org/wiki/File:'+encodeURIComponent(file),
  creator,
  license: 'CC BY-SA 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  changes: 'Resized for display and cropped to fit where needed.'
});
const cover = commons('Sanjha Chulha Restaurant Interior - 88 EM Bypass - Kolkata 20180204205656.jpg','Biswarup Ganguly');
const sections = {
  starters:['Starters','স্টার্টার','स्टार्टर्स'],
  mains:['Main Courses','প্রধান পদ','मुख्य व्यंजन'],
  drinks:['Drinks','পানীয়','पेय']
};
const demo = {
  'spice-corner': {
    paneer:['starters','Chargrilled paneer with a spiced yogurt marinade.','মসলাদার দইয়ে মাখানো গ্রিল করা পনির।','मसालेदार दही में मैरिनेट किया हुआ ग्रिल्ड पनीर।',commons('Paneer-Tikka.jpg','Nicolaus711')],
    rice:['mains','Fragrant basmati rice tempered with cumin.','জিরার ফোড়নে সুগন্ধি বাসমতি ভাত।','जीरे के तड़के वाला सुगंधित बासमती चावल।',commons('Jeera Rice - Indian Cumin-Flavoured Rice.jpg','AnsLibFan')],
    lassi:['drinks','A chilled blend of mango and creamy yogurt.','আম ও দইয়ের ঠান্ডা পানীয়।','आम और मलाईदार दही का ठंडा पेय।',commons('Mango lassi at restaurant Momo & More in March 2024.jpg','JIP')]
  },
  'bengal-kitchen': {
    dal:['mains','Slow-cooked lentils with steamed rice.','ভাপে সেদ্ধ ভাতের সঙ্গে ধীরে রান্না করা ডাল।','भाप में पके चावल के साथ धीमी आँच पर बनी दाल।',commons('The Dal Chawal.jpg','Alone mask')]
  }
};
function enrich(state) {
  for (const restaurant of state) for (const item of restaurant.items) {
    const sample=demo[restaurant.slug]?.[item.id];
    item.category ??= sample?.[0] || 'mains';
    item.descriptions ??= sample?.slice(1,4) || [];
    const demoPhoto=sample?.[4];
    if (item.photo===undefined) item.photo=demoPhoto || null;
    else if (demoPhoto && item.photo?.url===demoPhoto.url && item.photo.source===demoPhoto.source) {
      item.photo={...demoPhoto,...item.photo};
    }
  }
  return state;
}
function httpsUrl(value) {
  try { const url=new URL(value); return url.protocol==='https:' && !url.username && !url.password ? url.href : ''; }
  catch { return ''; }
}
function uploadImage(value) {
  const match=/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+=*)$/.exec(value);
  if (!match || match[2].length>1400000) return '';
  const bytes=Buffer.from(match[2],'base64');
  const format=match[1];
  const valid=format==='jpeg' ? bytes.subarray(0,3).toString('hex')==='ffd8ff'
    : format==='png' ? bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'
    : bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP';
  return valid ? value : '';
}
function photoMarkup(photo,alt='',className='dish-photo') {
  return '<div class="'+className+' photo-frame"><span aria-hidden="true">ScanToDine</span>'+
    (photo ? '<img src="'+esc(photo.url)+'" alt="'+esc(alt)+'" referrerpolicy="no-referrer">' : '')+'</div>';
}
function credits(photo) {
  return photo?.source ? '<a class="photo-credit" href="'+esc(photo.source)+'" target="_blank" rel="noopener noreferrer">Photo source &amp; license</a>' : '';
}
const photoCreditLabels = [
  {title:'Photo credits',cover:'Restaurant cover',source:'Original source',creator:'Creator',license:'License',changes:'Changes'},
  {title:'ছবির স্বীকৃতি',cover:'রেস্তোরাঁর প্রচ্ছদ',source:'মূল উৎস',creator:'স্রষ্টা',license:'লাইসেন্স',changes:'পরিবর্তন'},
  {title:'फ़ोटो श्रेय',cover:'रेस्तराँ की कवर फ़ोटो',source:'मूल स्रोत',creator:'रचनाकार',license:'लाइसेंस',changes:'बदलाव'}
];
function photoAttribution(photo, labels=photoCreditLabels[0], includeSource=true) {
  if (!photo) return '';
  const fields = [];
  if (photo.creator) fields.push([labels.creator,esc(photo.creator)]);
  if (includeSource && photo.source) {
    fields.push([labels.source,'<a href="'+esc(photo.source)+'" target="_blank" rel="noopener noreferrer">'+labels.source+'</a>']);
  }
  if (photo.license || photo.licenseUrl) {
    const name=esc(photo.license || labels.license);
    fields.push([labels.license,photo.licenseUrl
      ? '<a href="'+esc(photo.licenseUrl)+'" target="_blank" rel="noopener noreferrer">'+name+'</a>'
      : name]);
  }
  if (photo.changes) fields.push([labels.changes,esc(photo.changes)]);
  return fields.length ? '<dl class="photo-attribution">'+fields.map(([label,value])=>
    '<div><dt>'+label+'</dt><dd>'+value+'</dd></div>').join('')+'</dl>' : '';
}

const labels = [
  ['Menu','Cart','Add to cart','Table number','Place guest order','My orders','Order confirmed','Order token','Bill total','Pay at the restaurant','Your cart is empty','Back to menu','Counter pickup','Table service'],
  ['মেনু','কার্ট','কার্টে যোগ করুন','টেবিল নম্বর','অর্ডার করুন','আমার অর্ডার','অর্ডার নিশ্চিত হয়েছে','অর্ডার টোকেন','বিলের মোট','রেস্তোরাঁয় মূল্য দিন','আপনার কার্ট খালি','মেনুতে ফিরুন','কাউন্টার থেকে নিন','টেবিলে পরিবেশন'],
  ['मेन्यू','कार्ट','कार्ट में जोड़ें','टेबल नंबर','ऑर्डर करें','मेरे ऑर्डर','ऑर्डर की पुष्टि हुई','ऑर्डर टोकन','बिल का कुल','रेस्तराँ में भुगतान करें','आपका कार्ट खाली है','मेन्यू पर लौटें','काउंटर से लें','टेबल सेवा']
];
const languages = ['en','bn','hi'];
const styles = readFileSync(new URL('./style.css',import.meta.url));
function page(res,title,html,lang='en',status=200) {
  res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
  res.end('<!doctype html><html lang="'+lang+'"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(title)+' | ScanToDine</title><link rel="stylesheet" href="/style.css"><script defer src="/photos.js"></script><header><a href="/">ScanToDine</a></header><main>'+html+'</main></html>');
}
function redirect(res,location) {res.writeHead(303,{Location:location});res.end();}
function cookie(res,name,value,persistent=false,secure=false) {
  res.appendHeader('Set-Cookie',name+'='+value+'; Path=/; HttpOnly; SameSite=Lax'+(persistent?'; Max-Age=34560000':'')+(secure?'; Secure':''));
}
const form = (action,body) => '<form method="post" action="'+esc(action)+'">'+body+'</form>';
const input = (name,value,type='text',extra='') => '<input name="'+name+'" value="'+esc(value)+'" type="'+type+'" '+extra+'>';
const button = label => '<button>'+esc(label)+'</button>';
async function serve(req,res) {
  const url = new URL(req.url,'http://localhost');
  const path = url.pathname;
  const cookies = Object.fromEntries((req.headers.cookie||'').split(/;\s*/).map(pair=>pair.split('=')));
  const guest = /^[a-f0-9]{64}$/.test(cookies.guest||'') ? cookies.guest : secret();
  if (guest!==cookies.guest) cookie(res,'guest',guest,true,secureCookies);
  const origin = publicOrigin || 'http://'+req.headers.host;
  let data = new URLSearchParams();
  if (req.method==='POST') {
    if (req.headers.origin && req.headers.origin !== origin) return page(res,'Forbidden','<h1>Request denied</h1>', 'en',403);
    let body='';
    for await (const chunk of req) {
      body+=chunk;
      if (body.length>4300000) return page(res,'Too large','<h1>Request too large</h1>','en',413);
    }
    data = new URLSearchParams(body);
  }
  const state=load();
  const owner=state.find(r=>r.slug===sessions.get(cookies.owner));
  if (path==='/photos.js') {res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'});return res.end(readFileSync(new URL('./photos.js',import.meta.url)));}
  if (path==='/style.css') {res.writeHead(200,{'Content-Type':'text/css'});return res.end(styles);}
  if (path==='/') return page(res,'QR ordering','<h1>Find your menu</h1><div class="grid">'+state.map(r=>'<a class="card" href="/menu/'+r.slug+'">'+esc(r.name)+'</a>').join('')+'</div><p><a href="/owner/login">Restaurant owner sign in</a></p>');
  if (path==='/owner/login') {
    if (req.method==='POST') {
      const match=state.find(r=>r.slug===data.get('username'));
      if (match && passwordMatches(match, data.get('password') || '')) {
        const session=secret();
        if (cookies.owner) sessions.delete(cookies.owner);
        sessions.set(session,match.slug);
        cookie(res,'owner',session,false,secureCookies);
        return redirect(res,'/owner');
      }
    }
    return page(res,'Owner sign in','<h1>Owner sign in</h1>'+(req.method==='POST'?'<p>Invalid username or password.</p>':'')+form(path,'<label>Restaurant username'+input('username','','text','required autocomplete="username"')+'</label><label>Password'+input('password','','password','required autocomplete="current-password"')+'</label>'+button('Sign in')));
  }
  if (path==='/owner' || path.startsWith('/owner/')) {
    if (!owner) return redirect(res,'/owner/login');
    if (req.method==='POST') {
      if (path==='/owner/logout') {
        sessions.delete(cookies.owner);
        return redirect(res,'/owner/login');
      }
      if (path==='/owner/menu') {
        const names=languages.map(l=>(data.get(l)||'').trim().slice(0,100));
        const amount=data.get('price')||'';
        const price=Math.round(Number(amount)*100);
        if (!names[0] || !/^\d{1,6}(\.\d{1,2})?$/.test(amount) || price<=0) return page(res,'Invalid menu item','<p>Enter an English name and a valid positive price.</p><a href="/owner">Dashboard</a>','en',400);
        const item=owner.items.find(i=>i.id===data.get('id'));
        const category=data.get('category');
        const descriptions=languages.map(l=>(data.get('description_'+l)||'').trim().slice(0,240));
        const values={names,price,active:data.has('active'),category:Object.hasOwn(sections,category)?category:'mains',descriptions};
        const uploaded=data.get('upload')||'';
        const external=data.get('photoUrl')||'';
        const attribution={};
        for (const field of ['creator','license','changes']) {
          const value=(data.get('photo_'+field)||'').trim().slice(0,240);
          if (value) attribution[field]=value;
        }
        for (const [field, inputName] of [['source','photoSource'],['licenseUrl','photo_licenseUrl']]) {
          const value=(data.get(inputName)||'').trim();
          if (!value || data.has('removePhoto')) continue;
          const address=httpsUrl(value);
          if (!address) return page(res,'Invalid photo attribution','<p>Use HTTPS links for the photo source and license.</p><a href="/owner">Dashboard</a>','en',400);
          attribution[field]=address;
        }
        if (data.has('removePhoto')) values.photo=null;
        else if (uploaded || external) {
          const url=uploaded ? uploadImage(uploaded) : httpsUrl(external);
          if (!url || (!uploaded && !attribution.source) || !data.has('approvePhoto')) {
            return page(res,'Photo approval required','<p>Choose a valid photo, provide its source for web images, and confirm permission.</p><a href="/owner">Dashboard</a>','en',400);
          }
          values.photo={url,...attribution};
        } else if (item?.photo && Object.keys(attribution).length) {
          values.photo={...item.photo,...attribution};
        }
        if (item) Object.assign(item,values);
        else if (!data.get('id')) owner.items.push({id:secret().slice(0,16),...values});
      }
      if (path==='/owner/order') {
        const order=owner.orders.find(o=>o.id===data.get('id'));
        const stages=['Received','Preparing','Ready','Served'];
        if (order && data.get('action')==='paid' && !order.paidAt) order.paidAt=new Date().toISOString();
        if (order && data.get('action')==='next') order.status=stages[Math.min(stages.indexOf(order.status)+1,3)];
      }
      save(state);
      return redirect(res,'/owner');
    }
    if (path==='/owner/qr') {
      try {
        const {default: QR}=await import('qrcode');
        const link=origin+'/menu/'+owner.slug;
        const png=await QR.toBuffer(link,{width:480});
        res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'no-store','Content-Disposition':'inline; filename="'+owner.slug+'-menu.png"'});
        return res.end(png);
      } catch {
        return page(res,'QR unavailable','<p>Install dependencies with npm install to generate QR codes.</p>','en',503);
      }
    }
    const income=owner.orders.filter(o=>o.paidAt && day(new Date(o.paidAt))===day()).reduce((sum,o)=>sum+o.total,0);
    const editor=i=>form('/owner/menu',input('id',i?.id,'hidden')+languages.map((l,j)=>'<label>'+['English name','Bengali name','Hindi name'][j]+input(l,i?.names[j],'text',j===0?'required':'')+'</label>').join('')+'<label>Price in rupees'+input('price',i?i.price/100:'','number','step="0.01" min="0.01" required')+'</label><label class="check">'+input('active','yes','checkbox',!i||i.active?'checked':'')+' Available</label>'+'<label>Section<select name="category">'+Object.entries(sections).map(([key,names])=>'<option value="'+key+'" '+((i?.category||'mains')===key?'selected':'')+'>'+names[0]+'</option>').join('')+'</select></label>'+languages.map((lang,index)=>'<label>'+['English description','Bengali description','Hindi description'][index]+input('description_'+lang,i?.descriptions[index],'text','maxlength="240"')+'</label>').join('')+
      '<fieldset class="photo-editor"><legend>Dish photo</legend>'+photoMarkup(i?.photo)+credits(i?.photo)+photoAttribution(i?.photo,photoCreditLabels[0],false)+
      '<button type="button" data-search>Search Google Images by dish name</button><label>Candidate image URL'+input('photoUrl','','url')+'</label><label>Original source page'+input('photoSource','','url')+'</label><a hidden data-source target="_blank" rel="noopener noreferrer">Open candidate source</a><label>Upload photo<input type="file" accept="image/png,image/jpeg,image/webp"></label>'+input('upload','','hidden')+
      '<details><summary>Photo attribution</summary><p>Enter the details required by the license. These appear on the customer photo credits page.</p>'+
      '<label>Photo creator'+input('photo_creator','','text','maxlength="240"')+'</label><label>Photo license'+input('photo_license','','text','maxlength="240"')+'</label><label>License URL'+input('photo_licenseUrl','','url')+'</label><label>Changes to the photo'+input('photo_changes','','text','maxlength="240"')+'</label></details>'+
      '<p data-photo-status role="status"></p><label class="check">'+input('approvePhoto','yes','checkbox')+' Approve this photo and confirm permission to use it</label><label class="check">'+input('removePhoto','yes','checkbox')+' Remove current photo</label></fieldset>'+button(i?'Save item':'Add item'));
    return page(res,'Owner dashboard','<h1>'+esc(owner.name)+'</h1><section class="card"><h2>Today’s sales</h2><strong class="amount">'+currency(income)+'</strong></section><nav><a href="/menu/'+owner.slug+'">Customer menu</a><a href="/owner/qr">Restaurant QR code</a></nav><h2>Order queue</h2>'+
      (owner.orders.length?owner.orders.map(o=>'<article class="card"><h3>Token '+o.token+' · '+esc(o.table?'Table '+o.table:'Counter')+'</h3><p>'+esc(o.date)+' · '+o.status+' · '+currency(o.total)+'</p><ul>'+o.lines.map(i=>'<li>'+esc(i.names[0])+' × '+i.qty+'</li>').join('')+'</ul>'+form('/owner/order',input('id',o.id,'hidden')+(o.status!=='Served'?'<button name="action" value="next">Advance status</button>':'')+(o.paidAt?'<p>Paid</p>':'<button name="action" value="paid">Mark paid</button>'))+'</article>').join(''):'<p>No orders yet.</p>')+
      '<h2>Manage menu</h2><div class="grid">'+owner.items.map(i=>'<article class="card">'+editor(i)+'</article>').join('')+'<article class="card"><h3>New item</h3>'+editor()+'</article></div>'+form('/owner/logout',button('Sign out')));
  }
  const match=/^\/menu\/([a-z-]+)(?:\/(history|credits)|\/order\/([a-f0-9]+))?$/.exec(path);
  const restaurant=match && state.find(r=>r.slug===match[1]);
  if (!restaurant) return page(res,'Not found','<h1>Page not found</h1>','en',404);
  const [,slug,subpage,id]=match;
  const view=id ? 'order' : subpage;
  const base='/menu/'+slug;
  const lang=languages.includes(url.searchParams.get('lang'))?url.searchParams.get('lang'):'en';
  const locale=languages.indexOf(lang);
  const l=labels[locale];
  const creditLabels=photoCreditLabels[locale];
  const query='?lang='+lang;
  const link=(href,title)=>'<a href="'+href+query+'">'+title+'</a>';
  const name=i=>esc(i.names[locale]||i.names[0]);
  const h='<h1>'+esc(restaurant.name)+'</h1><nav>'+languages.map((v,i)=>'<a lang="'+v+'" href="'+base+'?lang='+v+'">'+['English','বাংলা','हिन्दी'][i]+'</a>').join('')+link(base+'/history',l[5])+'</nav>';
  const shownItems=restaurant.items.filter(i=>i.active && Object.hasOwn(sections,i.category));
  if (view==='credits') {
    const photos=[{title:creditLabels.cover,photo:cover},...shownItems.map(i=>({title:name(i),photo:i.photo}))];
    const entries=photos.map(({title,photo})=>{
      const attribution=photoAttribution(photo,creditLabels);
      return attribution ? '<article class="card"><h2>'+title+'</h2>'+attribution+'</article>' : '';
    }).join('');
    return page(res,creditLabels.title,'<h1>'+creditLabels.title+'</h1><p>'+esc(restaurant.name)+'</p><p>'+link(base,l[11])+'</p><div class="photo-credits">'+entries+'</div>',lang);
  }
  let cart={};
  try {cart=JSON.parse(Buffer.from(cookies['cart_'+slug]||'','base64url').toString());} catch {}
  const lines=()=>restaurant.items.filter(i=>i.active && Number.isInteger(cart?.[i.id]) && cart[i.id]>0 && cart[i.id]<=30).map(i=>({...i,qty:cart[i.id]}));
  if (req.method==='POST' && !view) {
    const item=restaurant.items.find(i=>i.active && i.id===data.get('item'));
    const action=data.get('action');
    if (item && ['add','remove'].includes(action)) {
      cart=Object.fromEntries(lines().map(i=>[i.id,i.qty]));
      cart[item.id]=Math.max(0,Math.min(30,(cart[item.id]||0)+(action==='add'?1:-1)));
      cookie(res,'cart_'+slug,Buffer.from(JSON.stringify(cart)).toString('base64url'),false,secureCookies);
    }
    if (action==='checkout') {
      const items=lines();
      const table=(data.get('table')||'').trim();
      const counter=data.get('service')==='counter';
      if (!items.length || (!counter && !/^[a-zA-Z0-9-]{1,12}$/.test(table))) return page(res,l[1],h+'<p>Check your cart and table number.</p>'+link(base,l[11]),lang,400);
      const date=day();
      const token=String(1+restaurant.orders.filter(o=>o.date===date).length).padStart(3,'0');
      const order={id:secret(),guest,date,token,table:counter?'':table,lines:items.map(({names,price,qty})=>({names,price,qty})),total:items.reduce((s,i)=>s+i.qty*i.price,0),status:'Received'};
      restaurant.orders.push(order);
      save(state);
      cookie(res,'cart_'+slug,'e30',false,secureCookies);
      return redirect(res,base+'/order/'+order.id+query);
    }
    return redirect(res,base+query+(action==='remove'?'#cart':action==='add'?'#'+item?.category:''));
  }
  if (view==='history') {
    const orders=restaurant.orders.filter(o=>o.guest===guest).reverse();
    return page(res,l[5],h+'<h2>'+l[5]+'</h2>'+(orders.length?orders.map(o=>'<p>'+link(base+'/order/'+o.id,l[7]+' '+o.token+' · '+o.date+' · '+currency(o.total))+'</p>').join(''):'<p>—</p>')+link(base,l[11]),lang);
  }
  if (view==='order') {
    const o=restaurant.orders.find(order=>order.id===id && order.guest===guest);
    if (!o) return page(res,'Not found','<h1>Order not found</h1>',lang,404);
    return page(res,l[6],h+'<article class="card"><h2>'+l[6]+'</h2><p>'+l[7]+' <strong data-testid="order-token">'+o.token+'</strong></p><p>'+esc(o.date)+' · '+esc(o.table?l[3]+' '+o.table:l[12])+'</p><ul>'+o.lines.map(i=>'<li>'+name(i)+' × '+i.qty+' · '+currency(i.price)+' · '+currency(i.price*i.qty)+'</li>').join('')+'</ul><p>'+l[8]+' <strong data-testid="bill-total">'+currency(o.total)+'</strong></p><p>'+l[9]+'</p></article>'+link(base,l[11]),lang);
  }
  const items=lines();
  const welcome=['Welcome. Take a seat, explore our kitchen, and order whenever you’re ready.','স্বাগতম। বসুন, আমাদের মেনু দেখুন এবং প্রস্তুত হলে অর্ডার করুন।','स्वागत है। आराम से बैठें, मेन्यू देखें और तैयार होने पर ऑर्डर करें।'][locale];
  const groups=Object.entries(sections).map(([id,titles])=>({id,title:titles[locale],items:shownItems.filter(i=>i.category===id)})).filter(g=>g.items.length);
  const hero='<section class="hero">'+photoMarkup(cover,'','cover-photo')+'<div class="hero-copy"><h1>'+esc(restaurant.name)+'</h1><p>'+welcome+'</p></div></section><nav aria-label="Languages">'+languages.map((v,i)=>'<a lang="'+v+'" href="'+base+'?lang='+v+'" '+(lang===v?'aria-current="true"':'')+'>'+['English','বাংলা','हिन्दी'][i]+'</a>').join('')+link(base+'/history',l[5])+'</nav>';
  const menu=groups.map(g=>'<section id="'+g.id+'" class="menu-section"><h2>'+g.title+'</h2><div class="dish-grid">'+g.items.map(i=>'<article class="dish card">'+photoMarkup(i.photo,i.names[locale]||i.names[0])+'<h3>'+name(i)+'</h3><p>'+esc(i.descriptions[locale]||i.descriptions[0])+'</p><div class="dish-action"><strong>'+currency(i.price)+'</strong>'+form(base+query,input('item',i.id,'hidden')+'<button name="action" value="add">'+l[2]+'</button>')+'</div></article>').join('')+'</div></section>').join('');
  const count=items.reduce((sum,i)=>sum+i.qty,0);
  return page(res,l[0],hero+'<nav class="categories">'+groups.map(g=>'<a href="#'+g.id+'">'+g.title+'</a>').join('')+'</nav><a class="mobile-cart" href="#cart">'+l[1]+' · '+count+'</a><div class="layout"><div>'+menu+'</div><section id="cart" class="card cart"><h2>'+l[1]+'</h2>'+
    (items.length?items.map(i=>form(base+query,'<p>'+name(i)+' × '+i.qty+' · '+currency(i.qty*i.price)+'</p>'+input('item',i.id,'hidden')+'<button name="action" value="remove" aria-label="Remove one '+name(i)+'">−</button>')).join('')+
    '<p>'+l[8]+' <strong>'+currency(items.reduce((s,i)=>s+i.price*i.qty,0))+'</strong></p>'+form(base+query,'<select name="service" aria-label="'+l[13]+'"><option value="table">'+l[13]+'</option><option value="counter">'+l[12]+'</option></select><label>'+l[3]+input('table','','text','maxlength="12"')+'</label><button name="action" value="checkout">'+l[4]+'</button>'):'<p>'+l[10]+'</p>')+'</section></div><footer class="menu-footer">'+link(base+'/credits',creditLabels.title)+'</footer>',lang);
}
const server = http.createServer((req,res)=>serve(req,res).catch(error=>{
  console.error(error);
  if (!res.headersSent) page(res,'Error','<h1>Something went wrong</h1>','en',500);
  else res.end();
}));
server.listen(port,host,()=>console.log('ScanToDine listening on port '+server.address().port));
