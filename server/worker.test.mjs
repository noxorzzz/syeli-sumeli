/* Автотест воркера без сети: мокает Telegram Bot API и проверяет
 * валидацию, CORS, honeypot, rate limit и формат сообщений.
 * Запуск: node server/worker.test.mjs
 */
import assert from 'node:assert/strict';
import worker from './worker.js';

const ENV = {
  TELEGRAM_BOT_TOKEN: '123456:TEST-TOKEN',
  TELEGRAM_CHAT_ID: '-1001234567890',
  ALLOWED_ORIGIN: '',
};

let calls = [];
let telegramOk = true;
let telegramStatus = 200;
let telegramBody = { ok: true, result: { message_id: 1 } };

globalThis.fetch = async (url, init) => {
  calls.push({ url: String(url), init });
  return new Response(JSON.stringify(telegramBody), {
    status: telegramStatus,
    headers: { 'content-type': 'application/json' },
  });
};

let ipSeq = 0;
const post = (payload, opts = {}) => {
  const { ip = `10.1.${Math.floor(ipSeq / 250)}.${ipSeq++ % 250}`, origin = '', env = ENV } = opts;
  const headers = { 'content-type': 'application/json' };
  if (ip) headers['cf-connecting-ip'] = ip;
  if (origin) headers.origin = origin;
  return worker.fetch(new Request('https://worker.test/', { method: 'POST', headers, body: JSON.stringify(payload) }), env);
};

const order = () => ({
  type: 'order', number: 'СС-4821', method: 'delivery', timeMode: 'later', time: '19:30',
  payment: 'card', name: 'Иван <b>', phone: '+7 (900) 123-45-67',
  address: 'Оренбург, ул. 8 Марта, 40к7', comment: 'без лука & специй', website: '',
  items: [
    { title: 'Хинкали с говядиной и бараниной', qty: 2, price: 690 },
    { title: 'Хачапури по-мегрельски', qty: 1, price: 690 },
  ],
});

const booking = () => ({
  type: 'booking', date: '2026-12-20', time: '19:00', guests: '2',
  name: 'Иван', phone: '+7 (900) 123-45-67', comment: 'стол у окна', website: '',
});

