#!/usr/bin/env node
/**
 * Sync FreshService tickets to chronomesh damage_history
 * Matches student IDs, ignores duplicates, validates asset tags
 * Run: npm run sync-tickets
 */

const path = require('path');
const Database = require('better-sqlite3');

const CHROMO_DB = path.join(__dirname, 'chronomesh.db');
const FS_DB = path.join(__dirname, 'freshservice_tickets.db');

function main() {
  try {
    const chromoDb = new Database(CHROMO_DB);
    const fsDb = new Database(FS_DB);

    // Get all non-duplicate tickets from freshservice_tickets.db
    const tickets = fsDb.prepare(`
      SELECT * FROM tickets
      WHERE dupe = 0
      ORDER BY created_at ASC
    `).all();

    console.log(`\nSyncing ${tickets.length} tickets (duplicates excluded)...\n`);

    // Check if damage_history already has these tickets
    const existingTickets = new Set(
      chromoDb.prepare('SELECT DISTINCT ticket_id FROM damage_history WHERE ticket_id IS NOT NULL')
        .all()
        .map(r => r.ticket_id)
    );

    const insertDamage = chromoDb.prepare(`
      INSERT INTO damage_history (device_id, student_id, ticket_id, damage_date, part, issue, description, asset_tag_raw, freshservice_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let imported = 0;
    let skipped = 0;
    let linked = 0;

    for (const ticket of tickets) {
      const ticketId = String(ticket.ticket_id);

      // Skip if already exists
      if (existingTickets.has(ticketId)) {
        skipped++;
        continue;
      }

      // Find student by student_id
      if (!ticket.student_id) {
        skipped++;
        continue;
      }

      const student = chromoDb.prepare('SELECT id FROM students WHERE student_id = ?').get(ticket.student_id);
      if (!student) {
        skipped++;
        continue;
      }

      // Find device by asset_tag (try exact, stripped, padded)
      let devicePk = null;
      if (ticket.asset_tag && ticket.asset_tag !== 'Invalid Asset') {
        const tag = ticket.asset_tag.replace(/^0+/, '');
        const dev1 = chromoDb.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(ticket.asset_tag);
        const dev2 = dev1 || chromoDb.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(tag);
        const dev3 = dev2 || chromoDb.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(ticket.asset_tag.padStart(6, '0'));
        devicePk = dev3?.id || null;
      }

      const assetTag = devicePk ? ticket.asset_tag : 'Invalid Asset';

      insertDamage.run(
        devicePk,
        student.id,
        ticketId,
        ticket.created_at ? ticket.created_at.split('T')[0] : new Date().toISOString().split('T')[0],
        ticket.part,
        ticket.issue,
        ticket.brief_description,
        assetTag,
        ticket.status || 1
      );

      imported++;
      if (devicePk) linked++;

      if (imported % 100 === 0) {
        console.log(`  Imported ${imported}...`);
      }
    }

    console.log(`\n[Complete]`);
    console.log(`  Imported: ${imported}`);
    console.log(`  Device-linked: ${linked}`);
    console.log(`  Skipped: ${skipped}`);

    const totalDamage = chromoDb.prepare('SELECT COUNT(*) as cnt FROM damage_history').get().cnt;
    console.log(`\nTotal damage records in chronomesh: ${totalDamage}`);

    chromoDb.close();
    fsDb.close();
    process.exit(0);

  } catch (err) {
    console.error('Error:', err.message);
    process.exit(1);
  }
}

main();
