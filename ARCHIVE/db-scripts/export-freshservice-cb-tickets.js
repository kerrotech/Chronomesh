const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const FRESHSERVICE_DOMAIN = 'https://atlanticcountyinstituteofthelpdesk.freshservice.com';
const OUT_FILE = path.join(process.cwd(), 'cb_exchange_replacement_tickets.csv');

function getApiKey(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const map = Object.fromEntries(rows.map(r => [r.key, r.value]));
  return map.fs_api_key || map.api_key || null;
}

async function fetchJSON(url, apiKey, maxRetries = 5) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await fetch(url, {
      headers: {
        Authorization: 'Basic ' + Buffer.from(apiKey + ':X').toString('base64'),
      },
    });

    if (res.ok) return res.json();

    if (res.status === 429 && attempt < maxRetries) {
      const retryAfterRaw = res.headers.get('retry-after');
      const retryAfterSec = Number.parseInt(retryAfterRaw, 10);
      const waitMs = Number.isFinite(retryAfterSec) ? Math.max(1000, retryAfterSec * 1000) : 2500;
      await new Promise(r => setTimeout(r, waitMs));
      continue;
    }

    const body = await res.text().catch(() => '');
    throw new Error(`FreshService API ${res.status}: ${res.statusText} - ${body.substring(0, 200)}`);
  }

  throw new Error('FreshService API failed after retries');
}

async function fetchAllTickets(apiKey) {
  const tickets = [];
  let page = 1;

  while (true) {
    const url = `${FRESHSERVICE_DOMAIN}/api/v2/tickets?per_page=100&page=${page}&order_type=desc&order_by=created_at`;
    const data = await fetchJSON(url, apiKey);
    const batch = data.tickets || [];

    if (!batch.length) break;

    tickets.push(...batch);

    if (batch.length < 100) break;

    page += 1;
    await new Promise(r => setTimeout(r, 200));
  }

  return tickets;
}

async function fetchRequestedItems(apiKey, ticketId) {
  const data = await fetchJSON(`${FRESHSERVICE_DOMAIN}/api/v2/tickets/${ticketId}/requested_items`, apiKey);
  return data.requested_items || [];
}

function extractTicketFields(requestedItems) {
  let studentId = '';
  let assetTag = '';
  let issue = '';
  let part = '';
  let comments = '';

  for (const item of requestedItems) {
    const cf = item.custom_fields || {};
    if (!studentId && cf.student_id) studentId = String(cf.student_id).trim();
    if (!assetTag && cf.asset_tag) assetTag = String(cf.asset_tag).trim();
    if (!issue && cf.issue) issue = String(cf.issue).trim();
    if (!part && cf.part) part = String(cf.part).trim();
    if (!comments && cf.brief_description_of_issue) comments = String(cf.brief_description_of_issue).trim();
  }

  return { studentId, assetTag, issue, part, comments };
}

function escapeCsv(value) {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function isLikelyInvalidAsset(assetTag) {
  if (!assetTag) return false;
  const normalized = assetTag.trim().toLowerCase();
  if (!normalized) return false;
  return normalized === 'invalid asset' || normalized === 'removed' || /^0+$/.test(normalized);
}

(async () => {
  const db = new Database(path.join(process.cwd(), 'db', 'chronomesh.db'));
  const apiKey = getApiKey(db);

  if (!apiKey) {
    throw new Error('FreshService API key missing in settings (fs_api_key or api_key).');
  }

  console.log('[Export] Fetching all tickets from Freshservice...');
  const allTickets = await fetchAllTickets(apiKey);
  console.log(`[Export] Total tickets fetched: ${allTickets.length}`);

  const targetTickets = allTickets.filter(t => {
    const subject = String(t.subject || '').toUpperCase();
    return subject.includes('CB-EXCHANGE') || subject.includes('CB-REPLACEMENT');
  });

  console.log(`[Export] Tickets matching CB-Exchange/CB-Replacement: ${targetTickets.length}`);

  const rows = [];

  for (const ticket of targetTickets) {
    const requestedItems = await fetchRequestedItems(apiKey, ticket.id).catch(() => []);
    const fields = extractTicketFields(requestedItems);

    let assetTagValue = fields.assetTag || '';
    if (isLikelyInvalidAsset(assetTagValue)) {
      assetTagValue = 'Invalid Asset';
    }

    const duplicateFlag = (() => {
      const subject = String(ticket.subject || '').toLowerCase();
      const comments = String(fields.comments || '').toLowerCase();
      if (subject.includes('duplicate') || comments.includes('duplicate')) return 'DUPLICATE';
      return '';
    })();

    rows.push({
      ticketNumber: String(ticket.id),
      studentIdNumber: fields.studentId,
      date: ticket.created_at ? String(ticket.created_at).split('T')[0] : '',
      assetTag: assetTagValue,
      deviceDamageMalfunction: fields.issue,
      part: fields.part,
      additionalComments: fields.comments,
      duplicate: duplicateFlag,
    });

    await new Promise(r => setTimeout(r, 120));
  }

  rows.sort((a, b) => Number(b.ticketNumber) - Number(a.ticketNumber));

  const header = [
    'Ticket Number',
    'Student ID number from requested items field',
    'Date',
    'Asset Tag from requested item field',
    'DeviceDamage/Malfunction from custom requested item field',
    'Part from requested item custom field',
    'additional comments from requested item field',
    'DUPLICATE',
  ];

  const lines = [header.map(escapeCsv).join(',')];
  for (const r of rows) {
    lines.push([
      r.ticketNumber,
      r.studentIdNumber,
      r.date,
      r.assetTag,
      r.deviceDamageMalfunction,
      r.part,
      r.additionalComments,
      r.duplicate,
    ].map(escapeCsv).join(','));
  }

  fs.writeFileSync(OUT_FILE, lines.join('\n'), 'utf8');
  console.log(`[Export] Wrote ${rows.length} rows to ${OUT_FILE}`);
})();