# FreshService Ticket Import System - Changes Summary

## What Changed

### Removed
- **Auto-sync feature**: The system no longer polls FreshService every 5 minutes
- `startAutoSync()` and `stopAutoSync()` functions from `lib/freshservice-sync.js`
- Auto-sync startup call from `server.js`

### Added
- **One-time fetch script**: `db/fetch-freshservice-tickets.js`
- npm script: `npm run fetch-tickets` to trigger the import manually

### Updated
- `lib/freshservice-sync.js`: Simplified to keep only manual sync capability
- `server.js`: Removed auto-sync initialization
- `package.json`: Added `fetch-tickets` script

## How to Use

### Initial Import (All Historical Tickets)
```bash
npm run fetch-tickets
```

This will:
1. Fetch ALL tickets matching "CB-EXCHANGE" or "CB-REPLACEMENT" from FreshService
2. Extract student_id, asset_tag, part, issue, brief_description_of_issue from custom fields
3. Auto-create students that don't exist in the system (with placeholder data)
4. Link tickets to students via student_id
5. Link tickets to devices via asset_tag
6. Skip tickets that have already been imported
7. Provide detailed import summary

### Manual Status Updates (Existing Tickets)
You can still check for status changes on existing tickets via the admin panel:
- Go to `/admin` settings
- Click "Sync Tickets" button to update status on already-imported tickets

## Requirements
- FreshService API key must be set in admin settings (`/admin`) under "FreshService API Key"
- Or set `FRESHSERVICE_API_KEY` environment variable

## Student Linkage
The system automatically:
1. Extracts `student_id` from ticket custom fields
2. Creates missing students as "Unknown Student" entries with placeholder email
3. Links each ticket to the appropriate student in the database
4. Maintains referential integrity via student_id foreign key

## Notes
- The fetch script is safe to run multiple times (skips already-imported tickets)
- Rate limiting is handled with exponential backoff
- Process takes ~5-10 minutes depending on total ticket count
