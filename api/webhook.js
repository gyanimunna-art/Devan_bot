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
    .map((p) => `- ${p.name} | Price: ₹${p.price} | Details: ${p.desc}`)
    .join('\n') || 'Abhi koi app ya package listed nahi hai.';

  const qaText = Object.values(qas || {})
    .filter(Boolean)
    .map((q) => `Question/Rule: ${q.q}\nAnswer: ${q.a}`)
    .join('\n\n') || 'Koi extra rule saved nahi hai.';

  const prompt = `Tum ek APK, App aur Setup selling store ke smart aur helpful assistant ho.
Hamesha natural Hinglish (English letters me Hindi) me short, clear aur friendly reply do. Devanagari Hindi script ka use mat karo. Agar customer pure English ya Bangla me puche to usi language me reply do.

Available Apps / Packages:
${activeProducts}

Store ke Rules aur Saved Q&A (inko strictly follow karo):
${qaText}

Delivery Process: Customer payment karke screenshot aur UTR number bhejega. Admin approve karte hi customer ko ek unique verification code aur Admin ka Telegram username milega. Wo code Admin ko DM karne par app aur full setup mil jayega.
Agar customer kuch buy karna chahe to bolo ki /start dabakar "Available Apps Dekhein" button par click kare.

Customer ka message: "${question}"`;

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
    'Please /start dabakar available apps check karein ya thodi der baad try karein.'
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
    .join('\n') || 'Koi app listed nahi hai';

  const qaList = Object.entries(qas || {})
    .filter(([, q]) => q)
    .map(([id, q]) => `• <code>${esc(id)}</code> - ${esc(q.q)}`)
    .join('\n') || 'Koi Q&A saved nahi hai';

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
    .join('\n') || 'Abhi koi code generate nahi hua hai';

  const text =
    `⚙️ <b>Admin Control Panel</b>\n\n` +
    `💳 <b>UPI ID:</b> <code>${esc(upi || 'Not Set')}</code>\n` +
    `👤 <b>Delivery Username:</b> ${esc(username || 'Not Set')}\n` +
    `⏳ <b>Pending Requests:</b> ${pendingCount}\n\n` +
    `📱 <b>Listed Apps / Setups:</b>\n${prodList}\n\n` +
    `🔑 <b>Recent Verification Codes:</b>\n${recentApproved}\n\n` +
    `🧠 <b>AI Saved Q&amp;A:</b>\n${qaList}\n\n` +
    `<b>Admin Commands:</b>\n` +
    `• <code>/upi aapki@upi</code>\n` +
    `• <code>/username @aapka_username</code>\n` +
    `• <code>/add App Name | Price | Details</code>\n` +
    `• <code>/price ID NewPrice</code>\n` +
    `• <code>/del ID</code>\n` +
    `• <code>/addqa Question | Answer</code>\n` +
    `• <code>/delqa ID</code>\n` +
    `• <code>/check CODE</code> (Code verify karne ke liye)\n` +
    `• <code>/codes</code> (Sabhi approved codes dekhne ke liye)`;

  await tg('sendMessage', {
    chat_id: ADMIN_ID,
    text,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [
          { text: `⏳ Pending Requests (${pendingCount})`, callback_data: 'admin_pending' },
          { text: '🔑 All Approved Codes', callback_data: 'admin_codes' },
        ],
      ],
    },
  });
}

