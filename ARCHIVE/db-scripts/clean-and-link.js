#!/usr/bin/env node

/**
 * Clean and link ticket data to students and devices
 * - Match tickets to students using requested_items student_id
 * - Validate asset tags against devices
 * - Remove duplicate tickets (same asset, same student within 30 days, keep oldest)
 * - Link tickets to devices by asset tag
 */

const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = path.join(__dirname, 'chronomesh.db');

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
    throw new Error(`FreshService API ${res.status}: ${res.statusText}`);
  }
  return res.json();
}

async function fetchRequestedItems(apiKey, ticketId) {
  try {
    const url = `https://atlanticcountyinstituteofthelpdesk.freshservice.com/api/v2/tickets/${ticketId}/requested_items`;
    const data = await fetchJSON(url, apiKey);
    return data.requested_items || [];
  } catch (e) {
    return [];
  }
}

async function cleanAndLink() {
  console.log('='.repeat(70));
  console.log('Clean and Link Tickets to Students and Devices');
  console.log('='.repeat(70));

  const db = new Database(DB_PATH);
  const settings = getSettings(db);
  const fsApiKey = settings.fs_api_key;

  try {
    // Step 1: Fetch all damage history and enrich with student_id from requested_items
    console.log('\n[Step 1/4] Fetching and enriching ticket data with student IDs...');
    const allTickets = db.prepare(`
      SELECT id, ticket_id, student_id, asset_tag_raw, damage_date
      FROM damage_history
      ORDER BY ticket_id DESC
    `).all();

    const updateStudent = db.prepare(`UPDATE damage_history SET student_id = ? WHERE id = ?`);
    let enriched = 0;

    for (const ticket of allTickets) {
      // If already has student_id, skip
      if (ticket.student_id) continue;

      // Try to get from requested_items
      if (fsApiKey && ticket.ticket_id) {
        try {
          const items = await fetchRequestedItems(fsApiKey, ticket.ticket_id);
          for (const item of items) {
            const cf = item.custom_fields || {};
            if (cf.student_id) {
              const sidStr = String(cf.student_id).trim();
              const student = db.prepare('SELECT id FROM students WHERE student_id = ?').get(sidStr);
              if (student) {
                updateStudent.run(student.id, ticket.id);
                enriched++;
                break;
              }
            }
          }
        } catch (e) {
          // Skip on error
        }
      }

      if (enriched % 100 === 0 && enriched > 0) {
        console.log(`  Enriched ${enriched} tickets...`);
      }

      await new Promise(r => setTimeout(r, 30));
    }
    console.log(`  ✓ Enriched ${enriched} tickets with student IDs`);

    // Step 2: Validate asset tags and mark invalid ones
    console.log('\n[Step 2/4] Validating asset tags...');
    const validAssets = new Set(
      db.prepare('SELECT asset_tag FROM devices').all().map(r => r.asset_tag)
    );

    const updateAsset = db.prepare(`UPDATE damage_history SET asset_tag_raw = ? WHERE id = ?`);
    let invalidated = 0;

    for (const ticket of allTickets) {
      if (!ticket.asset_tag_raw || ticket.asset_tag_raw.trim() === '') continue;

      const tag = ticket.asset_tag_raw.trim();
      const tagStripped = tag.replace(/^0+/, '');
      const tagPadded = tag.padStart(6, '0');

      // Check if any variation exists in devices
      if (!validAssets.has(tag) && !validAssets.has(tagStripped) && !validAssets.has(tagPadded)) {
        updateAsset.run('Invalid Asset', ticket.id);
        invalidated++;
      }
    }
    console.log(`  ✓ Marked ${invalidated} tickets with invalid asset tags`);

    // Step 3: Remove duplicate tickets (same asset, same student within 30 days - keep oldest)
    console.log('\n[Step 3/4] Removing duplicate tickets...');

    // Find duplicates: same asset_tag_raw, same student_id, within 30 days
    const duplicates = db.prepare(`
      SELECT
        dh1.id as id_to_delete,
        dh1.ticket_id,
        dh1.damage_date,
        dh1.student_id,
        dh1.asset_tag_raw
      FROM damage_history dh1
      JOIN damage_history dh2
        ON dh1.asset_tag_raw = dh2.asset_tag_raw
        AND dh1.student_id = dh2.student_id
        AND dh1.student_id IS NOT NULL
        AND dh1.asset_tag_raw != 'Invalid Asset'
        AND ABS(julianday(dh1.damage_date) - julianday(dh2.damage_date)) <= 30
        AND dh1.id > dh2.id
      GROUP BY dh1.id
    `).all();

    const deleteDuplicate = db.prepare(`DELETE FROM damage_history WHERE id = ?`);
    let deleted = 0;

    for (const dup of duplicates) {
      deleteDuplicate.run(dup.id_to_delete);
      deleted++;
      if (deleted % 50 === 0) {
        console.log(`  Removed ${deleted} duplicates...`);
      }
    }
    console.log(`  ✓ Removed ${deleted} duplicate tickets`);

    // Step 4: Link tickets to devices by asset tag
    console.log('\n[Step 4/4] Linking tickets to devices by asset tag...');

    const updateDevice = db.prepare(`UPDATE damage_history SET device_id = ? WHERE id = ?`);
    let linked = 0;

    const ticketsToLink = db.prepare(`
      SELECT id, asset_tag_raw FROM damage_history
      WHERE asset_tag_raw != 'Invalid Asset'
      ORDER BY id
    `).all();

    for (const ticket of ticketsToLink) {
      const tag = ticket.asset_tag_raw.trim();
      const tagStripped = tag.replace(/^0+/, '');
      const tagPadded = tag.padStart(6, '0');

      // Try to find matching device
      let device = db.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(tag);
      if (!device) device = db.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(tagStripped);
      if (!device) device = db.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(tagPadded);

      if (device) {
        updateDevice.run(device.id, ticket.id);
        linked++;
      }
    }
    console.log(`  ✓ Linked ${linked} tickets to devices`);

    // Final statistics
    console.log('\n' + '='.repeat(70));
    console.log('Final Statistics');
    console.log('='.repeat(70));

    const stats = db.prepare(`
      SELECT
        COUNT(*) as total_tickets,
        COUNT(CASE WHEN student_id IS NOT NULL THEN 1 END) as linked_to_students,
        COUNT(CASE WHEN device_id IS NOT NULL THEN 1 END) as linked_to_devices,
        COUNT(CASE WHEN asset_tag_raw = 'Invalid Asset' THEN 1 END) as invalid_assets,
        COUNT(DISTINCT student_id) as unique_students,
        COUNT(DISTINCT device_id) as unique_devices
      FROM damage_history
    `).get();

    console.log(`Total tickets:           ${stats.total_tickets}`);
    console.log(`Linked to students:      ${stats.linked_to_students}`);
    console.log(`Linked to devices:       ${stats.linked_to_devices}`);
    console.log(`Invalid asset tags:      ${stats.invalid_assets}`);
    console.log(`Unique students:         ${stats.unique_students}`);
    console.log(`Unique devices:          ${stats.unique_devices}`);

    // Show sample data per student
    console.log('\n' + '='.repeat(70));
    console.log('Sample: Tickets per Student');
    console.log('='.repeat(70));

    const studentTickets = db.prepare(`
      SELECT
        s.student_id,
        s.first_name,
        s.last_name,
        COUNT(dh.id) as ticket_count
      FROM students s
      JOIN damage_history dh ON s.id = dh.student_id
      GROUP BY s.id
      ORDER BY ticket_count DESC
      LIMIT 10
    `).all();

    for (const row of studentTickets) {
      console.log(`${row.student_id} — ${row.first_name} ${row.last_name}: ${row.ticket_count} tickets`);
    }

    // Show sample data per device
    console.log('\n' + '='.repeat(70));
    console.log('Sample: Tickets per Device');
    console.log('='.repeat(70));

    const deviceTickets = db.prepare(`
      SELECT
        d.asset_tag,
        d.model,
        COUNT(dh.id) as ticket_count
      FROM devices d
      JOIN damage_history dh ON d.id = dh.device_id
      GROUP BY d.id
      ORDER BY ticket_count DESC
      LIMIT 10
    `).all();

    for (const row of deviceTickets) {
      console.log(`${row.asset_tag} (${row.model}): ${row.ticket_count} tickets`);
    }

    console.log('\n✓ Cleaning and linking complete!');

  } catch (err) {
    console.error('❌ Error:', err.message);
  } finally {
    db.close();
  }
}

cleanAndLink();
