// The portal's Typeform controls, for signed-in coaches:
//   GET  ?op=pending                       -> forms waiting for a coach to pick the client
//   POST {op:'pull'}                       -> "Check Typeform now": saves anything new, then writes waiting summaries
//   POST {op:'summaries'}                  -> writes summaries still missing (called quietly when the Dashboard opens)
//   POST {op:'assign', token, form_id, client_id} -> saves a waiting form to the client the coach picked
//   POST {op:'dismiss', token}             -> removes a waiting form from the list (it stays in Typeform)
//   POST {op:'hooks'}                      -> switches on instant updates on every form (head coach)
import { FORMS, db, fetchOne, saveOne, pullNew, summarizeUntil, registerHooks } from '../lib/typeform.mjs';
const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
export default async req => {
  const t0 = Date.now();
  if (!process.env.TYPEFORM_TOKEN || !process.env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: 'not_configured' }, 503);
  const url = process.env.VITE_SUPABASE_URL, anon = process.env.VITE_SUPABASE_ANON_KEY, auth = req.headers.get('authorization') || '';
  if (!url || !anon || !/^Bearer .+/.test(auth)) return json({ error: 'not_signed_in' }, 401);
  const who = await fetch(`${url}/auth/v1/user`, { headers: { apikey: anon, Authorization: auth } }).catch(() => null);
  if (!who || !who.ok) return json({ error: 'not_signed_in' }, 401);
  const D = db();
  try {
    if (req.method === 'GET') {
      const { data, error } = await D.from('settings').select('key,value').like('key', 'tf_pending:%');
      if (error) throw error;
      return json(data.map(r => ({ token: r.key.slice(11), ...r.value })).sort((a, b) => String(b.submitted_at).localeCompare(String(a.submitted_at))));
    }
    const b = await req.json().catch(() => ({}));
    if (b.op === 'pull') { const r = await pullNew(D, t0 + 6000); return json({ ...r, ...(await summarizeUntil(D, t0 + 8500)) }); }
    if (b.op === 'summaries') return json(await summarizeUntil(D, t0 + 8500));
    if (b.op === 'assign') {
      if (!FORMS[b.form_id] || !b.token || !b.client_id) return json({ error: 'bad_request' }, 400);
      const it = await fetchOne(b.form_id, b.token); if (!it) return json({ error: 'not_found' }, 404);
      const r = await saveOne(D, b.form_id, it, b.client_id);
      return json({ ...r, ...(r.saved && r.saved !== 'ck' ? await summarizeUntil(D, t0 + 8500) : {}) });
    }
    if (b.op === 'dismiss') { if (!b.token) return json({ error: 'bad_request' }, 400); await D.from('settings').delete().eq('key', 'tf_pending:' + b.token); return json({ ok: true }); }
    if (b.op === 'hooks') return json({ hooks: await registerHooks('https://portal.twicethelean.com/api/typeform-hook') });
    return json({ error: 'bad_request' }, 400);
  } catch (e) { return json({ error: 'typeform', detail: e.message }, 502); }
};
export const config = { path: '/api/typeform-sync' };
