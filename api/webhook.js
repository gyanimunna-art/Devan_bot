const BOT_TOKEN = (process.env.BOT_TOKEN || '').trim();
const ADMIN_ID = String(process.env.ADMIN_ID || '').trim();
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const FIREBASE_URL = (process.env.FIREBASE_URL || '').trim().replace(/\/$/, '');

function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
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

function normalizeText(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function localFallbackReply(question, products, qas) {
  const normQ = normalizeText(question);
  const qaList = Object.values(qas || {}).filter(Boolean);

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

    if (score >= 0.5 && score > bestScore) {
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
    return 'Hello bhai! Batayein main aapki kya help kar sakta hoon? Available apps aur price dekhne ke liye /start dabayein ya apna sawal yahin puchein.';
  }

  if (/(price|rate|kitne|kitna|cost|app|apk|buy|kharid|list|package)/i.test(normQ)) {
    const active = Object.values(products || {}).filter(Boolean);
    if (active.length > 0) {
      const list = active.map((p) => `• ${p.name} - ₹${p.price}`).join('\n');
      return `Abhi ye apps available hain:\n\n${list}\n\nKharidne ke liye /start dabakar "Available Apps Dekhein" par click karein!`;
    }
  }

  return 'Ji bhai, aap apna sawal thoda detail me batayein ya /start dabakar hamare available apps dekh sakte hain!';
}

async function callGemini(question, products, qas) {
  if (!GEMINI_API_KEY) {
    return { ok: false, error: 'GEMINI_API_KEY Vercel me set nahi hai.' };
  }

  const activeProducts = Object.values(products || {})
    .filter(Boolean)
    .map((p) => `- ${p.name} | Price: ₹${p.price} | Details: ${p.desc}`)
    .join('\n') || 'Abhi koi app ya package listed nahi hai.';

  const qaText = Object.values(qas || {})
    .filter(Boolean)
    .map((q, i) => `${i + 1}. Saved Question/Topic: ${q.q}\n   Fixed Answer: ${q.a}`)
    .join('\n\n') || 'Koi Q&A saved nahi hai.';

  const prompt = `Tum ek APK, App aur Setup selling store ke smart customer support assistant ho.

IMPORTANT RULES:
1. Hamesha natural Hinglish (English letters me Hindi) me short, friendly aur clear reply do. Devanagari Hindi script use mat karo. Agar customer pure English ya Bangla me puche, to usi language me reply do.
2. Agar customer "Hello", "Hi", "Hey", "Bhai" jaisa greeting bheje, to friendly welcome reply do aur pucho ki unhe kis app ki jankari chahiye.
3. SMART INTENT MATCHING (Sabse Zaroori): Neeche "Saved Q&A" diye gaye hain. Pehle samjho ki customer asliyat me kya puchna chah raha hai. Chahe customer alag shabd ya alag style use kare (jaise "kya ye real he", "real hai ya fake", "trust kaise karu" — ya "app kaise milega", "bhai mujhe app kaise doge"), agar uska matlab kisi Saved Q&A se match karta hai, to us Saved Q&A ka exact Fixed Answer hi reply karo. Apni taraf se alag answer mat banao.
4. Agar customer ka sawal kisi Saved Q&A se match nahi hota, to neeche diye "Available Apps" aur "Order Process" ke hisaab se sahi jawab do.
5. Agar customer buy karna chahe, to bolo ki /start dabakar "Available Apps Dekhein" par click kare.

Saved Q&A (Priority #1):
${qaText}

Available Apps / Packages:
${activeProducts}

Order Process: Customer app select karke UPI par payment karta hai, phir screenshot aur UTR bhejta hai. Admin verify karke approve karta hai aur customer ko ek secret code + Admin ka username milta hai. Wo secret code Admin ko bhejne par app aur setup mil jata hai.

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
        4000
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
      lastError = `${model}: ${e.name === 'AbortError' ? 'Timeout (Slow server)' : e.message}`;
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
  const prodCount = Object.values(products || {}).filter(Boolean).length;
  const qaCount = Object.values(qas || {}).filter(Boolean).length;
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
      `Aap yahan jitne chahein utne sawal-jawab add kar sakte hain. Customer alag tarike se bhi puchega to AI khud samajh kar aapka saved answer de dega:`,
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
    text: `📋 <b>All Saved Questions List (${list.length})</b>\n\n${summary}\n\n<i>Kisi question ka answer edit ya delete karne ke liye neeche uske button par tap karein:</i>`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: keyboard },
  });
}

async function sendOrderReviewToAdmin(order) {
  const dupWarn = order.duplicateUtr
    ? `\n⚠️ <b>ALERT: Ye UTR pehle bhi use ho chuka hai! Dhyan se check karein!</b>\n`
    : '';

  const statusNote =
    order.status === 'approved_wait_code'
      ? `\n✅ <i>Ye request Approved hai — ab neeche "Send Code" dabakar code bhejein.</i>`
      : `\nScreenshot, Username aur UTR check karke neeche se Approve ya Reject karein:`;

  const caption =
    `🧾 <b>Payment Request #${esc(order.reqNo || '')}</b>\n\n` +
    `🆔 <b>Order ID:</b> <code>${esc(order.orderId)}</code>\n` +
    `👤 <b>Name:</b> ${esc(order.fullName || 'Customer')}\n` +
    `🔗 <b>Username:</b> ${esc(order.userName || 'No Username')}\n` +
    `🆔 <b>User ID:</b> <code>${esc(order.userId)}</code>\n` +
    `📱 <b>App / Package:</b> ${esc(order.productName)}\n` +
    `💰 <b>Amount:</b> ₹${esc(order.price)}\n` +
    `🔢 <b>UTR Number:</b> <code>${esc(order.utr)}</code>\n` +
    `🕒 <b>Time:</b> ${esc(order.createdAt || 'N/A')}` +
    dupWarn +
    statusNote;

  const buttons =
    order.status === 'approved_wait_code'
      ? {
          inline_keyboard: [
            [{ text: '🔑 Send Code', callback_data: `sendcode_${order.orderId}` }],
            [{ text: '❌ Reject Request', callback_data: `reject_${order.orderId}` }],
          ],
        }
      : {
          inline_keyboard: [
            [
              { text: '✅ Approve', callback_data: `approve_${order.orderId}` },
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

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(200).send('APK Selling Bot is Live!');
  }

  try {
    const update = req.body;

    // 1. BUTTON CLICKS (CALLBACK QUERIES)
    if (update.callback_query) {
      const cb = update.callback_query;
      const chatId = String(cb.message.chat.id);
      const msgId = cb.message.message_id;
      const data = cb.data;
      const isAdmin = chatId === ADMIN_ID;

      await tg('answerCallbackQuery', { callback_query_id: cb.id });

      // --- ADMIN PANEL CONTROLS ---
      if (isAdmin && data.startsWith('adm_')) {
        if (data === 'adm_home' || data === 'adm_cancel') {
          await db(`states/${ADMIN_ID}`, 'DELETE');
          await sendAdminPanel();
        } else if (data === 'adm_test_ai') {
          const [products, qas] = await Promise.all([db('products'), db('qas')]);
          const test = await callGemini('Hello', products, qas);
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
                `❌ <b>Gemini AI Error Mila Hai:</b>\n\n` +
                `<code>${esc(test.error)}</code>\n\n` +
                `👉 Vercel → Settings → Environment Variables me <b>GEMINI_API_KEY</b> check/update karke <b>Redeploy</b> karein.\n` +
                `<i>(Tab tak smart backup system aapke saved Q&amp;A aur Hello ka jawab khud deta rahega.)</i>`,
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
            text: '🗑️ App aur uska price delete ho gaya hai.',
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
            text: '👤 Apna <b>Telegram Username</b> bhejein (jaise <code>@yourname</code>).\nApprove aur Send Code karne par customer ko yahi username jayega:',
            parse_mode: 'HTML',
            reply_markup: CANCEL_KB,
          });
        } else if (data === 'adm_set_welcome') {
          await db(`states/${ADMIN_ID}`, 'PUT', { action: 'adm_set_welcome' });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '✏️ Naya <b>Welcome Message</b> likhkar bhejein jo customer ko /start dabane par dikhega:',
            parse_mode: 'HTML',
            reply_markup: CANCEL_KB,
          });
        } else if (data === 'adm_toggle_store') {
          const curr = await db('settings/storeOpen');
          const next = curr === false ? true : false;
          await db('settings/storeOpen', 'PUT', next);
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: next
              ? '🟢 <b>Store ON ho gaya hai!</b> Ab customers payment kar sakte hain.'
              : '🔴 <b>Store OFF ho gaya hai!</b> Abhi naye orders pause kar diye gaye hain.',
            parse_mode: 'HTML',
          });
          await sendAdminPanel();
        } else if (data === 'adm_toggle_ai') {
          const curr = await db('settings/aiEnabled');
          const next = curr === false ? true : false;
          await db('settings/aiEnabled', 'PUT', next);
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: next
              ? '🤖 <b>AI Auto-Reply ON ho gaya hai!</b>'
              : '🤖 <b>AI Auto-Reply OFF kar diya gaya hai.</b>',
            parse_mode: 'HTML',
          });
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
              `• Total Approved Orders: <b>${approved.length}</b>\n` +
              `• Total Earnings: <b>₹${totalRev}</b>\n\n` +
              `⏳ Pending Requests: <b>${pendingCnt}</b>\n` +
              `❌ Rejected Requests: <b>${rejectedCnt}</b>`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [[{ text: '🔙 Back to Admin Panel', callback_data: 'adm_home' }]],
            },
          });
        } else if (data === 'adm_check_code') {
          await db(`states/${ADMIN_ID}`, 'PUT', { action: 'adm_check_code' });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '🔍 Customer ne jo <b>Secret Code</b> bheja hai wo yahan bhejein (jaise <code>SEC-8K4M2P</code>):',
            parse_mode: 'HTML',
            reply_markup: CANCEL_KB,
          });
        } else if (data === 'adm_pending') {
          const pending = await getPendingOrders();
          if (pending.length === 0) {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: '✅ Abhi koi bhi pending payment request nahi hai.',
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
          if (!order) {
            await tg('sendMessage', { chat_id: ADMIN_ID, text: 'Ye request nahi mili.' });
          } else if (order.status === 'pending' || order.status === 'approved_wait_code') {
            await sendOrderReviewToAdmin(order);
          } else {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: `ℹ️ Request #${esc(order.reqNo)} already processed hai (Status: <b>${esc(order.status)}</b>${order.verifyCode ? `, Code: <code>${esc(order.verifyCode)}</code>` : ''}).`,
              parse_mode: 'HTML',
            });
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
                const badge = o.status === 'delivered' ? '✅ Delivered' : '⏳ Pending Delivery';
                return (
                  `🔑 <code>${esc(o.verifyCode)}</code> (${badge})\n` +
                  `   👤 ${esc(o.userName)} | 📱 ${esc(o.productName)} (₹${esc(o.price)})\n` +
                  `   🔢 UTR: <code>${esc(o.utr)}</code>`
                );
              })
              .join('\n\n');

            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: `🔑 <b>Sent Secret Codes List:</b>\n\n${list}`,
              parse_mode: 'HTML',
              reply_markup: {
                inline_keyboard: [
                  [{ text: '🔍 Verify Any Code', callback_data: 'adm_check_code' }],
                  [{ text: '🔙 Back to Admin Panel', callback_data: 'adm_home' }],
                ],
              },
            });
          }
        }

        return res.status(200).send('OK');
      }

      // --- STEP 1: APPROVE REQUEST -> SHOW "SEND CODE" BUTTON ---
      if (isAdmin && data.startsWith('approve_')) {
        const orderId = data.replace('approve_', '');
        const order = await db(`orders/${orderId}`);

        if (!order || order.status !== 'pending') {
          await tg('sendMessage', { chat_id: ADMIN_ID, text: 'Ye request pehle hi process ho chuki hai.' });
        } else {
          await db(`orders/${orderId}`, 'PATCH', { status: 'approved_wait_code' });

          await tg('editMessageReplyMarkup', {
            chat_id: ADMIN_ID,
            message_id: msgId,
            reply_markup: {
              inline_keyboard: [
                [{ text: '🔑 Send Code', callback_data: `sendcode_${orderId}` }],
                [{ text: '❌ Reject Request', callback_data: `reject_${orderId}` }],
              ],
            },
          });

          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text:
              `✅ <b>Request #${esc(order.reqNo)} Approved!</b>\n` +
              `👤 Customer: ${esc(order.userName)}\n\n` +
              `Ab neeche <b>🔑 Send Code</b> button par tap karein taaki customer ko aapka username aur secret code mil jaye:`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: '🔑 Send Code', callback_data: `sendcode_${orderId}` }],
              ],
            },
          });
        }
        return res.status(200).send('OK');
      }

      // --- STEP 2: SEND CODE -> GENERATE SECRET CODE & DROP USERNAME ---
      if (isAdmin && data.startsWith('sendcode_')) {
        const orderId = data.replace('sendcode_', '');
        const [order, adminUsername] = await Promise.all([
          db(`orders/${orderId}`),
          db('settings/username'),
        ]);

        if (!order || order.status !== 'approved_wait_code') {
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: 'Is order ka code pehle hi bheja ja chuka hai ya ye reject ho gaya hai.',
          });
        } else if (!adminUsername) {
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '⚠️ Pehle apna Telegram Username set karein, phir dobara <b>🔑 Send Code</b> dabayein!',
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [[{ text: '👤 Set Username Now', callback_data: 'adm_set_user' }]],
            },
          });
        } else {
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
              `✅ <b>Aapka Payment Approve Ho Gaya Hai!</b>\n\n` +
              `📱 <b>Package:</b> ${esc(order.productName)} (₹${esc(order.price)})\n` +
              `🔐 <b>Aapka Secret Code:</b> <code>${esc(code)}</code>\n` +
              `👤 <b>Admin Username:</b> @${esc(cleanUser)}\n\n` +
              `👉 Upar diya gaya <b>Secret Code</b> copy karein aur seedha @${esc(cleanUser)} par bhej dein. Code bhejte hi aapko aapka app aur setup mil jayega!`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: `💬 @${cleanUser} ko Secret Code Bhejein`, url: `https://t.me/${cleanUser}` }],
              ],
            },
          });

          await tg('editMessageReplyMarkup', {
            chat_id: ADMIN_ID,
            message_id: msgId,
            reply_markup: { inline_keyboard: [] },
          });

          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text:
              `🚀 <b>Secret Code Customer ko Bhej Diya Gaya!</b>\n\n` +
              `🧾 Request: #${esc(order.reqNo)} (<code>${esc(orderId)}</code>)\n` +
              `👤 Customer: ${esc(order.fullName)} (${esc(order.userName)})\n` +
              `📱 Package: ${esc(order.productName)} (₹${esc(order.price)})\n` +
              `🔢 UTR: <code>${esc(order.utr)}</code>\n` +
              `🔐 <b>Sent Secret Code:</b> <code>${esc(code)}</code>\n\n` +
              `Jab ye customer aapko DM me <code>${esc(code)}</code> bheje, to app dene ke baad neeche "Mark Delivered" daba dein:`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: '✅ Mark as Delivered', callback_data: `delivered_${orderId}` }],
                [{ text: '⚙️ Admin Panel', callback_data: 'adm_home' }],
              ],
            },
          });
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
            text: `✅ Code <code>${esc(order.verifyCode)}</code> (${esc(order.userName)}) ko <b>Delivered</b> mark kar diya gaya hai. Ab ye code dobara use nahi ho sakta.`,
            parse_mode: 'HTML',
          });
        }
        return res.status(200).send('OK');
      }

      // --- REJECT REQUEST ---
      if (isAdmin && data.startsWith('reject_')) {
        const orderId = data.replace('reject_', '');
        const order = await db(`orders/${orderId}`);

        if (order && (order.status === 'pending' || order.status === 'approved_wait_code')) {
          await db(`orders/${orderId}`, 'PATCH', { status: 'rejected' });
          await tg('sendMessage', {
            chat_id: order.userId,
            text: '❌ Aapki payment request reject kar di gayi hai (payment verify nahi ho saka). Please sahi screenshot aur UTR check karke dobara try karein.',
          });
          await tg('editMessageReplyMarkup', {
            chat_id: ADMIN_ID,
            message_id: msgId,
            reply_markup: { inline_keyboard: [] },
          });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `❌ Request #${esc(order.reqNo)} (<code>${esc(orderId)}</code>) reject kar di gayi.`,
            parse_mode: 'HTML',
          });
        }
        return res.status(200).send('OK');
      }

      // --- CUSTOMER BUTTONS ---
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
            text: 'Abhi koi app ya package listed nahi hai. Please thodi der baad check karein.',
          });
        } else {
          const buttons = available.map(([id, p]) => [
            { text: `📱 ${p.name} - ₹${p.price}`, callback_data: `view_${id}` },
          ]);
          await tg('sendMessage', {
            chat_id: chatId,
            text: 'Neeche available Apps aur Setup packages ki list hai. Details dekhne ke liye select karein:',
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
              `📱 <b>${esc(p.name)}</b>\n\n` +
              `💰 <b>Price:</b> ₹${esc(p.price)}\n` +
              `📝 <b>Details:</b> ${esc(p.desc)}`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: `💳 Buy Now (₹${p.price})`, callback_data: `buy_${id}` }],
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
              `⏳ <b>Aapki ek payment request (#${esc(alreadyPending.reqNo)}) pehle se pending hai!</b>\n\n` +
              `Jab tak Admin use Approve ya Reject nahi kar dete, aap nayi request nahi bhej sakte. Please thoda wait karein.`,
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
          const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=350x350&data=${encodeURIComponent(upiLink)}`;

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
              `💳 <b>Payment Details</b>\n\n` +
              `📱 <b>App / Package:</b> ${esc(p.name)}\n` +
              `💰 <b>Amount:</b> ₹${esc(p.price)}\n` +
              `🏦 <b>UPI ID:</b> <code>${esc(s.upi)}</code>\n\n` +
              `Upar diye QR code par ₹${esc(p.price)} pay karein.\n` +
              `Payment ke baad yahin par <b>Payment Screenshot</b> bhejein aur saath me <b>12-digit UTR Number</b> likhein.`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [[{ text: '❌ Cancel Payment', callback_data: 'cancel_pay' }]],
            },
          });
        }
      } else if (data === 'cancel_pay') {
        await db(`states/${chatId}`, 'DELETE');
        await tg('sendMessage', {
          chat_id: chatId,
          text: 'Payment process cancel kar diya gaya hai. Dobara dekhne ke liye /start dabayein.',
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

      // --- /admin command ---
      if (isAdmin && text === '/admin') {
        await db(`states/${ADMIN_ID}`, 'DELETE');
        await sendAdminPanel();
        return res.status(200).send('OK');
      }

      // --- /start command ---
      if (text === '/start') {
        await db(`states/${chatId}`, 'DELETE');
        const customWelcome = await db('settings/welcomeMsg');
        const welcomeText =
          customWelcome ||
          'Hello! Hamare Store me aapka swagat hai.\n\nNeeche button dabakar available Apps & Setup packages dekhein, ya koi bhi sawal seedha yahan likhkar puchein:';

        const startButtons = [[{ text: '📱 Available Apps Dekhein', callback_data: 'list_products' }]];
        if (isAdmin) {
          startButtons.push([{ text: '⚙️ Open Admin Panel', callback_data: 'adm_home' }]);
        }
        await tg('sendMessage', {
          chat_id: chatId,
          text: welcomeText,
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

        if (state.action === 'adm_set_upi') {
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
                [{ text: '📱 Apps Manager', callback_data: 'adm_apps' }],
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
              inline_keyboard: [
                [{ text: '📱 Back to Apps', callback_data: 'adm_apps' }],
                [{ text: '⚙️ Admin Panel', callback_data: 'adm_home' }],
              ],
            },
          });
        } else if (state.action === 'adm_edit_desc') {
          await db(`products/${state.productId}`, 'PATCH', { desc: text });
          await db(`states/${ADMIN_ID}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '✅ App ki details update ho gayi hain.',
            reply_markup: {
              inline_keyboard: [
                [{ text: '📱 Back to Apps', callback_data: 'adm_apps' }],
                [{ text: '⚙️ Admin Panel', callback_data: 'adm_home' }],
              ],
            },
          });
        } else if (state.action === 'adm_add_qa_q') {
          await db(`states/${ADMIN_ID}`, 'PUT', { action: 'adm_add_qa_a', q: text });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `💬 <b>Step 2/2 — Answer Bhejein:</b>\n\nQuestion: <i>${esc(text)}</i>\n\nAb iska exact <b>Answer</b> likhkar bhejein jo AI customer ko reply karega:`,
            parse_mode: 'HTML',
            reply_markup: CANCEL_KB,
          });
        } else if (state.action === 'adm_add_qa_a') {
          const id = 'qa' + Date.now().toString().slice(-4);
          await db(`qas/${id}`, 'PUT', { q: state.q, a: text });
          await db(`states/${ADMIN_ID}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `🧠 <b>Question &amp; Answer Save Ho Gaya!</b>\n\n❓ <b>Q:</b> ${esc(state.q)}\n💬 <b>A:</b> ${esc(text)}`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: '➕ Add Another Question', callback_data: 'adm_add_qa' }],
                [{ text: '📋 All Questions List', callback_data: 'adm_list_qas' }],
                [{ text: '⚙️ Admin Panel', callback_data: 'adm_home' }],
              ],
            },
          });
        } else if (state.action === 'adm_edit_qa_a') {
          await db(`qas/${state.qaId}`, 'PATCH', { a: text });
          await db(`states/${ADMIN_ID}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '✅ Answer update ho gaya hai!',
            reply_markup: {
              inline_keyboard: [
                [{ text: '📋 All Questions List', callback_data: 'adm_list_qas' }],
                [{ text: '⚙️ Admin Panel', callback_data: 'adm_home' }],
              ],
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
                inline_keyboard: [
                  [{ text: '🔍 Dusra Code Check Karein', callback_data: 'adm_check_code' }],
                  [{ text: '⚙️ Admin Panel', callback_data: 'adm_home' }],
                ],
              },
            });
          } else {
            const isDelivered = found.status === 'delivered';
            const kb = [];
            if (!isDelivered) {
              kb.push([{ text: '✅ Mark as Delivered', callback_data: `delivered_${found.orderId}` }]);
            }
            kb.push([{ text: '🔍 Dusra Code Check Karein', callback_data: 'adm_check_code' }]);
            kb.push([{ text: '⚙️ Admin Panel', callback_data: 'adm_home' }]);

            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text:
                `${isDelivered ? '⚠️ <b>YE CODE PEHLE DELIVER HO CHUKA HAI!</b>' : '✅ <b>Secret Code 100% Real &amp; Verified Hai!</b>'}\n\n` +
                `🔐 <b>Code:</b> <code>${esc(found.verifyCode)}</code>\n` +
                `👤 <b>Customer:</b> ${esc(found.fullName)} (${esc(found.userName)})\n` +
                `📱 <b>Package:</b> ${esc(found.productName)}\n` +
                `💰 <b>Amount:</b> ₹${esc(found.price)}\n` +
                `🔢 <b>UTR:</b> <code>${esc(found.utr)}</code>\n` +
                `🕒 <b>Approved Time:</b> ${esc(found.approvedAt || 'N/A')}`,
              parse_mode: 'HTML',
              reply_markup: { inline_keyboard: kb },
            });
          }
        }

        return res.status(200).send('OK');
      }

      // --- CUSTOMER PAYMENT PROOF (SCREENSHOT + UTR) ---
      if (state && state.action === 'awaiting_payment') {
        const pendingOrders = await getPendingOrders();
        const alreadyPending = pendingOrders.find((o) => String(o.userId) === chatId);
        if (alreadyPending) {
          await db(`states/${chatId}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: chatId,
            text: `⏳ Aapki ek request (#${esc(alreadyPending.reqNo)}) pehle se pending hai. Jab tak wo approve ya reject na ho, nayi request nahi bhej sakte.`,
            parse_mode: 'HTML',
          });
          return res.status(200).send('OK');
        }

        let photoId = state.photoId || '';
        let utr = state.utr || '';

        if (msg.photo && msg.photo.length > 0) {
          photoId = msg.photo[msg.photo.length - 1].file_id;
          if (msg.caption && msg.caption.trim().length >= 4) {
            utr = msg.caption.trim();
          }
        } else if (text.length >= 4) {
          utr = text;
        }

        if (photoId && !utr) {
          await db(`states/${chatId}`, 'PATCH', { photoId });
          await tg('sendMessage', {
            chat_id: chatId,
            text: '📸 Payment screenshot mil gaya hai!\nAb please isi payment ka <b>12-digit UTR Number</b> likhkar bhejein.',
            parse_mode: 'HTML',
          });
          return res.status(200).send('OK');
        }

        if (!photoId && utr) {
          await db(`states/${chatId}`, 'PATCH', { utr });
          await tg('sendMessage', {
            chat_id: chatId,
            text: `🔢 UTR Number (<code>${esc(utr)}</code>) mil gaya hai!\nAb please payment ka <b>Screenshot (Photo)</b> bhi bhejein.`,
            parse_mode: 'HTML',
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

          const normUtr = utr.trim().toLowerCase();
          const existingArr = Object.values(allOrders || {}).filter(Boolean);
          const duplicateUtr = existingArr.some(
            (o) => o.utr && o.utr.trim().toLowerCase() === normUtr && o.status !== 'rejected'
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
              `✅ <b>Aapki Payment Request (#${reqNo}) Submit Ho Gayi Hai!</b>\n\n` +
              `Admin aapka screenshot aur UTR check kar rahe hain. Approve hote hi aapko yahin par Secret Code aur Admin ka username mil jayega.\n` +
              `<i>(Jab tak ye request verify nahi hoti, please nayi request na bhejein.)</i>`,
            parse_mode: 'HTML',
          });

          const totalPending =
            existingArr.filter((o) => o.status === 'pending' || o.status === 'approved_wait_code')
              .length + 1;

          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text:
              `🔔 <b>New Payment Request Aayi Hai!</b>\n` +
              `📌 <b>Total Pending Requests: ${totalPending}</b>\n\n` +
              `🧾 Request #${reqNo}\n` +
              `👤 Customer: ${esc(fullName)} (${esc(userName)})\n` +
              `📱 Package: ${esc(orderData.productName)} (₹${esc(orderData.price)})\n` +
              `🔢 UTR: <code>${esc(utr)}</code>` +
              (duplicateUtr ? `\n⚠️ <b>WARNING: Duplicate UTR Detected!</b>` : ''),
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: `👀 View Request #${reqNo} (Screenshot & Approve)`, callback_data: `adm_viewreq_${orderId}` }],
                [{ text: `⏳ All Pending Requests (${totalPending})`, callback_data: 'adm_pending' }],
              ],
            },
          });

          return res.status(200).send('OK');
        }

        await tg('sendMessage', {
          chat_id: chatId,
          text: 'Please payment ka <b>Screenshot</b> aur <b>UTR Number</b> dono bhejein.',
          parse_mode: 'HTML',
        });
        return res.status(200).send('OK');
      }

      // --- AI AUTO-REPLY + SMART BACKUP ---
      if (text) {
        const aiEnabled = await db('settings/aiEnabled');
        if (aiEnabled === false) {
          return res.status(200).send('OK');
        }
        const [products, qas] = await Promise.all([db('products'), db('qas')]);
        const reply = await getSmartReply(text, products, qas);
        await tg('sendMessage', { chat_id: chatId, text: reply });
      }
    }
  } catch (err) {
    console.error(err);
  }

  return res.status(200).send('OK');
};
