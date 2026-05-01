#!/usr/bin/env node
/**
 * Clean up all ticket-related data from chronomesh.db
 */

const path = require('path');
const Database = require('better-sqlite3');

const db = new Database(path.join(__dirname, 'chronomesh.db'));

try {
  console.log('Deleting all ticket data from damage_history...');
  const result = db.prepare('DELETE FROM damage_history').run();
  console.log(`Deleted ${result.changes} damage history records`);

  console.log('Done. Database is now clean of ticket data.');
  process.exit(0);
} catch (err) {
  console.error('Error:', err.message);
  process.exit(1);
}
