const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_ID = String(process.env.ADMIN_ID);
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const FIREBASE_URL = (process.env.FIREBASE_URL || '').replace(/\/$/, '');

function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function generateVerifyCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = 'PAY-';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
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
  return res.json();
}

async function askGemini(question, products, qas) {
  const activeProducts = Object.values(products || {})
    .filter(Boolean)
    .map((p) => `- ${p.name} | प्राइस: ₹${p.price} | डिटेल: ${p.desc}`)
    .join('\n') || 'अभी कोई ऐप या पैकेज लिस्ट नहीं है।';

  const qaText = Object.values(qas || {})
    .filter(Boolean)
    .map((q) => `सवाल/नियम: ${q.q}\nजवाब: ${q.a}`)
    .join('\n\n') || 'कोई अतिरिक्त नियम सेव नहीं है।';

  const prompt = `तुम एक APK, ऐप और सेटअप सेलिंग स्टोर के स्मार्ट असिस्टेंट हो।
कस्टमर जिस भाषा में मैसेज करे (हिंदी, हिंग्लिश, बांग्ला या इंग्लिश), उसी भाषा में छोटा, साफ और प्रोफेशनल जवाब दो।

अभी उपलब्ध ऐप्स / पैकेज:
${activeProducts}

स्टोर के नियम और सेव किए गए सवाल-जवाब (इनका सख्ती से पालन करो):
${qaText}

डिलीवरी प्रक्रिया: कस्टमर पेमेंट करके स्क्रीनशॉट और UTR भेजेगा। एडमिन के अप्रूव करते ही कस्टमर को एक वेरिफिकेशन कोड और एडमिन का टेलीग्राम यूजरनेम मिल जाएगा। वह कोड एडमिन को भेजने पर ऐप और पूरा सेटअप मिल जाएगा।
अगर कस्टमर कुछ खरीदना चाहे, तो उसे बताओ कि /start दबाकर "उपलब्ध ऐप्स देखें" बटन पर क्लिक करे।

कस्टमर का सवाल: "${question}"`;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
    }),
  });
  const json = await res.json();
  return (
    json?.candidates?.[0]?.content?.parts?.[0]?.text ||
    'कृपया /start दबाकर उपलब्ध ऐप्स देखें या थोड़ी देर बाद पूछें।'
  );
}

async function sendAdminPanel() {
  const [products, qas, upi, username, orders] = await Promise.all([
    db('products'),
    db('qas'),
    db('settings/upi'),
    db('settings/username'),
    db('orders'),
  ]);

  const prodList = Object.entries(products || {})
    .filter(([, p]) => p)
    .map(([id, p]) => `• <code>${esc(id)}</code> - ${esc(p.name)} (₹${esc(p.price)})`)
    .join('\n') || 'कोई ऐप लिस्ट नहीं है';

  const qaList = Object.entries(qas || {})
    .filter(([, q]) => q)
    .map(([id, q]) => `• <code>${esc(id)}</code> - ${esc(q.q)}`)
    .join('\n') || 'कोई सवाल सेव नहीं';

  const orderArr = Object.values(orders || {}).filter(Boolean);
  const pendingCount = orderArr.filter((o) => o.status === 'pending').length;

  const recentApproved = orderArr
    .filter((o) => o.status === 'approved' && o.verifyCode)
    .slice(-5)
    .reverse()
    .map(
      (o) =>
        `• <code>${esc(o.verifyCode)}</code> | ${esc(o.userName)} | ${esc(o.productName)} (₹${esc(o.price)})`
    )
    .join('\n') || 'अभी कोई कोड जनरेट नहीं हुआ है';

  const text =
    `⚙️ <b>एडमिन कंट्रोल पैनल</b>\n\n` +
    `💳 <b>UPI ID:</b> <code>${esc(upi || 'सेट नहीं है')}</code>\n` +
    `👤 <b>डिलीवरी यूजरनेम:</b> ${esc(username || 'सेट नहीं है')}\n` +
    `⏳ <b>पेंडिंग पेमेंट रिक्वेस्ट:</b> ${pendingCount}\n\n` +
    `📱 <b>लिस्ट किए गए ऐप्स/सेटअप:</b>\n${prodList}\n\n` +
    `🔑 <b>हाल ही में भेजे गए वेरिफिकेशन कोड:</b>\n${recentApproved}\n\n` +
    `🧠 <b>AI के सेव सवाल-जवाब:</b>\n${qaList}\n\n` +
    `<b>एडमिन कमांड्स:</b>\n` +
    `• <code>/upi आपकी@upi</code>\n` +
    `• <code>/username @आपका_यूजरनेम</code>\n` +
    `• <code>/add ऐप_नाम | प्राइस | डिटेल</code>\n` +
    `• <code>/price आईडी नया_प्राइस</code>\n` +
    `• <code>/del आईडी</code>\n` +
    `• <code>/addqa सवाल | जवाब</code>\n` +
    `• <code>/delqa आईडी</code>\n` +
    `• <code>/check कोड</code> (कोड वेरिफाई करने के लिए)`;

  await tg('sendMessage', {
    chat_id: ADMIN_ID,
    text,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [
          { text: `⏳ पेंडिंग रिक्वेस्ट (${pendingCount})`, callback_data: 'admin_pending' },
          { text: '🔑 सभी अप्रूव्ड कोड्स', callback_data: 'admin_codes' },
        ],
      ],
    },
  });
}

