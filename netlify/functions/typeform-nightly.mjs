// Safety net: every night at 2:00 am IST, saves any form Typeform failed to deliver and writes summaries still missing.
import { db, pullNew, summarizeUntil } from '../lib/typeform.mjs';
export default async () => {
  if (!process.env.TYPEFORM_TOKEN || !process.env.SUPABASE_SERVICE_ROLE_KEY) return;
  const t0 = Date.now(), D = db();
  const r = await pullNew(D, t0 + 15000);
  const s = await summarizeUntil(D, t0 + 27000);
  console.log('typeform nightly', JSON.stringify({ ...r, ...s }));
};
export const config = { schedule: '30 20 * * *' };
