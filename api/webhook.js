const BOT_TOKEN = (process.env.BOT_TOKEN || '').trim();
const ADMIN_ID = String(process.env.ADMIN_ID || '').trim();
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const FIREBASE_URL = (process.env.FIREBASE_URL || '').trim().replace(/\/$/, '');

function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function shortText(str, max = 26) {
  const s = String(str || '').trim();
  return s.length > max ? s.slice(0, max) + '...' : s;
}

function getISTDateStr() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function getISTTimeStr() {
  return new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
}

function generateSecretCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = 'SEC-';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function extract12DigitUTR(str) {
  const text = String(str || '').trim();
  if (!text) return '';
  const noSpace = text.replace(/\s+/g, '');
  if (/^\d{12}$/.test(noSpace)) return noSpace;
  const match = text.match(/(?<!\d)\d{12}(?!\d)/);
  return match ? match[0] : '';
}

async function fetchWithTimeout(url, options = {}, ms = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function tg(method, body) {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json();
}

async function safeDelete(chatId, msgId) {
  try {
    const r = await tg('deleteMessage', { chat_id: chatId, message_id: msgId });
    if (!r || !r.ok) {
      await tg('editMessageReplyMarkup', {
        chat_id: chatId,
        message_id: msgId,
        reply_markup: { inline_keyboard: [] },
      });
    }
  } catch (e) {
    // ignore
  }
}

async function db(path, method = 'GET', data = null) {
  const opts = { method };
  if (data !== null) {
    opts.headers = { 'Content-Type': 'application/json' };
    opts.body = JSON.stringify(data);
  }
  const res = await fetch(`${FIREBASE_URL}/${path}.json`, opts);
  const json = await res.json();
  if (json && typeof json === 'object' && json.error) {
    console.error('Firebase Error:', json.error);
    return null;
  }
  return json;
}

async function registerUser(chatId) {
  if (!chatId || String(chatId) === ADMIN_ID) return;
  try {
    await db(`users/${chatId}`, 'PUT', true);
  } catch (e) {
    // ignore
  }
}

async function getAllBroadcastUserIds() {
  const [users, orders] = await Promise.all([db('users'), db('orders')]);
  const idSet = new Set();

  if (users && typeof users === 'object') {
    for (const uid of Object.keys(users)) {
      if (uid && uid !== ADMIN_ID) idSet.add(String(uid));
    }
  }

  if (orders && typeof orders === 'object') {
    for (const o of Object.values(orders)) {
      if (o && o.userId && String(o.userId) !== ADMIN_ID) {
        idSet.add(String(o.userId));
      }
    }
  }

  return Array.from(idSet);
}

async function runBroadcast(bcText, linkLabel = '', linkUrl = '') {
  const userIds = await getAllBroadcastUserIds();
  if (userIds.length === 0) {
    await tg('sendMessage', {
      chat_id: ADMIN_ID,
      text: '⚠️ Abhi koi bhi user bot me saved nahi hai. Jaise hi users /start karenge, unhe broadcast milne lagega.',
      reply_markup: {
        inline_keyboard: [[{ text: '⚙️ Back to Admin Panel', callback_data: 'adm_home' }]],
      },
    });
    return;
  }

  const finalMessage = linkUrl ? `${bcText}\n\n🔗 ${linkUrl}` : bcText;
  const replyMarkup = linkUrl
    ? { inline_keyboard: [[{ text: `🔗 ${linkLabel || 'Open Link'}`, url: linkUrl }]] }
    : undefined;

  let sent = 0;
  let failed = 0;
  const chunkSize = 20;

  for (let i = 0; i < userIds.length; i += chunkSize) {
    const chunk = userIds.slice(i, i + chunkSize);
    const results = await Promise.all(
      chunk.map(async (uid) => {
        try {
          const payload = { chat_id: uid, text: finalMessage };
          if (replyMarkup) payload.reply_markup = replyMarkup;
          const r = await tg('sendMessage', payload);
          return r && r.ok;
        } catch (e) {
          return false;
        }
      })
    );
    for (const ok of results) {
      if (ok) sent++;
      else failed++;
    }
  }

  await tg('sendMessage', {
    chat_id: ADMIN_ID,
    text:
      `📢 <b>Broadcast Complete!</b>\n\n` +
      `👥 <b>Total Users:</b> ${userIds.length}\n` +
      `✅ <b>Sent:</b> ${sent}\n` +
      `❌ <b>Failed / Blocked:</b> ${failed}`,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [[{ text: '⚙️ Back to Admin Panel', callback_data: 'adm_home' }]],
    },
  });
}

function normalizeText(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function localFallbackReply(question, products, qas) {
  const normQ = normalizeText(question);
  const qaList = Object.values(qas || {}).filter((q) => q && q.q);

  const stopWords = new Set([
    'kya', 'ye', 'yeh', 'hai', 'he', 'h', 'ho', 'hain', 'ka', 'ki', 'ke',
    'me', 'mein', 'ko', 'se', 'to', 'toh', 'bhai', 'bro', 'sir', 'please',
    'pls', 'plz', 'mujhe', 'muje', 'aap', 'ap', 'tum', 'is', 'the', 'a',
  ]);

  let bestQa = null;
  let bestScore = 0;

  for (const item of qaList) {
    const savedNorm = normalizeText(item.q);
    if (!savedNorm) continue;
    if (normQ === savedNorm || normQ.includes(savedNorm) || savedNorm.includes(normQ)) {
      return item.a;
    }
    const qWords = normQ.split(' ').filter((w) => w.length > 1 && !stopWords.has(w));
    const sWords = savedNorm.split(' ').filter((w) => w.length > 1 && !stopWords.has(w));
    if (qWords.length === 0 || sWords.length === 0) continue;

    const matches = sWords.filter((w) => qWords.includes(w)).length;
    const score = matches / Math.max(sWords.length, 1);
    if (score >= 0.45 && score > bestScore) {
      bestScore = score;
      bestQa = item;
    }
  }

  if (bestQa) return bestQa.a;

  const greetWords = ['hello', 'hi', 'hii', 'hiii', 'hey', 'hlw', 'helo', 'namaste', 'salam', 'hy'];
  if (
    greetWords.includes(normQ) ||
    normQ.split(' ').every((w) => greetWords.includes(w) || w === 'bhai' || w === 'bro' || w === 'sir')
  ) {
    return 'Hello bhai! Hamare store me aapka swagat hai. Sabhi apps aur price dekhkar seedha buy kar sakte ho.';
  }

  const active = Object.values(products || {}).filter((p) => p && p.name);
  if (/(price|rate|kitne|kitna|cost|app|apk|buy|kharid|list|package|lena|chahiye)/i.test(normQ)) {
    if (active.length > 0) {
      const list = active.map((p) => `• ${p.name} — ₹${p.price}\n  (${p.desc})`).join('\n\n');
      return `Bhai abhi ye apps available hain:\n\n${list}`;
    }
  }

  if (/(kaise|delivery|milega|setup|install|payment|pay|upi)/i.test(normQ)) {
    return 'Process ekdam simple hai bhai: Available Apps me apna app select karo, UPI par pay karke screenshot + 12-digit UTR bhejo. Verify hote hi turant Secret Code aur Admin username mil jayega, jahan aapko app + full setup mil jayega.';
  }

  if (/(real|fake|trust|scam|proof|work|kaam)/i.test(normQ)) {
    return '100% genuine aur working setup milta hai bhai! Payment verify hote hi direct Admin se aapko app aur full video setup guide milti hai.';
  }

  return 'Ji bhai, aapko jo bhi app chahiye wo hamare store me instant setup ke saath available hai.';
}

async function callGemini(question, products, qas) {
  if (!GEMINI_API_KEY) {
    return { ok: false, error: 'GEMINI_API_KEY Vercel me set nahi hai.' };
  }

  const activeProducts = Object.values(products || {})
    .filter((p) => p && p.name)
    .map((p) => `- App Name: ${p.name} | Price: ₹${p.price} | Features/Details: ${p.desc}`)
    .join('\n') || 'Abhi koi app listed nahi hai.';

  const qaText = Object.values(qas || {})
    .filter((q) => q && q.q)
    .map((q, i) => `${i + 1}. Saved Question: ${q.q}\n   Exact Answer: ${q.a}`)
    .join('\n\n') || 'Koi extra Q&A saved nahi hai.';

  const prompt = `Tum ek digital Android App / APK aur Setup selling store ke PRO, friendly aur smart salesman ho.

TUMHARA KAAM AUR STYLE:
1. Hamesha natural, confident aur friendly Hinglish (English letters me Hindi) me short aur clear jawab do (2 se 3 lines me). Devanagari Hindi script use mat karo. Agar customer pure English ya Bangla me puche to usi language me jawab do.
2. POWERFUL PRODUCT SALESMAN BANO: Customer koi bhi general sawal puche — jaise "hello", "kya hai ye app", "kaise kaam karta hai", "price kitna hai", "mobile me chalega kya", "setup kaise hoga", "bharosa kaise karu", "discount milega kya", "buy kaise karu" — sabka smart, convincing aur helpful jawab khud do.
3. SAVED Q&A PRIORITY: Neeche "Saved Q&A" diye hain. Agar customer ka matlab (intent) kisi Saved Q&A se milta hai — chahe usne alag shabdon me pucha ho — to us Saved Q&A ka answer zaroor use karo.
4. Jawab ke end me customer se dobara "aur koi doubt pucho" jaisa mat bolo — seedha usko buy karne ke liye guide karo.

HAMARE AVAILABLE APPS / PRODUCTS:
${activeProducts}

BUYING & DELIVERY PROCESS:
- Customer /start dabakar "Available Apps Dekhein" se app select karta hai -> QR ya Pay Now UPI button se payment karta hai -> Screenshot + 12-digit UTR bhejta hai.
- Admin approve karte hi customer ko Secret Code + Admin ka Telegram username milta hai -> Code DM karte hi app + setup video turant mil jata hai.

ADMIN KE SAVED Q&A (Priority #1):
${qaText}

Customer ka message: "${question}"`;

  const models = ['gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.0-flash'];
  let lastError = 'Unknown Gemini error';
  const startTime = Date.now();

  for (const model of models) {
    if (Date.now() - startTime > 7000) break;

    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
      const res = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
          }),
        },
        4200
      );
      const json = await res.json();

      const replyText = json?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (replyText) {
        return { ok: true, text: replyText.trim(), model };
      }

      const errMsg = json?.error?.message || JSON.stringify(json).slice(0, 200);
      lastError = `${model}: ${errMsg}`;

      if (res.status === 400 || res.status === 403 || /API key/i.test(errMsg)) {
        break;
      }
    } catch (e) {
      lastError = `${model}: ${e.name === 'AbortError' ? 'Timeout' : e.message}`;
    }
  }

  return { ok: false, error: lastError };
}

