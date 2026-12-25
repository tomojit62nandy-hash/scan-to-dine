import http from 'node:http';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { calculateBill, percentageBasisPoints } from './billing.js';
import { billSnapshot, orderBill, paymentMethods, receiptPayment, receptionBills } from './payments.js';
import { openStorage, photoPath } from './storage.js';
import { startWhatsappWorker, whatsappProvider } from './notifications.js';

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

const sessions = new Map();
const kitchenSessions = new Map();
const cashierSessions = new Map();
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
const ownerCredentials = production ? new Map([...productionPasswords(seed)].map(([slug, password]) => {
  const salt = secret();
  return [slug, {slug, salt, hash: digest(password, salt).toString('hex')}];
})) : null;
const notificationProvider = whatsappProvider(process.env);
const schedulerToken = process.env.SCAN_WHATSAPP_SCHEDULER_TOKEN || '';
if (schedulerToken && schedulerToken.length < 32) throw new Error('SCAN_WHATSAPP_SCHEDULER_TOKEN must contain at least 32 characters.');
const store = await openStorage({
  production, databasePath, url: process.env.TURSO_DATABASE_URL, token: process.env.TURSO_AUTH_TOKEN,
  seed: enrich(seed), enrich,
});
if (demoPassword) {
  for (const {slug} of await store.restaurants()) {
    const restaurant = await store.restaurant(slug);
    if (passwordMatches(restaurant, demoPassword)) continue;
    const salt = secret();
    await store.setLocalPassword(slug, salt, digest(demoPassword, salt).toString('hex'));
  }
}
const whatsapp = startWhatsappWorker(store, notificationProvider);
function httpsUrl(value) {
  try { const url=new URL(value); return url.protocol==='https:' && !url.username && !url.password ? url.href : ''; }
  catch { return ''; }
}
function googleMapsLink(value) {
  const href = httpsUrl(value);
  if (!href) return '';
  const {hostname, pathname, port, search} = new URL(href);
  if (port) return '';
  if (hostname === 'maps.app.goo.gl') return /^\/[\w-]+\/?$/.test(pathname) ? href : '';
  if (hostname === 'goo.gl') return /^\/maps\/[\w-]+\/?$/.test(pathname) ? href : '';
  if (!/^(?:(?:www|maps)\.)?google\.(?:com|co\.in)$/.test(hostname)) return '';
  const path = pathname.replace(/\/$/, '');
  const mapsRoot = hostname.startsWith('maps.') && path === '';
  return path.startsWith('/maps/') || ((path === '/maps' || mapsRoot) && search) ? href : '';
}
function googleReviewLink(value) {
  const href = httpsUrl(value);
  if (!href) return '';
  const link = new URL(href);
  if (link.port) return '';
  if (link.hostname === 'g.page' && /^\/r\/[\w-]+\/review\/?$/.test(link.pathname)) return href;
  if (link.hostname === 'search.google.com' && link.pathname === '/local/writereview' &&
    /^[\w-]+$/.test(link.searchParams.get('placeid') || '')) return href;
  return '';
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

function photoEditor(photo) {
  return '<fieldset class="photo-editor"><legend>Dish photo</legend>' + photoMarkup(photo, 'Current dish photo') +
    '<div class="photo-actions"><button type="button" data-upload>' + (photo ? 'Replace photo' : 'Upload photo') + '</button>' +
    '<input hidden type="file" aria-label="Dish photo file" accept="image/png,image/jpeg,image/webp">' + input('upload','','hidden') +
    '<label class="check" data-remove' + (photo ? '' : ' hidden') + '>' + input('removePhoto','yes','checkbox') + ' Remove photo</label></div>' +
    '<p data-photo-status role="status"></p><details><summary>Use a web image</summary>' +
    '<div data-current-attribution>' + credits(photo) + photoAttribution(photo,photoCreditLabels[0],false) + '</div>' +
    '<button type="button" data-search>Search Google Images by dish name</button>' +
    '<label>Image URL' + input('photoUrl','','url') + '</label><label>Original source page' + input('photoSource','','url') + '</label>' +
    '<label>Photo creator' + input('photo_creator','','text','maxlength="240"') + '</label>' +
    '<label>Photo license' + input('photo_license','','text','maxlength="240"') + '</label>' +
    '<label>License URL' + input('photo_licenseUrl','','url') + '</label>' +
    '<label>Changes to the photo' + input('photo_changes','','text','maxlength="240"') + '</label>' +
    '<label class="check">' + input('approvePhoto','yes','checkbox') + ' Confirm permission to use this web image</label></details></fieldset>';
}

const labels = [
  ['Menu','Cart','Add to cart','Table number','Place guest order','My orders','Order confirmed','Order token','Bill total','Awaiting staff confirmation. If you already paid, ask staff to verify your original payment.','Your cart is empty','Back to menu','Counter pickup','Table service'],
  ['মেনু','কার্ট','কার্টে যোগ করুন','টেবিল নম্বর','অর্ডার করুন','আমার অর্ডার','অর্ডার নিশ্চিত হয়েছে','অর্ডার টোকেন','বিলের মোট','কর্মীদের নিশ্চিতকরণের অপেক্ষায়। আগেই মূল্য দিয়ে থাকলে সেই পেমেন্টটি যাচাই করতে কর্মীদের বলুন।','আপনার কার্ট খালি','মেনুতে ফিরুন','কাউন্টার থেকে নিন','টেবিলে পরিবেশন'],
  ['मेन्यू','कार्ट','कार्ट में जोड़ें','टेबल नंबर','ऑर्डर करें','मेरे ऑर्डर','ऑर्डर की पुष्टि हुई','ऑर्डर टोकन','बिल का कुल','स्टाफ़ की पुष्टि बाकी है। अगर आप पहले ही भुगतान कर चुके हैं, तो स्टाफ़ से उसी भुगतान की जाँच करने को कहें।','आपका कार्ट खाली है','मेन्यू पर लौटें','काउंटर से लें','टेबल सेवा']
];
const billLabels = [
  {subtotal:'Subtotal before GST', tax:'GST', off:'off', included:'included', added:'added'},
  {subtotal:'জিএসটি ছাড়া উপমোট', tax:'জিএসটি', off:'বন্ধ', included:'অন্তর্ভুক্ত', added:'যোগ করা হয়েছে'},
  {subtotal:'जीएसटी से पहले का उप-योग', tax:'जीएसटी', off:'बंद', included:'शामिल', added:'जोड़ा गया'},
];
const paymentLabels = [
  {paid:'Paid', unpaid:'Unpaid', method:'Payment method', amount:'Amount received', time:'Received at', previous:'Legacy payment record'},
  {paid:'পরিশোধিত', unpaid:'অপরিশোধিত', method:'পরিশোধের পদ্ধতি', amount:'প্রাপ্ত অর্থ', time:'প্রাপ্তির সময়', previous:'পুরনো পরিশোধের রেকর্ড'},
  {paid:'भुगतान हुआ', unpaid:'भुगतान बाकी', method:'भुगतान का तरीका', amount:'प्राप्त राशि', time:'प्राप्ति का समय', previous:'पुराना भुगतान रिकॉर्ड'},
];
const paymentLocationLabels = [
  {title:'Where would you like to pay?', table:'Pay at table', counter:'Pay at counter',
    tableHelp:'Staff can see your choice. Ask them to help you pay at your table.',
    counterHelp:'Take your table number and order token to the counter.'},
  {title:'কোথায় মূল্য পরিশোধ করবেন?', table:'টেবিলে পরিশোধ করুন', counter:'কাউন্টারে পরিশোধ করুন',
    tableHelp:'কর্মীরা আপনার পছন্দ দেখতে পাবেন। টেবিলে মূল্য পরিশোধ করতে তাঁদের সাহায্য নিন।',
    counterHelp:'টেবিল নম্বর ও অর্ডার টোকেন নিয়ে কাউন্টারে যান।'},
  {title:'आप कहाँ भुगतान करना चाहेंगे?', table:'टेबल पर भुगतान करें', counter:'काउंटर पर भुगतान करें',
    tableHelp:'स्टाफ़ आपकी पसंद देख सकता है। टेबल पर भुगतान के लिए उनकी मदद लें।',
    counterHelp:'अपना टेबल नंबर और ऑर्डर टोकन लेकर काउंटर पर जाएँ।'},
];
const feedbackLabels = [
  {leave:'Leave feedback', food:'Food quality', experience:'Overall restaurant experience', comment:'Comment (optional)',
    submit:'Submit feedback', submitted:'Feedback submitted', unavailable:'Feedback opens after the order is served.',
    invalidRatings:'Choose a rating from 1 to 5 for both questions.', longComment:'Use up to 1,000 characters for the comment.'},
  {leave:'মতামত দিন', food:'খাবারের মান', experience:'রেস্তোরাঁর সামগ্রিক অভিজ্ঞতা', comment:'মন্তব্য (ঐচ্ছিক)',
    submit:'মতামত জমা দিন', submitted:'মতামত জমা হয়েছে', unavailable:'অর্ডার পরিবেশনের পর মতামত দিতে পারবেন।',
    invalidRatings:'দুটি প্রশ্নের জন্যই ১ থেকে ৫-এর মধ্যে একটি রেটিং বেছে নিন।', longComment:'মন্তব্যটি সর্বোচ্চ ১,০০০ অক্ষরের মধ্যে লিখুন।'},
  {leave:'फ़ीडबैक दें', food:'खाने की गुणवत्ता', experience:'रेस्तराँ का समग्र अनुभव', comment:'टिप्पणी (वैकल्पिक)',
    submit:'फ़ीडबैक भेजें', submitted:'फ़ीडबैक भेज दिया गया', unavailable:'ऑर्डर परोसे जाने के बाद आप फ़ीडबैक दे सकते हैं।',
    invalidRatings:'दोनों सवालों के लिए 1 से 5 के बीच रेटिंग चुनें।', longComment:'टिप्पणी 1,000 अक्षरों तक लिखें।'},
];
const languages = ['en','bn','hi'];
const progressLabels = [
  {Received:'Received', Preparing:'Preparing', Ready:'Ready', Served:'Served', estimate:'Estimated ready time'},
  {Received:'অর্ডার পাওয়া গেছে', Preparing:'প্রস্তুত হচ্ছে', Ready:'প্রস্তুত', Served:'পরিবেশন করা হয়েছে', estimate:'প্রস্তুত হওয়ার আনুমানিক সময়'},
  {Received:'ऑर्डर मिल गया', Preparing:'तैयार हो रहा है', Ready:'तैयार', Served:'परोस दिया गया', estimate:'तैयार होने का अनुमानित समय'},
];
const staffCallLabels = [
  {call:'Call staff', notified:'Staff has been notified for your table.', failed:'Could not call staff. Try again.', unavailable:'Staff calls are available for your active table orders.'},
  {call:'কর্মী ডাকুন', notified:'আপনার টেবিলের জন্য কর্মীদের জানানো হয়েছে।', failed:'কর্মীদের ডাকা যায়নি। আবার চেষ্টা করুন।', unavailable:'আপনার টেবিলের অর্ডার চালু থাকলে কর্মী ডাকতে পারবেন।'},
  {call:'स्टाफ़ को बुलाएँ', notified:'आपकी टेबल के लिए स्टाफ़ को सूचना भेज दी गई है।', failed:'स्टाफ़ को नहीं बुला सके। फिर कोशिश करें।', unavailable:'आप अपनी टेबल के सक्रिय ऑर्डर के लिए स्टाफ़ को बुला सकते हैं।'},
];

function preparationMinutes(value) {
  const minutes = Number(value);
  return /^\d{1,3}$/.test(value) && minutes >= 1 && minutes <= 240 ? minutes : null;
}

function estimateFromNow(minutes, now = new Date()) {
  return new Date(now.getTime() + minutes * 60000).toISOString();
}

function activeTableOrder(order) {
  return Boolean(String(order.table ?? '').trim()) && ['Received','Preparing','Ready'].includes(order.status);
}

function availableRequests(order) {
  if (activeTableOrder(order)) return order.paidAt ? ['staff', 'water'] : ['staff', 'bill', 'water'];
  return order.table && order.status === 'Served' && !order.paidAt ? ['bill'] : [];
}

function orderProgress(order, locale) {
  const labels = progressLabels[locale];
  const pending = order.status === 'Received' || order.status === 'Preparing';
  const readyAt = pending && order.estimatedReadyAt ? order.estimatedReadyAt : '';
  let readyTime = '';
  if (readyAt) {
    const date = new Date(readyAt);
    const dateOptions = day(date) === day() ? {} : {day: 'numeric', month: 'short'};
    readyTime = new Intl.DateTimeFormat(languages[locale] + '-IN', {
      ...dateOptions, hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata',
    }).format(date);
  }
  return {id: order.id, status: labels[order.status] || order.status, readyAt, readyTime,
    canLeaveFeedback: order.status === 'Served' && !order.feedbackSent, feedbackSent: order.feedbackSent,
    availableRequests: availableRequests(order), requestTypes: order.requestTypes};
}

function progressMarkup(order, locale) {
  const {status, readyAt, readyTime} = orderProgress(order, locale);
  return '<p class="order-progress" role="status"><strong data-order-status>' + esc(status) + '</strong>' +
    '<span data-ready-line' + (readyAt ? '' : ' hidden') + '> · ' + progressLabels[locale].estimate + ' ' +
    '<time data-ready-time datetime="' + esc(readyAt) + '">' + esc(readyTime) + '</time></span></p>';
}

const styles = readFileSync(new URL('./style.css',import.meta.url));
function page(res,title,html,lang='en',status=200) {
  res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
  res.end('<!doctype html><html lang="'+lang+'"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(title)+' | ScanToDine</title><link rel="stylesheet" href="/style.css"><script defer src="/photos.js"></script><header><a href="/">ScanToDine</a></header><main>'+html+'</main></html>');
}
function redirect(res,location) {res.writeHead(303,{Location:location});res.end();}
function cookie(res,name,value,persistent=false,secure=false,path='/') {
  res.appendHeader('Set-Cookie',name+'='+value+'; Path='+path+'; HttpOnly; SameSite=Lax'+(persistent?'; Max-Age=34560000':'')+(secure?'; Secure':''));
}
const form = (action,body) => '<form method="post" action="'+esc(action)+'">'+body+'</form>';
const input = (name,value,type='text',extra='') => '<input name="'+name+'" value="'+esc(value)+'" type="'+type+'" '+extra+'>';
const button = label => '<button>'+esc(label)+'</button>';
const restaurantDescriptionLimit = 600;
const locationLimits = {address: 500, landmark: 200, mapsUrl: 4096};
const feedbackCommentLimit = 1000;
const gstinPattern = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[A-Z0-9]$/;
const minutesInput = 'min="1" max="240" step="1" required';
const liveOrdersScript = '<script defer src="/live-orders.js"></script>';
const guestMotionScript = '<script defer src="/guest-motion.js"></script>';
const serviceStatuses = {preparing:'Preparing', ready:'Ready', served:'Served'};
const tableNumber = /^[a-zA-Z0-9-]{1,12}$/;
const tableCodeMinutes = 15;
const tableCodeLabels = [
  ['Dine-in verification code','Ask staff for the code for your table. Counter pickup needs no code.',
    'Ask staff for a current verification code for this table, then try again.'],
  ['টেবিল যাচাই কোড','আপনার টেবিলের কোডের জন্য কর্মীদের বলুন। কাউন্টার থেকে খাবার নিলে কোড লাগবে না।',
    'এই টেবিলের বর্তমান যাচাই কোড কর্মীদের কাছ থেকে নিয়ে আবার চেষ্টা করুন।'],
  ['टेबल सत्यापन कोड','अपनी टेबल का कोड स्टाफ़ से लें। काउंटर पिकअप के लिए कोड की ज़रूरत नहीं है।',
    'इस टेबल का मौजूदा सत्यापन कोड स्टाफ़ से लें और फिर से कोशिश करें।'],
];
const tableCodeDigest = (slug, table, code) => createHash('sha256')
  .update(JSON.stringify([slug, table.toUpperCase(), code.replace('-', '').toUpperCase()])).digest('hex');
const requestLabels = [
  {staff:'Call staff', bill:'Request bill', water:'More water'},
  {staff:'কর্মী ডাকুন', bill:'বিল চাই', water:'আরও জল চাই'},
  {staff:'स्टाफ़ को बुलाएँ', bill:'बिल माँगें', water:'और पानी चाहिए'},
];

function staffCallForm(order, action, labels, locale) {
  const available = availableRequests(order);
  if (!available.length) return '';
  return '<form class="staff-call" method="post" action="' + esc(action) + '" data-staff-call>' +
    Object.entries(requestLabels[locale]).map(([type,label]) =>
      '<button name="requestType" value="' + type + '"' + (available.includes(type) ? '' : ' hidden') +
      (order.requestTypes.includes(type) ? ' disabled' : '') + '>' + label + '</button>').join(' ') +
    '<p role="status" data-staff-confirmation' + (order.requestTypes.length ? '' : ' hidden') + '>' + labels.notified + '</p>' +
    '<p role="alert" data-staff-error hidden>' + labels.failed + '</p></form>';
}

function staffAlertCards(alerts) {
  return alerts.map(alert => '<article class="card staff-alert" data-staff-alert-id="' + esc(alert.id) + '"><div><h3>Table ' +
    esc(alert.table_number) + '</h3><p>Order token ' + esc(String(alert.token).padStart(3, '0')) + '</p><p>' +
    JSON.parse(alert.request_types).map(type => esc(requestLabels[0][type])).join(' · ') + '</p></div>' +
    form('/owner/staff-alerts/acknowledge', input('id',alert.id,'hidden') +
      input('requestTypes',alert.request_types,'hidden') + button('Acknowledge')) + '</article>').join('') ||
    '<p>No active staff calls.</p>';
}

function ownerOverview(orders) {
  const today = day();
  const income = orders.filter(o => o.paidAt && day(new Date(o.paidAt)) === today).reduce((sum, o) => sum + o.total, 0);
  const busy = new Set(orders.filter(o => o.date === today && availableRequests(o).length).map(o => o.table.trim().toUpperCase()));
  const prepTimes = orders.map(o => Date.parse(o.readyAt) - Date.parse(o.createdAt)).filter(ms => Number.isFinite(ms) && ms >= 0);
  const average = prepTimes.length ? (prepTimes.reduce((sum, ms) => sum + ms, 0) / prepTimes.length / 60000).toFixed(1) + ' min' : 'No completed preparation times yet';
  const queue = [...orders].reverse().map(o => '<article class="card"><h3>Token ' + o.token + ' · ' + esc(o.table ? 'Table ' + o.table : 'Counter pickup') +
    '</h3><p>' + esc(o.date) + ' · ' + currency(o.total) + '</p><dl class="counter-order-state"><div><dt>Service</dt><dd>' + esc(o.status) +
    '</dd></div><div><dt>Payment</dt><dd>' + (o.paidAt ? 'Paid' : 'Unpaid') + '</dd></div></dl>' +
    staffPaymentLocation(o) + '<ul>' +
    o.lines.map(i => '<li>' + esc(i.names[0]) + ' × ' + i.qty + '</li>').join('') + '</ul>' +
    (o.status !== 'Served' ? form('/owner/order',input('id',o.id,'hidden') +
      (o.status === 'Received' ? '<button name="action" value="preparing">Mark preparing</button>' : '') +
      (o.status !== 'Ready' ? '<button name="action" value="ready">Mark ready</button>' : '') +
      '<button name="action" value="served">Mark served</button>') : '') +
    '<p><a class="reception-link" href="' + counterBillLink(o.id) + '">' + (o.paidAt ? 'View receipt' : 'Settle bill') + '</a></p></article>').join('');
  return '<div class="grid"><section class="card"><h2>Today’s sales</h2><strong class="amount">' + currency(income) +
    '</strong></section><section class="card"><h2>Busy tables</h2><p>' + busy.size +
    (busy.size ? ' · ' + esc([...busy].join(', ')) : '') + '</p></section><section class="card"><h2>Average preparation time</h2><p>' +
    average + (prepTimes.length ? ' · ' + prepTimes.length + (prepTimes.length === 1 ? ' order' : ' orders') : '') +
    '</p></section></div><h2>Order queue</h2><p>Service updates are optional. You can open a bill and record payment at any stage.</p>' +
    (queue || '<p>No orders yet.</p>');
}

function staffPaymentLocation(order) {
  const choice = order.paymentLocation;
  const labels = paymentLocationLabels[0];
  return choice === 'table' || choice === 'counter' ? '<p class="payment-location">Guest choice · ' + labels[choice] + '</p>' : '';
}

function guestPaymentLocation(order, action, locale) {
  if (!order.table || order.paidAt) return '';
  const labels = paymentLocationLabels[locale];
  const selected = order.paymentLocation;
  return form(action,'<fieldset class="guest-payment-location"><legend>' + labels.title + '</legend>' +
    ['table','counter'].map(choice => '<button name="location" value="' + choice + '" aria-pressed="' +
      (selected === choice) + '">' + labels[choice] + '</button>').join('') +
    (selected === 'table' ? '<p>' + labels.tableHelp + '</p>' :
      selected === 'counter' ? '<p>' + labels.counterHelp + '</p>' : '') + '</fieldset>');
}

function paymentDetails(payment, locale) {
  const labels = paymentLabels[locale];
  if (!payment) return {status:labels.unpaid};
  return {
    status:labels.paid, method:paymentMethods.get(payment.method)?.record || labels.previous,
    amount:currency(payment.amount), paidAt:payment.paidAt,
    time:new Intl.DateTimeFormat(languages[locale]+'-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'}).format(new Date(payment.paidAt)),
  };
}

function guestPaymentQr(path, locale) {
  const [title, alt, message] = [
    ['View UPI payment QR', 'Merchant UPI QR code', 'Ask staff to confirm the table total and verify any payment already made before sending money. Staff will update this bill after verifying receipt.'],
    ['UPI পেমেন্ট QR দেখুন', 'রেস্তোরাঁর UPI QR কোড', 'টেবিলের মোট বিল এবং আগে করা কোনো পেমেন্ট কর্মীদের দিয়ে যাচাই করে নিন। টাকা পাওয়ার পর কর্মীরা বিল আপডেট করবেন।'],
    ['UPI भुगतान QR देखें', 'रेस्तराँ का UPI QR कोड', 'पैसे भेजने से पहले स्टाफ़ से टेबल का कुल बिल और पहले किया गया कोई भी भुगतान जाँचने को कहें। भुगतान की पुष्टि के बाद स्टाफ़ बिल अपडेट करेगा।'],
  ][locale];
  return '<details class="guest-payment-qr"><summary>' + title + '</summary><p>' + message + '</p><img class="payment-qr" loading="lazy" src="' +
    esc(path + '/payment-qr') + '" alt="' + alt + '"></details>';
}

function paymentMarkup(payment, locale = 0) {
  const labels = paymentLabels[locale];
  const {status, method, amount, time, paidAt} = paymentDetails(payment, locale);
  return '<section class="payment-record" data-payment-record aria-label="Payment status"><p><strong data-payment-status role="status">' +
    esc(status) + '</strong></p><dl class="bill-breakdown" data-payment-details' + (payment ? '' : ' hidden') + '>' +
    '<div><dt>' + labels.method + '</dt><dd data-payment-method>' + esc(method) + '</dd></div>' +
    '<div><dt>' + labels.amount + '</dt><dd data-payment-amount>' + esc(amount) + '</dd></div>' +
    '<div><dt>' + labels.time + '</dt><dd><time data-payment-time datetime="' + esc(paidAt) + '">' + esc(time) + '</time></dd></div></dl></section>';
}

function paymentSettingsForm(settings, error) {
  return '<section id="payment-settings" class="card restaurant-profile" aria-label="Payment settings"><h2>Payment settings</h2>' +
    '<p>Use your restaurant’s merchant UPI QR. Cashiers sign in with the restaurant username and the cashier password.</p>' +
    (settings.upiQr ? '<img class="payment-qr" src="/owner/reception/payment-qr" alt="Configured UPI payment QR">' : '<p>No UPI payment QR configured.</p>') +
    form('/owner/payments', (error ? '<p role="alert">' + esc(error) + '</p>' : '') +
      '<label>UPI payment QR<input type="file" accept="image/png,image/jpeg,image/webp"></label>' +
      input('upiQr','','hidden') + '<p role="status" data-payment-upload-status></p>' +
      (settings.upiQr ? '<label class="check">' + input('removeQr','yes','checkbox') + ' Remove payment QR</label>' : '') +
      '<label>New cashier password' + input('cashierPassword','','password','minlength="12" maxlength="128" autocomplete="new-password"') +
      '</label><p>Use at least 12 characters. Leave blank to keep the current password.</p>' + button('Save payment settings')) +
    (settings.cashierEnabled ? form('/owner/staff-access', '<input type="hidden" name="role" value="cashier">' +
      button('Disable cashier sign-in')) : '<p>Cashier sign-in is disabled.</p>') + '</section>';
}

function whatsappSettingsForm(settings, draft, error) {
  const values = draft ?? settings;
  return '<section id="whatsapp" class="card restaurant-profile" aria-label="WhatsApp alerts"><h2>WhatsApp alerts</h2>' +
    (whatsapp ? '' : '<p>Delivery is unavailable until a WhatsApp provider is connected.</p>') +
    form('/owner/whatsapp', (error ? '<p role="alert">' + esc(error) + '</p>' : '') +
      '<label>Owner WhatsApp number (international format)' + input('recipient',values.recipient,'tel','placeholder="+919876543210" maxlength="16"') + '</label>' +
      '<label>Daily sales summary time (India Standard Time)' + input('summaryTime',values.summaryTime,'time','required') + '</label>' +
      '<label class="check">' + input('enabled','yes','checkbox',values.enabled?'checked':'') +
      ' I consent to receiving new-order alerts and daily sales summaries at this number.</label>' + button('Save WhatsApp settings')) + '</section>';
}

function receptionList(bills, prefix) {
  return bills.map(bill => '<article class="card reception-bill"><div><h2>' +
    (bill.table ? 'Table ' + esc(bill.table) : 'Counter pickup') + '</h2><p>' + esc(bill.date) + ' · ' +
    (bill.payment ? 'Paid' : 'Unpaid') + ' · ' + currency(bill.total) + '</p><p>Order tokens ' +
    bill.orders.map(order => esc(order.token)).join(', ') + '</p>' +
    bill.orders.map(order => order.paymentLocation ? '<div><strong>Token ' + esc(order.token) + '</strong>' +
      staffPaymentLocation(order) + '</div>' : '').join('') + '</div><a class="reception-link" href="' +
    prefix + '/bill/' + esc(bill.id) + '">' + (bill.payment ? 'View receipt' : 'Generate bill') + '</a></article>').join('') || '<p>No orders yet.</p>';
}

const counterBillLink = id => '/owner?bill=' + esc(id) + '#counter-bill';

function tableCodeForm(prefix, inline = false) {
  return '<section class="card" aria-label="Dine-in verification"><h2>Dine-in verification</h2><p>Activate a code for guests seated at a table. ' +
    'A new code replaces the previous one for that table.</p><form method="post" action="' + prefix + '/table-code"' +
    (inline ? ' data-activate-table-code' : '') + '><label>Table number' +
    input('table','','text','maxlength="12" pattern="[a-zA-Z0-9\\-]{1,12}" required') + '</label>' +
    button('Activate table code') + '</form>' + (inline ? '<div aria-live="polite" data-table-code-result></div>' : '') + '</section>';
}

function activatedTableCode(table, code) {
  return '<p>Dine-in code for table <strong>' + esc(table) + '</strong></p><p><strong data-testid="table-code">' +
    code.slice(0,5) + '-' + code.slice(5) + '</strong></p><p>Share it with guests seated at this table. It expires in ' +
    tableCodeMinutes + ' minutes.</p>';
}

function revokeRestaurantSessions(staffSessions, slug) {
  for (const [token, restaurantSlug] of staffSessions) {
    if (restaurantSlug === slug) staffSessions.delete(token);
  }
}

function settlementForm(bill, path, prefix, hasQr, reopen) {
  const methods = [...paymentMethods].map(([key, option]) => {
    const qr = key === 'upi-qr';
    const available = !qr || hasQr;
    return '<div class="card payment-option"><label>' + input('method',key,'radio',available ? 'required' : 'disabled') +
      ' ' + option.label + '</label><p>' + (available ? option.instruction : 'No UPI payment QR configured.') + '</p>' +
      (qr && available ? '<details><summary>Show payment QR</summary><img class="payment-qr" src="' + prefix +
        '/payment-qr" alt="Restaurant UPI payment QR"><p>Amount due <strong>' + currency(bill.total) + '</strong></p></details>' : '') + '</div>';
  }).join('');
  return '<form method="post" action="' + esc(path) + '" data-settlement data-reopen-url="' + esc(reopen) + '">' + input('snapshot',billSnapshot(bill),'hidden') +
    '<p>Check for a payment already received. If the guest has paid, verify and record that original payment.</p>' +
    '<fieldset class="payment-options"><legend>Payment options</legend><div class="grid">' + methods + '</div></fieldset>' +
    button('Confirm payment') + '<p role="alert" data-settlement-error hidden></p>' +
    '<p data-settlement-reopen hidden><a href="' + esc(reopen) + '">Reopen bill</a></p></form>';
}

const billChangedMessage = 'The bill changed. Review the amount and verify any payment already received before confirming.';

function billContent(bill, path, prefix, hasQr, reopen, message = '') {
  const orderLines = bill.orders.map(order => '<section class="card"><h3>Order token ' + esc(order.token) + '</h3>' +
    staffPaymentLocation(order) + '<ul>' +
    order.lines.map(line => '<li>' + esc(line.names[0]) + ' × ' + line.qty + ' · ' + currency(line.price * line.qty) + '</li>').join('') +
    '</ul>' + billBreakdown(orderBill(order),billLabels[0],'Order total',true) + '</section>').join('');
  return '<h2>' + (bill.payment ? 'Payment receipt' : 'Generated bill') + '</h2><h3>' +
    (bill.table ? 'Table ' + esc(bill.table) : 'Counter pickup') + '</h3><p>' + esc(bill.date) + '</p>' +
    paymentMarkup(bill.payment) + '<p class="amount">Bill total <strong data-testid="table-bill-total">' + currency(bill.total) + '</strong></p>' +
    (message ? '<p role="alert">' + esc(message) + '</p>' : '') +
    (bill.payment ? '' : settlementForm(bill,path,prefix,hasQr,reopen)) + '<h3>Itemized orders</h3>' + orderLines;
}

function demoTables(slug) {
  return '<section id="demo-tables" class="card" aria-label="10-table demo"><h2>10-table demo</h2>' +
    '<p>Open a table menu or its printable QR. Activate a code in Dine-in verification before placing a demo order.</p><ol class="grid demo-table-grid">' +
    Array.from({length:10},(_,index) => {
      const table = index + 1;
      return '<li><a href="/menu/' + slug + '?table=' + table + '" target="_blank" rel="noopener">Table ' + table + ' menu</a>' +
        '<a href="/owner/table-link?table=' + table + '" target="_blank" rel="noopener">Table ' + table + ' printable QR</a></li>';
    }).join('') + '</ol></section>';
}

async function serveReception(req, res, path, data, slug, role) {
  const prefix = '/' + role + '/reception';
  if (path === prefix + '/table-code' && req.method === 'POST') {
    const table = (data.get('table') || '').trim();
    if (!tableNumber.test(table)) {
      return page(res,'Invalid table','<h1>Enter a valid table number</h1><a href="' + prefix + '">Table reception</a>','en',400);
    }
    const code = randomBytes(5).toString('hex').toUpperCase();
    await store.activateTableCode(slug, table, tableCodeDigest(slug, table, code), tableCodeMinutes * 60);
    const content = activatedTableCode(table, code);
    if (req.headers.accept?.includes('text/html') && data.get('inline') === 'yes') {
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
      return res.end(content);
    }
    return page(res,'Dine-in code', '<h1>Dine-in code</h1>' + content + '<a href="' + prefix + '">Table reception</a>');
  }
  if (path === prefix + '/payment-qr' && ['GET','HEAD'].includes(req.method)) {
    const {upiQr} = await store.paymentSettings(slug);
    const image = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(upiQr);
    if (!image) return page(res,'QR unavailable','<h1>No UPI payment QR configured</h1>','en',404);
    res.writeHead(200,{'Content-Type':image[1],'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    return res.end(req.method === 'HEAD' ? undefined : Buffer.from(image[2], 'base64'));
  }
  const id = /^\/(?:owner|cashier)\/reception\/bill\/([a-f0-9]+)$/.exec(path)?.[1];
  if ((!id && (path !== prefix || req.method !== 'GET')) || (id && !['GET','POST'].includes(req.method))) {
    return page(res,'Not found','<h1>Page not found</h1>','en',404);
  }

  let bills = receptionBills(await store.ownerOrders(slug));
  if (!id) {
    const restaurant = await store.restaurant(slug);
    const exit = role === 'owner' ? '<p><a href="/owner">Owner dashboard</a></p>' : form('/cashier/logout', button('Sign out'));
    return page(res,'Table reception','<h1>Table reception</h1><p>' + esc(restaurant.name) + '</p>' +
      exit + tableCodeForm(prefix) + '<section aria-label="Table bills">' + receptionList(bills,prefix) + '</section>');
  }
  const findBill = () => bills.find(bill => bill.orders.some(order => order.id === id));
  let bill = findBill();
  if (!bill) return page(res,'Bill not found','<h1>Bill not found</h1><a href="' + prefix + '">Table reception</a>','en',404);
  const {upiQr} = await store.paymentSettings(slug);
  const wantsJson = req.headers.accept?.includes('application/json');
  const params = new URL(req.url,'http://localhost').searchParams;
  const fromCounter = role === 'owner' && params.get('counter') === 'yes';
  const reopen = fromCounter ? counterBillLink(id) : path;
  const postPath = fromCounter ? path + '?counter=yes' : path;
  function confirmed() {
    if (!wantsJson) return redirect(res,reopen);
    res.writeHead(204,{'Cache-Control':'no-store'});
    return res.end();
  }
  let message = !bill.payment && params.get('review') === 'changed' ? billChangedMessage : '';
  let status = 200;
  if (req.method === 'POST') {
    if (bill.payment) return confirmed();
    const method = data.get('method');
    if (!paymentMethods.has(method) || (method === 'upi-qr' && !upiQr)) {
      message = method === 'upi-qr' ? 'No UPI payment QR configured. Choose another payment option.' : 'Choose a payment option.';
      status = 400;
    } else {
      const saved = await store.settleBill(slug, id, data.get('snapshot') || '', {id:secret(), method, paidAt:new Date().toISOString()});
      if (saved) return confirmed();
      bills = receptionBills(await store.ownerOrders(slug));
      bill = findBill();
      if (!bill) return page(res,'Bill not found','<h1>Bill not found</h1>','en',404);
      if (bill.payment) return confirmed();
      message = billChangedMessage;
      status = 409;
    }
    if (wantsJson) {
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      return res.end(JSON.stringify({message}));
    }
  }

  return page(res,bill.payment ? 'Payment receipt' : 'Generated bill','<p><a href="' + prefix + '">Back to table reception</a></p>' +
    billContent(bill,postPath,prefix,Boolean(upiQr),reopen,message) + liveOrdersScript,'en',status);
}

async function serveCashier(req, res, path, data, session) {
  if (path === '/cashier/login') {
    if (req.method === 'POST') {
      const credentials = await store.cashierCredentials((data.get('username') || '').trim());
      const password = data.get('password') || '';
      if (credentials && password.length <= 128 && passwordMatches(credentials,password)) {
        const token = secret();
        cashierSessions.delete(session);
        cashierSessions.set(token, credentials.slug);
        cookie(res,'cashier',token,false,secureCookies,'/cashier');
        return redirect(res,'/cashier/reception');
      }
    }
    return page(res,'Cashier sign in','<h1>Cashier sign in</h1>' +
      (req.method === 'POST' ? '<p role="alert">Invalid username or password.</p>' : '') + form(path,
        '<label>Restaurant username' + input('username','','text','required autocomplete="username"') + '</label>' +
        '<label>Password' + input('password','','password','required maxlength="128" autocomplete="current-password"') + '</label>' +
        button('Sign in')),'en',req.method === 'POST' ? 401 : 200);
  }
  const slug = cashierSessions.get(session);
  if (!slug) return redirect(res,'/cashier/login');
  if (req.method === 'POST' && path === '/cashier/logout') {
    cashierSessions.delete(session);
    cookie(res,'cashier','',false,secureCookies,'/cashier');
    return redirect(res,'/cashier/login');
  }
  return serveReception(req,res,path,data,slug,'cashier');
}

function kitchenSettings(owner, draft, error) {
  return '<section class="card restaurant-profile" aria-label="Kitchen settings"><h2>Kitchen settings</h2>' +
    '<p>Kitchen username <strong>' + esc(owner.slug) + '</strong> · <a href="/kitchen/login">Kitchen sign in</a></p>' +
    form('/owner/kitchen', (error ? '<p role="alert">' + esc(error) + '</p>' : '') +
      '<label>Default preparation time (minutes)' + input('minutes',draft ?? owner.prepMinutes,'number',minutesInput) + '</label>' +
      '<label>New kitchen password' + input('kitchenPassword','','password','minlength="12" maxlength="128" autocomplete="new-password"') +
      '</label><p>Use at least 12 characters. Leave blank to keep the current password.</p>' + button('Save kitchen settings')) +
    (owner.kitchenEnabled ? form('/owner/staff-access','<input type="hidden" name="role" value="kitchen">' +
      button('Disable kitchen sign-in')) : '<p>Kitchen sign-in is disabled.</p>') + '</section>';
}

function kitchenCards(orders) {
  return orders.map(order => {
    const id = input('id',order.id,'hidden');
    const pending = order.status !== 'Ready';
    return '<article class="card kitchen-order" data-kitchen-card="' + esc(order.id) + '"><h3>Order token ' + esc(order.token) + '</h3>' +
      '<p>' + esc(order.date) + ' · ' + (order.table ? 'Table number ' + esc(order.table) : 'Counter pickup') + '</p>' +
      progressMarkup(order, 0) + '<ul>' + order.lines.map(line => '<li>' + esc(line.names[0]) + ' × ' + esc(line.qty) + '</li>').join('') + '</ul>' +
      (pending ? form('/kitchen/order', id +
        (order.status === 'Received' ? '<button name="action" value="preparing">Mark preparing</button>' : '') +
        '<button name="action" value="ready">Mark ready</button>') + form('/kitchen/order', id +
        input('action','estimate','hidden') + '<label>Minutes until ready' + input('minutes','','number',minutesInput) + '</label>' +
        button('Update estimate')) : form('/kitchen/order', id + '<button name="action" value="served">Mark served</button>')) + '</article>';
  }).join('') || '<p data-kitchen-card="empty">No active orders.</p>';
}

async function serveKitchen(req, res, path, data, session) {
  if (path === '/kitchen/login') {
    if (req.method === 'POST') {
      const username = (data.get('username') || '').trim();
      const password = data.get('password') || '';
      const credentials = await store.kitchenCredentials(username);
      if (credentials && password.length <= 128 && passwordMatches(credentials, password)) {
        const token = secret();
        kitchenSessions.delete(session);
        kitchenSessions.set(token, credentials.slug);
        cookie(res,'kitchen',token,false,secureCookies,'/kitchen');
        return redirect(res,'/kitchen');
      }
    }
    return page(res,'Kitchen sign in','<h1>Kitchen sign in</h1>' +
      (req.method === 'POST' ? '<p role="alert">Invalid username or password.</p>' : '') + form(path,
        '<label>Restaurant username' + input('username','','text','required autocomplete="username"') + '</label>' +
        '<label>Password' + input('password','','password','required maxlength="128" autocomplete="current-password"') + '</label>' +
        button('Sign in')),'en',req.method === 'POST' ? 401 : 200);
  }

  const slug = kitchenSessions.get(session);
  if (!slug) {
    if (path === '/kitchen' && req.method === 'GET') return redirect(res,'/kitchen/login');
    return page(res,'Kitchen sign in','<h1>Kitchen sign in required</h1><a href="/kitchen/login">Kitchen sign in</a>','en',401);
  }
  if (req.method === 'POST' && path === '/kitchen/logout') {
    kitchenSessions.delete(session);
    cookie(res,'kitchen','',false,secureCookies,'/kitchen');
    return redirect(res,'/kitchen/login');
  }
  if (req.method === 'POST' && path === '/kitchen/order') {
    const id = data.get('id') || '';
    const action = data.get('action');
    let changed;
    if (Object.hasOwn(serviceStatuses, action)) {
      changed = await store.setOrderStatus(slug, id, serviceStatuses[action], new Date().toISOString());
    } else if (action === 'estimate') {
      const minutes = preparationMinutes(data.get('minutes'));
      if (minutes === null) return page(res,'Invalid estimate','<h1>Enter 1 to 240 minutes</h1><a href="/kitchen">Kitchen screen</a>','en',400);
      changed = await store.setKitchenEstimate(slug, id, estimateFromNow(minutes));
    } else {
      return page(res,'Forbidden','<h1>Request denied</h1>','en',403);
    }
    if (!changed) return page(res,'Order unavailable','<h1>Order unavailable for this update</h1><a href="/kitchen">Kitchen screen</a>','en',404);
    return redirect(res,'/kitchen');
  }
  if (req.method === 'GET' && path === '/kitchen/orders') {
    const cards = kitchenCards(await store.kitchenOrders(slug));
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    return res.end(cards);
  }
  if (req.method === 'GET' && path === '/kitchen') {
    const [restaurant, orders] = await Promise.all([store.restaurant(slug), store.kitchenOrders(slug)]);
    return page(res,'Kitchen screen','<h1>Kitchen screen</h1><p>' + esc(restaurant.name) + '</p>' +
      form('/kitchen/logout',button('Sign out')) + '<section class="grid kitchen-board" aria-label="Kitchen orders" data-kitchen-orders>' +
      kitchenCards(orders) + '</section><p role="status" data-live-message></p>' + liveOrdersScript);
  }
  return page(res,'Not found','<h1>Page not found</h1>','en',404);
}

function gstEditor(settings, draft, error) {
  const {gstin, enabled, rate, mode} = draft ?? {
    ...settings, rate: settings.rateBasisPoints ? settings.rateBasisPoints / 100 : '',
    mode: settings.inclusive ? 'inclusive' : 'exclusive',
  };
  return '<section class="card restaurant-profile" aria-label="GST billing settings"><h2>GST billing settings</h2>' +
    form('/owner/gst', (error ? '<p role="alert">' + esc(error) + '</p>' : '') +
      '<label>GSTIN' + input('gstin', gstin, 'text', 'maxlength="15" autocapitalize="characters"') + '</label>' +
      '<label class="check">' + input('chargeGst','yes','checkbox',enabled ? 'checked' : '') + ' Charge GST</label>' +
      '<label>GST rate (%)' + input('gstRate', rate, 'number', 'min="0" max="100" step="0.01"') + '</label>' +
      '<label>Menu price tax treatment<select name="gstMode">' +
      '<option value="exclusive"' + (mode === 'exclusive' ? ' selected' : '') + '>Menu prices exclude GST</option>' +
      '<option value="inclusive"' + (mode === 'inclusive' ? ' selected' : '') + '>Menu prices include GST</option>' +
      '</select></label>' + button('Save GST settings')) + '</section>';
}

function billBreakdown({subtotal, tax, total, gst}, labels, totalLabel, showGstin = false) {
  const taxMode = gst ? gst.rateBasisPoints / 100 + '%, ' + (gst.inclusive ? labels.included : labels.added) : labels.off;
  return '<dl class="bill-breakdown"><div><dt>' + labels.subtotal + '</dt><dd data-testid="bill-subtotal">' + currency(subtotal) +
    '</dd></div><div><dt>' + labels.tax + ' (' + taxMode + ')</dt><dd data-testid="bill-gst">' + currency(tax) +
    '</dd></div><div class="bill-total"><dt>' + totalLabel + '</dt><dd><strong data-testid="bill-total">' + currency(total) +
    '</strong></dd></div></dl>' + (showGstin && gst ? '<p>GSTIN <strong>' + esc(gst.gstin) + '</strong></p>' : '');
}

function feedbackEditor(action, labels, values, error) {
  const rating = (key, label) => '<fieldset><legend>' + label + '</legend><div class="rating-options">' +
    [1, 2, 3, 4, 5].map(stars => '<label>' + input(key, stars, 'radio', 'required' +
      (values[key] === String(stars) ? ' checked' : '')) + stars + ' <span aria-hidden="true">★</span></label>').join('') +
    '</div></fieldset>';
  return '<section class="card feedback-form"><h2>' + labels.leave + '</h2>' +
    (error ? '<p role="alert">' + error + '</p>' : '') + form(action,
      rating('foodQuality', labels.food) + rating('experience', labels.experience) +
      '<label for="feedback-comment">' + labels.comment + '</label><textarea id="feedback-comment" name="comment" rows="3" maxlength="' +
      feedbackCommentLimit + '">' + esc(values.comment) + '</textarea>' + button(labels.submit)) + '</section>';
}

function ownerFeedbackList(feedback) {
  return '<section aria-label="Guest feedback"><h2>Guest feedback</h2>' + (feedback.length ? feedback.map(entry =>
    '<article class="card"><h3>Order token ' + esc(String(entry.token).padStart(3, '0')) + ' · ' + esc(entry.date) + '</h3>' +
    '<p>Food quality <strong>' + esc(entry.foodQuality) + '/5</strong></p>' +
    '<p>Overall restaurant experience <strong>' + esc(entry.experience) + '/5</strong></p>' +
    (entry.comment ? '<p class="feedback-comment">' + esc(entry.comment) + '</p>' : '') + '</article>').join('') :
    '<p>No feedback yet.</p>') + '</section>';
}

function locationEditor({address, landmark, mapsUrl}, error) {
  const message = error ? '<p role="alert">' + esc(error) + '</p>' : '';
  return '<section class="card restaurant-profile"><h2>Restaurant location</h2>' + form('/owner/location', message +
    '<label for="restaurant-address">Full address</label><textarea id="restaurant-address" name="address" rows="3" maxlength="' +
    locationLimits.address + '">' + esc(address) + '</textarea>' +
    '<label>Landmark (optional)' + input('landmark', landmark, 'text', 'maxlength="' + locationLimits.landmark + '"') + '</label>' +
    '<label>Google Maps link (optional)' + input('mapsUrl', mapsUrl, 'url', 'maxlength="' + locationLimits.mapsUrl + '"') + '</label>' +
    button('Save location')) + '</section>';
}

function locationMarkup({address, landmark, mapsUrl}) {
  const directions = googleMapsLink(mapsUrl);
  if (!address && !landmark && !directions) return '';
  return '<section class="restaurant-location" aria-label="Restaurant location">' +
    (address ? '<address>' + esc(address) + '</address>' : '') +
    (landmark ? '<p>' + esc(landmark) + '</p>' : '') +
    (directions ? '<a href="' + esc(directions) + '" target="_blank" rel="noopener noreferrer">Get directions</a>' : '') + '</section>';
}

async function serve(req,res) {
  const url = new URL(req.url,'http://localhost');
  const path = url.pathname;
  if (path === '/internal/notifications/run' && req.method === 'POST') {
    const provided = Buffer.from(req.headers.authorization || '');
    const expected = Buffer.from('Bearer ' + schedulerToken);
    if (!whatsapp || !schedulerToken || provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      res.writeHead(404,{'Cache-Control':'no-store'});
      return res.end();
    }
    await whatsapp.run();
    res.writeHead(204,{'Cache-Control':'no-store'});
    return res.end();
  }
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
  if (path==='/photos.js') {res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'});return res.end(readFileSync(new URL('./photos.js',import.meta.url)));}
  if (path==='/live-orders.js') {res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'});return res.end(readFileSync(new URL('./live-orders.js',import.meta.url)));}
  if (path==='/guest-motion.js') {res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'});return res.end(readFileSync(new URL('./guest-motion.js',import.meta.url)));}
  if (path==='/style.css') {res.writeHead(200,{'Content-Type':'text/css'});return res.end(styles);}
  if (path==='/') return page(res,'QR ordering','<h1>Find your menu</h1><div class="grid">'+(await store.restaurants()).map(r=>'<a class="card" href="/menu/'+r.slug+'">'+esc(r.name)+'</a>').join('')+'</div><nav><a href="/owner/login">Restaurant owner sign in</a><a href="/kitchen/login">Kitchen sign in</a><a href="/cashier/login">Cashier sign in</a></nav>');
  if (path === '/kitchen' || path.startsWith('/kitchen/')) return serveKitchen(req, res, path, data, cookies.kitchen);
  if (path.startsWith('/cashier/')) return serveCashier(req,res,path,data,cookies.cashier);
  const picture = /^\/menu\/([a-z-]+)\/photo\/([a-z0-9-]+)$/.exec(path);
  if (picture && ['GET', 'HEAD'].includes(req.method)) {
    const photo = await store.photo(picture[1], picture[2]);
    const image = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(photo ?? '');
    if (!image) return page(res,'Not found','<h1>Photo not found</h1>','en',404);
    res.writeHead(200, {'Content-Type': image[1], 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff'});
    return res.end(req.method === 'HEAD' ? undefined : Buffer.from(image[2], 'base64'));
  }
  if (path==='/owner/login') {
    if (req.method==='POST') {
      const username = data.get('username') || '';
      const match=production ? ownerCredentials.get(username) : await store.restaurant(username);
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
    const slug = sessions.get(cookies.owner);
    if (req.method === 'GET' && ['/owner/staff-alerts', '/owner/overview'].includes(path)) {
      if (!slug) {res.writeHead(401,{'Cache-Control':'no-store'});return res.end();}
      const contents = path === '/owner/overview' ? ownerOverview(await store.ownerOrders(slug)) : staffAlertCards(await store.staffAlerts(slug));
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
      return res.end(contents);
    }
    if (!slug) return redirect(res,'/owner/login');
    if (path === '/owner/reception' || path.startsWith('/owner/reception/')) return serveReception(req,res,path,data,slug,'owner');
    let locationDraft;
    let locationError;
    let gstDraft;
    let gstError;
    let kitchenDraft;
    let kitchenError;
    let paymentError;
    let whatsappDraft;
    let whatsappError;
    if (req.method==='POST') {
      if (path === '/owner/payments') {
        const upload = data.get('upiQr') || '';
        const qr = data.has('removeQr') ? '' : upload ? uploadImage(upload) : null;
        const password = data.get('cashierPassword') || '';
        if (upload && !qr && !data.has('removeQr')) {
          paymentError = 'Upload a JPEG, PNG, or WebP payment QR up to 1 MB.';
        } else if (password && (password.trim().length < 12 || password.length > 128)) {
          paymentError = 'Use a cashier password with 12 to 128 characters.';
        } else if (password && [production ? ownerCredentials.get(slug) : await store.restaurant(slug),
          await store.kitchenCredentials(slug)].some(account => account && passwordMatches(account,password))) {
          paymentError = 'Choose a cashier password that differs from the owner and kitchen passwords.';
        } else {
          const salt = password ? secret() : null;
          await store.savePaymentSettings(slug, qr, salt, salt ? digest(password,salt).toString('hex') : null);
          if (salt) revokeRestaurantSessions(cashierSessions, slug);
          return redirect(res,'/owner#payment-settings');
        }
      }
      if (path === '/owner/staff-access') {
        const role = data.get('role');
        if (role === 'kitchen') {
          await store.disableKitchen(slug);
          revokeRestaurantSessions(kitchenSessions, slug);
        } else if (role === 'cashier') {
          await store.disableCashier(slug);
          revokeRestaurantSessions(cashierSessions, slug);
        } else {
          return page(res,'Invalid role','<h1>Choose Kitchen or Cashier</h1>','en',400);
        }
        return redirect(res,'/owner#restaurant-settings');
      }
      if (path === '/owner/staff-alerts/acknowledge') {
        const id = data.get('id') || '';
        if (!await store.acknowledgeStaffAlert(slug, id, data.get('requestTypes')) && !await store.hasStaffAlert(slug,id)) {
          return page(res,'Alert not found','<h1>Alert not found</h1><a href="/owner">Dashboard</a>','en',404);
        }
        return redirect(res,'/owner#staff-alerts');
      }
      if (path==='/owner/logout') {
        sessions.delete(cookies.owner);
        return redirect(res,'/owner/login');
      }
      if (path === '/owner/description') {
        const description = (data.get('description') || '').trim();
        if (description.length > restaurantDescriptionLimit) {
          return page(res, 'Description too long', '<p>Use up to ' + restaurantDescriptionLimit + ' characters.</p><a href="/owner">Dashboard</a>', 'en', 400);
        }
        await store.saveDescription(slug, description);
        return redirect(res, '/owner');
      }
      if (path === '/owner/review-link') {
        const reviewUrl = (data.get('reviewUrl') || '').trim();
        const validUrl = reviewUrl.length <= 2048 && googleReviewLink(reviewUrl);
        if (reviewUrl && !validUrl) return page(res,'Invalid review link','<h1>Enter the review link from your Google Business Profile</h1><a href="/owner">Dashboard</a>','en',400);
        await store.saveReviewUrl(slug, validUrl || '');
        return redirect(res,'/owner#google-reviews');
      }
      if (path === '/owner/whatsapp') {
        const recipient = (data.get('recipient') || '').trim();
        const summaryTime = data.get('summaryTime') || '';
        const enabled = data.get('enabled') === 'yes';
        whatsappDraft = {recipient, summaryTime, enabled};
        if ((recipient || enabled) && !/^\+[1-9]\d{7,14}$/.test(recipient)) {
          whatsappError = 'Enter an international number beginning with + and a country code.';
        } else if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(summaryTime)) {
          whatsappError = 'Choose a daily summary time.';
        } else {
          await store.saveWhatsapp(slug, whatsappDraft, new Date().toISOString());
          whatsapp?.kick();
          return redirect(res,'/owner#whatsapp');
        }
      }
      if (path === '/owner/location') {
        locationDraft = Object.fromEntries(Object.keys(locationLimits).map(field => [field, (data.get(field) || '').trim()]));
        const mapsUrl = googleMapsLink(locationDraft.mapsUrl);
        if (Object.entries(locationLimits).some(([field, limit]) => locationDraft[field].length > limit)) {
          locationError = 'Shorten the address, landmark, or link to fit the field limits.';
        } else if (locationDraft.mapsUrl && !mapsUrl) {
          locationError = 'Enter a Google Maps HTTPS link or leave the link blank.';
        } else {
          await store.saveLocation(slug, {...locationDraft, mapsUrl});
          return redirect(res, '/owner');
        }
      }
      if (path === '/owner/gst') {
        const gstin = (data.get('gstin') || '').trim().toUpperCase();
        const enabled = data.get('chargeGst') === 'yes';
        const rate = (data.get('gstRate') || '').trim();
        const mode = data.get('gstMode') || 'exclusive';
        const rateBasisPoints = rate ? percentageBasisPoints(rate) : 0;
        gstDraft = {gstin, enabled, rate, mode};
        if ((gstin || enabled) && !gstinPattern.test(gstin)) {
          gstError = 'Enter a GSTIN in the 15-character registration format.';
        } else if (rateBasisPoints === null || (enabled && rateBasisPoints === 0)) {
          gstError = enabled ? 'Enter a GST rate greater than 0 and up to 100%, with up to two decimal places.' :
            'Enter a GST rate from 0 to 100%, with up to two decimal places.';
        } else if (mode !== 'exclusive' && mode !== 'inclusive') {
          gstError = 'Choose whether menu prices exclude or include GST.';
        } else {
          await store.saveGst(slug, {gstin, enabled, rateBasisPoints, inclusive: mode === 'inclusive'});
          return redirect(res, '/owner');
        }
      }
      if (path === '/owner/kitchen') {
        kitchenDraft = data.get('minutes') || '';
        const minutes = preparationMinutes(kitchenDraft);
        const password = data.get('kitchenPassword') || '';
        if (minutes === null) {
          kitchenError = 'Enter a preparation time from 1 to 240 minutes.';
        } else if (password && (password.trim().length < 12 || password.length > 128)) {
          kitchenError = 'Use a kitchen password with 12 to 128 characters.';
        } else if (password && [production ? ownerCredentials.get(slug) : await store.restaurant(slug),
          await store.cashierCredentials(slug)].some(account => account && passwordMatches(account,password))) {
          kitchenError = 'Choose a kitchen password that differs from the owner and cashier passwords.';
        } else {
          const salt = password ? secret() : null;
          await store.saveKitchen(slug, minutes, salt, salt ? digest(password,salt).toString('hex') : null);
          if (salt) revokeRestaurantSessions(kitchenSessions, slug);
          return redirect(res, '/owner');
        }
      }
      if (path==='/owner/menu') {
        const names=languages.map(l=>(data.get(l)||'').trim().slice(0,100));
        const amount=data.get('price')||'';
        const price=Math.round(Number(amount)*100);
        if (!names[0] || !/^\d{1,6}(\.\d{1,2})?$/.test(amount) || price<=0) return page(res,'Invalid menu item','<p>Enter an English name and a valid positive price.</p><a href="/owner">Dashboard</a>','en',400);
        const id = data.get('id');
        const item = id ? (await store.menu(slug)).find(i=>i.id===id) : null;
        if (id && !item) return redirect(res,'/owner');
        const itemId = id || secret().slice(0,16);
        const category=data.get('category');
        const descriptions=languages.map(l=>(data.get('description_'+l)||'').trim().slice(0,240));
        const values={names,price,active:data.has('active'),category:Object.hasOwn(sections,category)?category:'mains',descriptions};
        const uploaded=data.get('upload')||'';
        let image;
        if (data.has('removePhoto')) {
          values.photo=null;
          image=null;
        } else if (uploaded) {
          image=uploadImage(uploaded);
          if (!image) return page(res,'Invalid photo','<p>Choose a JPEG, PNG, or WebP image up to 1 MB.</p><a href="/owner">Dashboard</a>','en',400);
          values.photo={url:photoPath(slug, itemId)};
        } else {
          const attribution={};
          for (const field of ['creator','license','changes']) {
            const value=(data.get('photo_'+field)||'').trim().slice(0,240);
            if (value) attribution[field]=value;
          }
          for (const [field, inputName] of [['source','photoSource'],['licenseUrl','photo_licenseUrl']]) {
            const value=(data.get(inputName)||'').trim();
            if (!value) continue;
            const address=httpsUrl(value);
            if (!address) return page(res,'Invalid photo attribution','<p>Use HTTPS links for the photo source and license.</p><a href="/owner">Dashboard</a>','en',400);
            attribution[field]=address;
          }
          const external=(data.get('photoUrl')||'').trim();
          if (external) {
            const url=httpsUrl(external);
            if (!url || !attribution.source || !data.has('approvePhoto')) {
              return page(res,'Web photo approval required','<p>Use an HTTPS image URL, provide the original source, and confirm permission to use it.</p><a href="/owner">Dashboard</a>','en',400);
            }
            values.photo={url,...attribution};
            image=null;
          } else if (item?.photo && Object.keys(attribution).length) {
            values.photo={...item.photo,...attribution};
          }
        }
        await store.saveItem(slug, {id:itemId,...values}, image);
      }
      if (path === '/owner/menu/stock') {
        await store.setSoldOut(slug, data.get('id') || '', data.get('soldOut') === 'yes');
        return redirect(res,'/owner#manage-menu');
      }
      if (path==='/owner/order') {
        const id = data.get('id') || '';
        const action = data.get('action');
        const now = new Date().toISOString();
        if (action === 'paid' && /^[a-f0-9]+$/.test(id)) return redirect(res,counterBillLink(id));
        if (action === 'next') await store.advanceOrder(slug, id, now, data.get('currentStatus'));
        if (Object.hasOwn(serviceStatuses, action)) {
          if (!await store.setOrderStatus(slug, id, serviceStatuses[action], now, true)) {
            return page(res,'Order unavailable','<h1>Order unavailable for this update</h1><a href="/owner">Owner dashboard</a>','en',404);
          }
          return redirect(res,'/owner#order-queue');
        }
      }
      if (!locationError && !gstError && !kitchenError && !paymentError && !whatsappError) return redirect(res,'/owner');
    }
    if (path === '/owner/table-link' || path === '/owner/qr') {
      const table = (url.searchParams.get('table') || '').trim();
      if ((table || path === '/owner/table-link') && !tableNumber.test(table)) {
        return page(res,'Invalid table number','<h1>Enter a table number using up to 12 letters, numbers, or hyphens</h1><a href="/owner">Dashboard</a>','en',400);
      }
      const link = origin + '/menu/' + slug + (table ? '?table=' + table : '');
      if (path === '/owner/table-link') {
        const restaurant = await store.restaurant(slug);
        return page(res,'Table QR code','<section class="card table-print"><h1>' + esc(restaurant.name) + ' · Table ' + esc(table) +
          '</h1><img width="320" height="320" src="/owner/qr?table=' + esc(table) + '" alt="Ordering QR for table ' + esc(table) +
          '"><p><a href="' + esc(link) + '">' + esc(link) + '</a></p><p class="screen-only">Use your browser’s print option to print this table QR.</p></section>' +
          '<p class="screen-only"><a href="/owner">Dashboard</a></p>');
      }
      try {
        const {default: QR}=await import('qrcode');
        const png=await QR.toBuffer(link,{width:480});
        res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'no-store','Content-Disposition':'inline; filename="'+slug+(table?'-table-'+table:'-menu')+'.png"'});
        return res.end(png);
      } catch {
        return page(res,'QR unavailable','<p>Install dependencies with npm install to generate QR codes.</p>','en',503);
      }
    }
    const [owner, menu, orders, feedback, alerts, payments, whatsappSettings] = await Promise.all([
      store.restaurant(slug), store.menu(slug), store.ownerOrders(slug), store.ownerFeedback(slug), store.staffAlerts(slug), store.paymentSettings(slug),
      store.whatsappSettings(slug),
    ]);
    const editor=i=>form('/owner/menu',input('id',i?.id,'hidden')+languages.map((l,j)=>'<label>'+['English name','Bengali name','Hindi name'][j]+input(l,i?.names[j],'text',j===0?'required':'')+'</label>').join('')+'<label>Price in rupees'+input('price',i?i.price/100:'','number','step="0.01" min="0.01" required')+'</label><label class="check">'+input('active','yes','checkbox',!i||i.active?'checked':'')+' Available</label>'+'<label>Section<select name="category">'+Object.entries(sections).map(([key,names])=>'<option value="'+key+'" '+((i?.category||'mains')===key?'selected':'')+'>'+names[0]+'</option>').join('')+'</select></label>'+languages.map((lang,index)=>'<label>'+['English description','Bengali description','Hindi description'][index]+input('description_'+lang,i?.descriptions[index],'text','maxlength="240"')+'</label>').join('')+
      photoEditor(i?.photo)+button(i?'Save dish':'Add dish'));
    const profile = '<section class="card restaurant-profile">' + form('/owner/description',
      '<label for="restaurant-description">About the restaurant</label>' +
      '<textarea id="restaurant-description" name="description" rows="3" maxlength="' + restaurantDescriptionLimit + '">' +
      esc(owner.description) + '</textarea>' + button('Save description')) + '</section>';
    const staffAlerts = '<section id="staff-alerts" aria-labelledby="staff-alerts-heading"><h2 id="staff-alerts-heading">Staff alerts</h2>' +
      '<div aria-live="polite" data-staff-alerts>' + staffAlertCards(alerts) + '</div></section>';
    const tables = '<section class="card restaurant-profile" aria-label="Table links and QR codes"><h2>Table links and QR codes</h2><form action="/owner/table-link"><label>Table number' +
      input('table','','text','maxlength="12" pattern="[a-zA-Z0-9\\-]{1,12}" required') + '</label>' + button('Open table QR') + '</form></section>';
    const stock = i => form('/owner/menu/stock',input('id',i.id,'hidden') + input('soldOut',i.soldOut?'no':'yes','hidden') +
      button(i.soldOut?'Mark back in stock':'Mark sold out'));
    const reviews = '<section id="google-reviews" class="card restaurant-profile"><h2>Google reviews</h2>' +
      form('/owner/review-link','<label>Google review link' + input('reviewUrl',owner.reviewUrl,'url','maxlength="2048"') +
        '</label><p>Use the link under Ask for reviews in your Google Business Profile.</p>' + button('Save review link')) + '</section>';
    const billId = url.searchParams.get('bill');
    const bill = billId && receptionBills(orders).find(group => group.orders.some(order => order.id === billId));
    const billMessage = bill && !bill.payment && url.searchParams.get('review') === 'changed' ? billChangedMessage : '';
    const selectedBill = billId ? '<section id="counter-bill" class="card" aria-label="Counter bill"><a href="/owner#order-queue">Close bill</a>' +
      (bill ? billContent(bill,'/owner/reception/bill/' + billId + '?counter=yes','/owner/reception',Boolean(payments.upiQr),counterBillLink(billId),billMessage)
        : '<h2>Bill not found</h2>') + '</section>' : '';
    return page(res,'Owner dashboard','<h1>'+esc(owner.name)+'</h1><h2>Owner counter</h2>' +
      '<nav aria-label="Owner dashboard"><a href="#order-queue">Live orders and sales</a><a href="#staff-alerts">Staff alerts</a>' +
      '<a href="#manage-menu">Manage menu</a><a href="#restaurant-settings">Restaurant settings and staff access</a>' +
      (demoPassword ? '<a href="#demo-tables">10-table demo</a>' : '') +
      '<a href="/menu/'+owner.slug+'" target="_blank" rel="noopener">Guest preview</a>' +
      '<a href="/menu/'+owner.slug+'">Customer menu</a><a href="/owner/qr">Restaurant QR code</a><a href="/owner/reception">Table reception</a></nav>' +
      selectedBill + tableCodeForm('/owner/reception',true) + staffAlerts +
      '<div id="order-queue" data-owner-overview>'+ownerOverview(orders)+'</div>'+(demoPassword ? demoTables(slug) : '')+tables+
      '<section id="restaurant-settings"><h2>Restaurant settings and staff access</h2>'+profile+locationEditor(locationDraft ?? owner, locationError)+
      gstEditor(owner.gst, gstDraft, gstError)+kitchenSettings(owner, kitchenDraft, kitchenError)+paymentSettingsForm(payments,paymentError)+
      reviews+whatsappSettingsForm(whatsappSettings,whatsappDraft,whatsappError)+'</section>'+
      ownerFeedbackList(feedback)+'<h2 id="manage-menu">Manage menu</h2><div class="grid">'+menu.map(i=>'<article class="card">'+editor(i)+stock(i)+'</article>').join('')+'<article class="card"><h3>New item</h3>'+editor()+'</article></div>'+form('/owner/logout',button('Sign out'))+liveOrdersScript, 'en', billId && !bill ? 404 : locationError || gstError || kitchenError || paymentError || whatsappError ? 400 : 200);
  }
  const match=/^\/menu\/([a-z-]+)(?:\/(history\/status|history|credits)|\/order\/([a-f0-9]+)(?:\/(feedback|status|call-staff|payment-qr|payment-location))?)?$/.exec(path);
  if (!match) return page(res,'Not found','<h1>Page not found</h1>','en',404);
  const [,slug,subpage,id,orderView]=match;
  const view=id ? orderView || 'order' : subpage;
  const base='/menu/'+slug;
  const lang=languages.includes(url.searchParams.get('lang'))?url.searchParams.get('lang'):'en';
  const locale=languages.indexOf(lang);
  const staffCall = staffCallLabels[locale];
  const linkedTable = url.searchParams.get('table') || '';
  if (linkedTable && !tableNumber.test(linkedTable)) return page(res,'Invalid table','<h1>Invalid table link</h1>',lang,400);
  const tableQuery = linkedTable ? '&amp;table=' + linkedTable : '';
  const query = '?lang=' + lang + (linkedTable ? '&table=' + linkedTable : '');
  if (view === 'payment-location') {
    if (req.method !== 'POST') {res.writeHead(405,{Allow:'POST'});return res.end();}
    const choice = data.get('location');
    if (choice !== 'table' && choice !== 'counter') {
      return page(res,'Invalid payment choice','<h1>Choose where you would like to pay</h1>',lang,400);
    }
    if (!await store.setPaymentLocation(slug, guest, id, choice)) {
      const order = await store.guestOrder(slug, guest, id);
      if (!order) return page(res,'Not found','<h1>Order not found</h1>',lang,404);
      if (!order.paidAt) return page(res,'Unavailable','<h1>Payment location is available for dine-in orders</h1>',lang,409);
    }
    return redirect(res,base+'/order/'+id+query);
  }
  if (view === 'call-staff') {
    if (req.method !== 'POST') {res.writeHead(405,{Allow:'POST'});return res.end();}
    const type = data.get('requestType') || 'staff';
    if (!Object.hasOwn(requestLabels[0], type)) return page(res,staffCall.call,'<h1>Unknown request</h1>',lang,400);
    if (!await store.callStaff(slug, id, guest, secret(), type)) {
      return page(res,staffCall.call,'<h1>'+staffCall.unavailable+'</h1>',lang,404);
    }
    if (req.headers.accept?.includes('application/json')) {res.writeHead(204,{'Cache-Control':'no-store'});return res.end();}
    return redirect(res,base+'/order/'+id+query);
  }
  if (view === 'payment-qr' && ['GET','HEAD'].includes(req.method)) {
    const order = await store.guestOrder(slug, guest, id);
    const qr = order && !order.paidAt && order.paymentLocation !== 'counter' ? (await store.paymentSettings(slug)).upiQr : '';
    const image = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(qr);
    if (!image) return page(res,'Not found','<h1>Payment QR unavailable</h1>',lang,404);
    res.writeHead(200,{'Content-Type':image[1],'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    return res.end(req.method === 'HEAD' ? undefined : Buffer.from(image[2],'base64'));
  }
  if (req.method === 'GET' && (view === 'status' || view === 'history/status')) {
    const orders = await store.guestProgress(slug, guest, id);
    if (id && !orders.length) return page(res,'Not found','<h1>Order not found</h1>',lang,404);
    res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
    return res.end(JSON.stringify(orders.map(order => ({...orderProgress(order, locale),
      ...(id && {payment:paymentDetails(receiptPayment(order),locale)})}))));
  }
  const restaurant = await store.restaurant(slug);
  if (!restaurant) return page(res,'Not found','<h1>Page not found</h1>','en',404);
  const menuItems = !view || view === 'credits' ? await store.menu(slug) : [];
  const l=labels[locale];
  const feedback=feedbackLabels[locale];
  const reviewLink = restaurant.reviewUrl ? '<p data-google-review><a href="' + esc(restaurant.reviewUrl) +
    '" target="_blank" rel="noopener noreferrer">' + ['Review us on Google','Google-এ রিভিউ দিন','Google पर समीक्षा दें'][locale] + '</a></p>' : '';
  const creditLabels=photoCreditLabels[locale];
  const link=(href,title)=>'<a href="'+esc(href+query)+'">'+title+'</a>';
  const name=i=>esc(i.names[locale]||i.names[0]);
  const h='<h1>'+esc(restaurant.name)+'</h1><nav>'+languages.map((v,i)=>'<a lang="'+v+'" href="'+base+'?lang='+v+tableQuery+'">'+['English','বাংলা','हिन्दी'][i]+'</a>').join('')+link(base+'/history',l[5])+'</nav>';
  const shownItems=menuItems.filter(i=>i.active && Object.hasOwn(sections,i.category));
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
  const lines=()=>menuItems.filter(i=>Number.isInteger(cart?.[i.id]) && cart[i.id]>0 && cart[i.id]<=30).map(i=>({...i,qty:cart[i.id]}));
  const unavailable = i => !i.active || i.soldOut;
  const soldOutLabel = ['Sold out','শেষ হয়ে গেছে','बिक चुका है'][locale];
  const [codeLabel, codeHint, codeError] = tableCodeLabels[locale];
  const cartContents = items => items.length ? items.map(i=>form(base+query,
    '<p>'+name(i)+' × '+i.qty+' · '+currency(i.qty*i.price)+(unavailable(i)?' · '+soldOutLabel:'')+'</p>'+
    input('item',i.id,'hidden')+'<button name="action" value="remove" aria-label="Remove one '+name(i)+'">−</button>')).join('')+
    billBreakdown(calculateBill(items,restaurant.gst),billLabels[locale],l[8]) : '<p>'+l[10]+'</p>';
  const quantities = items => Object.fromEntries(items.map(i=>[i.id,i.qty]));
  let rejectedTable = '';
  if (req.method==='POST' && !view) {
    const item=menuItems.find(i=>i.id===data.get('item'));
    const action=data.get('action');
    if (item && (action==='remove' || (action==='add' && !unavailable(item)))) {
      cart=Object.fromEntries(lines().map(i=>[i.id,i.qty]));
      cart[item.id]=Math.max(0,Math.min(30,(cart[item.id]||0)+(action==='add'?1:-1)));
      cookie(res,'cart_'+slug,Buffer.from(JSON.stringify(cart)).toString('base64url'),false,secureCookies);
    }
    if ((action === 'add' || action === 'remove') && req.headers.accept === 'application/json') {
      const items = lines();
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      return res.end(JSON.stringify({quantities:quantities(items),html:cartContents(items),canCheckout:!!items.length&&!items.some(unavailable)}));
    }
    if (action==='checkout') {
      const items=lines();
      const table=linkedTable || (data.get('table')||'').trim();
      const counter=!linkedTable && data.get('service')==='counter';
      if (!items.length || (!counter && !tableNumber.test(table))) return page(res,l[1],h+'<p>Check your cart and table number.</p>'+link(base,l[11]),lang,400);
      const now = new Date();
      const date=day(now);
      const bill = calculateBill(items, restaurant.gst);
      const order={id:secret(),guest,date,table:counter?'':table,lines:items.map(({names,price,qty})=>({names,price,qty})),
        bill,total:bill.total,status:'Received',createdAt:now.toISOString(),estimatedReadyAt:estimateFromNow(restaurant.prepMinutes, now)};
      const code = (data.get('tableCode') || '').trim();
      const digest = /^[a-f0-9]{5}-?[a-f0-9]{5}$/i.test(code) ? tableCodeDigest(slug, table, code) : null;
      if ((counter || digest) && await store.addOrder(slug, order, items.map(i=>i.id), digest)) {
        whatsapp?.kick();
        cookie(res,'cart_'+slug,'e30',false,secureCookies);
        return redirect(res,base+'/order/'+order.id+query+'&placed=1');
      }
      if (counter || (digest && await store.tableCodeIsActive(slug, table, digest))) {
        return page(res,l[1],h+'<p>An item is unavailable. Remove it from the cart to place your order.</p>'+link(base,l[11]),lang,409);
      }
      rejectedTable = table;
    } else {
      return redirect(res,base+query+(action==='remove'?'#cart':action==='add'?'#'+item?.category:''));
    }
  }
  if (view==='history') {
    const orders=await store.guestOrders(slug, guest);
    const history = orders.map(order => {
      const orderPath = base + '/order/' + order.id;
      const canLeaveFeedback = order.status === 'Served' && !order.feedbackSent;
      const action = '<p data-feedback-sent' + (order.feedbackSent ? '' : ' hidden') + '>' + feedback.submitted + '</p>' +
        '<form method="get" action="' + esc(orderPath + '/feedback') + '" data-feedback-action' + (canLeaveFeedback ? '' : ' hidden') + '>' +
        input('lang', lang, 'hidden') + (linkedTable ? input('table', linkedTable, 'hidden') : '') + button(feedback.leave) + '</form>';
      return '<div class="order-history-entry" data-live-order="' + esc(order.id) + '"><p>' + link(orderPath, l[7] + ' ' + order.token + ' · ' + order.date + ' · ' + currency(order.total)) + '</p>' + progressMarkup(order, locale) + action + '</div>';
    }).join('');
    return page(res,l[5],h+'<h2>'+l[5]+'</h2><div data-guest-updates="'+esc(base+'/history/status'+query)+'">'+
      (history || '<p>—</p>')+'</div>'+(orders.length ? reviewLink : '')+link(base,l[11])+liveOrdersScript,lang);
  }
  if (view === 'feedback') {
    const order = await store.guestOrder(slug, guest, id);
    if (!order) return page(res,'Not found','<h1>Order not found</h1>',lang,404);
    const back = link(base + '/history', l[5]);
    const submitted = '<h2>' + feedback.submitted + '</h2>';
    if (order.feedbackSent) return page(res,feedback.submitted,h+submitted+back,lang,req.method === 'POST' ? 409 : 200);
    if (order.status !== 'Served') return page(res,feedback.leave,h+'<p>'+feedback.unavailable+'</p>'+back,lang,403);

    const values = {foodQuality: data.get('foodQuality'), experience: data.get('experience'), comment: (data.get('comment') || '').trim()};
    let error;
    if (req.method === 'POST') {
      if (!/^[1-5]$/.test(values.foodQuality) || !/^[1-5]$/.test(values.experience)) error = feedback.invalidRatings;
      else if (values.comment.length > feedbackCommentLimit) error = feedback.longComment;
      else {
        const saved = await store.submitFeedback(slug, guest, id, {
          foodQuality: Number(values.foodQuality), experience: Number(values.experience), comment: values.comment,
        });
        if (!saved) return page(res,feedback.submitted,h+submitted+back,lang,409);
        return redirect(res,base+'/history'+query);
      }
    }
    return page(res,feedback.leave,h+feedbackEditor(path+query,feedback,values,error)+back,lang,error ? 400 : 200);
  }
  if (view==='order') {
    const o=await store.guestOrder(slug, guest, id);
    if (!o) return page(res,'Not found','<h1>Order not found</h1>',lang,404);
    const payment = receiptPayment(o);
    const qr = !payment && o.paymentLocation !== 'counter' && (await store.paymentSettings(slug)).upiQr
      ? guestPaymentQr(path, locale) : '';
    const confirmationTitle = '<h2 class="guest-confirmation-title"><span class="guest-confirmation-check" aria-hidden="true"></span>'+l[6]+'</h2>';
    return page(res,l[6],h+'<article class="card" data-live-order="'+esc(o.id)+'" data-guest-updates="'+esc(path+'/status'+query)+'">'+confirmationTitle+'<p>'+l[7]+' <strong data-testid="order-token">'+o.token+'</strong></p><p>'+esc(o.date)+' · '+esc(o.table?l[3]+' '+o.table:l[12])+'</p>'+progressMarkup(o,locale)+staffCallForm(o,path+'/call-staff'+query,staffCall,locale)+'<ul>'+o.lines.map(i=>'<li>'+name(i)+' × '+i.qty+' · '+currency(i.price)+' · '+currency(i.price*i.qty)+'</li>').join('')+'</ul>'+billBreakdown(orderBill(o),billLabels[locale],l[8],true)+paymentMarkup(payment,locale)+'<div data-payment-pending'+(payment?' hidden':'')+'>'+
      guestPaymentLocation(o,path+'/payment-location'+query,locale)+'<p>'+l[9]+'</p>'+qr+'</div>'+reviewLink+'</article>'+link(base,l[11])+liveOrdersScript+guestMotionScript,lang);
  }
  const items=lines();
  const welcome=['Welcome. Take a seat, explore our kitchen, and order whenever you’re ready.','স্বাগতম। বসুন, আমাদের মেনু দেখুন এবং প্রস্তুত হলে অর্ডার করুন।','स्वागत है। आराम से बैठें, मेन्यू देखें और तैयार होने पर ऑर्डर करें।'][locale];
  const groups=Object.entries(sections).map(([id,titles])=>({id,title:titles[locale],items:shownItems.filter(i=>i.category===id)})).filter(g=>g.items.length);
  const about = restaurant.description ? '<p class="restaurant-description">' + esc(restaurant.description) + '</p>' : '';
  const hero='<section class="hero">'+photoMarkup(cover,'','cover-photo')+'<div class="hero-copy"><h1>'+esc(restaurant.name)+'</h1>'+
    about+locationMarkup(restaurant)+(linkedTable?'<p><strong>'+l[3]+' '+esc(linkedTable)+'</strong></p>':'')+'<p>'+welcome+'</p></div></section><nav aria-label="Languages">'+languages.map((v,i)=>'<a lang="'+v+'" href="'+base+'?lang='+v+tableQuery+'" '+(lang===v?'aria-current="true"':'')+'>'+['English','বাংলা','हिन्दी'][i]+'</a>').join('')+link(base+'/history',l[5])+'</nav>';
  const menu=groups.map(g=>'<section id="'+g.id+'" class="menu-section"><h2>'+g.title+'</h2><div class="dish-grid">'+g.items.map(i=>'<article class="dish card">'+photoMarkup(i.photo,i.names[locale]||i.names[0])+'<h3>'+name(i)+'</h3><p>'+esc(i.descriptions[locale]||i.descriptions[0])+'</p><div class="dish-action"><strong>'+currency(i.price)+'</strong>'+
    (i.soldOut?'<strong>'+soldOutLabel+'</strong>':form(base+query,input('item',i.id,'hidden')+'<button name="action" value="add">'+l[2]+'</button>'))+'</div></article>').join('')+'</div></section>').join('');
  const count=items.reduce((sum,i)=>sum+i.qty,0);
  const cartIcon = '<svg data-cart-target aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h3l3 12h12l2-8H6"/><circle cx="9" cy="20" r="1"/><circle cx="19" cy="20" r="1"/></svg>';
  const cartCount = '<span data-cart-count>'+count+'</span>';
  const cartError = ['Could not update the cart. Check your connection and try again.',
    'কার্ট আপডেট করা যায়নি। সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।','कार्ट अपडेट नहीं हुआ। कनेक्शन जाँचकर फिर कोशिश करें।'][locale];
  const service = linkedTable
    ? '<label>'+l[3]+input('table',linkedTable,'text','readonly')+'</label>'
    : '<select name="service" aria-label="'+l[13]+'"><option value="table">'+l[13]+'</option><option value="counter">'+l[12]+'</option></select><label>'+l[3]+input('table',rejectedTable,'text','maxlength="12"')+'</label>';
  const tableVerification = (rejectedTable ? '<p role="alert">'+codeError+'</p>' : '') +
    '<label>'+codeLabel+input('tableCode','','text','maxlength="11" autocomplete="off" autocapitalize="characters" spellcheck="false"'+
      (rejectedTable?' autofocus':''))+'</label><p>'+codeHint+'</p>';
  return page(res,l[0],hero+'<nav class="categories">'+groups.map(g=>'<a href="#'+g.id+'">'+g.title+'</a>').join('')+'</nav>'+
    '<a class="mobile-cart" href="#cart" data-cart-badge>'+cartIcon+' '+l[1]+' · '+cartCount+'</a>'+
    '<div class="layout" data-guest-menu="'+esc(slug)+'" data-cart-quantities="'+esc(JSON.stringify(quantities(items)))+'"><div>'+menu+'</div>'+
    '<section id="cart" class="card cart"><h2>'+l[1]+'<span class="desktop-cart-badge" aria-hidden="true">'+cartIcon+cartCount+'</span></h2>'+
    '<div data-cart-contents>'+cartContents(items)+'</div><p data-cart-error role="alert" hidden>'+cartError+'</p>'+
    '<div data-cart-checkout'+(items.length?'':' hidden')+'>'+form(base+query,service+tableVerification+
    '<button name="action" value="checkout"'+(items.some(unavailable)?' disabled':'')+'>'+l[4]+'</button>')+
    '</div></section></div><footer class="menu-footer">'+link(base+'/credits',creditLabels.title)+'</footer>'+guestMotionScript,lang,rejectedTable?403:200);
}
const server = http.createServer((req,res)=>serve(req,res).catch(error=>{
  console.error(error);
  if (!res.headersSent) page(res,'Error','<h1>Something went wrong</h1>','en',500);
  else res.end();
}));
server.listen(port,host,()=>{
  console.log('ScanToDine listening on port '+server.address().port);
  whatsapp?.kick();
});
