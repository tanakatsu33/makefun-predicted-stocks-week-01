import assert from 'node:assert/strict';
import { readFile, mkdtemp, mkdir, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

process.env.DRY_RUN = '1';
process.env.RACE_COMMIT8 = 'abcdef12';
process.env.CT_API_KEY = 'dummy';
process.env.BOT_STATE = new URL('../out/nonexistent-state.json', import.meta.url).pathname;
const original = { fetch: globalThis.fetch, now: Date.now, log: console.log };
let counter = 0;
const symbols = ['SPY', 'QQQ', 'AAPL', 'NVDA', 'MSFT'];
const logs = [];
const temp = await mkdtemp(join(tmpdir(), 'makefun-verify-'));
console.log = line => logs.push(JSON.parse(line));
let now, positions, fills, equity, shortable, trend, failYahoo, crossClose, calls;
function reset(date) {
  now = Date.parse(date); positions = []; fills = []; equity = '10000'; shortable = true;
  trend = 1; failYahoo = false; crossClose = false; calls = [];
}
Date.now = () => now;
globalThis.fetch = async (url, options = {}) => {
  calls.push({ url, options });
  assert.notEqual(options.method, 'POST', 'dry run must never POST');
  let payload;
  if (url.includes('finance.yahoo.com')) {
    if (failYahoo) throw new Error('Yahoo unavailable');
    payload = { chart: { result: [{ meta: { regularMarketPrice: '100' }, indicators: {
      quote: [{ close: [null, ...Array.from({ length: 60 }, (_, i) => 100 + trend * i * 0.5)] }],
    } }] } };
  } else if (url.endsWith('/account')) {
    payload = { equity };
    if (crossClose) now = Date.parse('2026-12-24T18:00:01Z');
  } else if (url.endsWith('/positions')) payload = { items: positions };
  else if (url.endsWith('/fills')) payload = fills;
  else if (url.includes('/instruments')) payload = { items: symbols.map(symbol => ({ symbol, shortable })) };
  else throw new Error('Unexpected URL');
  return { ok: true, json: async () => payload };
};
async function fresh() { return import(`../node/bot.mjs?test=${++counter}`); }
async function run(bot) { logs.length = 0; await bot.tick(); return logs.at(-1); }
try {
  reset('2026-12-23T16:00:00Z');
  let bot = await fresh();
  assert.equal(bot.sessionAt(Date.parse('2026-12-25T16:00:00Z')), null);
  assert.equal(bot.sessionAt(Date.parse('2026-12-24T18:00:00Z')), null);
  assert.ok(bot.sessionAt(Date.parse('2026-12-26T16:00:00Z')));
  assert.equal(bot.signal(Array(60).fill(100)), 0);
  let result = await run(bot);
  assert.ok(!result.error, result.error);
  assert.ok(Object.values(result.weights).reduce((s, w) => s + Math.abs(w), 0) <= 0.600001);
  assert.equal(result.orders.length, 5);
  for (const order of result.orders) {
    assert.match(order.client_order_id, /^mf1\.abcdef12\.\d+$/);
    assert.equal(order.asset_class, 'stock');
    assert.ok(order.notional <= 3000);
  }

  reset('2026-12-23T16:00:00Z'); trend = -1; shortable = false;
  bot = await fresh(); result = await run(bot);
  assert.equal(result.orders.length, 0, 'cannot open unshortable shorts');

  reset('2026-12-24T17:00:00Z'); bot = await fresh(); result = await run(bot);
  assert.ok(Object.values(result.weights).every(w => Math.abs(w - 0.06) < 1e-8));
  now = Date.parse('2026-12-24T17:20:00Z'); result = await run(bot);
  assert.ok(Object.values(result.weights).every(w => Math.abs(w - 0.03) < 1e-8));
  now = Date.parse('2026-12-24T17:40:00Z');
  positions = [{ symbol: 'SPY', qty: '0.1' }, { symbol: 'AAPL', qty: '-0.2' }];
  result = await run(bot);
  assert.ok(Object.values(result.weights).every(w => w === 0));
  assert.deepEqual(result.orders.map(o => [o.side, o.qty]), [['sell', 0.1], ['buy', 0.2]]);

  reset('2026-12-26T19:10:00Z'); bot = await fresh();
  result = await run(bot);
  const buy = result.orders.find(o => o.symbol === 'SPY');
  assert.equal(buy.notional, 50);
  fills = [{ client_order_id: buy.client_order_id, qty: '0.5', filled_at: new Date(now).toISOString(), asset_class: 'stock' }];
  positions = [{ symbol: 'SPY', qty: '0.5' }];
  now += 300000; result = await run(bot);
  const sell = result.orders.find(o => o.symbol === 'SPY');
  assert.equal(sell.qty, 0.5); assert.equal(sell.side, 'sell');
  assert.notEqual(sell.client_order_id, buy.client_order_id);
  fills.push({ client_order_id: sell.client_order_id, qty: '0.5', filled_at: new Date(now).toISOString() });
  positions = []; now += 300000; await run(bot);
  now += 300000; result = await run(bot);
  assert.equal(result.orders.find(o => o.symbol === 'SPY').notional, 50);
  equity = '9700'; positions = [{ symbol: 'SPY', qty: '0.5' }];
  now += 300000; result = await run(bot);
  assert.ok(result.pauseUntil > now);
  assert.ok(result.orders.every(o => o.side === 'sell'), 'stop overrides new fill buys');

  reset('2026-12-23T16:00:00Z'); failYahoo = true; bot = await fresh(); result = await run(bot);
  assert.equal(result.orders.length, 0);
  now = Date.parse('2026-12-23T20:40:00Z');
  positions = [{ symbol: 'SPY', qty: '1', market_value: '100' }];
  result = await run(bot); assert.equal(result.orders[0].qty, 1, 'flatten can use position mark');

  reset('2026-12-24T17:59:00Z'); crossClose = true;
  positions = [{ symbol: 'SPY', qty: '1' }]; bot = await fresh(); result = await run(bot);
  assert.match(result.error, /Session ended/); assert.equal(result.orders.length, 0);

  reset('2026-12-25T16:00:00Z'); bot = await fresh(); result = await run(bot);
  assert.equal(result.status, 'outside_session'); assert.equal(calls.length, 0);

  // Reuse existing text as temporary fixtures; no fabricated receipt enters the repo.
  await mkdir(join(temp, 'valid'));
  await mkdir(join(temp, 'invalid'));
  await symlink(new URL('../.makefun/owner.json', import.meta.url).pathname, join(temp, 'valid/PREDICTED.json'));
  await symlink(new URL('../README.md', import.meta.url).pathname, join(temp, 'invalid/PREDICTED.json'));
  const env = { ...process.env, MAKEFUN_BOT_DIR: join(temp, 'valid'),
    MAKEFUN_OUTPUT_DIR: join(temp, 'output') };
  const main = new URL('../main.ts', import.meta.url).pathname;
  let child = spawnSync(process.execPath, ['--experimental-strip-types', main], { env, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(await readFile(join(temp, 'valid/PREDICTED.json')),
    await readFile(join(temp, 'output/PREDICTED.json')));
  env.MAKEFUN_BOT_DIR = join(temp, 'invalid');
  child = spawnSync(process.execPath, ['--experimental-strip-types', main], { env, encoding: 'utf8' });
  assert.equal(child.status, 1); assert.match(child.stderr, /Cannot copy/);
  env.MAKEFUN_BOT_DIR = join(temp, 'missing');
  child = spawnSync(process.execPath, ['--experimental-strip-types', main], { env, encoding: 'utf8' });
  assert.equal(child.status, 1);
  original.log('PASS: calendar, EMA, exposure caps, shortability, early-close scaling/flatten, tagged round trips, stop precedence, Yahoo failure, close-boundary guard, dry-run no-POST, receipt copy and rejection guards');
} finally {
  globalThis.fetch = original.fetch; Date.now = original.now; console.log = original.log;
  await rm(temp, { recursive: true, force: true });
}
