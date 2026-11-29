// Notion's server side. It holds the Notion key (NOTION_TOKEN), checks that the caller is a signed-in coach,
// and only ever touches the three Notion boards the Dashboard shows.
//   GET  /api/notion?op=tasks   -> Daily Tasks: [{id, title, status, due, who:[first names]}]
//   GET  /api/notion?op=pipe    -> {onboarding:[...], renewal:[...]}: [{name, stage, coach, payment}]
//   POST /api/notion {op:'done', id, done} -> ticks a Daily Tasks row Done (or back to Not started)
const DB = {
  tasks: '43057484-58d4-4e26-8111-5a718f5ab531',      // Daily Tasks
  onboarding: '2943c6fb-8bab-4a9c-bcff-72b8289c8a52', // Clients (Onboarding Process)
  renewal: '1523ee8f-8025-8190-a40b-d10c32355a30',    // Clients (Renewal Process: Next Phase / Accelerator)
};
const VERSION = '2022-06-28';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const norm = id => String(id || '').replace(/-/g, '').toLowerCase();

const notion = (path, init = {}) => fetch('https://api.notion.com/v1/' + path, {
  ...init,
  headers: { Authorization: 'Bearer ' + process.env.NOTION_TOKEN, 'Notion-Version': VERSION, 'content-type': 'application/json' },
}).then(async r => { const b = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(b.message || 'notion ' + r.status), { status: r.status }); return b; });

async function rows(db) {
  const out = []; let cursor;
  do {
    const b = await notion(`databases/${db}/query`, { method: 'POST', body: JSON.stringify({ page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }) });
    out.push(...b.results); cursor = b.has_more ? b.next_cursor : null;
  } while (cursor && out.length < 1000);
  return out;
}
// "Harsh Rajpal" -> "Harsh", "shrutika satam 4014" -> "Shrutika": the coach names the portal uses.
const first = n => { const w = String(n || '').trim().split(/\s+/)[0] || ''; return w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : ''; };
const val = p => {
  if (!p) return '';
  const x = p[p.type];
  if (p.type === 'title' || p.type === 'rich_text') return (x || []).map(t => t.plain_text).join('').trim();
  if (p.type === 'status' || p.type === 'select') return x ? x.name.trim() : '';
  if (p.type === 'people') return (x || []).map(u => first(u.name)).filter(Boolean);
  return '';
};
const prop = (P, name) => P[name] || P[name + ' '] || Object.entries(P).find(([k]) => k.trim() === name)?.[1];

export default async req => {
  if (!process.env.NOTION_TOKEN) return json({ error: 'not_configured' }, 503);
  // Only a signed-in coach of this portal may use the key.
  const url = process.env.VITE_SUPABASE_URL, anon = process.env.VITE_SUPABASE_ANON_KEY;
  const auth = req.headers.get('authorization') || '';
  if (!url || !anon || !/^Bearer .+/.test(auth)) return json({ error: 'not_signed_in' }, 401);
  const who = await fetch(`${url}/auth/v1/user`, { headers: { apikey: anon, Authorization: auth } }).catch(() => null);
  if (!who || !who.ok) return json({ error: 'not_signed_in' }, 401);

  try {
    if (req.method === 'GET') {
      const op = new URL(req.url).searchParams.get('op');
      if (op === 'tasks') return json((await rows(DB.tasks)).map(r => ({
        id: r.id, url: r.url, title: val(prop(r.properties, 'Name')) || 'Untitled',
        status: val(prop(r.properties, 'Status')) || 'Not started', due: val(prop(r.properties, 'Due Date')) || 'Undecided',
        who: val(prop(r.properties, 'Assign')) || [],
      })));
      if (op === 'pipe') {
        const board = async (db, stageProp) => (await rows(db)).map(r => ({
          name: val(prop(r.properties, 'Name')) || 'Untitled', stage: val(prop(r.properties, stageProp)) || 'Not started',
          coach: (val(prop(r.properties, 'Assign')) || []).join(', '), payment: val(prop(r.properties, 'Payment')), url: r.url,
        }));
        const [onboarding, renewal] = await Promise.all([board(DB.onboarding, 'Onboarding Process'), board(DB.renewal, 'Renewal Process')]);
        return json({ onboarding, renewal });
      }
      return json({ error: 'bad_request' }, 400);
    }
    if (req.method === 'POST') {
      const { op, id, done } = await req.json().catch(() => ({}));
      if (op !== 'done' || !/^[0-9a-f-]{32,36}$/i.test(String(id || ''))) return json({ error: 'bad_request' }, 400);
      // Only rows of the Daily Tasks board can be changed from the portal.
      const page = await notion(`pages/${id}`);
      if (norm(page.parent?.database_id) !== norm(DB.tasks)) return json({ error: 'not_allowed' }, 403);
      await notion(`pages/${id}`, { method: 'PATCH', body: JSON.stringify({ properties: { Status: { status: { name: done ? 'Done' : 'Not started' } } } }) });
      return json({ ok: true });
    }
    return json({ error: 'method' }, 405);
  } catch (e) {
    return json({ error: e.status === 401 ? 'bad_key' : e.status === 404 ? 'not_shared' : 'notion', detail: e.message }, 502);
  }
};

export const config = { path: '/api/notion' };
