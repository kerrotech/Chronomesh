/**
 * Fix remaining "Unknown" assigned dates:
 * - Single-assignment students: set to freshman year start (09/05/YYYY)
 * - Multi-assignment students: set each Unknown to the returned_date of previous assignment
 *   If it's the very first assignment, use freshman year start
 *
 * Freshman year = 2034 - grade (school year 2025-2026, current date March 2026)
 *   Grade 9 → 09/05/2025, Grade 10 → 09/05/2024, Grade 11 → 09/05/2023, Grade 12 → 09/05/2022
 */
const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = path.join(__dirname, 'chronomesh.db');
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

// All students with Unknown assignments
const studentsWithUnknown = db.prepare(`
  SELECT DISTINCT da.student_id, s.grade
  FROM device_assignments da
  JOIN students s ON da.student_id = s.id
  WHERE da.assigned_date = 'Unknown'
`).all();

const getAssignments = db.prepare(`
  SELECT id, device_id, student_id, assigned_date, returned_date
  FROM device_assignments
  WHERE student_id = ?
  ORDER BY
    CASE WHEN returned_date IS NULL THEN '9999-12-31' ELSE returned_date END ASC,
    id ASC
`);

const updateDate = db.prepare(`
  UPDATE device_assignments SET assigned_date = ? WHERE id = ?
`);

function freshmanStart(grade) {
  const year = 2034 - parseInt(grade);
  return year + '-09-05';
}

let updatedFreshman = 0;
let updatedPrevious = 0;

const fix = db.transaction(() => {
  for (const { student_id, grade } of studentsWithUnknown) {
    const assignments = getAssignments.all(student_id);

    for (let i = 0; i < assignments.length; i++) {
      const a = assignments[i];
      if (a.assigned_date !== 'Unknown') continue;

      if (i === 0) {
        // First assignment — use freshman start date
        updateDate.run(freshmanStart(grade), a.id);
        updatedFreshman++;
      } else {
        // Use previous assignment's returned_date
        const prev = assignments[i - 1];
        if (prev.returned_date) {
          updateDate.run(prev.returned_date, a.id);
          updatedPrevious++;
        } else {
          // Previous has no return date, fall back to freshman start
          updateDate.run(freshmanStart(grade), a.id);
          updatedFreshman++;
        }
      }
    }
  }
});

fix();

// Verify none left
const remaining = db.prepare("SELECT COUNT(*) as c FROM device_assignments WHERE assigned_date = 'Unknown'").get().c;

console.log('Fixed Unknown assigned dates:');
console.log(`  Students affected:      ${studentsWithUnknown.length}`);
console.log(`  Set to freshman start:  ${updatedFreshman}`);
console.log(`  Set to prev return:     ${updatedPrevious}`);
console.log(`  Remaining Unknown:      ${remaining}`);

db.close();
