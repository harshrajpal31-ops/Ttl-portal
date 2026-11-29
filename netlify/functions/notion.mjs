// Notion's server side. It holds the Notion key (NOTION_TOKEN), checks that the caller is a signed-in coach,
// and only ever touches the three Notion boards the Dashboard shows.
//   GET  /api/notion?op=tasks          -> Daily Tasks rows
//   GET  /api/notion?op=pipe           -> {onboarding:[rows], renewal:[rows]}
//   GET  /api/notion?op=schema         -> each board's editable columns and their options
//   GET  /api/notion?op=bodies&db=tasks|pipe -> ids of rows that have something written inside the page
//   GET  /api/notion?op=body&id=…      -> the page's content, to read in the portal
//   POST /api/notion {op:'update', id, set:{column: value}}  -> edits a row (any board above)
//   POST /api/notion {op:'create', db:'tasks', set:{…}}       -> adds a Daily Task
//   POST /api/notion {op:'done', id, done}                    -> ticks a Daily Task Done / Not started
// A row is {id, url, title, p:{column: value}, who:[first names], whoIds:[{id,name}]}; tasks also carry status and due,
// board rows carry name, stage, coach and payment, so older screens keep working.
const DB = {
  tasks: '43057484-58d4-4e26-8111-5a718f5ab531',      // Daily Tasks
  onboarding: '2943c6fb-8bab-4a9c-bcff-72b8289c8a52', // Clients (Onboarding Process)
  renewal: '1523ee8f-8025-8190-a40b-d10c32355a30',    // Clients (Renewal Process: Next Phase / Accelerator)
};
const STAGE = { onboarding: 'Onboarding Process', renewal: 'Renewal Process' };
const EDITABLE = new Set(['title', 'rich_text', 'status', 'select', 'multi_select', 'date', 'people', 'checkbox', 'number']);
const VERSION = '2022-06-28';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const norm = id => String(id || '').replace(/-/g, '').toLowerCase();
const isId = id => /^[0-9a-f-]{32,36}$/i.test(String(id || ''));