async function getSmartReply(question, products, qas) {
  const ai = await callGemini(question, products, qas);
  if (ai.ok && ai.text) {
    return ai.text;
  }
  console.error('Gemini Failed:', ai.error);
  return localFallbackReply(question, products, qas);
}

const CANCEL_KB = {
  inline_keyboard: [[{ text: '❌ Cancel / Back to Panel', callback_data: 'adm_cancel' }]],
};

async function getPendingOrders() {
  const orders = (await db('orders')) || {};
  return Object.values(orders).filter(
    (o) => o && (o.status === 'pending' || o.status === 'approved_wait_code')
  );
}

async function sendAdminPanel() {
  const [products, qas, settings, orders] = await Promise.all([
    db('products'),
    db('qas'),
    db('settings'),
    db('orders'),
  ]);

  const s = settings || {};
  const storeOpen = s.storeOpen !== false;
  const aiEnabled = s.aiEnabled !== false;
  const prodCount = Object.values(products || {}).filter((p) => p && p.name).length;
  const qaCount = Object.values(qas || {}).filter((q) => q && q.q).length;
  const orderArr = Object.values(orders || {}).filter(Boolean);
  const pendingCount = orderArr.filter(
    (o) => o.status === 'pending' || o.status === 'approved_wait_code'
  ).length;
  const sentCount = orderArr.filter(
    (o) => o.status === 'code_sent' || o.status === 'delivered'
  ).length;

  const text =
    `⚙️ <b>Admin Control Panel</b>\n\n` +
    `🏪 <b>Store Status:</b> ${storeOpen ? '🟢 ON (Live)' : '🔴 OFF (Paused)'}\n` +
    `🤖 <b>AI Auto-Reply:</b> ${aiEnabled ? '🟢 ON' : '🔴 OFF'}\n` +
    `💳 <b>UPI ID:</b> <code>${esc(s.upi || 'Not Set')}</code>\n` +
    `👤 <b>Delivery Username:</b> ${esc(s.username || 'Not Set')}\n\n` +
    `⏳ <b>Pending Requests:</b> ${pendingCount}\n` +
    `📱 <b>Listed Apps:</b> ${prodCount} | 🧠 <b>Saved Q&amp;A:</b> ${qaCount}\n` +
    `✅ <b>Approved Orders:</b> ${sentCount}\n\n` +
    `Neeche buttons se sab kuch control karein:`;

  await tg('sendMessage', {
    chat_id: ADMIN_ID,
    text,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: `⏳ Pending Requests (${pendingCount})`, callback_data: 'adm_pending' }],
        [{ text: '📢 Broadcast Message', callback_data: 'adm_broadcast' }],
        [
          { text: `📱 Apps & Price (${prodCount})`, callback_data: 'adm_apps' },
          { text: `🧠 AI Q&A (${qaCount})`, callback_data: 'adm_qas' },
        ],
        [
          { text: '🔑 Sent Codes', callback_data: 'adm_codes' },
          { text: '🔍 Check Code', callback_data: 'adm_check_code' },
        ],
        [
          { text: '💳 Change UPI ID', callback_data: 'adm_set_upi' },
          { text: '👤 Set Username', callback_data: 'adm_set_user' },
        ],
        [
          { text: storeOpen ? '🟢 Store: ON' : '🔴 Store: OFF', callback_data: 'adm_toggle_store' },
          { text: aiEnabled ? '🤖 AI: ON' : '🤖 AI: OFF', callback_data: 'adm_toggle_ai' },
        ],
        [
          { text: '📊 Sales Report', callback_data: 'adm_sales' },
          { text: '✏️ Welcome Msg', callback_data: 'adm_set_welcome' },
        ],
        [{ text: '🧪 Test AI Connection', callback_data: 'adm_test_ai' }],
      ],
    },
  });
}

async function sendAdminAppsMenu() {
  const products = (await db('products')) || {};
  const list = Object.entries(products).filter(([, p]) => p && p.name);

  const keyboard = list.map(([id, p]) => [
    { text: `📱 ${shortText(p.name, 20)} - ₹${p.price}`, callback_data: `adm_app_${id}` },
  ]);
  keyboard.push([{ text: '➕ Add New App / Set Price', callback_data: 'adm_add_app' }]);
  keyboard.push([{ text: '🔙 Back to Admin Panel', callback_data: 'adm_home' }]);

  const text =
    list.length > 0
      ? '📱 <b>Apps &amp; Price Manager</b>\n\nPrice edit karne, detail badalne ya delete karne ke liye kisi app par tap karein:'
      : '📱 <b>Apps &amp; Price Manager</b>\n\nAbhi koi app add nahi hai. Neeche button dabakar apna pehla app aur price set karein:';

  await tg('sendMessage', {
    chat_id: ADMIN_ID,
    text,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: keyboard },
  });
}

async function sendAdminQasMenu() {
  const qas = (await db('qas')) || {};
  const count = Object.values(qas).filter((q) => q && q.q).length;

  await tg('sendMessage', {
    chat_id: ADMIN_ID,
    text:
      `🧠 <b>AI Question &amp; Answer Control</b>\n\n` +
      `Total Saved Questions: <b>${count}</b>\n\n` +
      `Yahan aap jitne chahein utne sawal-jawab add kar sakte hain:`,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '➕ Add Question', callback_data: 'adm_add_qa' }],
        [{ text: `📋 All Questions List (${count})`, callback_data: 'adm_list_qas' }],
        [{ text: '🔙 Back to Admin Panel', callback_data: 'adm_home' }],
      ],
    },
  });
}

