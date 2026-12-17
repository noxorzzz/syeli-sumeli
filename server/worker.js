/* «Съели сумели» — воркер приёма заказов и броней.
 *
 * Cloudflare Worker (ES module). Принимает POST с JSON от сайта,
 * проверяет данные и отправляет сообщение в Telegram-бот.
 *
 * Секреты (wrangler secret put / Variables в панели Cloudflare):
 *   TELEGRAM_BOT_TOKEN — токен бота от @BotFather
 *   TELEGRAM_CHAT_ID   — id группы (отрицательное) или личного чата
 *
 * Необязательная переменная:
 *   ALLOWED_ORIGIN — origin сайта через запятую (https://example.ru,https://www.example.ru).
 *                    Пусто — принимать с любого origin (нужно для файла file://).
 *                    '*' в списке — тоже разрешить все.
 *
 * Публичный эндпоинт: тело и поля ограничены по размеру, есть honeypot
 * и простейший in-isolate rate limit. Для продакшена добавьте Cloudflare
 * Turnstile и/или WAF Rate limiting (см. server/README.md).
 */

const MAX_BODY_CHARS = 20000;
const MAX_MESSAGE_CHARS = 3900; // лимит Telegram — 4096
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 12;

/* ---------- утилиты ---------- */
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);
const num = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null);
const html = (v) => String(v ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const rub = (n) => `${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} ₽`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ---------- простейший rate limit в памяти изолята ---------- */
const rateMap = new Map();

function rateLimited(ip, now = Date.now()) {
  if (!ip) return false;
  const entry = rateMap.get(ip);
  if (!entry || now - entry.start > RATE_WINDOW_MS) {
    if (rateMap.size > 2000) {
      for (const [key, value] of rateMap) {
        if (now - value.start > RATE_WINDOW_MS) rateMap.delete(key);
      }
    }
    rateMap.set(ip, { start: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > RATE_MAX;
}

/* ---------- CORS ---------- */
function corsHeaders(env, request) {
  const allowed = str(env.ALLOWED_ORIGIN, 1000)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const origin = request.headers.get('origin') || '';
  let allowOrigin = '*';
  if (allowed.length) {
    if (allowed.includes('*')) allowOrigin = '*';
    else if (allowed.includes(origin)) allowOrigin = origin;
    else allowOrigin = '';
  }
  const headers = {
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
  if (allowOrigin) headers['access-control-allow-origin'] = allowOrigin;
  return headers;
}

function respond(data, status, cors, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...cors,
      ...extra,
    },
  });
}

/* ---------- валидация и тексты сообщений ---------- */
function phoneOk(phone) {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 15;
}

function validateOrder(p) {
  const number = str(p.number, 20);
  if (!/^[A-Za-zА-Яа-яЁё]{1,6}-\d{2,8}$/.test(number)) return { error: 'number' };

  if (p.method !== 'pickup' && p.method !== 'delivery') return { error: 'method' };
  if (p.payment !== 'card' && p.payment !== 'cash') return { error: 'payment' };

  const name = str(p.name, 80);
  if (!name) return { error: 'name' };

  const phone = str(p.phone, 40);
  if (!phoneOk(phone)) return { error: 'phone' };

  const address = str(p.address, 300);
  if (p.method === 'delivery' && address.length < 5) return { error: 'address' };

  let timeText = 'как можно скорее';
  if (p.timeMode === 'later') {
    const time = str(p.time, 5);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { error: 'time' };
    timeText = `к ${time}`;
  } else if (p.timeMode !== 'asap') {
    return { error: 'timeMode' };
  }

  if (!Array.isArray(p.items) || p.items.length < 1 || p.items.length > 60) return { error: 'items' };
  const items = [];
  let subtotal = 0;
  for (const raw of p.items) {
    if (!raw || typeof raw !== 'object') return { error: 'items' };
    const title = str(raw.title, 120);
    const qty = int(raw.qty, 1, 99);
    const price = num(raw.price, 0, 1_000_000);
    if (!title || qty === null || price === null) return { error: 'items' };
    const sum = price * qty;
    subtotal += sum;
    items.push({ title, qty, price, sum });
  }

  const comment = str(p.comment, 500);
  const paymentText = p.payment === 'cash' ? 'наличными' : 'картой при получении';

  const lines = [];
  lines.push(`🧾 <b>Новый заказ №${html(number)}</b>`);
  lines.push(`Как получить: ${p.method === 'delivery' ? 'доставка' : 'самовывоз'}`);
  if (p.method === 'delivery') lines.push(`Адрес: ${html(address)}`);
  lines.push(`Когда: ${html(timeText)}`);
  lines.push(`Оплата: ${paymentText}`);
  lines.push(`Клиент: ${html(name)}`);
  lines.push(`Телефон: ${html(phone)}`);
  if (comment) lines.push(`Комментарий: ${html(comment)}`);
  lines.push('<b>Состав:</b>');
  for (const item of items) {
    lines.push(`• ${html(item.title)} × ${item.qty} — ${rub(item.sum)}`);
  }
  lines.push(`<b>Итого: ${rub(subtotal)}</b>`);
  if (p.method === 'delivery') lines.push('Доставка: уточняется (Яндекс.Еда)');

  const text = lines.join('\n');
  if (text.length > MAX_MESSAGE_CHARS) return { error: 'too_large' };
  return { text, label: `заказ №${number}` };
}

function validateBooking(p) {
  const name = str(p.name, 80);
  if (!name) return { error: 'name' };

  const phone = str(p.phone, 40);
  if (!phoneOk(phone)) return { error: 'phone' };

  const date = str(p.date, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'date' };
  const parsed = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return { error: 'date' };

  const time = str(p.time, 5);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { error: 'time' };

  const guestsRaw = typeof p.guests === 'string' ? Number(p.guests) : p.guests;
  const guests = p.guests === '9+' ? '9+' : int(guestsRaw, 1, 8) !== null ? String(guestsRaw) : '';
  if (!guests) return { error: 'guests' };

  const comment = str(p.comment, 500);
  const [year, month, day] = date.split('-');
  const dateText = `${day}.${month}.${year}`;

  const lines = [];
  lines.push('📅 <b>Заявка на бронь стола</b>');
  lines.push(`Дата: ${dateText}`);
  lines.push(`Время: ${time}`);
  lines.push(`Гостей: ${guests === '9+' ? '9 и больше' : guests}`);
  lines.push(`Клиент: ${html(name)}`);
  lines.push(`Телефон: ${html(phone)}`);
  if (comment) lines.push(`Пожелания: ${html(comment)}`);

  const text = lines.join('\n');
  if (text.length > MAX_MESSAGE_CHARS) return { error: 'too_large' };
  return { text, label: 'бронь' };
}

/* ---------- Telegram ---------- */
async function sendToTelegram(env, text) {
  const api = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`;
  const body = JSON.stringify({
    chat_id: env.TELEGRAM_CHAT_ID,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(api, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data && data.ok) return true;

      if (res.status === 429 && data?.parameters?.retry_after && attempt === 0) {
        await sleep(Math.min(Number(data.parameters.retry_after), 5) * 1000);
        continue;
      }
      // Не логируем URL/токен и текст ошибки — только статус и описание Telegram.
      console.error('telegram_api_error', res.status, data?.description || 'no description');
      return false;
    } catch (err) {
      console.error('telegram_network_error', err && err.name ? err.name : 'unknown');
      if (attempt === 0) await sleep(500);
    }
  }
  return false;
}

/* ---------- HTTP ---------- */
export default {
  async fetch(request, env) {
    const cors = corsHeaders(env, request);
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    if (request.method === 'GET' && url.pathname === '/health') {
      return respond({ ok: true }, 200, cors);
    }

    if (request.method !== 'POST') {
      return respond({ ok: false, error: 'method_not_allowed' }, 405, cors, { allow: 'POST, OPTIONS' });
    }

    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
      console.error('telegram secrets are not configured');
      return respond({ ok: false, error: 'not_configured' }, 500, cors);
    }

    // При заданном списке origin запросы с чужих браузерных origin отклоняем.
    const allowed = str(env.ALLOWED_ORIGIN, 1000)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const origin = request.headers.get('origin') || '';
    if (allowed.length && !allowed.includes('*') && origin && !allowed.includes(origin)) {
      return respond({ ok: false, error: 'forbidden_origin' }, 403, cors);
    }

    const ip = request.headers.get('cf-connecting-ip') || '';
    if (rateLimited(ip)) {
      return respond({ ok: false, error: 'rate_limited' }, 429, cors, { 'retry-after': '60' });
    }

    const declaredLength = Number(request.headers.get('content-length') || 0);
    if (declaredLength > MAX_BODY_CHARS) {
      return respond({ ok: false, error: 'too_large' }, 413, cors);
    }

    let raw = '';
    try {
      raw = await request.text();
    } catch (err) {
      return respond({ ok: false, error: 'bad_body' }, 400, cors);
    }
    if (raw.length > MAX_BODY_CHARS) {
      return respond({ ok: false, error: 'too_large' }, 413, cors);
    }

    let payload;
    try {
      payload = JSON.parse(raw);
    } catch (err) {
      return respond({ ok: false, error: 'bad_json' }, 400, cors);
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return respond({ ok: false, error: 'bad_json' }, 400, cors);
    }

    // Honeypot: бот заполнил скрытое поле — отвечаем «успехом», ничего не отправляем.
    if (str(payload.website, 200)) {
      return respond({ ok: true }, 200, cors);
    }

    let result;
    if (payload.type === 'order') result = validateOrder(payload);
    else if (payload.type === 'booking') result = validateBooking(payload);
    else return respond({ ok: false, error: 'bad_type' }, 400, cors);

    if (result.error) {
      return respond({ ok: false, error: 'validation', field: result.error }, 422, cors);
    }

    const sent = await sendToTelegram(env, result.text);
    if (!sent) {
      return respond({ ok: false, error: 'delivery_failed' }, 502, cors);
    }

    console.log('order_forwarded', payload.type, result.label);
    return respond({ ok: true }, 200, cors);
  },
};
