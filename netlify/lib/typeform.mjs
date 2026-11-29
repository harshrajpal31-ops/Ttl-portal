// Typeform -> portal, shared by the instant webhook, the "Check Typeform now" button and the nightly safety check.
// Same rules as the November import: onboarding forms match on the first and last name typed in the form;
// Next Phase / Accelerator and weekly check-in forms match on the name in the form link (hidden field).
// Anything unclear is never guessed: it waits under "Forms to match" for a coach to pick the client.
import { createClient } from '@supabase/supabase-js';
import Anthropic from '@anthropic-ai/sdk';

// ---------- the forms ----------
export const FORMS = {
  cxnxmVaA: { kind: 'ob', label: "Harsh's onboarding form", first: 'xFJvpuljjCSl', last: 'iKV04aFFLE0q', email: 'S805NAmvFOaf' },
  bdT7rElU: { kind: 'ob', label: "Shrutika's onboarding form", first: 'RhkceWR7BCSk', last: '2UiKXFiG5qEn', email: 'dWEgKXY9EXRj' },
  N0XYQnhc: { kind: 'ob', label: "Shrutika's onboarding form (old)", first: 'CFhK30AGQIBX', last: 'c6GRuPcHQdE3', email: 'KcybX008qIEW' },
  hV1ATWrG: { kind: 'ren', label: 'Next Phase OB questionnaire', type: 'Next Phase' },
  M18epO23: { kind: 'ren', label: 'Accelerator Method onboarding', type: 'Accelerator Method' },
  dBKZPXLU: { kind: 'ren', label: 'Accelerator Method onboarding', type: 'Accelerator Method' },
  sIxmZy21: { kind: 'ck', label: 'Fat loss Form' }, zoxN0bGC: { kind: 'ck', label: "Harsh's fat loss Checkin" },
  daNxqEge: { kind: 'ck', label: "Harsh's Next phase Checkin" }, bMgBpcjy: { kind: 'ck', label: 'Accelerator / Next phase' },
  V9KQ2RVz: { kind: 'ck', label: 'Muscle Gain Checkin' }, eaqMQB98: { kind: 'ck', label: 'NC check-in form' },
  XRpahfhD: { kind: 'ck', label: 'Harsh NC form' }, X5X3C0jK: { kind: 'ck', label: "Shrutika's Fat loss Master" },
  shYnmzi6: { kind: 'ck', label: 'Shrutika Accelerator Master' }, VTevqM4g: { kind: 'ck', label: 'Recovery Check-In' },
};
const KIND_NAME = { ob: 'onboarding form', ren: 'Next Phase form', ck: 'check-in' };

