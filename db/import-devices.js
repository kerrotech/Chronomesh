#!/usr/bin/env node
// Import Chromebook devices from Google Admin CSV exports in Chromebook-Data/

const fs = require('fs');
const path = require('path');
const { parse } = require('csv-parse/sync');
const Database = require('better-sqlite3');

const DB_PATH = path.join(__dirname, 'chronomesh.db');
const CSV_DIR = path.join(__dirname, '..', 'Chromebook-Data');

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Model name mapping (friendly names for display)
const MODEL_MAP = {
  'Lenovo 500e Chromebook Gen 3': 'Lenovo 500e Gen 3',
  'Lenovo 300e/500e Chromebook 2nd Gen': 'Lenovo 300e Gen 2',
  'Lenovo 300e Yoga Chromebook Gen 4': 'Lenovo 300e Gen 4',
};

// Read all CSV files
const csvFiles = fs.readdirSync(CSV_DIR).filter(f => f.endsWith('.csv'));
console.log(`Found ${csvFiles.length} CSV files:`, csvFiles);

// Determine which Gen 4 file is 4.2 vs 4.3 based on filename
function getModel(rawModel, filename) {
  if (MODEL_MAP[rawModel]) {
    const mapped = MODEL_MAP[rawModel];
    // Distinguish Gen 4.2 vs 4.3 by filename
    if (mapped === 'Lenovo 300e Gen 4') {
      if (filename.includes('Gen4.2')) return 'Lenovo 300e Gen 4.2';
      if (filename.includes('Gen4.3')) return 'Lenovo 300e Gen 4.3';
    }
    return mapped;
  }
  return rawModel;
}

// Parse all CSVs, collecting devices and their recent users
// Structure: { serialNumber -> { assetTag, model, users: [email, ...] (ordered, first = most recent) } }
const devices = new Map();

for (const file of csvFiles) {
  const filePath = path.join(CSV_DIR, file);
  const raw = fs.readFileSync(filePath);

  // These files are UTF-16 LE with BOM - convert to UTF-8
  let content;
  if (raw[0] === 0xFF && raw[1] === 0xFE) {
    content = raw.toString('utf16le');
    // Strip BOM
    if (content.charCodeAt(0) === 0xFEFF) content = content.slice(1);
  } else {
    content = raw.toString('utf8');
  }

  const records = parse(content, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    relax_column_count: true,
  });

  console.log(`\n${file}: ${records.length} rows`);

  for (const row of records) {
    const serial = (row.serialNumber || '').trim();
    const assetTag = (row.annotatedAssetId || '').trim();
    const rawModel = (row.model || '').trim();
    const email = (row['recentUsers.email'] || '').trim().toLowerCase();

    if (!serial) continue;

    const model = getModel(rawModel, file);

    if (!devices.has(serial)) {
      devices.set(serial, { serial, assetTag, model, users: [] });
    }

    // Add user email if it's a student email and not already listed
    if (email && email.endsWith('@student.acitech.org') && !devices.get(serial).users.includes(email)) {
      devices.get(serial).users.push(email);
    }
  }
}

console.log(`\nTotal unique devices: ${devices.size}`);

// Build email -> student ID lookup
const students = db.prepare('SELECT id, email FROM students').all();
const emailToStudentId = new Map();
for (const s of students) {
  emailToStudentId.set(s.email.toLowerCase(), s.id);
}
console.log(`Students in DB: ${students.length}`);

// Clear old device data
db.prepare('DELETE FROM device_assignments').run();
db.prepare('DELETE FROM damage_history').run();
db.prepare('DELETE FROM devices').run();
console.log('Cleared existing devices, assignments, and service history.');

// Prepare statements
const insertDevice = db.prepare(`
  INSERT INTO devices (asset_tag, serial_number, model, status, current_student_id)
  VALUES (@asset_tag, @serial_number, @model, 'Active', @current_student_id)
`);

const insertAssignment = db.prepare(`
  INSERT INTO device_assignments (device_id, student_id, assigned_date, assigned_by)
  VALUES (@device_id, @student_id, date('now'), 'CSV Import')
`);

// Track which students have already been assigned a device (one device per student)
const assignedStudents = new Set();

let devicesImported = 0;
let devicesAssigned = 0;
let skipped = 0;

// Track used asset tags to handle duplicates
const usedAssetTags = new Set();

const runImport = db.transaction(() => {
  for (const [serial, dev] of devices) {
    // Skip bogus serials
    if (/^0+$/.test(serial)) { skipped++; continue; }

    let assetTag = dev.assetTag || serial;

    // Handle duplicate asset tags by appending suffix
    if (usedAssetTags.has(assetTag)) {
      let suffix = 2;
      while (usedAssetTags.has(`${assetTag}-${suffix}`)) suffix++;
      assetTag = `${assetTag}-${suffix}`;
    }
    usedAssetTags.add(assetTag);

    // Find the first recent user who is a known student and not yet assigned
    let assignToStudentId = null;
    for (const email of dev.users) {
      const sid = emailToStudentId.get(email);
      if (sid && !assignedStudents.has(sid)) {
        assignToStudentId = sid;
        break;
      }
    }

    const result = insertDevice.run({
      asset_tag: assetTag,
      serial_number: serial,
      model: dev.model,
      current_student_id: assignToStudentId,
    });

    devicesImported++;

    if (assignToStudentId) {
      insertAssignment.run({
        device_id: result.lastInsertRowid,
        student_id: assignToStudentId,
      });
      assignedStudents.add(assignToStudentId);
      devicesAssigned++;
    }
  }
});

runImport();

console.log(`\n=== Import Complete ===`);
console.log(`Devices imported: ${devicesImported}`);
console.log(`Devices assigned to students: ${devicesAssigned}`);
console.log(`Skipped (bogus serial): ${skipped}`);
console.log(`Students with a device: ${assignedStudents.size}`);

// Show model breakdown
const modelCounts = db.prepare('SELECT model, COUNT(*) as c FROM devices GROUP BY model ORDER BY model').all();
console.log('\nDevices by model:');
for (const m of modelCounts) {
  console.log(`  ${m.model}: ${m.c}`);
}
