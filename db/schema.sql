-- Chronomesh Database Schema

DROP TABLE IF EXISTS damage_history;
DROP TABLE IF EXISTS device_assignments;
DROP TABLE IF EXISTS devices;
DROP TABLE IF EXISTS students;

CREATE TABLE students (
  id              INTEGER PRIMARY KEY,
  student_id      TEXT NOT NULL UNIQUE,
  first_name      TEXT NOT NULL,
  last_name       TEXT NOT NULL,
  grade           TEXT NOT NULL,
  email           TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'Active'
                    CHECK(status IN ('Active','Inactive','Graduated','Transferred','Withdrawn')),
  needs_device    INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE devices (
  id              INTEGER PRIMARY KEY,
  asset_tag       TEXT NOT NULL UNIQUE,
  serial_number   TEXT NOT NULL UNIQUE,
  status          TEXT NOT NULL DEFAULT 'Active'
                    CHECK(status IN ('Active','Pending','Lost')),
  model           TEXT NOT NULL,
  current_student_id INTEGER REFERENCES students(id) ON DELETE SET NULL,
  notes           TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE device_assignments (
  id              INTEGER PRIMARY KEY,
  device_id       INTEGER NOT NULL REFERENCES devices(id),
  student_id      INTEGER NOT NULL REFERENCES students(id),
  assigned_date   TEXT NOT NULL DEFAULT (date('now')),
  returned_date   TEXT,
  assigned_by     TEXT NOT NULL DEFAULT 'System',
  ticket_id       TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE damage_history (
  id              INTEGER PRIMARY KEY,
  device_id       INTEGER REFERENCES devices(id),
  student_id      INTEGER REFERENCES students(id),
  ticket_id       TEXT,
  damage_date     TEXT NOT NULL DEFAULT (date('now')),
  damage_malfunction TEXT,
  symptom         TEXT,
  description     TEXT,
  asset_tag_raw   TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Indexes
CREATE INDEX idx_devices_asset_tag ON devices(asset_tag);
CREATE INDEX idx_devices_serial ON devices(serial_number);
CREATE INDEX idx_devices_status ON devices(status);
CREATE INDEX idx_devices_current_student ON devices(current_student_id);
CREATE INDEX idx_students_student_id ON students(student_id);
CREATE INDEX idx_students_name ON students(last_name, first_name);
CREATE INDEX idx_assignments_device ON device_assignments(device_id);
CREATE INDEX idx_assignments_student ON device_assignments(student_id);
CREATE INDEX idx_assignments_current ON device_assignments(device_id, returned_date);
CREATE INDEX idx_damage_device ON damage_history(device_id);
CREATE INDEX idx_damage_student ON damage_history(student_id);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT INTO settings (key, value) VALUES ('freq_device_min', '2');
INSERT INTO settings (key, value) VALUES ('freq_student_min', '2');
INSERT INTO settings (key, value) VALUES ('freq_student_days', '90');
INSERT INTO settings (key, value) VALUES ('api_key', 'changeme');
