/* Mavero — приймає заявку з форми лендінгу і пересилає її в Telegram.
   Змінні середовища (Vercel → Settings → Environment Variables):
     TELEGRAM_BOT_TOKEN — токен від @BotFather
     TELEGRAM_CHAT_ID   — куди слати заявки
   type: 'order' — замовлення (дані отримувача, доставка, оплата)
   type: 'review' — відгук з форми «Залиште відгук»
   type: 'question' — питання зі сторінки «Контакти»
   type: 'consult' — запит на консультацію (ім'я, телефон, яким товаром цікавились)
   Meta Conversions API (необов'язково, вмикається, коли задані обидві змінні):
     META_PIXEL_ID     — ID пікселя (той самий, що в shared/track.js)
     META_CAPI_TOKEN   — токен з Events Manager → Налаштування → Conversions API
     META_TEST_CODE    — тимчасово, код з вкладки «Тестові події», щоб перевірити
   Google Таблиця (необов'язково): SHEETS_WEBHOOK_URL (Apps Script web app), SHEETS_SECRET */

import { createHash } from 'node:crypto';

const esc = (s) => String(s ?? '').trim().slice(0, 500)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const money = (n) => Number(n || 0).toLocaleString('uk-UA') + ' грн';

// Товари замовлення: новий формат — масив items (кошик), старий — одне поле product
function orderItems(b) {
  const list = Array.isArray(b.items) && b.items.length ? b.items.slice(0, 20) : [b];
  return list.map((x) => ({
    product: x.product, colour: x.colour, code: x.code, size: x.size,
    price: Number(x.price) || 0,
    qty: Math.max(1, Math.min(10, parseInt(x.qty, 10) || 1)),
  }));
}

function orderMessage(b, phone) {
  const items = orderItems(b);
  const total = items.reduce((a, x) => a + x.price * x.qty, 0);
  return [
    '🛒 <b>Нове замовлення</b>',
    '',
    ...items.flatMap((x, i) => [
      `📦 ${items.length > 1 ? `${i + 1}. ` : ''}${esc(x.product)}${x.colour ? ', ' + esc(x.colour) : ''}`,
      x.code ? `🏷 Код постачальника: <code>${esc(x.code)}</code>` : null,
      x.size !== undefined ? `📏 Розмір: ${x.size ? esc(x.size) : 'не знає — підібрати'}` : null,
      `🔢 Кількість: ${x.qty} × ${money(x.price)}`,
    ]),
    `💰 Сума: <b>${money(total)}</b>`,
    b.payment ? `💳 Оплата: <b>${esc(b.payment)}</b>` : null,
    '',
    '<b>Отримувач</b>',
    `👤 ${esc(b.name)}`,
    `📞 <a href="tel:${esc(phone)}">${esc(phone)}</a>`,
    '',
    '☎️ Зателефонуй: підтверди модель, запиши місто, відділення НП і спосіб оплати.',
  ].filter((x) => x !== null).join('\n');
}

function reviewMessage(b) {
  return [
    '⭐️ <b>Новий відгук з сайту</b>',
    '',
    `👤 ${esc(b.name)}`,
    b.model ? `📦 ${esc(b.model)}` : null,
    '',
    esc(b.text),
    '',
    'Щоб показати його на сайті: додай у REVIEWS у shared/products.js',
  ].filter((x) => x !== null).join('\n');
}

function questionMessage(b) {
  return [
    '❓ <b>Питання з сайту</b>',
    '',
    `👤 ${esc(b.name)}`,
    `📞 ${esc(b.contact)}`,
    '',
    esc(b.text),
  ].join('\n');
}

function consultMessage(b, phone) {
  return [
    '📞 <b>Запит на консультацію</b>',
    '',
    `👤 ${esc(b.name)}`,
    `📞 <a href="tel:${esc(phone)}">${esc(phone)}</a>`,
    b.item ? `📦 Дивились: ${esc(b.item)}` : null,
    b.text ? `\n💬 ${esc(b.text)}` : null,
    '',
    'Передзвоніть клієнту найближчим часом.',
  ].filter((x) => x !== null).join('\n');
}

