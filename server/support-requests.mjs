import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';

// Support requests: a visitor writes to the team, the team replies, both see the thread.
// The visitor holds a private token per request (only its hash is stored), so no
// sign-in is needed and nobody else can read the conversation.
export const SUPPORT_CATEGORIES = Object.freeze(['account','trading','rewards','listing','bug','other']);
export const SUPPORT_STATES = Object.freeze(['open','answered','closed']);
const MAX_ROWS = 2000, MAX_MESSAGES = 60, RETAIN_MS = 180 * 86400000;
const hash = value => createHash('sha256').update(value).digest('hex');
const text = (value, min, max) => typeof value === 'string' && value.trim().length >= min && value.length <= max ? value.trim() : null;
const fail = (status, error) => ({ status, data: { error } });
const nextTime = previous => new Date(Math.max(Date.now(), Date.parse(previous || 0) + 1)).toISOString();

export function validateSupportRequest(input) {
  const category = SUPPORT_CATEGORIES.includes(input?.category) ? input.category : null;
  const subject = text(input?.subject, 3, 120), message = text(input?.message, 10, 4000);
  if (!category || !subject || !message) throw new Error('Choose a topic, add a subject (3–120 characters) and describe your request (10–4000 characters).');
  const contact = input.contact == null || input.contact === '' ? '' : text(input.contact, 3, 120);
  if (contact === null) throw new Error('Contact details must be 3–120 characters, or left empty.');
  const wallet = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(input.wallet || '') ? input.wallet : null;
  return { category, subject, message, contact, wallet };
}

// What the visitor sees: never the token hash, contact details or admin wallet.
export function publicSupportView(row) {
  return { id:row.id, category:row.category, subject:row.subject, status:row.status, createdAt:row.createdAt, updatedAt:row.updatedAt,
    lastSupportAt:row.lastSupportAt || null,
    messages:row.messages.map(({ id, from, text:body, at }) => ({ id, from, text:body, at })) };
}
export function adminSupportView(row) {
  const { tokenHash, ...rest } = row;
  return { ...rest, messages:row.messages.map(message => ({ ...message })) };
}

function prune(rows, now = Date.now()) {
  for (const [key, row] of Object.entries(rows)) if (Date.parse(row.updatedAt) < now - RETAIN_MS) delete rows[key];
  const keys = Object.keys(rows);
  if (keys.length < MAX_ROWS) return;
  // Make room by dropping the oldest closed request; open requests are never dropped.
  const closed = keys.filter(key => rows[key].status === 'closed').sort((a, b) => Date.parse(rows[a].updatedAt) - Date.parse(rows[b].updatedAt));
  if (!closed.length) throw Object.assign(new Error('Support inbox is full. Please try again later.'), { status:503 });
  delete rows[closed[0]];
}

export async function createSupportRequest({ store, input, cluster }) {
  let value;
  try { value = validateSupportRequest(input); } catch (error) { return fail(400, error.message); }
  const id = randomBytes(16).toString('hex'), token = randomBytes(24).toString('hex'), at = new Date().toISOString();
  const row = { id, cluster, category:value.category, subject:value.subject, contact:value.contact, wallet:value.wallet,
    status:'open', createdAt:at, updatedAt:at, lastUserAt:at, lastSupportAt:null, tokenHash:hash(token),
    messages:[{ id:randomBytes(8).toString('hex'), from:'user', text:value.message, at }] };
  try {
    await store.update(state => {
      const rows = state.supportRequests ||= {};
      prune(rows);
      rows[id] = row;
    });
  } catch (error) { return fail(error.status || 503, error.status ? error.message : 'Support requests are unavailable right now.'); }
  return { status:201, data:{ id, token, request:publicSupportView(row) } };
}

function tokenMatches(row, token) {
  return row && /^[a-f0-9]{48}$/.test(token || '') && /^[a-f0-9]{64}$/.test(row.tokenHash || '')
    && timingSafeEqual(Buffer.from(hash(token), 'hex'), Buffer.from(row.tokenHash, 'hex'));
}

// Reads up to 20 of the visitor's own requests at once; unknown or mismatched ones are left out.
export async function lookupSupportRequests({ store, items }) {
  if (!Array.isArray(items) || items.length > 20) return fail(400, 'Send up to 20 saved requests.');
  const rows = (await store.read()).supportRequests || {};
  const found = items.filter(item => /^[a-f0-9]{32}$/.test(item?.id || '') && tokenMatches(rows[item.id], item.token))
    .map(item => publicSupportView(rows[item.id]));
  return { status:200, data:{ requests:found } };
}

export async function addUserMessage({ store, id, token, input }) {
  const body = text(input?.text, 2, 4000);
  if (!body) return fail(400, 'Write a message of 2–4000 characters.');
  return store.update(state => {
    const row = state.supportRequests?.[id];
    if (!tokenMatches(row, token)) return fail(404, 'This request is not available on this device.');
    if (row.messages.length >= MAX_MESSAGES) return fail(409, 'This conversation is full. Please open a new request.');
    const at = nextTime(row.updatedAt);
    row.messages.push({ id:randomBytes(8).toString('hex'), from:'user', text:body, at });
    row.status = 'open'; row.updatedAt = at; row.lastUserAt = at;
    return { status:200, data:{ request:publicSupportView(row) } };
  });
}

export function listSupportRequests(state, status = 'all') {
  const rows = Object.values(state.supportRequests || {})
    .filter(row => status === 'all' || row.status === status)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const counts = Object.fromEntries(SUPPORT_STATES.map(name => [name, 0]));
  for (const row of Object.values(state.supportRequests || {})) counts[row.status] = (counts[row.status] || 0) + 1;
  return { requests:rows.slice(0, 200).map(adminSupportView), counts, coverage:'Newest 200 matching requests.' };
}

// The admin replies and/or changes status against the version they read, so two
// admins answering at once cannot silently overwrite each other.
export async function replySupportRequest({ store, id, input, admin }) {
  const body = input?.text == null || input.text === '' ? '' : text(input.text, 2, 4000);
  if (body === null) return fail(400, 'Write a reply of 2–4000 characters, or leave it empty to only change the status.');
  if (!SUPPORT_STATES.includes(input?.status)) return fail(400, 'Choose open, answered or closed.');
  if (typeof input.expectedUpdatedAt !== 'string' || !Number.isFinite(Date.parse(input.expectedUpdatedAt)))
    return fail(400, 'Reload support requests before replying.');
  return store.update(state => {
    const row = state.supportRequests?.[id];
    if (!row) return fail(404, 'Request not found.');
    if (row.updatedAt !== input.expectedUpdatedAt) return fail(409, 'The visitor or another admin changed this request. Reload and review it again.');
    if (!body && row.status === input.status) return fail(400, 'Nothing to save: write a reply or change the status.');
    if (body && row.messages.length >= MAX_MESSAGES) return fail(409, 'This conversation is full. Close it and ask the visitor to open a new request.');
    const at = nextTime(row.updatedAt);
    if (body) { row.messages.push({ id:randomBytes(8).toString('hex'), from:'support', text:body, at, admin:String(admin || '') }); row.lastSupportAt = at; }
    row.status = input.status; row.updatedAt = at;
    return { status:200, data:{ request:adminSupportView(row) } };
  });
}