// ---------- helpers ----------
export const db = () => createClient(process.env.VITE_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const must = async q => { const r = await q; if (r.error) throw new Error(r.error.message); return r.data; };
const k = s => String(s ?? '').toLowerCase().replace(/[^a-z]/g, '');
// The same person under two spellings (confirmed by Harsh during the import).
const SAME = { adityakhandelwal: 'adikhandelwal', adityaaggarwal: 'adityaagrawal', sehejtalreja: 'ketkirelan', anilkumarkelani: 'anilkelani', harshitawadhva: 'harshitawadhwa' };
const K = s => SAME[k(s)] || k(s);
// Onboarding names typed differently from the client's name in the portal (confirmed by Harsh).
const OB_ALIAS = { adityakhandelwal: 'Adi Khandelwal', adityaaggarwal: 'Aditya Agrawal', ajaygarggarg: 'Ajay Garg', anilkumarkelani: 'Anil Kelani', anishmiamia: 'Anish Mia',
  harshkalrakalra: 'Harsh Kalra', drpoojachoudhary: 'Pooja Choudhary', drsomendrakaviraj: 'Somendra Kaviraj', vanshbrijeshdesai: 'Vansh Desai', sehejtalreja: 'Ketki Relan' };
const NEWEST = new Set(['rishabh', 'keshav', 'kunal', 'priya', 'aakanksha', 'jyoti', 'sahil']); // shared first names: newest client wins

export async function tf(path) {
  const r = await fetch('https://api.typeform.com/' + path, { headers: { Authorization: 'Bearer ' + process.env.TYPEFORM_TOKEN } });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(b.description || 'typeform ' + r.status), { status: r.status });
  return b;
}
const DEF = {};
async function titles(formId) {
  if (DEF[formId]) return DEF[formId];
  const f = await tf('forms/' + formId), m = {};
  const walk = fs => (fs || []).forEach(x => { m[x.id] = x.title; walk(x.properties?.fields); });
  walk(f.fields);
  return (DEF[formId] = { title: f.title, m });
}
const val = a => {
  let v = a[a.type];
  if (v && typeof v === 'object' && !Array.isArray(v)) v = v.label || (v.labels || []).join(', ') || v.other || '';
  if (Array.isArray(v)) v = v.join(', ');
  if (typeof v === 'boolean') v = v ? 'Yes' : 'No';
  if (a.type === 'date' && v) v = String(v).slice(0, 10);
  return v == null ? '' : String(v).trim();
};
const tt = t => { t = String(t || '').replace(/\{\{[^}]+\}\}/g, '').replace(/\*/g, '').trim().replace(/^[\s?:\-"“”,]+|[\s?:\-"“”]+$/g, ''); return t.charAt(0).toUpperCase() + t.slice(1); };
const SKIP = /phone|date of birth|picture|upload|photo/i;
function qa(def, it) {
  const out = [];
  for (const a of it.answers || []) { const t = def.m[a.field.id] || '', v = val(a); if (v && !SKIP.test(t)) out.push([tt(t), v]); }
  return out;
}
const SECS = [['Basics', /first name/i], ['Goal and history', /primary goal/i], ['Medical', /medical conditions/i], ['Training', /been to a gym/i], ['Food', /dietary preferences/i],
  ['Lifestyle', /binge eat when you are stressed/i], ['Sleep and stress', /satisfied with the amount of sleep/i], ['Tech and commitment', /user\?|smart watch/i]];
