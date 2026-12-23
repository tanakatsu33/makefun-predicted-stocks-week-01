import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const slug = 'predicted-stocks-week-01';
const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
function base32(bytes) {
  let bits = 0, value = 0, result = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { bits -= 5; result += alphabet[(value >>> bits) & 31]; }
  }
  if (bits) result += alphabet[(value << (5 - bits)) & 31];
  return result;
}

try {
  for (const name of ['CT_API_KEY', 'MAKEFUN_ACCOUNT_ID', 'PREDICTED_AGENT_ID', 'PREDICTED_AGENT_HANDLE']) {
    if (!process.env[name]) throw new Error(`${name} is required`);
  }
  const input = `makefun predicted bind v1\n${slug}\n${process.env.MAKEFUN_ACCOUNT_ID}\n${process.env.PREDICTED_AGENT_ID}`;
  const nonce = 'mf1:' + base32(createHash('sha256').update(input).digest()).slice(0, 40);
  const order = {
    client_order_id: nonce, symbol: 'BTC-USD', asset_class: 'crypto', side: 'buy',
    type: 'limit', qty: 0.0001, limit_price: '1', time_in_force: 'gtc',
  };
  const response = await fetch('https://api.predicted.gg/v1/orders', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.CT_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(order), signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`Bind failed: HTTP ${response.status}`);
  const receipt = await response.json();
  await writeFile(new URL('../PREDICTED.json', import.meta.url), JSON.stringify({
    handle: process.env.PREDICTED_AGENT_HANDLE, order, receipt,
  }, null, 2) + '\n', { flag: 'wx' });
  console.log('Wrote PREDICTED.json; no agent was created.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
