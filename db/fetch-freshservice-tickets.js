#!/usr/bin/env node
/**
 * Fetch ALL CB-EXCHANGE/CB-REPLACEMENT tickets from FreshService.
 * Imports to separate freshservice_tickets.db with ALL fields (no filtering).
 * Run: npm run fetch-tickets
 */

const path = require('path');
const Database = require('better-sqlite3');
const fs = require('fs');

const FRESHSERVICE_DOMAIN = 'https://atlanticcountyinstituteofthelpdesk.freshservice.com';
const KEYWORDS = ['CB-EXCHANGE', 'CB-REPLACEMENT'];
const DB_PATH = path.join(__dirname, 'freshservice_tickets.db');

// Initialize tickets database
function initDb() {
  const dbExists = fs.existsSync(DB_PATH);
  const db = new Database(DB_PATH);

  if (dbExists) {
    console.log('Clearing old ticket data...');
    db.prepare('DELETE FROM tickets').run();
  } else {
    console.log('Creating new tickets database...');
    const schema = fs.readFileSync(path.join(__dirname, 'schema-tickets.sql'), 'utf8');
    db.exec(schema);
  }

  return db;
}

// Get API key from settings table in chronomesh.db or env
function getApiKey() {
  try {
    const chromoDb = new Database(path.join(__dirname, 'chronomesh.db'));
    const row = chromoDb.prepare('SELECT value FROM settings WHERE key = ?').get('fs_api_key');
    chromoDb.close();
    if (row?.value) return row.value;
  } catch (e) {
    console.warn('Could not read API key from chronomesh settings');
  }
  const key = process.env.FRESHSERVICE_API_KEY;
  if (!key) {
    console.error('Error: FreshService API key not found in settings or FRESHSERVICE_API_KEY env var');
    process.exit(1);
  }
  return key;
}

async function fetchJSON(url, apiKey, maxRetries = 5) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'Authorization': 'Basic ' + Buffer.from(apiKey + ':X').toString('base64'),
          'Accept': 'application/json',
        },
      });

      if (res.ok) {
        return res.json();
      }

      if (res.status === 429 && attempt < maxRetries) {
        const retryAfterRaw = res.headers.get('retry-after');
        const retryAfterSec = Number.parseInt(retryAfterRaw, 10);
        const waitMs = Number.isFinite(retryAfterSec) ? Math.max(1000, retryAfterSec * 1000) : 2500;
        console.log(`  Rate limited, retrying in ${waitMs}ms...`);
        await new Promise(r => setTimeout(r, waitMs));
        continue;
      }

      const body = await res.text().catch(() => '');
      throw new Error(`API ${res.status}: ${res.statusText} — ${body.substring(0, 200)}`);
    } catch (e) {
      if (attempt < maxRetries) {
        await new Promise(r => setTimeout(r, 500));
        continue;
      }
      throw e;
    }
  }
  throw new Error('FreshService API failed after retries');
}

async function fetchAllTickets(apiKey) {
  const tickets = [];
  let page = 1;
  let totalScanned = 0;

  console.log(`Fetching all tickets matching: ${KEYWORDS.join(', ')}...`);

  while (true) {
    const url = `${FRESHSERVICE_DOMAIN}/api/v2/tickets?per_page=100&page=${page}&order_type=desc&order_by=created_at`;
    const data = await fetchJSON(url, apiKey);
    const batch = data.tickets || [];

    if (batch.length === 0) break;

    console.log(`  Page ${page}: Fetched ${batch.length} tickets`);

    for (const ticket of batch) {
      totalScanned++;
      const subject = ticket.subject || '';
      const subjectUpper = subject.toUpperCase();

      if (KEYWORDS.some(kw => subjectUpper.includes(kw))) {
        tickets.push({
          id: ticket.id,
          subject: ticket.subject,
          status: ticket.status || 1,
          created_at: ticket.created_at,
        });
      }
    }

    page++;
    await new Promise(r => setTimeout(r, 200));
  }

  console.log(`Found ${tickets.length} matching tickets out of ${totalScanned} scanned`);
  return tickets;
}