function sections(rows, onboarding) {
  if (!onboarding) return rows.length ? [['Form answers', rows]] : [];
  const out = []; let cur = null;
  for (let [t, v] of rows) {
    for (const [name, rx] of SECS) if (rx.test(t) && !out.some(o => o[0] === name)) { cur = [name, []]; out.push(cur); }
    if (!cur) { cur = ['Basics', []]; out.push(cur); }
    if (/^(explain in detail|what changes)$/i.test(t)) t = cur[1].length ? cur[1][cur[1].length - 1][0] + ' · detail' : 'Detail';
    cur[1].push([t, v]);
  }
  return out.filter(s => s[1].length);
}
const no = v => !v || /^(no|none|na|n\/a|nil|nothing|-)\.?$/i.test(String(v).trim());
// The health and food profile from an onboarding form (same as the import, plus the client's own words and the surgery year).
function extract(secs) {
  const m = {}; secs.forEach(s => s[1].forEach(([t, v]) => { if (!(t.toLowerCase() in m)) m[t.toLowerCase()] = v; }));
  const pick = (...ks) => { for (const key of ks) for (const t in m) if (t.includes(key) && m[t]) return m[t]; return ''; };
  const med = [], flags = [];
  const cond = pick('medical conditions'), cur = pick('currently receiving medical treatment');
  const condD = (Object.entries(m).find(([t]) => t.startsWith('have you ever experienced') && t.endsWith('· detail')) || [])[1] || '';
  const curD = (Object.entries(m).find(([t]) => t.startsWith('are you currently receiving medical') && t.endsWith('· detail')) || [])[1] || '';
  if (cond && !/none/i.test(cond)) med.push(cond + (!no(condD) ? ` (in their words: ${condD})` : ''));
  else if (!no(condD)) med.push(`In their words: ${condD}`);
  if (cur && !/none of the above/i.test(cur)) med.push('Current: ' + cur + (!no(curD) ? ` (in their words: ${curD})` : ''));
  const yr = pick('which year was the surgery');
  for (const [lab, key] of [['Surgery', 'what type of surgeries'], ['Family history', 'family history'], ['Medicines / supplements', 'which meds/supplements'], ['Pain / injury', 'type of pain/discomfort/injury'], ['Digestion', 'digestive health']]) {
    const v = pick(key);
    if (v && !((key === 'family history' || key === 'digestive health') && /none|normal/i.test(v))) med.push(`${lab}: ${v}${lab === 'Surgery' && !no(yr) ? ` (${/^\d{4}/.test(yr) ? 'in ' + yr : yr})` : ''}`);
  }
  for (const w of ['Feel Dizzy During Exercise', 'Blackouts more often', 'Breathlessness', 'Anxiety Issues / Clinical depression', 'Currently Pregnant or recently Given birth', 'Planning for a child', 'Heart Problems'])
    if ((cond + ' ' + cur).toLowerCase().includes(w.toLowerCase())) flags.push(w.replace('Anxiety Issues / Clinical depression', 'Anxiety / depression reported'));
  if (pick('binge eat when you are stressed') === 'Yes') flags.push('Binge eats when stressed');
  let diet = pick('dietary preferences'); diet = { 'vegetarian but consume eggs': 'Vegetarian + eggs', 'non vegetarian': 'Non-vegetarian', vegetarian: 'Vegetarian', vegan: 'Vegan' }[diet.toLowerCase()] || diet;
  const food = []; let allergy = false;
  const al = pick('what food allergies'); if (!no(al)) { food.push('Allergy: ' + al); allergy = true; }
  for (const [lab, key] of [['Intolerance', 'what kind of food intolerances'], ['Indigestion', 'which food causes indigestion'], ['Avoids', 'not comfortable eating']]) { const v = pick(key); if (!no(v)) food.push(`${lab}: ${v}`); }
  const g = pick('primary goal'), goal = /fat loss/i.test(g) ? 'Fat Loss' : /muscle gain/i.test(g) ? 'Muscle Gain' : /lifestyle|health|maintenance/i.test(g) ? 'Recovery / Health' : '';
  const wt = parseFloat((pick('weight (in kgs)').match(/[\d.]+/) || [])[0]) || null;
  return { profile: { sum: '', med: med.length ? med : ['None reported'], flags, diet: diet || 'Not stated', food: food.join('. ') || 'None reported', allergy }, goal, wt, email: pick('e-mail'), meds: pick('which meds/supplements') };
}
const renewMed = rows => rows.filter(([t, v]) => /medical|injur|pain|surgery|health issue|new condition/i.test(t) && !no(v)).map(([t, v]) => `${t}: ${v}`).slice(0, 6);

// ---------- who is it? ----------
async function people(D) {
  const [cl, sr] = await Promise.all([must(D.from('clients').select('id,name,coach,expired_at,profile,goal,body,email')), must(D.from('sheet_rows').select('client_id,start'))]);
  const start = Object.fromEntries(sr.map(r => [r.client_id, r.start]));
  const all = cl.map(c => ({ ...c, start: start[c.id] || '', key: K(c.name), first: k(c.name.split(/\s+/)[0]) }));
  const P = all.filter(c => !c.expired_at); P.expired = all.filter(c => c.expired_at); return P;
}
function matchOb(P, def, f, it) {
  const A = Object.fromEntries((it.answers || []).map(a => [a.field.id, val(a)]));
  let fn = A[f.first], ln = A[f.last];
  if (!fn) { const e = Object.entries(def.m); fn = A[(e.find(([, t]) => /first name/i.test(t)) || [])[0]] || ''; ln = A[(e.find(([, t]) => /last name/i.test(t)) || [])[0]] || ''; }
  const typed = `${fn || ''} ${ln || ''}`.trim(), a = k(fn), b = k(ln);
  if (!a) return { typed, why: 'No name in the form' };
  const alias = OB_ALIAS[a + b]; if (alias) { const c = P.find(p => p.name === alias); if (c) return { typed, c }; }
  const exact = P.filter(p => p.key === K(a + b) || k(p.name) === a + b);
  if (exact.length === 1) return { typed, c: exact[0] };
  const close = P.filter(p => { const [cf, ...rest] = p.name.split(/\s+/), cl = k(rest.join(' ')); return k(cf) === a && b && cl && (b.startsWith(cl.slice(0, 3)) || cl.startsWith(b.slice(0, 3))); });
  if (close.length === 1) return { typed, c: close[0] };
  return { typed, why: close.length > 1 || exact.length > 1 ? `More than one client called ${typed}` : `No active client called ${typed}` };
}
function matchHidden(P, formId, it) {
  const h = it.hidden || {}, typed = h.name || h.first_name || '', n = K(typed);
  if (!n) return { typed, why: 'The form link had no name in it' };
  let cs = P.filter(p => p.key === n); if (!cs.length) cs = P.filter(p => p.first === n);
  if (cs.length === 1) return { typed, c: cs[0] };
  if (!cs.length) { const ex = P.expired.filter(p => p.key === n || p.first === n); return { typed, why: ex.length ? `${ex.map(c => c.name).join(', ')} ${ex.length > 1 ? 'are' : 'is'} in Expired` : `No active client called ${typed}` }; }
  const pickKey = key => cs.find(p => p.key === key);
  if (n === 'manisha' && pickKey('manishasinghal')) return { typed, c: pickKey('manishasinghal') };
  if (n === 'yash') { const c = pickKey(['sIxmZy21', 'zoxN0bGC', 'X5X3C0jK'].includes(formId) ? 'yashrathi' : 'yashkeswani'); if (c) return { typed, c }; }
  if (NEWEST.has(n)) { const c = [...cs].sort((x, y) => String(y.start).localeCompare(String(x.start)))[0]; if (c && c.start) return { typed, c }; }
  return { typed, why: `${cs.length} active clients are called ${typed}: ${cs.map(c => c.name).join(', ')}` };
}

