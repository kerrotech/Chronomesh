#!/usr/bin/env node

/**
 * Fetch all remaining tickets older than 24 months
 */

const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = path.join(__dirname, 'chronomesh.db');
const FRESHSERVICE_DOMAIN = 'https://atlanticcountyinstituteofthelpdesk.freshservice.com';

function getSettings(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const s = {};
  for (const r of rows) s[r.key] = r.value;
  return s;
}

async function fetchJSON(url, apiKey) {
  const res = await fetch(url, {
    headers: {
      'Authorization': 'Basic ' + Buffer.from(apiKey + ':X').toString('base64'),
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`FreshService API ${res.status}: ${res.statusText} — ${body.substring(0, 200)}`);
  }
  return res.json();
}

async function fetchRequestedItems(apiKey, ticketId) {
  try {
    const data = await fetchJSON(`${FRESHSERVICE_DOMAIN}/api/v2/tickets/${ticketId}/requested_items`, apiKey);
    return data.requested_items || [];
  } catch (e) {
    console.error(`  Failed to fetch requested items for ticket ${ticketId}:`, e.message);
    return [];
  }
}

/**
 * Fetch all tickets older than 24 months
 */
async function fetchAllOlderTickets(apiKey) {
  const tickets = [];

  // Calculate cutoff: 24 months ago
  const now = new Date();
  const date24MonthsAgo = new Date(now);
  date24MonthsAgo.setMonth(date24MonthsAgo.getMonth() - 24);
  const cutoffDate = date24MonthsAgo.toISOString().split('T')[0];

  console.log(`\nFetching all tickets before ${cutoffDate} (older than 24 months)...`);

  let page = 1;
  let hasMore = true;
  let totalProcessed = 0;

  while (hasMore) {
    const url = `${FRESHSERVICE_DOMAIN}/api/v2/tickets?per_page=100&page=${page}&order_type=desc&order_by=created_at`;
    const data = await fetchJSON(url, apiKey);
    const batch = data.tickets || [];

    if (batch.length === 0) {
      console.log('  Reached end of all tickets');
      break;
    }

    let stopFetching = false;
    for (const t of batch) {
      const ticketDate = t.created_at ? t.created_at.split('T')[0] : '';
      totalProcessed++;

      // Stop if we've gone past the cutoff date (older than 24 months)
      if (ticketDate < cutoffDate) {
        stopFetching = true;
        break;
      }

      // Skip tickets within the last 24 months (we already have these)
      if (ticketDate >= cutoffDate) {
        continue;
      }

      const subject = (t.subject || '').toUpperCase();
      if (subject.includes('CB-EXCHANGE') || subject.includes('CB-REPLACEMENT')) {
        tickets.push({
          id: t.id,
          subject: t.subject,
          status: t.status || 1,
          created_at: t.created_at,
        });
      }
    }

    if (totalProcessed % 500 === 0) {
      console.log(`  Processed ${totalProcessed} tickets, found ${tickets.length} matching...`);
    }

    if (stopFetching || batch.length < 100) {
      break;
    }

    page++;
    await new Promise(r => setTimeout(r, 200));
  }

  console.log(`  Total processed: ${totalProcessed}`);
  return tickets;
}

async function importAllOlderTickets() {
  console.log('='.repeat(60));
  console.log('Import All Remaining Tickets (Older than 24 months)');
  console.log('='.repeat(60));

  const db = new Database(DB_PATH);
  const settings = getSettings(db);
  const fsApiKey = settings.fs_api_key;

  if (!fsApiKey) {
    console.error('❌ FreshService API key not configured');
    db.close();
    return;
  }

  try {
    // Fetch all older tickets
    const tickets = await fetchAllOlderTickets(fsApiKey);
    console.log(`\nFound ${tickets.length} CB-EXCHANGE/CB-REPLACEMENT tickets older than 24 months`);

    if (tickets.length === 0) {
      console.log('No additional older tickets to import');
      db.close();
      return;
    }

    // Get existing ticket IDs
    const existingTickets = new Set(
      db.prepare('SELECT DISTINCT ticket_id FROM damage_history WHERE ticket_id IS NOT NULL').all()
        .map(r => r.ticket_id)
    );

    const insertDamage = db.prepare(`
      INSERT OR IGNORE INTO damage_history (device_id, student_id, ticket_id, damage_date, part, issue, description, asset_tag_raw, freshservice_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let newCount = 0;
    let skippedCount = 0;

    console.log('\nImporting older tickets...');
    for (const ticket of tickets) {
      const ticketId = String(ticket.id);

      if (existingTickets.has(ticketId)) {
        skippedCount++;
        continue;
      }

      // Fetch requested items
      const requestedItems = await fetchRequestedItems(fsApiKey, ticket.id);

      const subject = ticket.subject || '';
      const createdDate = ticket.created_at ? ticket.created_at.split('T')[0] : new Date().toISOString().split('T')[0];
      const ticketStatus = ticket.status || 1;

      // Extract from custom fields
      let studentId = null;
      let assetTag = null;
      let part = null;
      let issue = null;
      let description = null;

      for (const item of requestedItems) {
        const cf = item.custom_fields || {};
        if (cf.student_id) studentId = String(cf.student_id).trim();
        if (cf.asset_tag) assetTag = String(cf.asset_tag).trim();
        if (cf.part) part = String(cf.part).trim();
        if (cf.issue) issue = String(cf.issue).trim();
        if (cf.brief_description_of_issue) description = String(cf.brief_description_of_issue).trim();
      }

      // Fallback: extract from ticket subject
      if (!studentId) {
        const sidMatch = subject.match(/:\s*(\d{5})\s*:/);
        if (sidMatch) studentId = sidMatch[1];
      }

      // Default issue from subject type
      if (!issue) {
        if (subject.toUpperCase().includes('CB-EXCHANGE')) issue = 'Device Exchange';
        else if (subject.toUpperCase().includes('CB-REPLACEMENT')) issue = 'Device Replacement';
      }

      // Find student by student_id — create if missing
      let studentPk = null;
      if (studentId) {
        let student = db.prepare('SELECT id FROM students WHERE student_id = ?').get(studentId);
        if (!student) {
          try {
            db.prepare(`
              INSERT INTO students (student_id, first_name, last_name, grade, email, status)
              VALUES (?, ?, ?, ?, ?, ?)
            `).run(studentId, 'Unknown', 'Student', '9', `${studentId}@placeholder.edu`, 'Active');
            student = db.prepare('SELECT id FROM students WHERE student_id = ?').get(studentId);
          } catch (e) {
            student = db.prepare('SELECT id FROM students WHERE student_id = ?').get(studentId);
          }
        }
        if (student) studentPk = student.id;
      }

      // Find device by asset tag
      let devicePk = null;
      if (assetTag) {
        const tag = assetTag.replace(/^0+/, '');
        let device = db.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(assetTag);
        if (!device) device = db.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(tag);
        if (!device) device = db.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(assetTag.padStart(6, '0'));
        if (device) devicePk = device.id;
      }

      insertDamage.run(
        devicePk,
        studentPk,
        ticketId,
        createdDate,
        part,
        issue,
        description || null,
        assetTag || null,
        ticketStatus
      );

      newCount++;
      if (newCount % 100 === 0) {
        console.log(`  Imported ${newCount} tickets...`);
      }

      await new Promise(r => setTimeout(r, 40));
    }

    console.log(`\n✓ Import complete: ${newCount} new tickets imported, ${skippedCount} already existed`);

    // Show final stats
    const allStats = db.prepare(`
      SELECT COUNT(*) as total,
        COUNT(CASE WHEN freshservice_status = 1 THEN 1 END) as open,
        COUNT(CASE WHEN freshservice_status = 2 THEN 1 END) as pending,
        COUNT(CASE WHEN freshservice_status = 3 THEN 1 END) as on_hold,
        COUNT(CASE WHEN freshservice_status >= 4 THEN 1 END) as resolved,
        COUNT(CASE WHEN resolved = 0 THEN 1 END) as unresolved,
        MIN(damage_date) as oldest_ticket,
        MAX(damage_date) as newest_ticket
      FROM damage_history
    `).get();

    console.log('\n' + '='.repeat(60));
    console.log('Complete Ticket History Statistics');
    console.log('='.repeat(60));
    console.log(`Total tickets:           ${allStats.total}`);
    console.log(`  Open (1):              ${allStats.open}`);
    console.log(`  Pending (2):           ${allStats.pending}`);
    console.log(`  On Hold (3):           ${allStats.on_hold}`);
    console.log(`  Resolved/Closed (4-5): ${allStats.resolved}`);
    console.log(`  Currently unresolved:  ${allStats.unresolved}`);
    console.log(`\nDate Range:`);
    console.log(`  Oldest ticket: ${allStats.oldest_ticket}`);
    console.log(`  Newest ticket: ${allStats.newest_ticket}`);

  } catch (err) {
    console.error('❌ Error:', err.message);
  } finally {
    db.close();
  }
}

importAllOlderTickets();