async function sendAllQasList() {
  const qas = (await db('qas')) || {};
  const list = Object.entries(qas).filter(([, q]) => q && q.q);

  if (list.length === 0) {
    await tg('sendMessage', {
      chat_id: ADMIN_ID,
      text: '📋 Abhi koi bhi question saved nahi hai.',
      reply_markup: {
        inline_keyboard: [
          [{ text: '➕ Add First Question', callback_data: 'adm_add_qa' }],
          [{ text: '🔙 Back to Admin Panel', callback_data: 'adm_home' }],
        ],
      },
    });
    return;
  }

  const summary = list
    .map(
      ([, q], i) =>
        `<b>${i + 1}. Q:</b> ${esc(q.q)}\n   <b>A:</b> ${esc(shortText(q.a, 90))}`
    )
    .join('\n\n');

  const keyboard = list.map(([id, q], i) => [
    { text: `✏️ ${i + 1}. ${shortText(q.q, 28)}`, callback_data: `adm_qa_${id}` },
  ]);
  keyboard.push([{ text: '➕ Add Another Question', callback_data: 'adm_add_qa' }]);
  keyboard.push([{ text: '🔙 Back to Admin Panel', callback_data: 'adm_home' }]);

  await tg('sendMessage', {
    chat_id: ADMIN_ID,
    text: `📋 <b>All Saved Questions List (${list.length})</b>\n\n${summary}\n\n<i>Edit ya delete karne ke liye neeche tap karein:</i>`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: keyboard },
  });
}

async function sendOrderReviewToAdmin(order) {
  const dupWarn = order.duplicateUtr
    ? `\n⚠️ <b>ALERT: Duplicate UTR! Pehle bhi use hua hai!</b>\n`
    : '';

  const caption =
    `🧾 <b>Request #${esc(order.reqNo || '')}</b> • <b>₹${esc(order.price)}</b>\n\n` +
    `👤 <b>Customer:</b> ${esc(order.fullName || 'Customer')} (${esc(order.userName || 'No Username')})\n` +
    `📱 <b>App:</b> ${esc(order.productName)}\n` +
    `🔢 <b>UTR:</b> <code>${esc(order.utr)}</code>\n` +
    `🕒 <b>Time:</b> ${esc(order.createdAt || 'N/A')}` +
    dupWarn;

  const buttons = {
    inline_keyboard: [
      [
        { text: '✅ Approve (Direct Send Code)', callback_data: `approve_${order.orderId}` },
        { text: '❌ Reject', callback_data: `reject_${order.orderId}` },
      ],
    ],
  };

  if (order.photoId) {
    await tg('sendPhoto', {
      chat_id: ADMIN_ID,
      photo: order.photoId,
      caption,
      parse_mode: 'HTML',
      reply_markup: buttons,
    });
  } else {
    await tg('sendMessage', {
      chat_id: ADMIN_ID,
      text: caption,
      parse_mode: 'HTML',
      reply_markup: buttons,
    });
  }
}