// ---------- save one form ----------
async function seen(D, token) {
  const [a, b, c] = await Promise.all([must(D.from('phases').select('id').eq('typeform_response_id', token)), must(D.from('checkins').select('id').eq('typeform_response_id', token)), must(D.from('settings').select('key').eq('key', 'tf_pending:' + token))]);
  return a.length || b.length || c.length;
}
const log = (D, c, title, detail) => D.from('change_log').insert({ who: 'Typeform', via: 'job', client_id: c?.id || null, client_name: c?.name || null, field: title, new_value: { title, detail, kind: 'typeform', src: 'typeform' } });
async function hold(D, formId, it, typed, why, def) {
  const f = FORMS[formId];
  await must(D.from('settings').upsert({ key: 'tf_pending:' + it.token, value: { form_id: formId, form: f.label, kind: f.kind, typed, why, submitted_at: it.submitted_at, at: new Date().toISOString() } }));
  await log(D, null, `📥 ${KIND_NAME[f.kind]} needs matching`, `${typed || 'No name'} · ${f.label}. ${why}.`);
  return { held: true, why };
}
// Saves one Typeform response. clientId forces the client (a coach picked it under "Forms to match").
export async function saveOne(D, formId, it, clientId) {
  const f = FORMS[formId]; if (!f) return { skipped: 'unknown form' };
  if (!clientId && await seen(D, it.token)) return { skipped: 'already saved' };
  const def = await titles(formId), rows = qa(def, it), P = await people(D);
  let c, typed = '';
  if (clientId) { c = P.find(p => p.id === clientId); if (!c) throw new Error('Client not found'); }
  else { const m = f.kind === 'ob' ? matchOb(P, def, f, it) : matchHidden(P, formId, it); typed = m.typed; if (!m.c) return hold(D, formId, it, typed, m.why, def); c = m.c; }
  const date = String(it.submitted_at).slice(0, 10);
  if (f.kind === 'ck') {
    await must(D.from('checkins').upsert({ client_id: c.id, form: (def.title || f.label).trim(), submitted_at: it.submitted_at, answers: rows, typeform_response_id: it.token }, { onConflict: 'typeform_response_id' }));
    await log(D, c, '📝 Weekly check-in received', `${f.label}`);
  } else if (f.kind === 'ob') {
    const ex = await must(D.from('phases').select('id,date,typeform_response_id').eq('client_id', c.id).eq('n', 0));
    if (ex.length && !clientId) return hold(D, formId, it, typed || c.name, `${c.name} already has an onboarding form (${ex[0].date || 'no date'}). Returning client?`, def);
    const secs = sections(rows, true), x = extract(secs);
    if (ex.length) await must(D.from('phases').update({ type: 'Onboarding', form: f.label, date, summary: '', med: [], secs, typeform_response_id: it.token }).eq('id', ex[0].id));
    else await must(D.from('phases').insert({ client_id: c.id, n: 0, type: 'Onboarding', form: f.label, date, summary: '', med: [], secs, typeform_response_id: it.token }));
    const upd = { ob_form: f.label, ob_date: date };
    const prof = c.profile || {};
    if (!prof.sum || /no onboarding form/i.test(prof.sum) || clientId) upd.profile = { ...x.profile, ...(x.meds && !no(x.meds) ? { meds_todo: true } : {}) };
    if (x.goal && c.goal === 'Not set') { upd.goal = x.goal; upd.goal_src = 'From onboarding form'; }
    if (x.wt && !(c.body || {}).onboarding_weight) upd.body = { ...(c.body || {}), onboarding_weight: x.wt };
    if (x.email && !c.email) upd.email = x.email;
    await must(D.from('clients').update(upd).eq('id', c.id));
    await log(D, c, '🤝 Onboarding form received', f.label);
  } else {
    const ex = await must(D.from('phases').select('n').eq('client_id', c.id));
    const n = Math.max(0, ...ex.map(p => p.n)) + 1;
    await must(D.from('phases').insert({ client_id: c.id, n, type: f.type, form: f.label, date, summary: '', med: renewMed(rows), secs: sections(rows, false), typeform_response_id: it.token }));
    await log(D, c, `🚀 ${f.type} form received`, `Phase ${n} · ${f.label}`);
  }
  if (clientId) await D.from('settings').delete().eq('key', 'tf_pending:' + it.token);
  return { saved: f.kind, client: c.name };
}
export async function fetchOne(formId, token) {
  const r = await tf(`forms/${formId}/responses?included_response_ids=${encodeURIComponent(token)}&page_size=1`);
  return (r.items || [])[0] || null;
}
// Everything submitted since the last check (with a day of overlap; saved forms are skipped).
export async function pullNew(D, deadline) {
  const st = (await must(D.from('settings').select('value').eq('key', 'tf_sync')))[0]?.value || {};
  const since = new Date(new Date(st.at || Date.now() - 3 * 864e5).getTime() - 864e5).toISOString().slice(0, 19);
  const started = new Date().toISOString(), out = { saved: 0, held: 0, skipped: 0, errors: [] };
  let complete = true;
  for (const id of Object.keys(FORMS)) {
    if (Date.now() > deadline) { complete = false; break; }
    try {
      const r = await tf(`forms/${id}/responses?since=${since}&completed=true&page_size=200&sort=submitted_at,asc`);
      for (const it of r.items || []) {
        if (Date.now() > deadline) { complete = false; break; }
        const x = await saveOne(D, id, it).catch(e => ({ error: e.message }));
        if (x.saved) out.saved++; else if (x.held) out.held++; else if (x.error) out.errors.push(`${FORMS[id].label}: ${x.error}`); else out.skipped++;
      }
    } catch (e) { out.errors.push(`${FORMS[id].label}: ${e.message}`); complete = false; }
  }
  if (complete) await must(D.from('settings').upsert({ key: 'tf_sync', value: { at: started } }));
  return { ...out, complete };
}

