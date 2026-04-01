/**
 * Fix "Unknown" assigned dates in device_assignments.
 * For each student: keep the first "Unknown" assignment as-is,
 * set subsequent "Unknown" assigned_dates to 5 days after the
 * previous assignment's returned_date.
 */
const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = path.join(__dirname, 'chronomesh.db');
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

// Find all students who have "Unknown" assignments
const studentsWithUnknown = db.prepare(`
  SELECT DISTINCT student_id FROM device_assignments WHERE assigned_date = 'Unknown'
`).all();

const getAssignments = db.prepare(`
  SELECT id, device_id, student_id, assigned_date, returned_date
  FROM device_assignments
  WHERE student_id = ?
  ORDER BY
    CASE WHEN returned_date IS NULL THEN '9999-12-31' ELSE returned_date END ASC,
    id ASC
`);

const updateAssignedDate = db.prepare(`
  UPDATE device_assignments SET assigned_date = ? WHERE id = ?
`);

function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return d.toISOString().split('T')[0];
}

let updated = 0;
let kept = 0;

const fix = db.transaction(() => {
  for (const { student_id } of studentsWithUnknown) {
    const assignments = getAssignments.all(student_id);
    let firstUnknownSeen = false;

    for (let i = 0; i < assignments.length; i++) {
      const a = assignments[i];
      if (a.assigned_date !== 'Unknown') continue;

      if (!firstUnknownSeen) {
        // Keep the first Unknown as-is
        firstUnknownSeen = true;
        kept++;
        continue;
      }

      // Find the previous assignment's returned_date
      const prev = assignments[i - 1];
      if (prev && prev.returned_date) {
        const newDate = addDays(prev.returned_date, 5);
        updateAssignedDate.run(newDate, a.id);
        updated++;
      } else {
        // No previous returned_date to base off of, keep Unknown
        kept++;
      }
    }
  }
});

fix();

console.log(`Fixed Unknown assigned dates:`);
console.log(`  Students affected: ${studentsWithUnknown.length}`);
console.log(`  Updated:           ${updated}`);
console.log(`  Kept as Unknown:   ${kept}`);

db.close();