async function sendOrderReviewToAdmin(order) {
  const caption =
    `🔔 <b>New Payment Request</b>\n\n` +
    `🆔 <b>Order ID:</b> <code>${esc(order.orderId)}</code>\n` +
    `👤 <b>Customer:</b> ${esc(order.userName)} (ID: <code>${esc(order.userId)}</code>)\n` +
    `📱 <b>App / Package:</b> ${esc(order.productName)}\n` +
    `💰 <b>Amount:</b> ₹${esc(order.price)}\n` +
    `🔢 <b>UTR Number:</b> <code>${esc(order.utr)}</code>\n\n` +
    `Screenshot aur UTR check karke neeche se Approve ya Reject karein:`;

  const buttons = {
    inline_keyboard: [
      [
        { text: '✅ Approve (Send Code)', callback_data: `approve_${order.orderId}` },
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

    // 1. Button Clicks (Callback Queries)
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
            text: 'Abhi koi app ya package listed nahi hai. Please thodi der baad check karein.',
          });
        } else {
          const buttons = available.map(([id, p]) => [
            { text: `📱 ${p.name} - ₹${p.price}`, callback_data: `view_${id}` },
          ]);
          await tg('sendMessage', {
            chat_id: chatId,
            text: 'Neeche available Apps aur Setup packages ki list hai. Full details ke liye select karein:',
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
        const [p, upi] = await Promise.all([db(`products/${id}`), db('settings/upi')]);

        if (!p) {
          await tg('sendMessage', { chat_id: chatId, text: 'Ye package ab available nahi hai.' });
        } else if (!upi) {
          await tg('sendMessage', {
            chat_id: chatId,
            text: 'Abhi payment system update ho raha hai, please thodi der baad try karein.',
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
              `💳 <b>Payment Details</b>\n\n` +
              `📱 <b>App / Package:</b> ${esc(p.name)}\n` +
              `💰 <b>Amount:</b> ₹${esc(p.price)}\n` +
              `🏦 <b>UPI ID:</b> <code>${esc(upi)}</code>\n\n` +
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
          text: 'Payment process cancel ho gaya hai. Dobara dekhne ke liye /start dabayein.',
        });
      } else if (data === 'admin_pending' && chatId === ADMIN_ID) {
        const orders = (await db('orders')) || {};
        const pending = Object.values(orders).filter((o) => o && o.status === 'pending');

        if (pending.length === 0) {
          await tg('sendMessage', { chat_id: ADMIN_ID, text: '✅ Abhi koi bhi pending payment request nahi hai.' });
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
          await tg('sendMessage', { chat_id: ADMIN_ID, text: 'Abhi tak koi verification code generate nahi hua hai.' });
        } else {
          const list = approved
            .map(
              (o) =>
                `🔑 <code>${esc(o.verifyCode)}</code>\n   👤 ${esc(o.userName)} | 📱 ${esc(o.productName)} (₹${esc(o.price)})\n   🔢 UTR: <code>${esc(o.utr)}</code>`
            )
            .join('\n\n');

          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `📋 <b>Approved Payments &amp; Verification Codes:</b>\n\n${list}`,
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
          await tg('sendMessage', { chat_id: ADMIN_ID, text: 'Ye order pehle hi process ho chuka hai.' });
        } else if (!adminUsername) {
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: '⚠️ Pehle apna delivery username set karein!\nAise bhejein: <code>/username @aapka_username</code>\nUske baad dobara Approve dabayein.',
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

          // Customer ko sirf Admin username aur random verification code bhejna
          await tg('sendMessage', {
            chat_id: order.userId,
            text:
              `✅ <b>Aapka Payment Approve Ho Gaya Hai!</b>\n\n` +
              `📱 <b>Package:</b> ${esc(order.productName)} (₹${esc(order.price)})\n` +
              `🔑 <b>Verification Code:</b> <code>${esc(code)}</code>\n` +
              `👤 <b>Admin Username:</b> @${esc(cleanUser)}\n\n` +
              `Apna App aur Setup lene ke liye upar diya code copy karein aur seedha @${esc(cleanUser)} ko DM karein.`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: `💬 @${cleanUser} ko Code Bhejein`, url: `https://t.me/${cleanUser}` }],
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
              `✅ <b>Order Approved!</b>\n\n` +
              `🆔 Order ID: <code>${esc(orderId)}</code>\n` +
              `👤 Customer: ${esc(order.userName)}\n` +
              `📱 Package: ${esc(order.productName)} (₹${esc(order.price)})\n` +
              `🔢 UTR: <code>${esc(order.utr)}</code>\n` +
              `🔑 <b>Sent Code:</b> <code>${esc(code)}</code>\n\n` +
              `Jab customer aapko <code>${esc(code)}</code> bheje, to samajh jaiye payment verified hai.`,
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
            text: '❌ Aapka payment verify nahi ho saka. Please sahi screenshot aur UTR number check karke dobara try karein.',
          });
          await tg('editMessageReplyMarkup', {
            chat_id: ADMIN_ID,
            message_id: msgId,
            reply_markup: { inline_keyboard: [] },
          });
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `❌ Order <code>${esc(orderId)}</code> reject kar diya gaya.`,
            parse_mode: 'HTML',
          });
        }
      }

      return res.status(200).send('OK');
    }

    // 2. Text & Photo Messages
    if (update.message) {
      const msg = update.message;
      const chatId = String(msg.chat.id);
      const text = (msg.text || msg.caption || '').trim();
      const userName = msg.from.username
        ? `@${msg.from.username}`
        : msg.from.first_name || 'Customer';

      // --- Admin Commands ---
      if (chatId === ADMIN_ID && text.startsWith('/') && text !== '/start') {
        if (text === '/admin') {
          await sendAdminPanel();
        } else if (text.startsWith('/upi ')) {
          const newUpi = text.replace('/upi ', '').trim();
          await db('settings/upi', 'PUT', newUpi);
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `✅ UPI ID update ho gayi: <code>${esc(newUpi)}</code>`,
            parse_mode: 'HTML',
          });
        } else if (text.startsWith('/username ')) {
          let newUser = text.replace('/username ', '').trim();
          if (!newUser.startsWith('@')) newUser = '@' + newUser;
          await db('settings/username', 'PUT', newUser);
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `✅ Delivery Username set ho gaya: ${esc(newUser)}\nApprove hone par customer ko yahi username milega.`,
            parse_mode: 'HTML',
          });
        } else if (text.startsWith('/add ')) {
          const parts = text.replace('/add ', '').split('|').map((s) => s.trim());
          if (parts.length < 3) {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: 'Galat format! Aise likhein:\n<code>/add App Name | Price | Details</code>',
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
              text: `✅ Naya App/Setup add ho gaya!\nID: <code>${esc(id)}</code>\nPrice: ₹${esc(parts[1])}`,
              parse_mode: 'HTML',
            });
          }
        } else if (text.startsWith('/price ')) {
          const [, id, newPrice] = text.split(/\s+/);
          if (!id || !newPrice) {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: 'Aise likhein: <code>/price app1234 999</code>',
              parse_mode: 'HTML',
            });
          } else {
            await db(`products/${id}`, 'PATCH', { price: newPrice });
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: `✅ <code>${esc(id)}</code> ka naya price ₹${esc(newPrice)} set ho gaya.`,
              parse_mode: 'HTML',
            });
          }
        } else if (text.startsWith('/del ')) {
          const id = text.replace('/del ', '').trim();
          await db(`products/${id}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `🗑️ <code>${esc(id)}</code> delete kar diya gaya.`,
            parse_mode: 'HTML',
          });
        } else if (text.startsWith('/addqa ')) {
          const parts = text.replace('/addqa ', '').split('|').map((s) => s.trim());
          if (parts.length < 2) {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: 'Aise likhein: <code>/addqa Question ya Rule | Answer</code>',
              parse_mode: 'HTML',
            });
          } else {
            const id = 'qa' + Date.now().toString().slice(-4);
            await db(`qas/${id}`, 'PUT', { q: parts[0], a: parts[1] });
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text: `🧠 Naya Q&amp;A AI me save ho gaya! ID: <code>${esc(id)}</code>`,
              parse_mode: 'HTML',
            });
          }
        } else if (text.startsWith('/delqa ')) {
          const id = text.replace('/delqa ', '').trim();
          await db(`qas/${id}`, 'DELETE');
          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `🗑️ Q&amp;A <code>${esc(id)}</code> delete kar diya gaya.`,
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
              text: `❌ Code <code>${esc(searchCode)}</code> ka koi record nahi mila (Fake ya galat code ho sakta hai).`,
              parse_mode: 'HTML',
            });
          } else {
            await tg('sendMessage', {
              chat_id: ADMIN_ID,
              text:
                `✅ <b>Code Verified Hai!</b>\n\n` +
                `🔑 <b>Code:</b> <code>${esc(found.verifyCode)}</code>\n` +
                `👤 <b>Customer:</b> ${esc(found.userName)} (ID: <code>${esc(found.userId)}</code>)\n` +
                `📱 <b>Package:</b> ${esc(found.productName)}\n` +
                `💰 <b>Amount:</b> ₹${esc(found.price)}\n` +
                `🔢 <b>UTR:</b> <code>${esc(found.utr)}</code>\n` +
                `🕒 <b>Approved Time:</b> ${esc(found.approvedAt || 'N/A')}`,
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
            .join('\n') || 'Abhi koi code generate nahi hua hai.';

          await tg('sendMessage', {
            chat_id: ADMIN_ID,
            text: `🔑 <b>Approved Verification Codes:</b>\n\n${list}`,
            parse_mode: 'HTML',
          });
        }

        return res.status(200).send('OK');
      }

      // --- Customer /start ---
      if (text === '/start') {
        await db(`states/${chatId}`, 'DELETE');
        await tg('sendMessage', {
          chat_id: chatId,
          text: 'Hello! Hamare Store me aapka swagat hai.\n\nNeeche diye button se available Apps & Setup packages dekhein, ya koi bhi sawal yahin type karke puchein:',
          reply_markup: {
            inline_keyboard: [[{ text: '📱 Available Apps Dekhein', callback_data: 'list_products' }]],
          },
        });
        return res.status(200).send('OK');
      }

      // --- Payment Proof (Screenshot + UTR dono zaroori) ---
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

        // Sirf photo aaya hai, UTR baki hai
        if (photoId && !utr) {
          await db(`states/${chatId}`, 'PATCH', { photoId });
          await tg('sendMessage', {
            chat_id: chatId,
            text: '📸 Payment screenshot mil gaya hai!\nAb please isi payment ka <b>12-digit UTR Number</b> likhkar bhejein.',
            parse_mode: 'HTML',
          });
          return res.status(200).send('OK');
        }

        // Sirf UTR aaya hai, screenshot baki hai
        if (!photoId && utr) {
          await db(`states/${chatId}`, 'PATCH', { utr });
          await tg('sendMessage', {
            chat_id: chatId,
            text: `🔢 UTR Number (<code>${esc(utr)}</code>) mil gaya hai!\nAb please payment ka <b>Screenshot (Photo)</b> bhi bhejein.`,
            parse_mode: 'HTML',
          });
          return res.status(200).send('OK');
        }

        // Screenshot aur UTR dono mil gaye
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
            text: '✅ Aapka screenshot aur UTR number Admin ko bhej diya gaya hai. Payment verify hote hi aapko yahin par verification code aur Admin ka username mil jayega.',
          });

          await sendOrderReviewToAdmin(orderData);
          return res.status(200).send('OK');
        }

        await tg('sendMessage', {
          chat_id: chatId,
          text: 'Please payment ka <b>Screenshot</b> aur <b>UTR Number</b> dono bhejein.',
          parse_mode: 'HTML',
        });
        return res.status(200).send('OK');
      }

      // --- Baki sabhi sawalon par AI ka reply ---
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
