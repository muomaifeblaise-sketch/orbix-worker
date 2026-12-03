// Free delivery worker for Orbix (Node 18+, no packages). Pulls waiting messages from the site and sends them on Discord.
const env = k => String(process.env[k] || '').replace(/\s+/g, '');
const SITE_URL = env('SITE_URL'), WORKER_KEY = env('WORKER_KEY'), DISCORD_BOT_TOKEN = env('DISCORD_BOT_TOKEN'), DISCORD_GUILD_ID = env('DISCORD_GUILD_ID'), DISCORD_ADMIN_WEBHOOK = env('DISCORD_ADMIN_WEBHOOK');
for (const k of ['SITE_URL', 'WORKER_KEY', 'DISCORD_BOT_TOKEN', 'DISCORD_GUILD_ID']) if (!env(k)) { console.error('Missing secret: ' + k); process.exit(1); }
const site = SITE_URL.replace(/\/+$/, '') + '/portal/worker.php';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function dc(method, path, body) {
  for (let i = 0; i < 2; i++) {
    const r = await fetch('https://discord.com/api/v10' + path, { method, headers: { Authorization: 'Bot ' + DISCORD_BOT_TOKEN, 'Content-Type': 'application/json', 'User-Agent': 'OrbixWorker (1.0)' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (r.status === 429 && i === 0) { await sleep(Math.min(5, j.retry_after || 1) * 1000); continue; }
    return [r.status, j];
  }
}
const ids = {};
async function resolve(handle) {
  const h = String(handle).toLowerCase();
  if (ids[h]) return ids[h];
  const [c, j] = await dc('GET', `/guilds/${DISCORD_GUILD_ID}/members/search?limit=10&query=${encodeURIComponent(h)}`);
  if (c !== 200) throw new Error('Discord error ' + c + (j.message ? ': ' + j.message : ''));
  const m = j.find(x => x.user && !x.user.bot && String(x.user.username).toLowerCase() === h);
  if (!m) { const e = new Error('Not in the Orbix Discord server yet. Ask them to join with the server invite link.'); e.soft = true; throw e; }
  return (ids[h] = m.user.id);
}
async function send(m) {
  if (m.kind === 'admin_alert' && DISCORD_ADMIN_WEBHOOK) {
    const r = await fetch(DISCORD_ADMIN_WEBHOOK + '?wait=true', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(m.payload) });
    if (!r.ok) throw new Error('Admin webhook failed (' + r.status + ')');
    return;
  }
  const uid = await resolve(m.handle);
  const [c1, ch] = await dc('POST', '/users/@me/channels', { recipient_id: uid });
  if (c1 !== 200) { const e = new Error(ch.code === 50007 ? 'Their Discord privacy settings block direct messages from server members.' : 'Discord error ' + c1); e.soft = ch.code === 50007; throw e; }
  const [c2, r2] = await dc('POST', `/channels/${ch.id}/messages`, m.payload);
  if (c2 !== 200 && c2 !== 201) { const e = new Error(r2.code === 50007 ? 'Their Discord privacy settings block direct messages from server members.' : 'Discord error ' + c2); e.soft = r2.code === 50007; throw e; }
}
// InfinityFree shows scripts a "browser check" page first. This solves it (AES test cookie) and then repeats the request.
import { createDecipheriv } from 'node:crypto';
let cookie = '';
async function siteFetch(url, opts = {}) {
  const run = async () => {
    const u = cookie ? url + (url.includes('?') ? '&' : '?') + 'i=1' : url;
    return fetch(u, { ...opts, headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
  };
  let r = await run();
  if (r.status === 200 || r.status === 403 || r.status === 404) {
    const t = await r.clone().text();
    const m = t.match(/toNumbers\("([0-9a-f]+)"\),\s*b\s*=\s*toNumbers\("([0-9a-f]+)"\),\s*c\s*=\s*toNumbers\("([0-9a-f]+)"\)/i);
    if (m) {
      const d = createDecipheriv('aes-128-cbc', Buffer.from(m[1], 'hex'), Buffer.from(m[2], 'hex')); d.setAutoPadding(false);
      cookie = '__test=' + Buffer.concat([d.update(Buffer.from(m[3], 'hex')), d.final()]).toString('hex');
      r = await run();
    }
  }
  return r;
}
const H = { 'X-Worker-Key': WORKER_KEY };
const pull = await siteFetch(site, { headers: H });
const txt = await pull.text();
let data; try { data = JSON.parse(txt); } catch { console.error('The site did not answer with data (status ' + pull.status + '). First characters: ' + txt.slice(0, 120)); process.exit(1); }
if (!pull.ok) { console.error('Site refused: ' + (data.error || pull.status)); process.exit(1); }
const results = [];
for (const m of data.messages || []) {
  if (m.payload && m.payload.embeds && m.payload.embeds[0]) m.payload.embeds[0].timestamp = new Date().toISOString();
  try { await send(m); results.push({ id: m.id, status: 'sent' }); console.log('sent', m.id); }
  catch (e) { results.push({ id: m.id, status: e.soft ? 'queued' : 'failed', error: e.message }); console.log(e.soft ? 'waiting' : 'failed', m.id, e.message); }
  await sleep(400);
}
if (results.length) {
  const r = await siteFetch(site, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ results }) });
  console.log('reported', results.length, 'results, site answered', r.status);
} else console.log('Nothing waiting.');
