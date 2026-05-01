#!/usr/bin/env node

/**
 * Inspect requested_items structure to understand custom field names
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

async function inspectRequestedItems() {
  console.log('='.repeat(70));
  console.log('Inspect Requested Items Custom Fields');
  console.log('='.repeat(70));

  const db = new Database(DB_PATH);
  const settings = getSettings(db);
  const fsApiKey = settings.fs_api_key;

  if (!fsApiKey) {
    console.error('❌ FreshService API key not configured');
    db.close();
    return;
  }

  try {
    // Get a sample of tickets with different custom field patterns
    const sampleTickets = db.prepare(`
      SELECT DISTINCT ticket_id FROM damage_history
      WHERE ticket_id IS NOT NULL
      LIMIT 10
    `).all();

    console.log(`\nFetching requested_items for ${sampleTickets.length} sample tickets...\n`);

    const allFieldNames = new Set();
    let ticketsWithFields = 0;

    for (const row of sampleTickets) {
      const ticketId = row.ticket_id;

      try {
        const url = `https://atlanticcountyinstituteofthelpdesk.freshservice.com/api/v2/tickets/${ticketId}/requested_items`;
        const data = await fetchJSON(url, fsApiKey);
        const items = data.requested_items || [];

        if (items.length > 0) {
          console.log(`\n--- Ticket #${ticketId} ---`);
          console.log(`Found ${items.length} requested item(s)`);

          for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const cf = item.custom_fields || {};

            console.log(`\n  Item ${i + 1}:`);
            console.log(`    Custom Fields Keys: ${Object.keys(cf).join(', ') || '(none)'}`);

            // List all field names and values
            for (const [key, value] of Object.entries(cf)) {
              console.log(`      ${key}: ${value}`);
              allFieldNames.add(key);
            }
          }

          ticketsWithFields++;
        }
      } catch (e) {
        console.error(`  Error fetching items for ticket #${ticketId}: ${e.message}`);
      }

      await new Promise(r => setTimeout(r, 100));
    }

    console.log('\n' + '='.repeat(70));
    console.log('Summary');
    console.log('='.repeat(70));
    console.log(`Tickets with requested_items: ${ticketsWithFields}/${sampleTickets.length}`);
    console.log(`\nAll Custom Field Names Found:`);

    if (allFieldNames.size === 0) {
      console.log('  (none)');
    } else {
      Array.from(allFieldNames).sort().forEach(name => {
        console.log(`  - ${name}`);
      });
    }

    console.log('\n✓ Inspection complete!');

  } catch (err) {
    console.error('❌ Error:', err.message);
  } finally {
    db.close();
  }
}

inspectRequestedItems();