let passed = 0;
const test = async (name, fn) => {
  calls = [];
  telegramOk = true;
  telegramStatus = 200;
  telegramBody = { ok: true, result: { message_id: 1 } };
  try {
    await fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}: ${err.message}`);
    process.exitCode = 1;
  }
};

await test('health: GET /health → ok', async () => {
  const res = await worker.fetch(new Request('https://worker.test/health'), ENV);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

await test('CORS preflight: OPTIONS → 204 + заголовки', async () => {
  const res = await worker.fetch(new Request('https://worker.test/', { method: 'OPTIONS', headers: { origin: 'http://localhost:8080' } }), ENV);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.match(res.headers.get('access-control-allow-methods') || '', /POST/);
});

await test('GET без /health → 405', async () => {
  const res = await worker.fetch(new Request('https://worker.test/'), ENV);
  assert.equal(res.status, 405);
});

await test('заказ: валиден → Telegram sendMessage с составом и итогом', async () => {
  const res = await post(order());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.telegram.org/bot123456:TEST-TOKEN/sendMessage');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.chat_id, '-1001234567890');
  assert.equal(body.parse_mode, 'HTML');
  assert.match(body.text, /Новый заказ №СС-4821/);
  assert.match(body.text, /доставка/);
  assert.match(body.text, /к 19:30/);
  assert.match(body.text, /Иван &lt;b&gt;/);
  assert.match(body.text, /без лука &amp; специй/);
  assert.match(body.text, /Хинкали с говядиной и бараниной × 2 — 1 380 ₽/);
  assert.match(body.text, /Итого: 2 070 ₽/);
});

await test('бронь: валидна (guests строкой) → сообщение «Заявка на бронь стола»', async () => {
  const res = await post(booking());
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  const body = JSON.parse(calls[0].init.body);
  assert.match(body.text, /Заявка на бронь стола/);
  assert.match(body.text, /Дата: 20\.12\.2026/);
  assert.match(body.text, /Гостей: 2/);
  assert.match(body.text, /Пожелания: стол у окна/);
});

await test('бронь: guests "9+" принимается', async () => {
  const res = await post({ ...booking(), guests: '9+' });
  assert.equal(res.status, 200);
  const body = JSON.parse(calls[0].init.body);
  assert.match(body.text, /Гостей: 9 и больше/);
});

await test('только самовывоз: адрес пустой допустим', async () => {
  const res = await post({ ...order(), method: 'pickup', address: '' });
  assert.equal(res.status, 200);
  const body = JSON.parse(calls[0].init.body);
  assert.doesNotMatch(body.text, /Адрес:/);
});

await test('доставка без адреса → 422 field=address, Telegram не вызывается', async () => {
  const res = await post({ ...order(), address: '' });
  assert.equal(res.status, 422);
  assert.deepEqual(await res.json(), { ok: false, error: 'validation', field: 'address' });
  assert.equal(calls.length, 0);
});

await test('неполный телефон → 422 field=phone', async () => {
  const res = await post({ ...order(), phone: '+7 (900)' });
  assert.equal(res.status, 422);
  assert.deepEqual(await res.json(), { ok: false, error: 'validation', field: 'phone' });
});

await test('пустое имя → 422 field=name', async () => {
  const res = await post({ ...order(), name: '   ' });
  assert.equal(res.status, 422);
  assert.deepEqual(await res.json(), { ok: false, error: 'validation', field: 'name' });
});

await test('время в формате 25:99 → 422 field=time', async () => {
  const res = await post({ ...order(), time: '25:99' });
  assert.equal(res.status, 422);
  assert.deepEqual(await res.json(), { ok: false, error: 'validation', field: 'time' });
});

await test('отрицательное количество → 422 field=items', async () => {
  const res = await post({ ...order(), items: [{ title: 'Хинкали', qty: 0, price: 690 }] });
  assert.equal(res.status, 422);
  assert.deepEqual(await res.json(), { ok: false, error: 'validation', field: 'items' });
});

await test('пустой список блюд → 422 field=items', async () => {
  const res = await post({ ...order(), items: [] });
  assert.equal(res.status, 422);
  assert.equal((await res.json()).field, 'items');
});

await test('неизвестный type → 400', async () => {
  const res = await post({ type: 'other' });
  assert.equal(res.status, 400);
});

await test('битый JSON → 400', async () => {
  const res = await worker.fetch(new Request('https://worker.test/', {
    method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.0.0.2' }, body: '{oops',
  }), ENV);
  assert.equal(res.status, 400);
});

await test('слишком большое тело → 413', async () => {
  const res = await post({ ...order(), comment: 'x'.repeat(25000) });
  assert.equal(res.status, 413);
});

await test('honeypot заполнен → ok:true, Telegram не вызывается', async () => {
  const res = await post({ ...order(), website: 'http://spam.example' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(calls.length, 0);
});

await test('Telegram вернул ошибку → 502 delivery_failed', async () => {
  telegramStatus = 401;
  telegramBody = { ok: false, description: 'Unauthorized' };
  const res = await post(order());
  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), { ok: false, error: 'delivery_failed' });
});

await test('ALLOWED_ORIGIN: свой origin → ACAO с origin; чужой → 403', async () => {
  const env = { ...ENV, ALLOWED_ORIGIN: 'https://syeli-sumeli.ru' };
  const okRes = await post(order(), { origin: 'https://syeli-sumeli.ru', env, ip: '10.0.0.3' });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get('access-control-allow-origin'), 'https://syeli-sumeli.ru');

  const badRes = await post(order(), { origin: 'https://evil.example', env, ip: '10.0.0.4' });
  assert.equal(badRes.status, 403);
  assert.equal(calls.length, 1);
});

await test('ALLOWED_ORIGIN="*" разрешает любой origin', async () => {
  const env = { ...ENV, ALLOWED_ORIGIN: '*' };
  const res = await post(order(), { origin: 'https://any.example', env, ip: '10.0.0.5' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
});

await test('нет секретов → 500 not_configured', async () => {
  const res = await post(order(), { env: { TELEGRAM_BOT_TOKEN: '', TELEGRAM_CHAT_ID: '' } });
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { ok: false, error: 'not_configured' });
});

await test('rate limit: 13-й запрос с одного IP → 429', async () => {
  const ip = '10.0.0.99';
  for (let i = 0; i < 12; i += 1) {
    const res = await post(order(), { ip });
    assert.equal(res.status, 200, `request ${i + 1}`);
  }
  const res = await post(order(), { ip });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '60');
});

await test('ошибка Telegram не логирует токен', async () => {
  telegramStatus = 401;
  telegramBody = { ok: false, description: 'Unauthorized' };
  const originalError = console.error;
  const logged = [];
  console.error = (...args) => { logged.push(args.join(' ')); };
  try {
    await post(order(), { ip: '10.0.0.6' });
  } finally {
    console.error = originalError;
  }
  assert.ok(logged.length > 0);
  assert.ok(logged.every((line) => !line.includes('TEST-TOKEN')), 'токен не должен попасть в лог');
});

console.log(`\n${passed} tests passed${process.exitCode ? ', есть ошибки' : ''}`);
