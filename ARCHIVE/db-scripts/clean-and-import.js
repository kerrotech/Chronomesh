#!/usr/bin/env node

/**
 * Clean database and import ONLY real Chromebook devices from Google Admin
 * Removes all seeded example data and FreshService tickets
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DB_PATH = path.join(__dirname, 'chronomesh.db');
const DATA_DIR = path.join(__dirname, '..', 'Chromebook-Data');

const CSV_FILES = [
  'Chromebook_Export-500e.csv',
  'Chromebook_Export-300e-Gen2.csv',
  'Chromebook_Export-300e-Gen4.2.csv',
  'Chromebook_Export-300e-Gen4.3.csv',
];

function parseCSV(filePath, filename) {
  let content = fs.readFileSync(filePath, 'utf-8');
  if (content.includes('\0')) {
    content = fs.readFileSync(filePath, 'utf16le');
  }

  const lines = content.split('\n').filter(line => line.trim());
  if (lines.length < 2) return [];

  const header = lines[0].split(',').map(h => h.trim());
  const devices = [];
  const seenAssets = new Set();

  for (let i = 1; i < lines.length; i++) {
    const values = lines[i].split(',').map(v => v.trim());
    const record = {};

    for (let j = 0; j < header.length; j++) {
      record[header[j]] = values[j] || '';
    }

    if (record.serialNumber && record.annotatedAssetId && !seenAssets.has(record.annotatedAssetId)) {
      devices.push({
        serial: record.serialNumber,
        assetTag: record.annotatedAssetId.padStart(6, '0'),
        model: record.model,
        filename: filename,
      });
      seenAssets.add(record.annotatedAssetId);
    }
  }

  return devices;
}

function mapModel(googleModel, filename) {
  const model = (googleModel || '').toLowerCase();
  const fname = (filename || '').toLowerCase();

  // Map by filename first (for Gen4.2 vs Gen4.3 distinction)
  if (fname.includes('gen4.2')) return 'Lenovo 300e Gen 4.2';
  if (fname.includes('gen4.3')) return 'Lenovo 300e Gen 4.3';

  // Check for 300e-specific models first (before checking for 500e)
  if (model.includes('2nd gen') || model.includes('300e/500e')) return 'Lenovo 300e Gen 2';
  if (model.includes('300e yoga') || (model.includes('300e') && model.includes('gen 4'))) return 'Lenovo 300e Gen 4.2';

  // Then check for pure 500e
  if (model.includes('500e')) return 'Lenovo 500e';

  return 'Unknown';
}

function cleanAndImport() {
  console.log('='.repeat(60));
  console.log('Clean & Import Real Chromebook Devices Only');
  console.log('='.repeat(60));

  const db = new Database(DB_PATH);

  // Delete everything except students
  console.log('\nCleaning old data...');
  db.prepare('DELETE FROM damage_history').run();
  console.log('  ✓ Deleted damage_history');

  db.prepare('DELETE FROM device_assignments').run();
  console.log('  ✓ Deleted device_assignments');

  db.prepare('DELETE FROM devices').run();
  console.log('  ✓ Deleted all devices');

  db.prepare('DELETE FROM students').run();
  console.log('  ✓ Deleted all students');

  // Collect all real devices from CSVs
  const allDevices = [];
  let totalUnique = 0;

  console.log('\nLoading real Chromebook devices from CSVs...');
  for (const csvFile of CSV_FILES) {
    const filePath = path.join(DATA_DIR, csvFile);
    if (!fs.existsSync(filePath)) {
      console.log(`  ⚠ Skipping ${csvFile} (not found)`);
      continue;
    }

    const devices = parseCSV(filePath, csvFile);
    allDevices.push(...devices);
    totalUnique += devices.length;
    console.log(`  ✓ Loaded ${devices.length} devices from ${csvFile}`);
  }

  // Insert all devices
  console.log(`\nInserting ${totalUnique} real devices...`);
  const insertDevice = db.prepare(`
    INSERT INTO devices (asset_tag, serial_number, model, status)
    VALUES (?, ?, ?, 'Active')
  `);

  const insertTx = db.transaction(() => {
    for (const device of allDevices) {
      insertDevice.run(device.assetTag, device.serial, mapModel(device.model, device.filename));
    }
  });

  insertTx();
  console.log(`  ✓ Inserted ${totalUnique} devices`);

  // Show stats
  const stats = db.prepare(`
    SELECT
      COUNT(*) as total_devices,
      COUNT(CASE WHEN model = 'Lenovo 500e' THEN 1 END) as count_500e,
      COUNT(CASE WHEN model = 'Lenovo 300e Gen 2' THEN 1 END) as count_300e_gen2,
      COUNT(CASE WHEN model = 'Lenovo 300e Gen 4.2' THEN 1 END) as count_300e_gen42,
      COUNT(CASE WHEN model = 'Lenovo 300e Gen 4.3' THEN 1 END) as count_300e_gen43
    FROM devices
  `).get();

  console.log('\n' + '='.repeat(60));
  console.log('Database Stats');
  console.log('='.repeat(60));
  console.log(`Total devices:         ${stats.total_devices}`);
  console.log(`  500e:                ${stats.count_500e}`);
  console.log(`  300e Gen 2:          ${stats.count_300e_gen2}`);
  console.log(`  300e Gen 4.2:        ${stats.count_300e_gen42}`);
  console.log(`  300e Gen 4.3:        ${stats.count_300e_gen43}`);

  db.close();
  console.log('\n✓ Complete! Database now contains ONLY real Chromebook devices');
}

cleanAndImport();
