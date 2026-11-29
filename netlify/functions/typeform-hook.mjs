// Typeform calls this the moment someone submits one of our forms (a webhook on each form, set up once from Manage team).
// The payload itself is never trusted: the response is fetched back from Typeform with our own key before anything is saved.
import { FORMS, db, fetchOne, saveOne, summarizeUntil } from '../lib/typeform.mjs';
const ok = (b = {}) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
export default async req => {
  const t0 = Date.now();
  if (req.method !== 'POST') return ok({ ignored: 'method' });
  if (!process.env.TYPEFORM_TOKEN || !process.env.SUPABASE_SERVICE_ROLE_KEY) return new Response('not configured', { status: 503 });
  const body = await req.json().catch(() => null), fr = body?.form_response;
  const formId = fr?.form_id, token = fr?.token;
  if (!formId || !token || !FORMS[formId] || !/^[A-Za-z0-9]{8,64}$/.test(token)) return ok({ ignored: 'not one of ours' });
  const D = db();
  const it = await fetchOne(formId, token);
  if (!it) return ok({ ignored: 'not found at Typeform' });
  const saved = await saveOne(D, formId, it);
  const sum = saved.saved && saved.saved !== 'ck' ? await summarizeUntil(D, t0 + 8500) : {};
  return ok({ ...saved, ...sum });
};
export const config = { path: '/api/typeform-hook' };