function renderUpiPayPage(upi, amount, appName) {
  const params = `pa=${encodeURIComponent(upi)}&pn=${encodeURIComponent('App Store')}&am=${encodeURIComponent(amount)}&cu=INR&tn=${encodeURIComponent(appName || 'App Payment')}`;
  const upiUrl = `upi://pay?${params}`;
  const gpayUrl = `tez://upi/pay?${params}`;
  const phonepeUrl = `phonepe://pay?${params}`;
  const paytmUrl = `paytmmp://pay?${params}`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Pay ₹${esc(amount)}</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: #0b1120; color: #f8fafc; min-height: 100vh;
    display: flex; align-items: center; justify-content: center; padding: 20px;
  }
  .box {
    width: 100%; max-width: 390px; background: #161f33; border: 1px solid #2a3750;
    border-radius: 20px; padding: 24px 20px; text-align: center;
    box-shadow: 0 12px 40px rgba(0,0,0,0.45);
  }
  .amt { font-size: 36px; font-weight: 800; color: #10b981; margin: 6px 0; }
  .app { font-size: 15px; color: #cbd5e1; margin-bottom: 16px; }
  .btn {
    display: block; width: 100%; text-decoration: none; border: none; border-radius: 12px;
    padding: 13px 16px; font-size: 15px; font-weight: 700; color: #fff; margin-bottom: 10px;
    cursor: pointer;
  }
  .btn-main { background: linear-gradient(135deg, #10b981, #059669); font-size: 16px; }
  .grid { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; margin-bottom: 14px; }
  .btn-sub { background: #1e293b; border: 1px solid #334155; padding: 10px 6px; font-size: 13px; margin: 0; }
  .upi-box {
    background: #0f172a; border: 1px dashed #3b82f6; border-radius: 12px;
    padding: 12px; margin: 12px 0; font-family: monospace; font-size: 15px; color: #93c5fd;
    cursor: pointer;
  }
  .note { font-size: 12px; color: #94a3b8; line-height: 1.5; margin-top: 12px; }
</style>
</head>
<body>
  <div class="box">
    <div style="font-size:13px;color:#94a3b8;font-weight:600;">⚡ INSTANT UPI PAYMENT</div>
    <div class="amt">₹${esc(amount)}</div>
    <div class="app">📱 ${esc(appName || 'App Package')}</div>

    <a class="btn btn-main" href="${upiUrl}">⚡ Pay Now (Select Any UPI App)</a>

    <div class="grid">
      <a class="btn btn-sub" href="${phonepeUrl}">PhonePe</a>
      <a class="btn btn-sub" href="${gpayUrl}">GPay</a>
      <a class="btn btn-sub" href="${paytmUrl}">Paytm</a>
    </div>

    <div class="upi-box" onclick="copyUpi()">
      ${esc(upi)}<br/>
      <span id="cpTxt" style="font-family:sans-serif;font-size:11px;color:#64748b;">Tap to Copy UPI ID</span>
    </div>

    <div class="note">
      Payment complete hone ke baad wapas Telegram bot me jayein aur apna <b>Screenshot + 12-digit UTR Number</b> bhej dein.
    </div>
  </div>
  <script>
    setTimeout(function() { window.location.href = "${upiUrl}"; }, 350);
    function copyUpi() {
      if (navigator.clipboard) navigator.clipboard.writeText("${esc(upi)}");
      document.getElementById('cpTxt').textContent = '✅ UPI ID Copied!';
    }
  </script>
</body>
</html>`;
}

module.exports = async (req, res) => {
  // --- DIRECT UPI PAY LAUNCHER PAGE ---
  if (req.method === 'GET' && req.query && req.query.pay === '1') {
    const upi = await db('settings/upi');
    const amount = String(req.query.am || '').replace(/[^\d.]/g, '') || '0';
    const appName = String(req.query.pn || 'App Package').slice(0, 60);
    if (!upi) {
      return res.status(400).send('UPI ID set nahi hai.');
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(renderUpiPayPage(upi, amount, appName));
  }

  if (req.method !== 'POST') {
    return res.status(200).send('APK Selling Bot is Live!');
  }

  const host = (req.headers && req.headers.host) || 'devanbot.vercel.app';
  const baseUrl = `https://${host}`;

  try {
    const update = req.body;

    // 1. BUTTON CLICKS (CALLBACK QUERIES)
    if (update.callback_query) {
      const cb = update.callback_query;
      const chatId = String(cb.message.chat.id);
      const msgId = cb.message.message_id;
      const data = cb.data;
      const isAdmin = chatId === ADMIN_ID;

      if (!isAdmin) {
        await registerUser(chatId);
      }

      // --- DIRECT APPROVE (NO SEND CODE STEP, AUTO-DELETE MESSAGE) ---
      if (isAdmin && data.startsWith('approve_')) {
        const orderId = data.replace('approve_', '');
        const [order, adminUsername] = await Promise.all([
          db(`orders/${orderId}`),
          db('settings/username'),
        ]);

        if (!order || (order.status !== 'pending' && order.status !== 'approved_wait_code')) {
          await tg('answerCallbackQuery', {
            callback_query_id: cb.id,
            text: 'Ye request pehle hi process ho chuki hai.',
          });
          await safeDelete(ADMIN_ID, msgId);
          return res.status(200).send('OK');
        }

        if (!adminUsername) {
          await tg('answerCallbackQuery', {
            callback_query_id: cb.id,
            text: '⚠️ Pehle Admin Panel me apna Username set karein!',
            show_alert: true,
          });
          return res.status(200).send('OK');
        }

        const code = generateSecretCode();
        const cleanUser = adminUsername.replace(/^@/, '');
        const approvedTime = getISTTimeStr();

        await db(`orders/${orderId}`, 'PATCH', {
          status: 'code_sent',
          verifyCode: code,
          approvedAt: approvedTime,
          dateStr: getISTDateStr(),
        });

        await tg('sendMessage', {
          chat_id: order.userId,
          text:
            `✅ <b>Payment Approved!</b>\n\n` +
            `📱 <b>App:</b> ${esc(order.productName)} (₹${esc(order.price)})\n` +
            `🔐 <b>Secret Code:</b> <code>${esc(code)}</code>\n` +
            `👤 <b>Admin:</b> @${esc(cleanUser)}\n\n` +
            `👉 Upar wala <b>Secret Code</b> copy karo aur seedha @${esc(cleanUser)} par bhej do. Turant app + setup mil jayega!`,
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [
              [{ text: `💬 @${cleanUser} ko Code Bhejein`, url: `https://t.me/${cleanUser}` }],
            ],
          },
        });

        await safeDelete(ADMIN_ID, msgId);
        await tg('answerCallbackQuery', {
          callback_query_id: cb.id,
          text: `✅ Approved! Code ${code} sent`,
        });
        return res.status(200).send('OK');
      }

      // --- DIRECT REJECT (AUTO-DELETE MESSAGE) ---
      if (isAdmin && data.startsWith('reject_')) {
        const orderId = data.replace('reject_', '');
        const order = await db(`orders/${orderId}`);

        if (order && (order.status === 'pending' || order.status === 'approved_wait_code')) {
          await db(`orders/${orderId}`, 'PATCH', { status: 'rejected' });
          await tg('sendMessage', {
            chat_id: order.userId,
            text:
              '❌ <b>Payment Verify Nahi Ho Saka</b>\n\n' +
              'Aapki request reject ho gayi hai. Please sahi screenshot aur 12-digit UTR check karke dobara try karein.',
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: '📱 Available Apps Dekhein', callback_data: 'list_products' }],
              ],
            },
          });
        }

        await safeDelete(ADMIN_ID, msgId);
        await tg('answerCallbackQuery', {
          callback_query_id: cb.id,
          text: '❌ Request Rejected & Removed',
        });
        return res.status(200).send('OK');
      }

      await tg('answerCallbackQuery', { callback_query_id: cb.id });

      // --- ADMIN PANEL CONTROLS ---
      if (isAdmin && data.startsWith('adm_')) {
        if (data === 'adm_home' || data === 'adm_cancel') {
          await db(`states/${ADMIN_ID}`, 'DELETE');
          await sendAdminPanel();
        } else if (data === 'adm_broadcast') {
          const allIds = await getAllBroadcastUserIds();
          await db(`states/${ADMIN_ID}`, 'PUT', { action: 'adm_bc_text' });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text:
              `📢 <b>Broadcast Message (Step 1/2)</b>\n\n` +
              `👥 <b>Total Saved Users:</b> ${allIds.length}\n\n` +
              `Jo message aap sabhi users ko bhejna chahte hain, wo <b>Text</b> likhkar bhejein:`,
            parse_mode: 'HTML',
            reply_markup: CANCEL_KB,
          });
        } else if (data === 'adm_bc_send_nolink') {
          const st = await db(`states/${ADMIN_ID}`);
          if (!st || st.action !== 'adm_bc_link' || !st.bcText) {
            await tg('sendMessage', { chat_id: ADMIN_ID, text: 'Broadcast session expire ho gaya. Dubara try karein.' });
            await sendAdminPanel();
          } else {
            await db(`states/${ADMIN_ID}`, 'DELETE');
            await tg('sendMessage', { chat_id: ADMIN_ID, text: '⏳ Broadcast bheja ja raha hai...' });
            await runBroadcast(st.bcText, '', '');
          }
        } else if (data === 'adm_test_ai') {
          const [products, qas] = await Promise.all([db('products'), db('qas')]);
          const test = await callGemini('Hello bhai apps kaise milenge?', products, qas);
          if (test.ok) {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text:
                `✅ <b>Gemini AI 100% Working Hai!</b>\n\n` +
                `🤖 <b>Model:</b> <code>${esc(test.model)}</code>\n` +
                `💬 <b>Test Reply:</b> ${esc(test.text)}`,
              parse_mode: 'HTML',
              reply_markup: {
                inline_keyboard: [[{ text: '🔙 Back to Admin Panel', callback_data: 'adm_home' }]],
              },
            });
          } else {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text:
                `❌ <b>Gemini AI Error:</b>\n<code>${esc(test.error)}</code>\n\n` +
                `<i>(Tab tak smart backup system customer ko reply deta rahega.)</i>`,
              parse_mode: 'HTML',
              reply_markup: {
                inline_keyboard: [[{ text: '🔙 Back to Admin Panel', callback_data: 'adm_home' }]],
              },
            });
          }
        } else if (data === 'adm_apps') {
          await db(`states/${ADMIN_ID}`, 'DELETE');
          await sendAdminAppsMenu();
        } else if (data === 'adm_add_app') {
          await db(`states/${ADMIN_ID}`, 'PUT', { action: 'adm_add_app_name' });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '📱 <b>Step 1/3:</b> Naye App ya Package ka <b>Name</b> likhkar bhejein:',
            parse_mode: 'HTML',
            reply_markup: CANCEL_KB,
          });
        } else if (data.startsWith('adm_app_')) {
          const id = data.replace('adm_app_', '');
          const p = await db(`products/${id}`);
          if (!p) {
            await tg('sendMessage', { chat_id: ADMIN_ID, text: 'Ye app delete ho chuka hai.' });
            await sendAdminAppsMenu();
          } else {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text:
                `📱 <b>${esc(p.name)}</b>\n\n` +
                `💰 <b>Price:</b> ₹${esc(p.price)}\n` +
                `📝 <b>Details:</b> ${esc(p.desc)}\n\n` +
                `Kya edit karna chahte hain?`,
              parse_mode: 'HTML',
              reply_markup: {
                inline_keyboard: [
                  [
                    { text: '💰 Edit Price', callback_data: `adm_eprice_${id}` },
                    { text: '📝 Edit Details', callback_data: `adm_edesc_${id}` },
                  ],
                  [{ text: '🗑️ Delete App', callback_data: `adm_delapp_${id}` }],
                  [{ text: '🔙 Back to Apps', callback_data: 'adm_apps' }],
                ],
              },
            });
          }
        } else if (data.startsWith('adm_eprice_')) {
          const id = data.replace('adm_eprice_', '');
          await db(`states/${ADMIN_ID}`, 'PUT', { action: 'adm_edit_price', productId: id });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '💰 Is app ka <b>Naya Price</b> bhejein (sirf number, jaise 399):',
            parse_mode: 'HTML',
            reply_markup: CANCEL_KB,
          });
        } else if (data.startsWith('adm_edesc_')) {
          const id = data.replace('adm_edesc_', '');
          await db(`states/${ADMIN_ID}`, 'PUT', { action: 'adm_edit_desc', productId: id });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '📝 Is app ki <b>Nayi Details</b> likhkar bhejein:',
            parse_mode: 'HTML',
            reply_markup: CANCEL_KB,
          });
        } else if (data.startsWith('adm_delapp_')) {
          const id = data.replace('adm_delapp_', '');
          await db(`products/${id}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '🗑️ App delete ho gaya hai.',
            reply_markup: {
              inline_keyboard: [[{ text: '🔙 Back to Apps', callback_data: 'adm_apps' }]],
            },
          });
        } else if (data === 'adm_qas') {
          await db(`states/${ADMIN_ID}`, 'DELETE');
          await sendAdminQasMenu();
        } else if (data === 'adm_list_qas') {
          await db(`states/${ADMIN_ID}`, 'DELETE');
          await sendAllQasList();
        } else if (data === 'adm_add_qa') {
          await db(`states/${ADMIN_ID}`, 'PUT', { action: 'adm_add_qa_q' });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text:
              '🧠 <b>Step 1/2 — Question Bhejein:</b>\n\n' +
              'Customer kis type ka sawal puchta hai, wo likhkar bhejein\n' +
              '(Jaise: <i>App kaise milega?</i>):',
            parse_mode: 'HTML',
            reply_markup: CANCEL_KB,
          });
        } else if (data.startsWith('adm_qa_')) {
          const id = data.replace('adm_qa_', '');
          const q = await db(`qas/${id}`);
          if (!q) {
            await tg('sendMessage', { chat_id: ADMIN_ID, text: 'Ye question delete ho chuka hai.' });
            await sendAllQasList();
          } else {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text:
                `❓ <b>Saved Question:</b>\n${esc(q.q)}\n\n` +
                `💬 <b>Saved Answer:</b>\n${esc(q.a)}`,
              parse_mode: 'HTML',
              reply_markup: {
                inline_keyboard: [
                  [{ text: '✏️ Edit Answer', callback_data: `adm_eqa_${id}` }],
                  [{ text: '🗑️ Delete Question', callback_data: `adm_delqa_${id}` }],
                  [{ text: '🔙 All Questions List', callback_data: 'adm_list_qas' }],
                ],
              },
            });
          }
        } else if (data.startsWith('adm_eqa_')) {
          const id = data.replace('adm_eqa_', '');
          await db(`states/${ADMIN_ID}`, 'PUT', { action: 'adm_edit_qa_a', qaId: id });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '💬 Is question ka <b>Naya Answer</b> likhkar bhejein:',
            parse_mode: 'HTML',
            reply_markup: CANCEL_KB,
          });
        } else if (data.startsWith('adm_delqa_')) {
          const id = data.replace('adm_delqa_', '');
          await db(`qas/${id}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '🗑️ Question-Answer delete kar diya gaya.',
            reply_markup: {
              inline_keyboard: [[{ text: '📋 All Questions List', callback_data: 'adm_list_qas' }]],
            },
          });
        } else if (data === 'adm_set_upi') {
          await db(`states/${ADMIN_ID}`, 'PUT', { action: 'adm_set_upi' });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '💳 Apni nayi <b>UPI ID</b> bhejein (jaise <code>yourname@airtel</code>):',
            parse_mode: 'HTML',
            reply_markup: CANCEL_KB,
          });
        } else if (data === 'adm_set_user') {
          await db(`states/${ADMIN_ID}`, 'PUT', { action: 'adm_set_user' });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '👤 Apna <b>Telegram Username</b> bhejein (jaise <code>@yourname</code>):',
            parse_mode: 'HTML',
            reply_markup: CANCEL_KB,
          });
        } else if (data === 'adm_set_welcome') {
          await db(`states/${ADMIN_ID}`, 'PUT', { action: 'adm_set_welcome' });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '✏️ Naya <b>Welcome Message</b> likhkar bhejein:',
            parse_mode: 'HTML',
            reply_markup: CANCEL_KB,
          });
        } else if (data === 'adm_toggle_store') {
          const curr = await db('settings/storeOpen');
          const next = curr === false ? true : false;
          await db('settings/storeOpen', 'PUT', next);
          await sendAdminPanel();
        } else if (data === 'adm_toggle_ai') {
          const curr = await db('settings/aiEnabled');
          const next = curr === false ? true : false;
          await db('settings/aiEnabled', 'PUT', next);
          await sendAdminPanel();
        } else if (data === 'adm_sales') {
          const orders = (await db('orders')) || {};
          const arr = Object.values(orders).filter(Boolean);
          const today = getISTDateStr();

          const approved = arr.filter(
            (o) => o.status === 'code_sent' || o.status === 'delivered'
          );
          const todayApproved = approved.filter((o) => o.dateStr === today);

          const totalRev = approved.reduce((sum, o) => sum + (parseFloat(o.price) || 0), 0);
          const todayRev = todayApproved.reduce((sum, o) => sum + (parseFloat(o.price) || 0), 0);
          const pendingCnt = arr.filter(
            (o) => o.status === 'pending' || o.status === 'approved_wait_code'
          ).length;
          const rejectedCnt = arr.filter((o) => o.status === 'rejected').length;

          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text:
              `📊 <b>Store Sales Report</b>\n\n` +
              `📅 <b>Aaj ki Sale (${esc(today)}):</b>\n` +
              `• Orders: <b>${todayApproved.length}</b>\n` +
              `• Earnings: <b>₹${todayRev}</b>\n\n` +
              `💰 <b>Total Overall Sale:</b>\n` +
              `• Approved Orders: <b>${approved.length}</b>\n` +
              `• Total Earnings: <b>₹${totalRev}</b>\n\n` +
              `⏳ Pending: <b>${pendingCnt}</b> | ❌ Rejected: <b>${rejectedCnt}</b>`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [[{ text: '🔙 Back to Admin Panel', callback_data: 'adm_home' }]],
            },
          });
        } else if (data === 'adm_check_code') {
          await db(`states/${ADMIN_ID}`, 'PUT', { action: 'adm_check_code' });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '🔍 Customer ka <b>Secret Code</b> bhejein (jaise <code>SEC-8K4M2P</code>):',
            parse_mode: 'HTML',
            reply_markup: CANCEL_KB,
          });
        } else if (data === 'adm_pending') {
          const pending = await getPendingOrders();
          if (pending.length === 0) {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: '✅ Abhi koi pending payment request nahi hai.',
              reply_markup: {
                inline_keyboard: [[{ text: '🔙 Back to Admin Panel', callback_data: 'adm_home' }]],
              },
            });
          } else {
            for (const order of pending.slice(-10)) {
              await sendOrderReviewToAdmin(order);
            }
          }
        } else if (data.startsWith('adm_viewreq_')) {
          const orderId = data.replace('adm_viewreq_', '');
          const order = await db(`orders/${orderId}`);
          await safeDelete(ADMIN_ID, msgId);
          if (order && (order.status === 'pending' || order.status === 'approved_wait_code')) {
            await sendOrderReviewToAdmin(order);
          }
        } else if (data === 'adm_codes') {
          const orders = (await db('orders')) || {};
          const sent = Object.values(orders)
            .filter((o) => o && (o.status === 'code_sent' || o.status === 'delivered') && o.verifyCode)
            .slice(-20)
            .reverse();

          if (sent.length === 0) {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: 'Abhi tak koi secret code send nahi hua hai.',
              reply_markup: {
                inline_keyboard: [[{ text: '🔙 Back to Admin Panel', callback_data: 'adm_home' }]],
              },
            });
          } else {
            const list = sent
              .map((o) => {
                const badge = o.status === 'delivered' ? '✅ Delivered' : '⏳ Pending';
                return (
                  `🔑 <code>${esc(o.verifyCode)}</code> (${badge})\n` +
                  `   👤 ${esc(o.userName)} | 📱 ${esc(o.productName)} (₹${esc(o.price)})\n` +
                  `   🔢 UTR: <code>${esc(o.utr)}</code>`
                );
              })
              .join('\n\n');

            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: `🔑 <b>Sent Secret Codes:</b>\n\n${list}`,
              parse_mode: 'HTML',
              reply_markup: {
                inline_keyboard: [
                  [{ text: '🔍 Check Any Code', callback_data: 'adm_check_code' }],
                  [{ text: '🔙 Back to Admin Panel', callback_data: 'adm_home' }],
                ],
              },
            });
          }
        }

        return res.status(200).send('OK');
      }

      // --- MARK AS DELIVERED ---
      if (isAdmin && data.startsWith('delivered_')) {
        const orderId = data.replace('delivered_', '');
        const order = await db(`orders/${orderId}`);
        if (order && order.status === 'code_sent') {
          await db(`orders/${orderId}`, 'PATCH', { status: 'delivered' });
          await tg('editMessageReplyMarkup', {
            chat_id: ADMIN_ID,
            message_id: msgId,
            reply_markup: { inline_keyboard: [] },
          });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `✅ Code <code>${esc(order.verifyCode)}</code> ko <b>Delivered</b> mark kar diya gaya.`,
            parse_mode: 'HTML',
          });
        }
        return res.status(200).send('OK');
      }

      // --- CUSTOMER: ANY DOUBT BUTTON (Sirf /start ke neeche se trigger hota hai) ---
      if (data === 'any_doubt') {
        await db(`states/${chatId}`, 'DELETE');
        await tg('sendMessage', {
          chat_id: chatId,
          text:
            `💬 <b>Pucho bhai kya janna hai?</b>\n\n` +
            `Apna sawal neeche likhkar bhejo — main turant reply karunga 👇`,
          parse_mode: 'HTML',
        });
        return res.status(200).send('OK');
      }

      // --- CUSTOMER BUTTONS (NO ANY DOUBT BUTTON HERE) ---
      if (data === 'list_products') {
        const [products, storeOpen] = await Promise.all([
          db('products'),
          db('settings/storeOpen'),
        ]);

        if (storeOpen === false) {
          await tg('sendMessage', {
            chat_id: chatId,
            text: '🔴 Store abhi temporarily close hai. Please thodi der baad try karein!',
          });
          return res.status(200).send('OK');
        }

        const available = Object.entries(products || {}).filter(([, p]) => p && p.name);
        if (available.length === 0) {
          await tg('sendMessage', {
            chat_id: chatId,
            text: 'Abhi koi app listed nahi hai. Please thodi der baad check karein.',
          });
        } else {
          const buttons = available.map(([id, p]) => [
            { text: `📱 ${p.name} — ₹${p.price}`, callback_data: `view_${id}` },
          ]);
          await tg('sendMessage', {
            chat_id: chatId,
            text:
              `✨ <b>Available Apps &amp; Setup Packages</b>\n\n` +
              `Neeche kisi bhi app par tap karke details dekhein aur turant buy karein 👇`,
            parse_mode: 'HTML',
            reply_markup: { inline_keyboard: buttons },
          });
        }
      } else if (data.startsWith('view_')) {
        const id = data.replace('view_', '');
        const p = await db(`products/${id}`);
        if (!p) {
          await tg('sendMessage', { chat_id: chatId, text: 'Ye package ab available nahi hai.' });
        } else {
          await tg('sendMessage', {
            chat_id: chatId,
            text:
              `📱 <b>${esc(p.name)}</b>\n` +
              `━━━━━━━━━━━━━━━━━━\n` +
              `💰 <b>Price:</b> ₹${esc(p.price)}\n\n` +
              `📝 <b>Details:</b>\n${esc(p.desc)}`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: `⚡ Buy Now — ₹${p.price}`, callback_data: `buy_${id}` }],
                [{ text: '🔙 Back to All Apps', callback_data: 'list_products' }],
              ],
            },
          });
        }
      } else if (data.startsWith('buy_')) {
        const id = data.replace('buy_', '');
        const [p, settings, pendingOrders] = await Promise.all([
          db(`products/${id}`),
          db('settings'),
          getPendingOrders(),
        ]);

        const s = settings || {};
        if (s.storeOpen === false) {
          await tg('sendMessage', {
            chat_id: chatId,
            text: '🔴 Store abhi temporarily close hai. Please thodi der baad try karein.',
          });
          return res.status(200).send('OK');
        }

        const alreadyPending = pendingOrders.find((o) => String(o.userId) === chatId);
        if (alreadyPending) {
          await tg('sendMessage', {
            chat_id: chatId,
            text:
              `⏳ <b>Aapki Request (#${esc(alreadyPending.reqNo)}) pehle se pending hai!</b>\n\n` +
              `Admin verify kar rahe hain. Jab tak ye request approve ya reject nahi hoti, nayi request nahi bhej sakte.`,
            parse_mode: 'HTML',
          });
          return res.status(200).send('OK');
        }

        if (!p) {
          await tg('sendMessage', { chat_id: chatId, text: 'Ye package ab available nahi hai.' });
        } else if (!s.upi) {
          await tg('sendMessage', {
            chat_id: chatId,
            text: 'Abhi payment system update ho raha hai, please thodi der baad try karein.',
          });
        } else {
          const upiLink = `upi://pay?pa=${s.upi}&pn=AppStore&am=${p.price}&cu=INR`;
          const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=500x500&margin=30&ecc=M&format=png&color=0f172a&bgcolor=ffffff&data=${encodeURIComponent(upiLink)}`;
          const payPageUrl = `${baseUrl}/api/webhook?pay=1&am=${encodeURIComponent(p.price)}&pn=${encodeURIComponent(p.name)}`;

          await db(`states/${chatId}`, 'PUT', {
            action: 'awaiting_payment',
            productId: id,
            photoId: '',
            utr: '',
          });

          await tg('sendPhoto', {
            chat_id: chatId,
            photo: qrUrl,
            caption:
              `💳 <b>Payment Checkout</b>\n` +
              `━━━━━━━━━━━━━━━━━━\n` +
              `📱 <b>App:</b> ${esc(p.name)}\n` +
              `💰 <b>Amount:</b> ₹${esc(p.price)}\n` +
              `🏦 <b>UPI ID:</b> <code>${esc(s.upi)}</code>\n\n` +
              `👇 QR scan karein ya neeche <b>Pay Now</b> dabakar seedha UPI app se pay karein.\n` +
              `Payment ke baad <b>Screenshot</b> + <b>12-digit UTR Number</b> yahin bhejein.`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: `⚡ Pay Now (₹${p.price}) — UPI Apps`, url: payPageUrl }],
                [{ text: '❌ Cancel Payment', callback_data: 'cancel_pay' }],
              ],
            },
          });
        }
      } else if (data === 'cancel_pay') {
        await db(`states/${chatId}`, 'DELETE');
        await tg('sendMessage', {
          chat_id: chatId,
          text: 'Payment cancel ho gaya hai. Dubara buy karne ke liye neeche click karein:',
          reply_markup: {
            inline_keyboard: [
              [{ text: '📱 Available Apps Dekhein', callback_data: 'list_products' }],
            ],
          },
        });
      }

      return res.status(200).send('OK');
    }

    // 2. TEXT & PHOTO MESSAGES
    if (update.message) {
      const msg = update.message;
      const chatId = String(msg.chat.id);
      const text = (msg.text || msg.caption || '').trim();
      const isAdmin = chatId === ADMIN_ID;
      const fullName = [msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ') || 'Customer';
      const userName = msg.from.username ? `@${msg.from.username}` : 'No Username';

      if (!isAdmin) {
        await registerUser(chatId);
      }

      // --- /admin command ---
      if (isAdmin && text === '/admin') {
        await db(`states/${ADMIN_ID}`, 'DELETE');
        await sendAdminPanel();
        return res.status(200).send('OK');
      }

      // --- /start command (EK HI JAGAH "ANY DOUBT?" BUTTON) ---
      if (text === '/start') {
        await db(`states/${chatId}`, 'DELETE');
        const customWelcome = await db('settings/welcomeMsg');
        const welcomeText =
          customWelcome ||
          `👋 <b>Hello ${esc(msg.from.first_name || 'Bhai')}! Store me aapka swagat hai.</b>\n\n` +
          `Neeche button dabakar hamare sabhi <b>Apps &amp; Setup</b> dekhein aur turant buy karein 👇`;

        const startButtons = [
          [{ text: '📱 Available Apps Dekhein', callback_data: 'list_products' }],
          [{ text: '💬 Any Doubt? / Kuch Puchna Hai?', callback_data: 'any_doubt' }],
        ];
        if (isAdmin) {
          startButtons.push([{ text: '⚙️ Open Admin Panel', callback_data: 'adm_home' }]);
        }
        await tg('sendMessage', {
          chat_id: chatId,
          text: welcomeText,
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: startButtons },
        });
        return res.status(200).send('OK');
      }

      const state = await db(`states/${chatId}`);

      // --- ADMIN BUTTON FORM INPUTS ---
      if (isAdmin && state && state.action && state.action.startsWith('adm_')) {
        if (!text) {
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: 'Please text message likhkar bhejein ya Cancel dabayein.',
            reply_markup: CANCEL_KB,
          });
          return res.status(200).send('OK');
        }

        if (state.action === 'adm_bc_text') {
          await db(`states/${ADMIN_ID}`, 'PUT', { action: 'adm_bc_link', bcText: text });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text:
              `🔗 <b>Broadcast Link (Step 2/2 — Optional)</b>\n\n` +
              `Agar is message ke neeche koi <b>Link</b> bhejna hai to link send karein:\n` +
              `• Seedha link: <code>https://t.me/yourchannel</code>\n` +
              `• Ya button naam ke saath: <code>Join Channel | https://t.me/yourchannel</code>\n\n` +
              `Agar link nahi dena hai to neeche <b>Skip Link</b> dabayein:`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: '⏭️ Skip Link (Sirf Text Bhejein)', callback_data: 'adm_bc_send_nolink' }],
                [{ text: '❌ Cancel', callback_data: 'adm_cancel' }],
              ],
            },
          });
        } else if (state.action === 'adm_bc_link') {
          let label = 'Open Link';
          let rawUrl = text;

          if (text.includes('|')) {
            const parts = text.split('|').map((s) => s.trim());
            if (parts.length >= 2 && parts[1]) {
              label = parts[0] || 'Open Link';
              rawUrl = parts[1];
            }
          }

          if (!/^https?:\/\//i.test(rawUrl)) {
            if (/^(t\.me\/|www\.)/i.test(rawUrl) || /\.[a-z]{2,}/i.test(rawUrl)) {
              rawUrl = 'https://' + rawUrl;
            }
          }

          if (!/^https?:\/\/\S+\.\S+/i.test(rawUrl)) {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: '⚠️ Ye valid link nahi lag raha. Sahi link bhejein (jaise <code>https://t.me/yourchannel</code>) ya neeche <b>Skip Link</b> dabayein:',
              parse_mode: 'HTML',
              reply_markup: {
                inline_keyboard: [
                  [{ text: '⏭️ Skip Link (Sirf Text Bhejein)', callback_data: 'adm_bc_send_nolink' }],
                  [{ text: '❌ Cancel', callback_data: 'adm_cancel' }],
                ],
              },
            });
            return res.status(200).send('OK');
          }

          await db(`states/${ADMIN_ID}`, 'DELETE');
          await tg('sendMessage', { chat_id: ADMIN_ID, text: '⏳ Broadcast link ke saath bheja ja raha hai...' });
          await runBroadcast(state.bcText, label, rawUrl);
        } else if (state.action === 'adm_set_upi') {
          await db('settings/upi', 'PUT', text);
          await db(`states/${ADMIN_ID}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `✅ UPI ID update ho gayi: <code>${esc(text)}</code>`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [[{ text: '⚙️ Back to Admin Panel', callback_data: 'adm_home' }]],
            },
          });
        } else if (state.action === 'adm_set_user') {
          const clean = text.startsWith('@') ? text : '@' + text;
          await db('settings/username', 'PUT', clean);
          await db(`states/${ADMIN_ID}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `✅ Delivery Username save ho gaya: ${esc(clean)}`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [[{ text: '⚙️ Back to Admin Panel', callback_data: 'adm_home' }]],
            },
          });
        } else if (state.action === 'adm_set_welcome') {
          await db('settings/welcomeMsg', 'PUT', text);
          await db(`states/${ADMIN_ID}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '✅ Welcome message update ho gaya!',
            reply_markup: {
              inline_keyboard: [[{ text: '⚙️ Back to Admin Panel', callback_data: 'adm_home' }]],
            },
          });
        } else if (state.action === 'adm_add_app_name') {
          await db(`states/${ADMIN_ID}`, 'PUT', { action: 'adm_add_app_price', name: text });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `💰 <b>Step 2/3:</b> <b>${esc(text)}</b> ka <b>Price</b> bhejein (sirf number, jaise 499):`,
            parse_mode: 'HTML',
            reply_markup: CANCEL_KB,
          });
        } else if (state.action === 'adm_add_app_price') {
          const cleanPrice = text.replace(/[^\d.]/g, '') || text;
          await db(`states/${ADMIN_ID}`, 'PUT', {
            action: 'adm_add_app_desc',
            name: state.name,
            price: cleanPrice,
          });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `📝 <b>Step 3/3:</b> <b>${esc(state.name)}</b> (₹${esc(cleanPrice)}) ki <b>Details</b> likhkar bhejein:`,
            parse_mode: 'HTML',
            reply_markup: CANCEL_KB,
          });
        } else if (state.action === 'adm_add_app_desc') {
          const id = 'app' + Date.now().toString().slice(-4);
          await db(`products/${id}`, 'PUT', {
            name: state.name,
            price: state.price,
            desc: text,
          });
          await db(`states/${ADMIN_ID}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `✅ <b>Naya App Add Ho Gaya!</b>\n\n📱 ${esc(state.name)}\n💰 ₹${esc(state.price)}\n📝 ${esc(text)}`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: '➕ Ek aur App Add Karein', callback_data: 'adm_add_app' }],
                [{ text: '⚙️ Admin Panel', callback_data: 'adm_home' }],
              ],
            },
          });
        } else if (state.action === 'adm_edit_price') {
          const cleanPrice = text.replace(/[^\d.]/g, '') || text;
          await db(`products/${state.productId}`, 'PATCH', { price: cleanPrice });
          await db(`states/${ADMIN_ID}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `✅ Price update ho gaya: <b>₹${esc(cleanPrice)}</b>`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [[{ text: '⚙️ Admin Panel', callback_data: 'adm_home' }]],
            },
          });
        } else if (state.action === 'adm_edit_desc') {
          await db(`products/${state.productId}`, 'PATCH', { desc: text });
          await db(`states/${ADMIN_ID}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '✅ App ki details update ho gayi hain.',
            reply_markup: {
              inline_keyboard: [[{ text: '⚙️ Admin Panel', callback_data: 'adm_home' }]],
            },
          });
        } else if (state.action === 'adm_add_qa_q') {
          await db(`states/${ADMIN_ID}`, 'PUT', { action: 'adm_add_qa_a', q: text });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `💬 <b>Step 2/2 — Answer Bhejein:</b>\n\nQuestion: <i>${esc(text)}</i>\n\nAb iska exact <b>Answer</b> likhkar bhejein:`,
            parse_mode: 'HTML',
            reply_markup: CANCEL_KB,
          });
        } else if (state.action === 'adm_add_qa_a') {
          const id = 'qa' + Date.now().toString().slice(-4);
          await db(`qas/${id}`, 'PUT', { q: state.q, a: text });
          await db(`states/${ADMIN_ID}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `🧠 <b>Question &amp; Answer Save Ho Gaya!</b>\n\n❓ ${esc(state.q)}\n💬 ${esc(text)}`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: '➕ Add Another Question', callback_data: 'adm_add_qa' }],
                [{ text: '⚙️ Admin Panel', callback_data: 'adm_home' }],
              ],
            },
          });
        } else if (state.action === 'adm_edit_qa_a') {
          await db(`qas/${state.qaId}`, 'PATCH', { a: text });
          await db(`states/${ADMIN_ID}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '✅ Answer update ho gaya!',
            reply_markup: {
              inline_keyboard: [[{ text: '📋 All Questions List', callback_data: 'adm_list_qas' }]],
            },
          });
        } else if (state.action === 'adm_check_code') {
          const searchCode = text.toUpperCase();
          const orders = (await db('orders')) || {};
          const found = Object.values(orders).find(
            (o) => o && o.verifyCode && o.verifyCode.toUpperCase() === searchCode
          );
          await db(`states/${ADMIN_ID}`, 'DELETE');

          if (!found) {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: `❌ Code <code>${esc(searchCode)}</code> ka koi record nahi mila (Fake ya galat code hai).`,
              parse_mode: 'HTML',
              reply_markup: {
                inline_keyboard: [[{ text: '⚙️ Admin Panel', callback_data: 'adm_home' }]],
              },
            });
          } else {
            const isDelivered = found.status === 'delivered';
            const kb = [];
            if (!isDelivered) {
              kb.push([{ text: '✅ Mark as Delivered', callback_data: `delivered_${found.orderId}` }]);
            }
            kb.push([{ text: '⚙️ Admin Panel', callback_data: 'adm_home' }]);

            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text:
                `${isDelivered ? '⚠️ <b>YE CODE PEHLE DELIVER HO CHUKA HAI!</b>' : '✅ <b>Secret Code 100% Verified Hai!</b>'}\n\n` +
                `🔐 <b>Code:</b> <code>${esc(found.verifyCode)}</code>\n` +
                `👤 <b>Customer:</b> ${esc(found.fullName)} (${esc(found.userName)})\n` +
                `📱 <b>Package:</b> ${esc(found.productName)} (₹${esc(found.price)})\n` +
                `🔢 <b>UTR:</b> <code>${esc(found.utr)}</code>`,
              parse_mode: 'HTML',
              reply_markup: { inline_keyboard: kb },
            });
          }
        }

        return res.status(200).send('OK');
      }

      // --- CUSTOMER PAYMENT PROOF (STRICT 12-DIGIT UTR + SCREENSHOT) ---
      if (state && state.action === 'awaiting_payment') {
        const pendingOrders = await getPendingOrders();
        const alreadyPending = pendingOrders.find((o) => String(o.userId) === chatId);
        if (alreadyPending) {
          await db(`states/${chatId}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: chatId,
            text: `⏳ Aapki ek request (#${esc(alreadyPending.reqNo)}) pehle se pending hai. Jab tak wo verify nahi hoti, nayi request nahi bhej sakte.`,
            parse_mode: 'HTML',
          });
          return res.status(200).send('OK');
        }

        let photoId = state.photoId || '';
        let utr = state.utr || '';
        let gotNewPhoto = false;
        let badUtrAttempt = false;

        if (msg.photo && msg.photo.length > 0) {
          photoId = msg.photo[msg.photo.length - 1].file_id;
          gotNewPhoto = true;
          if (msg.caption && msg.caption.trim()) {
            const validCapUtr = extract12DigitUTR(msg.caption);
            if (validCapUtr) {
              utr = validCapUtr;
            } else {
              badUtrAttempt = true;
            }
          }
        } else if (text) {
          const validTextUtr = extract12DigitUTR(text);
          if (validTextUtr) {
            utr = validTextUtr;
          } else {
            badUtrAttempt = true;
          }
        }

        if (badUtrAttempt && !utr) {
          if (gotNewPhoto) {
            await db(`states/${chatId}`, 'PATCH', { photoId });
          }
          await tg('sendMessage', {
            chat_id: chatId,
            text:
              `${gotNewPhoto ? '📸 <b>Screenshot mil gaya hai!</b>\n\n' : ''}` +
              `❌ <b>Wrong UTR Number!</b>\n\n` +
              `UTR number hamesha <b>12 digits</b> (12 anko) ka hota hai.\n` +
              `Please apne UPI app (PhonePe / GPay / Paytm) ki <b>Payment History</b> me jakar sahi <b>12-digit UTR / Ref Number</b> nikal kar bhejein.`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: '❌ Cancel Payment', callback_data: 'cancel_pay' }],
              ],
            },
          });
          return res.status(200).send('OK');
        }

        if (photoId && !utr) {
          await db(`states/${chatId}`, 'PATCH', { photoId });
          await tg('sendMessage', {
            chat_id: chatId,
            text:
              `📸 <b>Payment Screenshot mil gaya hai!</b>\n\n` +
              `Ab please apne UPI app ki <b>Payment History</b> se is payment ka exact <b>12-digit UTR Number</b> likhkar bhejein.`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [[{ text: '❌ Cancel Payment', callback_data: 'cancel_pay' }]],
            },
          });
          return res.status(200).send('OK');
        }

        if (!photoId && utr) {
          await db(`states/${chatId}`, 'PATCH', { utr });
          await tg('sendMessage', {
            chat_id: chatId,
            text:
              `✅ <b>12-digit UTR Number mil gaya:</b> <code>${esc(utr)}</code>\n\n` +
              `Ab please isi payment ka <b>Screenshot (Photo)</b> bhi yahin bhejein.`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [[{ text: '❌ Cancel Payment', callback_data: 'cancel_pay' }]],
            },
          });
          return res.status(200).send('OK');
        }

        if (photoId && utr) {
          const [p, prevCounter, allOrders] = await Promise.all([
            db(`products/${state.productId}`),
            db('settings/reqCounter'),
            db('orders'),
          ]);

          const reqNo = (Number(prevCounter) || 0) + 1;
          await db('settings/reqCounter', 'PUT', reqNo);

          const existingArr = Object.values(allOrders || {}).filter(Boolean);
          const duplicateUtr = existingArr.some(
            (o) => o.utr && String(o.utr).trim() === utr && o.status !== 'rejected'
          );

          const orderId = 'ORD' + Date.now().toString().slice(-5);
          const orderData = {
            orderId,
            reqNo,
            userId: chatId,
            fullName,
            userName,
            productId: state.productId,
            productName: p ? p.name : state.productId,
            price: p ? p.price : 'N/A',
            utr,
            photoId,
            duplicateUtr,
            status: 'pending',
            verifyCode: '',
            createdAt: getISTTimeStr(),
            dateStr: getISTDateStr(),
          };

          await db(`orders/${orderId}`, 'PUT', orderData);
          await db(`states/${chatId}`, 'DELETE');

          await tg('sendMessage', {
            chat_id: chatId,
            text:
              `✅ <b>Request #${reqNo} Submit Ho Gayi Hai!</b>\n\n` +
              `Admin aapka payment verify kar rahe hain. Approve hote hi aapko turant yahin par <b>Secret Code</b> aur <b>Admin Username</b> mil jayega.`,
            parse_mode: 'HTML',
          });

          await sendOrderReviewToAdmin(orderData);
          return res.status(200).send('OK');
        }

        await tg('sendMessage', {
          chat_id: chatId,
          text: 'Please payment ka <b>Screenshot</b> aur <b>12-digit UTR Number</b> dono bhejein.',
          parse_mode: 'HTML',
        });
        return res.status(200).send('OK');
      }

      // --- AI AUTO-REPLY + DIRECT BUY GUIDE (NO REPEAT DOUBT BUTTON) ---
      if (text) {
        const aiEnabled = await db('settings/aiEnabled');
        if (aiEnabled === false) {
          return res.status(200).send('OK');
        }
        const [products, qas] = await Promise.all([db('products'), db('qas')]);
        const reply = await getSmartReply(text, products, qas);
        const fullReply =
          `${reply}\n\n` +
          `👉 Buy karne ke liye neeche button par click karein ya /start dabakar "Available Apps Dekhein" me jayein.`;

        await tg('sendMessage', {
          chat_id: chatId,
          text: fullReply,
          reply_markup: {
            inline_keyboard: [
              [{ text: '🛒 Buy Now / Available Apps Dekhein', callback_data: 'list_products' }],
            ],
          },
        });
      }
    }
  } catch (err) {
    console.error(err);
  }

  return res.status(200).send('OK');
};
