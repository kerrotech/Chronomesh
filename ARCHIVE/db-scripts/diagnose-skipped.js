#!/usr/bin/env node
/**
 * Diagnose skipped tickets — show why they weren't imported
 */

const path = require('path');
const Database = require('better-sqlite3');

const db = new Database(path.join(__dirname, 'chronomesh.db'));

// Get tickets that were imported
const importedTicketIds = new Set(
  db.prepare('SELECT DISTINCT ticket_id FROM damage_history WHERE ticket_id IS NOT NULL')
    .all()
    .map(r => String(r.ticket_id))
);

console.log(`\nTickets in damage_history: ${importedTicketIds.size}`);

// Count students by issue type (to see patterns in skipped data)
const studentlessTickets = db.prepare(`
  SELECT COUNT(*) as cnt, issue
  FROM damage_history
  WHERE student_id IS NULL
  GROUP BY issue
  ORDER BY cnt DESC
`).all();

console.log('\nTickets without student linkage (by issue type):');
for (const row of studentlessTickets) {
  console.log(`  ${row.issue}: ${row.cnt}`);
}

// Sample some records with no student
const samples = db.prepare(`
  SELECT id, ticket_id, asset_tag_raw, issue, description
  FROM damage_history
  WHERE student_id IS NULL
  LIMIT 10
`).all();

console.log('\nSample of unlinked tickets:');
for (const s of samples) {
  console.log(`  Ticket #${s.ticket_id}: issue="${s.issue}", asset="${s.asset_tag_raw || 'none'}"`);
}
