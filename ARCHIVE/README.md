# ARCHIVE

This folder contains legacy and unused files that have been removed from the active Chronomesh codebase.

## Contents

### `db-scripts/`
Old database scripts and utilities:
- `clean-and-import.js` - Old import logic
- `clean-and-link.js` - Old linking logic
- `clean-ticket-data.js` - Old cleanup utility
- `detect-dupes.js` - Duplicate detection diagnostic
- `diagnose-skipped.js` - Diagnostic for skipped records
- `export-freshservice-cb-tickets.js` - Old ticket export
- `export-freshservice-csv.js` - Old CSV export
- `fix-unknown-dates.js`, `fix-unknown-dates2.js` - Date fixing utilities
- `import-all-older-tickets.js`, `import-older-tickets.js` - Old ticket imports
- `import-devices.js` - Old device import
- `inspect-requested-items.js` - Diagnostic for requested items
- `reconcile-assignments.js` - Old reconciliation logic
- `schema-tickets.sql` - Old separate database schema
- `sync-tickets.js` - Old sync script (replaced by lib/freshservice-sync.js)
- `tickets.js` - Old tickets route (functionality moved to queue/detail pages)

### `data/`
Old data exports and archives:
- `freshservice_tickets.db` - Old separate FreshService database (now using main chronomesh.db)
- `freshservice_tickets.csv` - Old CSV export
- `cb_exchange_replacement_tickets.csv` - Old Chromebook exchange data

### `scripts/`
Legacy Python scripts:
- `fetch_tickets.py` - Old Python ticket fetcher (replaced by db/fetch-freshservice-tickets.js)
- `r2.py`, `r3.py`, `ri.py` - Old utility scripts

### `templates/`
Old HTML and template files:
- `index.html` - Old index template
- `Template.html` - Old template file
- `tickets/` - Old tickets page templates and views

### `docs/`
Old documentation:
- `FRESHSERVICE_IMPORT.md` - Old migration documentation
- `SEPARATE_DATABASES.md` - Old documentation about separate databases

### `misc/`
Miscellaneous archived items:
- `server.log` - Old server log file
- `TicketPrinter/` - Old TicketPrinter functionality

## Active Components

The following are the essential, actively-used files:

**Routes:**
- `routes/dashboard.js` - Main dashboard with stats and recent activity
- `routes/devices.js` - Device CRUD and assignment
- `routes/students.js` - Student CRUD and device assignment
- `routes/exchange.js` - Device exchange workflow
- `routes/admin.js` - Admin settings and sync controls
- `routes/about.js` - About page with changelog
- `routes/auth.js` - Authentication routes (placeholder for Google OAuth)
- `routes/api.js` - RESTful API endpoints

**Database:**
- `db/schema.sql` - Main database schema
- `db/seed.js` - Database seeding script
- `db/fetch-freshservice-tickets.js` - FreshService ticket import script
- `db/import-chromebook-data.js` - Chromebook data import from CSV
- `db/chronomesh.db` - Main SQLite database

**Libraries:**
- `lib/freshservice-sync.js` - Background sync for FreshService ticket status updates

**UI:**
- `views/dashboard.ejs` - Dashboard template
- `views/queue.ejs` - Ticket queue template
- `views/devices/` - Device list and detail templates
- `views/students/` - Student list and detail templates
- `views/exchange.ejs` - Device exchange template
- `public/styles.css` - Main stylesheet
- `public/app.js` - Client-side JavaScript

## Migration Notes

- All ticket data is now stored in the main `chronomesh.db` database under the `damage_history` table
- FreshService sync is now manual-only (triggered via admin panel) - no background polling
- Asset tags and ticket numbers are correctly formatted and displayed throughout the app
- Ticket status badges now use proper colors: OPEN (red #ff6161), PENDING (yellow #f59e0b)

