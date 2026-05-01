# Separate Databases Architecture

## Overview
Ticket data and student/device data are now in separate databases for cleaner separation of concerns.

## Databases

### `chronomesh.db` (Main)
- **Purpose**: Students, devices, device assignments, locally-created damage records
- **Tables**: students, devices, device_assignments
- **Remains stable** across ticket imports

### `freshservice_tickets.db` (Tickets)
- **Purpose**: Raw FreshService imports with ALL custom fields
- **Tables**: tickets
- **Cleared on re-import** — fresh start each time
- **Schema**: ticket_id, subject, status, created_at, student_id, asset_tag, part, issue, brief_description

## Workflow

### Initial Setup
```bash
# Clean old ticket data from chronomesh.db
npm run clean-ticket-data

# Import ALL tickets from FreshService (no filtering)
npm run fetch-tickets
```

### Re-import (Fresh Start)
```bash
# Automatically clears old tickets from freshservice_tickets.db
npm run fetch-tickets
```

## Data Flow

1. **FreshService** → All 1,844+ tickets with custom fields extracted
2. **freshservice_tickets.db** → Raw imports (everything, including null student_ids)
3. **Analysis** → Query tickets.db to find patterns, link to chronomesh students

## Query Examples

### Find unlinked tickets (no student_id)
```sql
SELECT COUNT(*) FROM freshservice_tickets.tickets WHERE student_id IS NULL;
```

### Find tickets with asset_tag
```sql
SELECT COUNT(*) FROM freshservice_tickets.tickets WHERE asset_tag IS NOT NULL;
```

### Count by issue type
```sql
SELECT issue, COUNT(*) as cnt FROM freshservice_tickets.tickets GROUP BY issue ORDER BY cnt DESC;
```

### Export all tickets as CSV
```javascript
const db = new Database('db/freshservice_tickets.db');
const tickets = db.prepare('SELECT * FROM tickets ORDER BY created_at DESC').all();
// ... write to CSV
```

## Files Added
- `db/schema-tickets.sql` — Tickets database schema
- `db/fetch-freshservice-tickets.js` — Updated fetch script (no filtering, imports everything)
- `db/clean-ticket-data.js` — Clears damage_history from chronomesh.db
- `package.json` — Added `clean-ticket-data` and `fetch-tickets` scripts