const notion = async (path, init = {}, tries = 3) => {
  const r = await fetch('https://api.notion.com/v1/' + path, {
    ...init, headers: { Authorization: 'Bearer ' + process.env.NOTION_TOKEN, 'Notion-Version': VERSION, 'content-type': 'application/json' },
  });
  if (r.status === 429 && tries > 1) { await new Promise(ok => setTimeout(ok, 700)); return notion(path, init, tries - 1); }
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(b.message || 'notion ' + r.status), { status: r.status });
  return b;
};
async function query(db) {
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
  switch (p.type) {
    case 'title': case 'rich_text': return (x || []).map(t => t.plain_text).join('');
    case 'status': case 'select': return x ? x.name.trim() : '';
    case 'multi_select': return (x || []).map(o => o.name.trim());
    case 'date': return x ? x.start : '';
    case 'people': return (x || []).map(u => u.id);
    case 'checkbox': return !!x;
    case 'number': return x ?? '';
    default: return '';
  }
};
const row = r => {
  const p = {}; let title = '', whoIds = [];
  for (const [k, v] of Object.entries(r.properties)) {
    if (!EDITABLE.has(v.type)) continue;
    p[k.trim()] = val(v);
    if (v.type === 'title') title = val(v).trim();
    if (k.trim() === 'Assign') whoIds = (v.people || []).map(u => ({ id: u.id, name: first(u.name) })).filter(u => u.name);
  }
  return { id: r.id, url: r.url, title: title || 'Untitled', p, whoIds, who: whoIds.map(u => u.name), edited: r.last_edited_time };
};
const schemaOf = async db => {
  const d = await notion(`databases/${db}`);
  return Object.entries(d.properties).filter(([, v]) => EDITABLE.has(v.type)).map(([k, v]) => ({
    name: k.trim(), type: v.type,
    options: (v[v.type]?.options || []).map(o => ({ name: o.name.trim(), color: o.color })),
    groups: v.type === 'status' ? (v.status.groups || []).map(g => ({ name: g.name, ids: g.option_ids })) : undefined,
  }));
};
// Which board a page belongs to, or null if it is none of ours.
const boardOf = async id => { const page = await notion(`pages/${id}`); const k = Object.keys(DB).find(k => norm(DB[k]) === norm(page.parent?.database_id)); return k ? { k, page } : null; };
// Turns {column: value} from the portal into Notion's property format, using the board's real column names and options.
async function toProps(db, set) {
  const d = await notion(`databases/${db}`), out = {};
  for (const [name, v] of Object.entries(set || {})) {
    const entry = Object.entries(d.properties).find(([k]) => k.trim() === name);
    if (!entry || !EDITABLE.has(entry[1].type)) throw Object.assign(new Error('Unknown column ' + name), { status: 400 });
    const [real, def] = entry, t = def.type, opt = n => (def[t].options || []).find(o => o.name.trim() === String(n).trim());
    const text = s => { s = String(s ?? ''); const parts = []; for (let i = 0; i < s.length; i += 2000) parts.push({ type: 'text', text: { content: s.slice(i, i + 2000) } }); return parts; };
    if (t === 'title' || t === 'rich_text') out[real] = { [t]: text(v) };
    else if (t === 'status') { if (!opt(v)) throw Object.assign(new Error('Unknown option ' + v), { status: 400 }); out[real] = { status: { name: opt(v).name } }; }
    else if (t === 'select') { if (v && !opt(v)) throw Object.assign(new Error('Unknown option ' + v), { status: 400 }); out[real] = { select: v ? { name: opt(v).name } : null }; }
    else if (t === 'multi_select') out[real] = { multi_select: (Array.isArray(v) ? v : []).map(n => opt(n)).filter(Boolean).map(o => ({ name: o.name })) };
    else if (t === 'date') { if (v && !/^\d{4}-\d{2}-\d{2}/.test(v)) throw Object.assign(new Error('Bad date'), { status: 400 }); out[real] = { date: v ? { start: String(v).slice(0, 10) } : null }; }
    else if (t === 'people') out[real] = { people: (Array.isArray(v) ? v : []).filter(isId).map(id => ({ id })) };
    else if (t === 'checkbox') out[real] = { checkbox: !!v };
    else if (t === 'number') out[real] = { number: v === '' || v == null ? null : Number(v) };
  }
  return out;
}
// Reads a page's content for the portal: text blocks with their formatting, two levels of nesting (toggles, list children).
const RICH = ['paragraph', 'heading_1', 'heading_2', 'heading_3', 'bulleted_list_item', 'numbered_list_item', 'to_do', 'toggle', 'quote', 'callout', 'code'];
async function blocks(id, depth = 0) {
  const out = []; let cursor;
  do {
    const b = await notion(`blocks/${id}/children?page_size=100${cursor ? '&start_cursor=' + cursor : ''}`);
    for (const k of b.results) {
      const x = k[k.type] || {}, o = { type: k.type };
      if (RICH.includes(k.type)) o.rich = (x.rich_text || []).map(t => ({ t: t.plain_text, a: t.annotations, href: t.href }));
      if (k.type === 'to_do') o.checked = !!x.checked;
      if (k.type === 'callout') o.icon = x.icon?.emoji || '';
      if (k.type === 'image') o.src = x.type === 'external' ? x.external.url : x.file?.url, o.caption = (x.caption || []).map(t => t.plain_text).join('');
      if (['bookmark', 'embed', 'link_preview', 'video', 'file', 'pdf'].includes(k.type)) o.href = x.url || x.external?.url || x.file?.url || '';
      if (k.type === 'child_page' || k.type === 'child_database') o.title = x.title || '';
      if (k.type === 'table_row') o.cells = (x.cells || []).map(c => c.map(t => t.plain_text).join(''));
      if (k.has_children && depth < 2 && k.type !== 'child_page' && k.type !== 'child_database') o.children = await blocks(k.id, depth + 1);
      out.push(o);
    }
    cursor = b.has_more ? b.next_cursor : null;
  } while (cursor && out.length < 400);
  return out;
}
// Runs f over items a few at a time, so Notion's rate limit (about 3 requests a second) is respected.
async function pool(items, n, f) { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await f(items[k]).catch(() => null); } })); return out; }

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
      const q = new URL(req.url).searchParams, op = q.get('op');
      if (op === 'tasks') return json((await query(DB.tasks)).map(row).map(r => ({ ...r, status: r.p['Status'] || 'Not started', due: r.p['Due Date'] || 'Undecided' })));
      if (op === 'pipe') {
        const board = async k => (await query(DB[k])).map(row).map(r => ({ ...r, board: k, name: r.title, stage: r.p[STAGE[k]] || 'Not started', coach: r.who.join(', '), payment: r.p['Payment'] || '' }));
        const [onboarding, renewal] = await Promise.all([board('onboarding'), board('renewal')]);
        return json({ onboarding, renewal });
      }
      if (op === 'schema') { const [tasks, onboarding, renewal] = await Promise.all([schemaOf(DB.tasks), schemaOf(DB.onboarding), schemaOf(DB.renewal)]); return json({ tasks, onboarding, renewal }); }
      if (op === 'bodies') {
        const dbs = q.get('db') === 'pipe' ? [DB.onboarding, DB.renewal] : [DB.tasks];
        const ids = (await Promise.all(dbs.map(query))).flat().map(r => r.id);
        const has = await pool(ids, 4, async id => (await notion(`blocks/${id}/children?page_size=1`)).results.length > 0);
        return json(ids.filter((id, i) => has[i]));
      }
      if (op === 'body') {
        const id = q.get('id'); if (!isId(id)) return json({ error: 'bad_request' }, 400);
        if (!(await boardOf(id))) return json({ error: 'not_allowed' }, 403);
        return json({ blocks: await blocks(id) });
      }
      return json({ error: 'bad_request' }, 400);
    }
    if (req.method === 'POST') {
      const b = await req.json().catch(() => ({}));
      if (b.op === 'done') {
        if (!isId(b.id)) return json({ error: 'bad_request' }, 400);
        const on = await boardOf(b.id); if (!on || on.k !== 'tasks') return json({ error: 'not_allowed' }, 403);
        await notion(`pages/${b.id}`, { method: 'PATCH', body: JSON.stringify({ properties: await toProps(DB.tasks, { Status: b.done ? 'Done' : 'Not started' }) }) });
        return json({ ok: true });
      }
      if (b.op === 'update') {
        if (!isId(b.id) || !b.set || typeof b.set !== 'object') return json({ error: 'bad_request' }, 400);
        const on = await boardOf(b.id); if (!on) return json({ error: 'not_allowed' }, 403);
        const page = await notion(`pages/${b.id}`, { method: 'PATCH', body: JSON.stringify({ properties: await toProps(DB[on.k], b.set) }) });
        return json({ ok: true, row: row(page) });
      }
      if (b.op === 'create') {
        if (b.db !== 'tasks' || !b.set || !String(b.set.Name || '').trim()) return json({ error: 'bad_request' }, 400);
        const page = await notion('pages', { method: 'POST', body: JSON.stringify({ parent: { database_id: DB.tasks }, properties: await toProps(DB.tasks, b.set) }) });
        const r = row(page); return json({ ok: true, row: { ...r, status: r.p['Status'] || 'Not started', due: r.p['Due Date'] || 'Undecided' } });
      }
      return json({ error: 'bad_request' }, 400);
    }
    return json({ error: 'method' }, 405);
  } catch (e) {
    return json({ error: e.status === 401 ? 'bad_key' : e.status === 404 ? 'not_shared' : e.status === 400 ? 'bad_request' : 'notion', detail: e.message }, e.status === 400 ? 400 : 502);
  }
};

export const config = { path: '/api/notion' };
