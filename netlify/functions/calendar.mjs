// Calls for the Dashboard, from each coach's Google Calendar (Calendly bookings and calls added by hand alike).
// Each coach's calendar is read through a small Google Apps Script web app that only that coach owns; its URL is a
// Netlify variable named GCAL_<NAME> (GCAL_HARSH, GCAL_SHRUTIKA). The URL never reaches the browser.
//   GET /api/calendar?coach=Harsh -> [{start, end, kind, client, title}] for today and the next 7 days
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
// Call types from the event title. Calendly titles look like "Check-in Call between Harsh Rajpal and Riya Sharma".
const KINDS = [[/master/i, 'Master check-in'], [/check[\s-]?in/i, 'Check-in call'], [/goal/i, 'Goal-setting call'], [/renewal|next phase|accelerator/i, 'Renewal call'],
  [/onboarding/i, 'Onboarding call'], [/starter/i, 'Starter call'], [/guidance/i, 'Guidance call'], [/support/i, 'Support call']];
function parse(title, coach) {
  const t = String(title || '').trim(), kind = (KINDS.find(([re]) => re.test(t)) || [])[1] || '';
  let client = '';
  const m = t.match(/\bbetween\s+(.+?)\s+and\s+(.+)$/i);
  if (m) client = [m[1], m[2]].map(s => s.trim()).find(s => !new RegExp('^' + coach + '\\b', 'i').test(s)) || '';
  else if (kind) client = t.replace(/\b(master|check[\s-]?in|goal[\s-]?setting|goal|renewal|next phase|accelerator|onboarding|starter|guidance|support|call|with|session)\b/gi, ' ')
    .replace(/[(){}\-–:|,]/g, ' ').replace(/\s+/g, ' ').trim();
  return { kind: kind || t || 'Event', client, title: t };
}
export default async req => {
  const url = process.env.VITE_SUPABASE_URL, anon = process.env.VITE_SUPABASE_ANON_KEY, auth = req.headers.get('authorization') || '';
  if (!url || !anon || !/^Bearer .+/.test(auth)) return json({ error: 'not_signed_in' }, 401);
  const who = await fetch(`${url}/auth/v1/user`, { headers: { apikey: anon, Authorization: auth } }).catch(() => null);
  if (!who || !who.ok) return json({ error: 'not_signed_in' }, 401);
  const coach = String(new URL(req.url).searchParams.get('coach') || '').trim();
  if (!/^[A-Za-z]{2,24}$/.test(coach)) return json({ error: 'bad_request' }, 400);
  const src = process.env['GCAL_' + coach.toUpperCase()];
  if (!src) return json({ error: 'not_configured' }, 404);
  try {
    if (!/^https:\/\/script\.google\.com\/(a\/macros\/[^/]+|macros)\/s\/[^/]+\/exec/.test(src.trim())) return json({ error: 'bad_link' }, 502);
    const r = await fetch(src.trim(), { redirect: 'follow' });
    const text = await r.text();
    let ev; try { ev = JSON.parse(text); } catch { return json({ error: /accounts\.google\.com|sign in|ServiceLogin/i.test(text) ? 'not_public' : 'not_json', status: r.status }, 502); }
    if (!Array.isArray(ev)) return json({ error: 'not_json' }, 502);
    return json(ev.filter(e => !e.allDay).map(e => ({ start: e.start, end: e.end, ...parse(e.title, coach) })));
  } catch (e) { return json({ error: 'calendar', detail: String(e.message || e) }, 502); }
};
export const config = { path: '/api/calendar' };