// ---------- summaries (Claude) ----------
const STYLE = `You write the short client summaries a fitness coach reads in their coaching portal (Twice the Lean, India).
Write one paragraph, 60-110 words, plain and factual, in the coach's shorthand style. No headings, no bullet points, no advice.
Onboarding form: start with "age, gender, profession; height and weight." Then the goal and past attempts, medical issues, food and social habits (drinking, eating out, stress eating), sleep, gym experience and days per week, and end with "Readiness N/10."
Next Phase / Accelerator form: start with "Rated the last phase <excellent / average / not up to the mark>: <why>; adherence N/10." Then new health issues, what changed, what they want next (focus areas, intensity, food changes, events or travel).
Never use gendered pronouns unless the form states the gender. Use only what the form says; never invent.
Examples of the style:
- 28, female, self-employed; 5'4" and 84 kg. Wants healthy, sustainable weight loss, more energy and better hormone balance; lost 15 kg before in 4–6 months and regained it through inconsistency. PCOS since 17 with irregular cycles; back pain, low energy and breathlessness; family history of diabetes. Very social with 4–8 pegs at events, binge eats when stressed, skips breakfast and wakes lethargic. Gym experience, strength training, 5 days a week. Readiness 10/10.
- Rated the last phase excellent after losing almost 8 kg in three months, though the last month could have been better; adherence 8/10. Staying disciplined with food worked best; night cravings now under control. Calmer, better mood. Only does steps, no workouts. Wants to lose another 6–7 kg, whole-body focus and more frequent check-ins; possible short vacation in December.
If the form lists medicines or supplements, also return each one with a one-line note on what it is and what it is used for (for example "Telma 40: telmisartan 40 mg, blood pressure medicine"). Spell out the likely real name when the client misspelled it and say "Confirm with the client" when unsure; say "Not sure what this is. Ask the client." when you cannot tell.`;
const SCHEMA = { type: 'object', additionalProperties: false, required: ['summary', 'medicines'],
  properties: { summary: { type: 'string' }, medicines: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'what'], properties: { name: { type: 'string' }, what: { type: 'string' } } } } } };
