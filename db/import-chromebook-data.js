#!/usr/bin/env node

/**
 * Import Chromebook data from Google Admin export CSVs
 * Updates devices table with real asset tags and serial numbers
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DB_PATH = path.join(__dirname, 'chronomesh.db');
const DATA_DIR = path.join(__dirname, '..', 'Chromebook-Data');

// CSV files to import
const CSV_FILES = [
  'Chromebook_Export-500e.csv',
  'Chromebook_Export-300e-Gen2.csv',
  'Chromebook_Export-300e-Gen4.2.csv',
  'Chromebook_Export-300e-Gen4.3.csv',
];

function parseCSV(filePath) {
  // Read as UTF-8 first, then try UTF-16
  let content = fs.readFileSync(filePath, 'utf-8');

  // If it contains null bytes, it's UTF-16LE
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

    // Only add if we have serial and asset ID, and haven't seen this asset before
    if (record.serialNumber && record.annotatedAssetId && !seenAssets.has(record.annotatedAssetId)) {
      devices.push({
        serial: record.serialNumber,
        assetTag: record.annotatedAssetId.padStart(6, '0'), // Pad to 6 digits
        model: record.model,
      });
      seenAssets.add(record.annotatedAssetId);
    }
  }

  return devices;
}

function mapModel(googleModel) {
  const model = (googleModel || '').toLowerCase();
  if (model.includes('500e')) return 'Lenovo 500e';
  if (model.includes('300e') && model.includes('gen 2')) return 'Lenovo 300e Gen 2';
  if (model.includes('300e') && model.includes('gen 4.2')) return 'Lenovo 300e Gen 4.2';
  if (model.includes('300e') && model.includes('gen 4.3')) return 'Lenovo 300e Gen 4.3';
  return 'Unknown';
}

function importData() {
  console.log('='.repeat(60));
  console.log('Chromebook Data Import');
  console.log('='.repeat(60));

  const db = new Database(DB_PATH);

  const updateDevice = db.prepare(`
    UPDATE devices
    SET serial_number = ?, model = ?, updated_at = datetime('now')
    WHERE asset_tag = ?
  `);

  const insertDevice = db.prepare(`
    INSERT INTO devices (asset_tag, serial_number, model, status)
    VALUES (?, ?, ?, 'Active')
  `);

  let totalUpdated = 0;
  let totalInserted = 0;
  let totalSkipped = 0;

  for (const csvFile of CSV_FILES) {
    const filePath = path.join(DATA_DIR, csvFile);

    if (!fs.existsSync(filePath)) {
      console.log(`⚠ Skipping ${csvFile} (not found)`);
      continue;
    }

    console.log(`\nProcessing ${csvFile}...`);
    const devices = parseCSV(filePath);
    console.log(`  Found ${devices.length} unique devices`);

    for (const device of devices) {
      // Check if device with this asset tag exists
      const existing = db.prepare('SELECT id, serial_number FROM devices WHERE asset_tag = ?').get(device.assetTag);

      if (existing) {
        // Update if serial number is not already set or different
        if (!existing.serial_number || existing.serial_number !== device.serial) {
          updateDevice.run(device.serial, mapModel(device.model), device.assetTag);
          totalUpdated++;
        } else {
          totalSkipped++;
        }
      } else {
        // Insert new device
        try {
          insertDevice.run(device.assetTag, device.serial, mapModel(device.model));
          totalInserted++;
        } catch (err) {
          if (err.message.includes('UNIQUE constraint failed')) {
            totalSkipped++;
          } else {
            console.error(`  Error inserting ${device.assetTag}:`, err.message);
          }
        }
      }
    }
  }

  console.log('\n' + '='.repeat(60));
  console.log('Import Complete');
  console.log('='.repeat(60));
  console.log(`Updated:  ${totalUpdated} devices`);
  console.log(`Inserted: ${totalInserted} devices`);
  console.log(`Skipped:  ${totalSkipped} devices`);

  // Show final stats
  const stats = db.prepare(`
    SELECT
      COUNT(*) as total_devices,
      COUNT(serial_number) as with_serial,
      COUNT(CASE WHEN status = 'Active' THEN 1 END) as active,
      COUNT(CASE WHEN status = 'Pending' THEN 1 END) as pending,
      COUNT(CASE WHEN status = 'Lost' THEN 1 END) as lost
    FROM devices
  `).get();

  console.log('\nDatabase Stats:');
  console.log(`  Total devices:        ${stats.total_devices}`);
  console.log(`  With serial numbers:  ${stats.with_serial}`);
  console.log(`  Active:               ${stats.active}`);
  console.log(`  Pending:              ${stats.pending}`);
  console.log(`  Lost:                 ${stats.lost}`);

  db.close();
}

importData();
