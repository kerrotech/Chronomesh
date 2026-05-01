#!/usr/bin/env node
/**
 * Detect duplicate tickets and mark in database
 * Duplicates = same student ID + same asset tag within 30 days
 * Only newer tickets are marked as duplicates (original is kept clean)
 * Run: npm run detect-dupes
 */

const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DB_PATH = path.join(__dirname, 'freshservice_tickets.db');

function main() {
  try {
    if (!fs.existsSync(DB_PATH)) {
      console.error(`Error: Database not found at ${DB_PATH}`);
      process.exit(1);
    }

    const db = new Database(DB_PATH);

    // Add dupe column if it doesn't exist
    try {
      db.prepare('SELECT dupe FROM tickets LIMIT 1').get();
    } catch {
      console.log('Adding dupe column to database...');
      db.exec('ALTER TABLE tickets ADD COLUMN dupe INTEGER DEFAULT 0');
    }

    // Reset all dupes to 0
    db.prepare('UPDATE tickets SET dupe = 0').run();

    // Get all tickets grouped by student_id + asset_tag
    const dupeGroups = db.prepare(`
      SELECT student_id, asset_tag, COUNT(*) as cnt
      FROM tickets
      WHERE student_id IS NOT NULL AND student_id != ''
        AND asset_tag IS NOT NULL AND asset_tag != ''
        AND asset_tag != 'Invalid Asset'
      GROUP BY student_id, asset_tag
      HAVING COUNT(*) > 1
    `).all();

    console.log(`Found ${dupeGroups.length} student+asset combinations with duplicates\n`);

    let totalDupes = 0;
    const updateDupe = db.prepare('UPDATE tickets SET dupe = 1 WHERE ticket_id = ?');

    for (const group of dupeGroups) {
      // Get all tickets in this group, ordered by created_at
      const tickets = db.prepare(`
        SELECT ticket_id, created_at, student_id, asset_tag
        FROM tickets
        WHERE student_id = ? AND asset_tag = ?
        ORDER BY created_at ASC
      `).all(group.student_id, group.asset_tag);

      console.log(`Student ${group.student_id} / Asset ${group.asset_tag}: ${tickets.length} tickets`);

      // Check if they're within 30 days of each other
      for (let i = 1; i < tickets.length; i++) {
        const prev = tickets[i - 1];
        const curr = tickets[i];

        const prevDate = new Date(prev.created_at);
        const currDate = new Date(curr.created_at);
        const daysDiff = Math.floor((currDate - prevDate) / (1000 * 60 * 60 * 24));

        if (daysDiff <= 30) {
          console.log(`  ✓ Ticket #${curr.ticket_id} (${curr.created_at}) is a DUPE of #${prev.ticket_id} (${daysDiff} days apart)`);
          updateDupe.run(curr.ticket_id);
          totalDupes++;
        } else {
          console.log(`  - Ticket #${curr.ticket_id} (${curr.created_at}) is NOT a dupe (${daysDiff} days apart - too far)`);
        }
      }
    }

    console.log(`\n[Complete] Marked ${totalDupes} tickets as duplicates`);

    const dupeCount = db.prepare('SELECT COUNT(*) as cnt FROM tickets WHERE dupe = 1').get().cnt;
    console.log(`Total duplicates in database: ${dupeCount}`);

    db.close();
    process.exit(0);
  } catch (err) {
    console.error('Error:', err.message);
    process.exit(1);
  }
}

main();