// Writes the summary for one form still missing one. Returns null when there is nothing left to do.
export async function summarizeNext(D, signal) {
  const [ph] = await must(D.from('phases').select('id,client_id,n,type,form,date,secs').or('summary.is.null,summary.eq.').not('typeform_response_id', 'is', null).order('created_at', { ascending: true }).limit(1));
  if (!ph) return null;
  const text = (ph.secs || []).map(([h, rows]) => `## ${h}\n` + rows.map(([q, a]) => `${q}: ${a}`).join('\n')).join('\n\n');
  const client = new Anthropic();
  const msg = await client.beta.messages.create({
    model: 'claude-opus-5-5', max_tokens: 4000,
    betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    system: [{ type: 'text', text: STYLE, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: `${ph.n === 0 ? 'Onboarding form' : ph.type + ' form'} submitted ${ph.date}.\n\n${text}` }],
  }, { signal });
  if (msg.stop_reason === 'refusal') throw new Error('Claude declined this form');
  const out = JSON.parse(msg.content.filter(b => b.type === 'text').map(b => b.text).join(''));
  await must(D.from('phases').update({ summary: out.summary.trim() }).eq('id', ph.id));
  if (ph.n === 0) {
    const [c] = await must(D.from('clients').select('profile').eq('id', ph.client_id));
    const p = { ...(c?.profile || {}) };
    if (!p.sum) p.sum = out.summary.trim();
    if (out.medicines?.length && (p.meds_todo || !p.meds)) p.meds = out.medicines.map(m => ({ n: m.name, d: m.what }));
    delete p.meds_todo;
    await must(D.from('clients').update({ profile: p }).eq('id', ph.client_id));
  }
  return { client_id: ph.client_id, n: ph.n };
}
export async function summarizeUntil(D, deadline) {
  let done = 0, err = null;
  while (Date.now() < deadline - 2000) {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), Math.max(1000, deadline - Date.now() - 500));
    try { const r = await summarizeNext(D, ac.signal); if (!r) break; done++; } catch (e) { err = e.message; break; } finally { clearTimeout(t); }
  }
  return { summaries: done, ...(err ? { summary_error: err } : {}) };
}
// Registers the instant notification on every form, pointing at the live portal.
export async function registerHooks(url) {
  const out = [];
  for (const id of Object.keys(FORMS)) {
    const r = await fetch(`https://api.typeform.com/forms/${id}/webhooks/ttl-portal`, { method: 'PUT', headers: { Authorization: 'Bearer ' + process.env.TYPEFORM_TOKEN, 'content-type': 'application/json' }, body: JSON.stringify({ url, enabled: true, verify_ssl: true }) });
    out.push({ form: FORMS[id].label, ok: r.ok, status: r.status });
  }
  return out;
}