/* ---------- Meta Conversions API: те саме замовлення з сервера, з тим самим event_id, що й піксель ---------- */
const sha = (v) => createHash('sha256').update(String(v).trim().toLowerCase()).digest('hex');
const cookie = (req, name) => (String(req.headers.cookie || '').match(new RegExp('(?:^|; )' + name + '=([^;]*)')) || [])[1];

async function sendToMeta(req, b, phone) {
  // Іграшки (pixel: 'toys') мають свій піксель: META_PIXEL_ID_TOYS + META_CAPI_TOKEN_TOYS. Немає змінних — CAPI для них не шлемо.
  const env = process.env, toys = b.pixel === 'toys';
  const pixel = toys ? env.META_PIXEL_ID_TOYS : env.META_PIXEL_ID;
  const token = toys ? env.META_CAPI_TOKEN_TOYS : env.META_CAPI_TOKEN;
  const testCode = env.META_TEST_CODE;
  if (!pixel || !token || !b.event_id) return;
  const digits = phone.replace(/\D/g, '');
  const ph = digits.length === 10 ? '38' + digits : digits;
  const [ln, fn] = String(b.name || '').trim().split(/\s+/); // у формі просимо «Прізвище та ім’я»
  const user_data = {
    country: [sha('ua')],
    client_ip_address: String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || undefined,
    client_user_agent: req.headers['user-agent'],
    fbp: cookie(req, '_fbp'),
    fbc: cookie(req, '_fbc'),
  };
  if (ph.length >= 11) user_data.ph = [sha(ph)];
  if (b.type === 'order' && ln) user_data.ln = [sha(ln)];
  if (b.type === 'order' && fn) user_data.fn = [sha(fn)];
  if (b.city) user_data.ct = [sha(String(b.city).replace(/\s+/g, ''))];

  const items = orderItems(b);
  const event = b.type === 'question' || b.type === 'consult'
    ? { event_name: 'Lead' }
    : { event_name: 'Purchase', custom_data: {
        currency: 'UAH',
        value: items.reduce((a, x) => a + x.price * x.qty, 0),
        content_ids: items.map((x) => String(x.code || '')),
        contents: items.map((x) => ({ id: String(x.code || ''), quantity: x.qty })),
        content_type: 'product',
        num_items: items.reduce((a, x) => a + x.qty, 0),
      } };

  const body = {
    data: [{
      ...event,
      event_time: Math.floor(Date.now() / 1000),
      event_id: String(b.event_id),
      action_source: 'website',
      event_source_url: req.headers.referer,
      user_data,
    }],
  };
  if (testCode) body.test_event_code = testCode;

  try {
    const r = await fetch(`https://graph.facebook.com/v24.0/${pixel}/events?access_token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) console.error('Meta CAPI error', r.status, await r.text());
  } catch (x) {
    console.error('Meta CAPI failed', x.message); // замовлення вже в Telegram, тому покупцеві помилку не показуємо
  }
}

/* ---------- Google Таблиця (необов'язково): SHEETS_WEBHOOK_URL + SHEETS_SECRET ---------- */
// для таблиці: завжди +380XXXXXXXXX (067… / 67… / 380… / +380…)
function uaPhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  if (d.length === 9) return '+380' + d;
  if (d.length === 10 && d[0] === '0') return '+38' + d;
  if (d.length === 12 && d.startsWith('380')) return '+' + d;
  return String(p || '');
}

async function sendToSheet(row) {
  const { SHEETS_WEBHOOK_URL: url, SHEETS_SECRET: secret } = process.env;
  if (!url) return;
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret, row }),
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) console.error('Sheets error', r.status);
  } catch (x) {
    console.error('Sheets failed', x.message); // заявка вже в Telegram — покупцеві помилку не показуємо
  }
}

const HP_WARN = '⚠️ <b>ПЕРЕВІРИТИ: можливо бот</b> (заповнене приховане поле; могло бути автозаповнення телефону — подзвонити)\n\n';
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false });

  let b;
  try {
    b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  } catch {
    return res.status(400).json({ ok: false, error: 'Некоректні дані' });
  }

  // Приховане поле-пастка. НЕ відкидаємо заявку (17.12 автозаповнення телефону губило реальні замовлення),
  // а позначаємо її в Telegram і таблиці, щоб менеджер перевірив дзвінком.
  const suspect = String(b.hp || b.website || '').trim() !== '';

  let text, phone = '';
  if (b.type === 'question') {
    if (!b.name || String(b.contact || '').trim().length < 5 || String(b.text || '').trim().length < 5) {
      return res.status(400).json({ ok: false, error: 'Вкажіть ім’я, контакт і питання' });
    }
    text = questionMessage(b);
  } else if (b.type === 'consult') {
    phone = String(b.phone || '').replace(/[^\d+]/g, '');
    if (!b.name || phone.length < 10) {
      return res.status(400).json({ ok: false, error: 'Вкажіть ім’я і телефон' });
    }
    text = consultMessage(b, phone);
  } else if (b.type === 'review') {
    if (!b.name || String(b.text || '').trim().length < 10) {
      return res.status(400).json({ ok: false, error: 'Вкажіть ім’я і текст відгуку' });
    }
    text = reviewMessage(b);
  } else {
    phone = String(b.phone || '').replace(/[^\d+]/g, '');
    if (!b.name || phone.length < 10) {
      return res.status(400).json({ ok: false, error: 'Вкажіть ім’я і телефон' });
    }
    // Знятий з продажу флісовий костюм (09.12): старі відкриті сторінки не повинні оформлювати замовлення
    if (orderItems(b).some((x) => /^26099[0-3]$/.test(String(x.code || '')))) {
      return res.status(410).json({ ok: false, error: 'На жаль, цей товар закінчився' });
    }
    if (!orderItems(b).some((x) => x.product && x.price > 0)) {
      return res.status(400).json({ ok: false, error: 'Кошик порожній' });
    }
    text = orderMessage(b, phone);
  }
  if (suspect) text = HP_WARN + text;

  const tg = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: process.env.TELEGRAM_CHAT_ID,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
  });

  if (!tg.ok) {
    console.error('Telegram error', tg.status, await tg.text());
    return res.status(502).json({ ok: false, error: 'Не вдалося надіслати, спробуйте ще раз' });
  }
  if (b.type === 'order') {
    const items = orderItems(b);
    await Promise.all([
      sendToMeta(req, b, phone),
      sendToSheet([new Date().toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv' }), 'Mavero', 'Замовлення',
        items.map((x) => x.product).join(' + '), items.map((x) => x.colour || '').join(' + '), items.map((x) => x.size || '').join(' + '),
        items.map((x) => x.code || '').join(' + '), items.reduce((a, x) => a + x.qty, 0),
        items.reduce((a, x) => a + x.price * x.qty, 0), String(b.name || '').trim(), uaPhone(phone),
        [suspect ? '⚠️ можливо бот — перевірити' : '', b.payment ? 'Оплата: ' + String(b.payment).slice(0, 60) : '', String(b.comment || '').trim()].filter(Boolean).join(' · ').slice(0, 500)]),
    ]);
  } else if (b.type === 'consult') {
    await Promise.all([
      sendToMeta(req, b, phone),
      sendToSheet([new Date().toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv' }), 'Mavero', 'Консультація', String(b.item || ''), '', '', '', '', '',
        String(b.name || '').trim(), uaPhone(phone), String(b.text || '').trim().slice(0, 500)]),
    ]);
  }
  else if (b.type === 'question') await sendToMeta(req, b, /^\+?[\d\s()-]{10,}$/.test(String(b.contact || '')) ? String(b.contact) : '');
  return res.status(200).json({ ok: true });
}
