/**
 * Reconcile assignments from damage history.
 * For each (student, device) pair in damage_history that has no matching
 * assignment record and is not a current assignment, create an assignment
 * with assigned_date = 'Unknown' and returned_date = latest damage_date.
 */
const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = path.join(__dirname, 'chronomesh.db');
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Find all (student_id, device_id) pairs from damage_history
// that do NOT have an existing assignment and are NOT currently assigned
const pairs = db.prepare(`
  SELECT dh.student_id, dh.device_id, MAX(dh.damage_date) as last_damage_date
  FROM damage_history dh
  WHERE dh.device_id IS NOT NULL
    AND dh.student_id IS NOT NULL
  GROUP BY dh.student_id, dh.device_id
`).all();

const checkAssignment = db.prepare(`
  SELECT id FROM device_assignments
  WHERE device_id = ? AND student_id = ?
  LIMIT 1
`);

const checkCurrentAssignment = db.prepare(`
  SELECT id FROM devices
  WHERE id = ? AND current_student_id = ?
`);

const insertAssignment = db.prepare(`
  INSERT INTO device_assignments (device_id, student_id, assigned_date, returned_date, assigned_by)
  VALUES (?, ?, 'Unknown', ?, 'System')
`);

let created = 0;
let skipped = 0;

const reconcile = db.transaction(() => {
  for (const pair of pairs) {
    // Skip if assignment already exists
    const existing = checkAssignment.get(pair.device_id, pair.student_id);
    if (existing) {
      skipped++;
      continue;
    }

    // Skip if currently assigned to this student
    const current = checkCurrentAssignment.get(pair.device_id, pair.student_id);
    if (current) {
      skipped++;
      continue;
    }

    insertAssignment.run(pair.device_id, pair.student_id, pair.last_damage_date);
    created++;
  }
});

reconcile();

console.log(`Reconciliation complete:`);
console.log(`  Pairs found:    ${pairs.length}`);
console.log(`  Created:        ${created}`);
console.log(`  Skipped:        ${skipped}`);

db.close();