async function sendOrderReviewToAdmin(order) {
  const caption =
    `🔔 <b>नया पेमेंट रिक्वेस्ट</b>\n\n` +
    `🆔 <b>ऑर्डर ID:</b> <code>${esc(order.orderId)}</code>\n` +
    `👤 <b>कस्टमर:</b> ${esc(order.userName)} (ID: <code>${esc(order.userId)}</code>)\n` +
    `📱 <b>ऐप/पैकेज:</b> ${esc(order.productName)}\n` +
    `💰 <b>अमाउंट:</b> ₹${esc(order.price)}\n` +
    `🔢 <b>UTR नंबर:</b> <code>${esc(order.utr)}</code>\n\n` +
    `स्क्रीनशॉट और UTR चेक करके नीचे से फैसला करें:`;

  const buttons = {
    inline_keyboard: [
      [
        { text: '✅ अप्रूव करें (कोड भेजें)', callback_data: `approve_${order.orderId}` },
        { text: '❌ रिजेक्ट करें', callback_data: `reject_${order.orderId}` },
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

    // 1. बटन क्लिक (Callback Queries)
    if (update.callback_query) {
      const cb = update.callback_query;
      const chatId = String(cb.message.chat.id);
      const msgId = cb.message.message_id;
      const data = cb.data;

      await tg('answerCallbackQuery', { callback_query_id: cb.id });

      if (data === 'list_products') {
        const products = (await db('products')) || {};
        const available = Object.entries(products).filter(([, p]) => p);

        if (available.length === 0) {
          await tg('sendMessage', {
            chat_id: chatId,
            text: 'अभी कोई ऐप या पैकेज लिस्ट नहीं है। कृपया थोड़ी देर बाद चेक करें।',
          });
        } else {
          const buttons = available.map(([id, p]) => [
            { text: `📱 ${p.name} - ₹${p.price}`, callback_data: `view_${id}` },
          ]);
          await tg('sendMessage', {
            chat_id: chatId,
            text: 'नीचे उपलब्ध ऐप्स और सेटअप पैकेज की लिस्ट है। पूरी जानकारी के लिए चुनें:',
            reply_markup: { inline_keyboard: buttons },
          });
        }
      } else if (data.startsWith('view_')) {
        const id = data.replace('view_', '');
        const p = await db(`products/${id}`);
        if (!p) {
          await tg('sendMessage', { chat_id: chatId, text: 'यह पैकेज अब उपलब्ध नहीं है।' });
        } else {
          await tg('sendMessage', {
            chat_id: chatId,
            text:
              `📱 <b>${esc(p.name)}</b>\n\n` +
              `💰 <b>प्राइस:</b> ₹${esc(p.price)}\n` +
              `📝 <b>डिटेल:</b> ${esc(p.desc)}`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: `💳 अभी खरीदें (₹${p.price})`, callback_data: `buy_${id}` }],
                [{ text: '🔙 सभी ऐप्स देखें', callback_data: 'list_products' }],
              ],
            },
          });
        }
      } else if (data.startsWith('buy_')) {
        const id = data.replace('buy_', '');
        const [p, upi] = await Promise.all([db(`products/${id}`), db('settings/upi')]);

        if (!p) {
          await tg('sendMessage', { chat_id: chatId, text: 'यह पैकेज उपलब्ध नहीं है।' });
        } else if (!upi) {
          await tg('sendMessage', {
            chat_id: chatId,
            text: 'अभी पेमेंट सिस्टम अपडेट हो रहा है, कृपया थोड़ी देर बाद प्रयास करें।',
          });
        } else {
          const upiLink = `upi://pay?pa=${upi}&pn=AppStore&am=${p.price}&cu=INR`;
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
              `💳 <b>पेमेंट डिटेल</b>\n\n` +
              `📱 <b>ऐप/पैकेज:</b> ${esc(p.name)}\n` +
              `💰 <b>अमाउंट:</b> ₹${esc(p.price)}\n` +
              `🏦 <b>UPI ID:</b> <code>${esc(upi)}</code>\n\n` +
              `ऊपर दिए QR कोड पर ₹${esc(p.price)} पेमेंट करें।\n` +
              `पेमेंट के बाद यहीं पर <b>पेमेंट का स्क्रीनशॉट</b> भेजें और साथ में <b>12 अंकों का UTR नंबर</b> लिखें।`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [[{ text: '❌ पेमेंट कैंसल करें', callback_data: 'cancel_pay' }]],
            },
          });
        }
      } else if (data === 'cancel_pay') {
        await db(`states/${chatId}`, 'DELETE');
        await tg('sendMessage', {
          chat_id: chatId,
          text: 'पेमेंट प्रोसेस कैंसल कर दिया गया है। दोबारा देखने के लिए /start दबाएं।',
        });
      } else if (data === 'admin_pending' && chatId === ADMIN_ID) {
        const orders = (await db('orders')) || {};
        const pending = Object.values(orders).filter((o) => o && o.status === 'pending');

        if (pending.length === 0) {
          await tg('sendMessage', { chat_id: ADMIN_ID, text: '✅ अभी कोई भी पेंडिंग पेमेंट रिक्वेस्ट नहीं है।' });
        } else {
          for (const order of pending.slice(-10)) {
            await sendOrderReviewToAdmin(order);
          }
        }
      } else if (data === 'admin_codes' && chatId === ADMIN_ID) {
        const orders = (await db('orders')) || {};
        const approved = Object.values(orders)
          .filter((o) => o && o.status === 'approved' && o.verifyCode)
          .slice(-20)
          .reverse();

        if (approved.length === 0) {
          await tg('sendMessage', { chat_id: ADMIN_ID, text: 'अभी तक कोई कोड जनरेट नहीं हुआ है।' });
        } else {
          const list = approved
            .map(
              (o) =>
                `🔑 <code>${esc(o.verifyCode)}</code>\n   👤 ${esc(o.userName)} | 📱 ${esc(o.productName)} (₹${esc(o.price)})\n   🔢 UTR: <code>${esc(o.utr)}</code>`
            )
            .join('\n\n');

          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `📋 <b>अप्रूव्ड पेमेंट और वेरिफिकेशन कोड लिस्ट:</b>\n\n${list}`,
            parse_mode: 'HTML',
          });
        }
      } else if (data.startsWith('approve_') && chatId === ADMIN_ID) {
        const orderId = data.replace('approve_', '');
        const [order, adminUsername] = await Promise.all([
          db(`orders/${orderId}`),
          db('settings/username'),
        ]);

        if (!order || order.status !== 'pending') {
          await tg('sendMessage', { chat_id: ADMIN_ID, text: 'यह ऑर्डर पहले ही प्रोसेस हो चुका है।' });
        } else if (!adminUsername) {
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '⚠️ पहले अपना यूजरनेम सेट करें ताकि कस्टमर को भेजा जा सके!\nऐसे भेजें: <code>/username @आपका_यूजरनेम</code>\nउसके बाद दोबारा अप्रूव बटन दबाएं।',
            parse_mode: 'HTML',
          });
        } else {
          const code = generateVerifyCode();
          const cleanUser = adminUsername.replace(/^@/, '');
          const approvedTime = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

          await db(`orders/${orderId}`, 'PATCH', {
            status: 'approved',
            verifyCode: code,
            approvedAt: approvedTime,
          });

          // कस्टमर को सिर्फ यूजरनेम और रैंडम कोड भेजना
          await tg('sendMessage', {
            chat_id: order.userId,
            text:
              `✅ <b>आपका पेमेंट अप्रूव हो गया है!</b>\n\n` +
              `📱 <b>पैकेज:</b> ${esc(order.productName)} (₹${esc(order.price)})\n` +
              `🔑 <b>आपका वेरिफिकेशन कोड:</b> <code>${esc(code)}</code>\n` +
              `👤 <b>एडमिन यूजरनेम:</b> @${esc(cleanUser)}\n\n` +
              `अपना ऐप और सेटअप लेने के लिए ऊपर दिया गया कोड कॉपी करें और सीधा @${esc(cleanUser)} को मैसेज करें।`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: `💬 @${cleanUser} को कोड भेजें`, url: `https://t.me/${cleanUser}` }],
              ],
            },
          });

          // एडमिन के पुराने मैसेज से बटन हटाना और कोड कन्फर्म करना
          await tg('editMessageReplyMarkup', {
            chat_id: ADMIN_ID,
            message_id: msgId,
            reply_markup: { inline_keyboard: [] },
          });

          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text:
              `✅ <b>ऑर्डर अप्रूव हो गया!</b>\n\n` +
              `🆔 ऑर्डर ID: <code>${esc(orderId)}</code>\n` +
              `👤 कस्टमर: ${esc(order.userName)}\n` +
              `📱 पैकेज: ${esc(order.productName)} (₹${esc(order.price)})\n` +
              `🔢 UTR: <code>${esc(order.utr)}</code>\n` +
              `🔑 <b>कस्टमर को भेजा गया कोड:</b> <code>${esc(code)}</code>\n\n` +
              `जब यह कस्टमर आपको <code>${esc(code)}</code> भेजे, तो समझ जाइए पेमेंट वेरिफाइड है।`,
            parse_mode: 'HTML',
          });
        }
      } else if (data.startsWith('reject_') && chatId === ADMIN_ID) {
        const orderId = data.replace('reject_', '');
        const order = await db(`orders/${orderId}`);

        if (order && order.status === 'pending') {
          await db(`orders/${orderId}`, 'PATCH', { status: 'rejected' });
          await tg('sendMessage', {
            chat_id: order.userId,
            text: '❌ आपका पेमेंट वेरिफाई नहीं हो सका। कृपया सही स्क्रीनशॉट और UTR नंबर चेक करें और दोबारा प्रयास करें।',
          });
          await tg('editMessageReplyMarkup', {
            chat_id: ADMIN_ID,
            message_id: msgId,
            reply_markup: { inline_keyboard: [] },
          });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `❌ ऑर्डर <code>${esc(orderId)}</code> रिजेक्ट कर दिया गया।`,
            parse_mode: 'HTML',
          });
        }
      }

      return res.status(200).send('OK');
    }

    // 2. टेक्स्ट और फोटो मैसेज
    if (update.message) {
      const msg = update.message;
      const chatId = String(msg.chat.id);
      const text = (msg.text || msg.caption || '').trim();
      const userName = msg.from.username
        ? `@${msg.from.username}`
        : msg.from.first_name || 'Customer';

      // --- एडमिन कमांड्स ---
      if (chatId === ADMIN_ID && text.startsWith('/') && text !== '/start') {
        if (text === '/admin') {
          await sendAdminPanel();
        } else if (text.startsWith('/upi ')) {
          const newUpi = text.replace('/upi ', '').trim();
          await db('settings/upi', 'PUT', newUpi);
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `✅ UPI ID सेट हो गई: <code>${esc(newUpi)}</code>`,
            parse_mode: 'HTML',
          });
        } else if (text.startsWith('/username ')) {
          let newUser = text.replace('/username ', '').trim();
          if (!newUser.startsWith('@')) newUser = '@' + newUser;
          await db('settings/username', 'PUT', newUser);
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `✅ डिलीवरी यूजरनेम सेट हो गया: ${esc(newUser)}\nअप्रूव होने पर कस्टमर को यही यूजरनेम मिलेगा।`,
            parse_mode: 'HTML',
          });
        } else if (text.startsWith('/add ')) {
          const parts = text.replace('/add ', '').split('|').map((s) => s.trim());
          if (parts.length < 3) {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: 'गलत फॉर्मेट! ऐसे लिखें:\n<code>/add ऐप का नाम | प्राइस | डिटेल</code>',
              parse_mode: 'HTML',
            });
          } else {
            const id = 'app' + Date.now().toString().slice(-4);
            await db(`products/${id}`, 'PUT', {
              name: parts[0],
              price: parts[1],
              desc: parts[2],
            });
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: `✅ नया ऐप/सेटअप जुड़ गया!\nID: <code>${esc(id)}</code>\nप्राइस: ₹${esc(parts[1])}`,
              parse_mode: 'HTML',
            });
          }
        } else if (text.startsWith('/price ')) {
          const [, id, newPrice] = text.split(/\s+/);
          if (!id || !newPrice) {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: 'ऐसे लिखें: <code>/price app1234 999</code>',
              parse_mode: 'HTML',
            });
          } else {
            await db(`products/${id}`, 'PATCH', { price: newPrice });
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: `✅ <code>${esc(id)}</code> का नया प्राइस ₹${esc(newPrice)} सेट हो गया।`,
              parse_mode: 'HTML',
            });
          }
        } else if (text.startsWith('/del ')) {
          const id = text.replace('/del ', '').trim();
          await db(`products/${id}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `🗑️ <code>${esc(id)}</code> हटा दिया गया।`,
            parse_mode: 'HTML',
          });
        } else if (text.startsWith('/addqa ')) {
          const parts = text.replace('/addqa ', '').split('|').map((s) => s.trim());
          if (parts.length < 2) {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: 'ऐसे लिखें: <code>/addqa सवाल या नियम | जवाब</code>',
              parse_mode: 'HTML',
            });
          } else {
            const id = 'qa' + Date.now().toString().slice(-4);
            await db(`qas/${id}`, 'PUT', { q: parts[0], a: parts[1] });
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: `🧠 नया नियम AI में सेव हो गया! ID: <code>${esc(id)}</code>`,
              parse_mode: 'HTML',
            });
          }
        } else if (text.startsWith('/delqa ')) {
          const id = text.replace('/delqa ', '').trim();
          await db(`qas/${id}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `🗑️ सवाल <code>${esc(id)}</code> हटा दिया गया।`,
            parse_mode: 'HTML',
          });
        } else if (text.startsWith('/check ')) {
          const searchCode = text.replace('/check ', '').trim().toUpperCase();
          const orders = (await db('orders')) || {};
          const found = Object.values(orders).find(
            (o) => o && o.verifyCode && o.verifyCode.toUpperCase() === searchCode
          );

          if (!found) {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: `❌ कोड <code>${esc(searchCode)}</code> का कोई रिकॉर्ड नहीं मिला (फेक या गलत कोड हो सकता है)।`,
              parse_mode: 'HTML',
            });
          } else {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text:
                `✅ <b>कोड वेरिफाइड है!</b>\n\n` +
                `🔑 <b>कोड:</b> <code>${esc(found.verifyCode)}</code>\n` +
                `👤 <b>कस्टमर:</b> ${esc(found.userName)} (ID: <code>${esc(found.userId)}</code>)\n` +
                `📱 <b>पैकेज:</b> ${esc(found.productName)}\n` +
                `💰 <b>अमाउंट:</b> ₹${esc(found.price)}\n` +
                `🔢 <b>UTR:</b> <code>${esc(found.utr)}</code>\n` +
                `🕒 <b>अप्रूवल टाइम:</b> ${esc(found.approvedAt || 'N/A')}`,
              parse_mode: 'HTML',
            });
          }
        } else if (text === '/codes') {
          const orders = (await db('orders')) || {};
          const approved = Object.values(orders)
            .filter((o) => o && o.status === 'approved' && o.verifyCode)
            .slice(-20)
            .reverse();

          const list = approved
            .map(
              (o) =>
                `• <code>${esc(o.verifyCode)}</code> | ${esc(o.userName)} | ${esc(o.productName)} (₹${esc(o.price)}) | UTR: <code>${esc(o.utr)}</code>`
            )
            .join('\n') || 'अभी कोई कोड जनरेट नहीं हुआ है।';

          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `🔑 <b>अप्रूव्ड वेरिफिकेशन कोड्स:</b>\n\n${list}`,
            parse_mode: 'HTML',
          });
        }

        return res.status(200).send('OK');
      }

      // --- कस्टमर /start ---
      if (text === '/start') {
        await db(`states/${chatId}`, 'DELETE');
        await tg('sendMessage', {
          chat_id: chatId,
          text: 'नमस्ते! हमारे स्टोर में आपका स्वागत है।\n\nनीचे दिए बटन से उपलब्ध ऐप्स और सेटअप पैकेज देखें, या कोई भी सवाल यहीं टाइप करके पूछें:',
          reply_markup: {
            inline_keyboard: [[{ text: '📱 उपलब्ध ऐप्स देखें', callback_data: 'list_products' }]],
          },
        });
        return res.status(200).send('OK');
      }

      // --- पेमेंट प्रूफ (स्क्रीनशॉट + UTR दोनों लेना) ---
      const state = await db(`states/${chatId}`);
      if (state && state.action === 'awaiting_payment') {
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

        // अगर सिर्फ फोटो आया है, UTR बाकी है
        if (photoId && !utr) {
          await db(`states/${chatId}`, 'PATCH', { photoId });
          await tg('sendMessage', {
            chat_id: chatId,
            text: '📸 पेमेंट का स्क्रीनशॉट मिल गया है!\nअब कृपया इसी पेमेंट का <b>12 अंकों का UTR नंबर</b> लिखकर भेजें।',
            parse_mode: 'HTML',
          });
          return res.status(200).send('OK');
        }

        // अगर सिर्फ UTR आया है, स्क्रीनशॉट बाकी है
        if (!photoId && utr) {
          await db(`states/${chatId}`, 'PATCH', { utr });
          await tg('sendMessage', {
            chat_id: chatId,
            text: `🔢 UTR नंबर (<code>${esc(utr)}</code>) मिल गया है!\nअब कृपया पेमेंट का <b>स्क्रीनशॉट (फोटो)</b> भी भेजें।`,
            parse_mode: 'HTML',
          });
          return res.status(200).send('OK');
        }

        // जब स्क्रीनशॉट और UTR दोनों मिल जाएं
        if (photoId && utr) {
          const p = await db(`products/${state.productId}`);
          const orderId = 'ORD' + Date.now().toString().slice(-5);

          const orderData = {
            orderId,
            userId: chatId,
            userName,
            productId: state.productId,
            productName: p ? p.name : state.productId,
            price: p ? p.price : 'N/A',
            utr,
            photoId,
            status: 'pending',
            verifyCode: '',
          };

          await db(`orders/${orderId}`, 'PUT', orderData);
          await db(`states/${chatId}`, 'DELETE');

          await tg('sendMessage', {
            chat_id: chatId,
            text: '✅ आपका स्क्रीनशॉट और UTR नंबर एडमिन को भेज दिया गया है। जैसे ही पेमेंट वेरिफाई होगा, आपको यहीं पर वेरिफिकेशन कोड और एडमिन का यूजरनेम मिल जाएगा।',
          });

          await sendOrderReviewToAdmin(orderData);
          return res.status(200).send('OK');
        }

        await tg('sendMessage', {
          chat_id: chatId,
          text: 'कृपया पेमेंट का <b>स्क्रीनशॉट</b> और <b>UTR नंबर</b> दोनों भेजें।',
          parse_mode: 'HTML',
        });
        return res.status(200).send('OK');
      }

      // --- बाकी सभी सवालों पर AI का तुरंत जवाब ---
      if (text) {
        const [products, qas] = await Promise.all([db('products'), db('qas')]);
        const aiReply = await askGemini(text, products, qas);
        await tg('sendMessage', { chat_id: chatId, text: aiReply });
      }
    }
  } catch (err) {
    console.error(err);
  }

  return res.status(200).send('OK');
};