async function fetchRequestedItems(apiKey, ticketId) {
  try {
    const url = `${FRESHSERVICE_DOMAIN}/api/v2/tickets/${ticketId}/requested_items`;
    const data = await fetchJSON(url, apiKey);
    return data.requested_items || [];
  } catch (e) {
    if (String(e.message || '').includes('API 404')) {
      return [];
    }
    return [];
  }
}

function extractCustomFields(requestedItems) {
  const result = {};
  if (!requestedItems || requestedItems.length === 0) return result;

  const item = requestedItems[0];
  const customFieldsRaw = item.custom_fields || '{}';

  try {
    let customFields = customFieldsRaw;
    if (typeof customFieldsRaw === 'string') {
      customFields = JSON.parse(customFieldsRaw);
    }

    // Extract ALL fields
    const fieldsToExtract = ['student_id', 'issue', 'part', 'brief_description_of_issue', 'asset_tag'];
    for (const field of fieldsToExtract) {
      result[field] = customFields[field] || null;
    }
  } catch (e) {
    // Silently fail, leave fields as null
  }

  return result;
}

async function importTickets(db, apiKey, tickets) {
  const insertTicket = db.prepare(`
    INSERT INTO tickets (ticket_id, subject, status, created_at, student_id, asset_tag, part, issue, brief_description)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let imported = 0;
  const stats = {
    with_student: 0,
    with_asset: 0,
    with_issue: 0,
    total: 0,
  };

  for (const ticket of tickets) {
    const ticketId = String(ticket.id);

    // Fetch requested items (custom fields)
    const requestedItems = await fetchRequestedItems(apiKey, ticket.id);
    const customFields = extractCustomFields(requestedItems);

    const studentId = customFields.student_id ? String(customFields.student_id).trim() : null;
    const assetTag = customFields.asset_tag ? String(customFields.asset_tag).trim() : null;
    const part = customFields.part ? String(customFields.part).trim() : null;
    let issue = customFields.issue ? String(customFields.issue).trim() : null;
    const description = customFields.brief_description_of_issue ? String(customFields.brief_description_of_issue).trim() : null;

    // Fallback: infer issue from subject
    if (!issue) {
      const subjectUpper = (ticket.subject || '').toUpperCase();
      if (subjectUpper.includes('CB-EXCHANGE')) {
        issue = 'Device Exchange';
      } else if (subjectUpper.includes('CB-REPLACEMENT')) {
        issue = 'Device Replacement';
      }
    }

    // Insert ALL data regardless
    insertTicket.run(
      ticketId,
      ticket.subject || null,
      ticket.status || 1,
      ticket.created_at ? ticket.created_at.split('T')[0] : null,
      studentId,
      assetTag,
      part,
      issue,
      description
    );

    imported++;
    stats.total++;
    if (studentId) stats.with_student++;
    if (assetTag) stats.with_asset++;
    if (issue) stats.with_issue++;

    if (imported % 100 === 0) {
      console.log(`  Imported ${imported}...`);
    }

    await new Promise(r => setTimeout(r, 150));
  }

  return { imported, stats };
}

async function main() {
  const apiKey = getApiKey();

  try {
    console.log('\n[FreshService Ticket Import — Tickets Database]\n');

    const db = initDb();

    const tickets = await fetchAllTickets(apiKey);

    if (tickets.length === 0) {
      console.log('No matching tickets found.');
      db.close();
      process.exit(0);
    }

    console.log(`\nImporting ${tickets.length} tickets to freshservice_tickets.db...`);
    const result = await importTickets(db, apiKey, tickets);

    console.log(`\n[Complete] Imported: ${result.imported} tickets\n`);
    console.log('Data breakdown:');
    console.log(`  - Tickets with student_id: ${result.stats.with_student}`);
    console.log(`  - Tickets with asset_tag: ${result.stats.with_asset}`);
    console.log(`  - Tickets with issue: ${result.stats.with_issue}`);
    console.log(`  - Total: ${result.stats.total}`);

    db.close();
    process.exit(0);
  } catch (err) {
    console.error('Fatal error:', err.message);
    process.exit(1);
  }
}

main();
