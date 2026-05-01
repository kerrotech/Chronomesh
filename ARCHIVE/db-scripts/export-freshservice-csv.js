#!/usr/bin/env node
/**
 * Export freshservice_tickets.db to CSV file
 * Run: node db/export-freshservice-csv.js
 */

const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DB_PATH = path.join(__dirname, 'freshservice_tickets.db');
const CSV_PATH = path.join(__dirname, '..', 'freshservice_tickets.csv');

function escapeCsv(val) {
  if (val == null) return '';
  const str = String(val);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

function main() {
  try {
    // Check if database exists
    if (!fs.existsSync(DB_PATH)) {
      console.error(`Error: Database not found at ${DB_PATH}`);
      console.error('Run "npm run fetch-tickets" first to import data.');
      process.exit(1);
    }

    const db = new Database(DB_PATH);
    const tickets = db.prepare('SELECT * FROM tickets ORDER BY created_at DESC').all();
    db.close();

    if (tickets.length === 0) {
      console.log('No tickets found in database.');
      process.exit(0);
    }

    // CSV header
    const headers = ['ticket_id', 'subject', 'status', 'created_at', 'student_id', 'asset_tag', 'part', 'issue', 'brief_description', 'imported_at'];

    // Build CSV
    let csv = headers.map(escapeCsv).join(',') + '\n';

    for (const ticket of tickets) {
      const row = [
        ticket.ticket_id,
        ticket.subject,
        ticket.status,
        ticket.created_at,
        ticket.student_id,
        ticket.asset_tag,
        ticket.part,
        ticket.issue,
        ticket.brief_description,
        ticket.imported_at,
      ];
      csv += row.map(escapeCsv).join(',') + '\n';
    }

    // Write to file
    fs.writeFileSync(CSV_PATH, csv, 'utf8');

    console.log(`✓ Exported ${tickets.length} tickets to: ${CSV_PATH}`);
    console.log(`\nFile size: ${(fs.statSync(CSV_PATH).size / 1024).toFixed(2)} KB`);
    process.exit(0);

  } catch (err) {
    console.error('Error:', err.message);
    process.exit(1);
  }
}

main();
