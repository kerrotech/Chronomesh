-- FreshService Tickets Database Schema
-- Raw imports from FreshService with ALL custom fields

CREATE TABLE IF NOT EXISTS tickets (
  id                INTEGER PRIMARY KEY,
  ticket_id         TEXT NOT NULL UNIQUE,
  subject           TEXT,
  status            INTEGER,
  created_at        TEXT,
  student_id        TEXT,
  asset_tag         TEXT,
  part              TEXT,
  issue             TEXT,
  brief_description TEXT,
  imported_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_tickets_ticket_id ON tickets(ticket_id);
CREATE INDEX IF NOT EXISTS idx_tickets_student_id ON tickets(student_id);
CREATE INDEX IF NOT EXISTS idx_tickets_asset_tag ON tickets(asset_tag);
CREATE INDEX IF NOT EXISTS idx_tickets_issue ON tickets(issue);
CREATE INDEX IF NOT EXISTS idx_tickets_created_at ON tickets(created_at);
