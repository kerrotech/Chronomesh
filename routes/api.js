const express = require('express');
const router = express.Router();

// API Key middleware — checks env var first, then settings table
function requireApiKey(req, res, next) {
  const key = req.headers['x-api-key'] || req.query.api_key;
  const db = req.app.locals.db;
  const envKey = process.env.CHRONOMESH_API_KEY;
  const dbKey = db.prepare("SELECT value FROM settings WHERE key = 'api_key'").get()?.value;
  const validKey = envKey || dbKey || 'changeme';

  if (!key || key !== validKey) {
    return res.status(401).json({ success: false, message: 'Invalid or missing API key. Send via x-api-key header.' });
  }
  next();
}

router.use(express.json());
router.use(requireApiKey);

// ─── DEVICE LOOKUP ──────────────────────────────────────
// GET /api/devices/:asset_tag
router.get('/devices/:asset_tag', (req, res) => {
  const db = req.app.locals.db;
  const device = db.prepare(`
    SELECT d.*, s.student_id as current_sid, s.first_name as current_first, s.last_name as current_last
    FROM devices d
    LEFT JOIN students s ON d.current_student_id = s.id
    WHERE d.asset_tag = ?
  `).get(req.params.asset_tag);

  if (!device) return res.status(404).json({ success: false, message: 'Device not found.' });

  const assignments = db.prepare(`
    SELECT da.id, da.assigned_date, da.returned_date, da.assigned_by,
      s.student_id, s.first_name, s.last_name
    FROM device_assignments da
    JOIN students s ON da.student_id = s.id
    WHERE da.device_id = ?
    ORDER BY da.assigned_date DESC
  `).all(device.id);

  const damage = db.prepare(`
    SELECT dh.ticket_id, dh.damage_date, dh.damage_malfunction, dh.symptom, dh.description,
      s.student_id, s.first_name, s.last_name
    FROM damage_history dh
    LEFT JOIN students s ON dh.student_id = s.id
    WHERE dh.device_id = ?
    ORDER BY dh.damage_date DESC
  `).all(device.id);

  res.json({
    success: true,
    device: {
      asset_tag: device.asset_tag,
      serial_number: device.serial_number,
      model: device.model,
      status: device.status,
      current_student: device.current_sid ? {
        student_id: device.current_sid,
        name: device.current_first + ' ' + device.current_last,
      } : null,
    },
    assignments,
    damage_history: damage,
  });
});

// ─── STUDENT LOOKUP ─────────────────────────────────────
// GET /api/students/:student_id
router.get('/students/:student_id', (req, res) => {
  const db = req.app.locals.db;
  const student = db.prepare('SELECT * FROM students WHERE student_id = ?').get(req.params.student_id);
  if (!student) return res.status(404).json({ success: false, message: 'Student not found.' });

  const currentDevice = db.prepare(`
    SELECT asset_tag, serial_number, model, status FROM devices WHERE current_student_id = ?
  `).get(student.id);

  const assignments = db.prepare(`
    SELECT da.id, da.assigned_date, da.returned_date, da.assigned_by,
      d.asset_tag, d.serial_number, d.model
    FROM device_assignments da
    JOIN devices d ON da.device_id = d.id
    WHERE da.student_id = ?
    ORDER BY da.assigned_date DESC
  `).all(student.id);

  const damage = db.prepare(`
    SELECT dh.ticket_id, dh.damage_date, dh.damage_malfunction, dh.symptom, dh.description,
      d.asset_tag, dh.asset_tag_raw
    FROM damage_history dh
    LEFT JOIN devices d ON dh.device_id = d.id
    WHERE dh.student_id = ?
    ORDER BY dh.damage_date DESC
  `).all(student.id);

  res.json({
    success: true,
    student: {
      student_id: student.student_id,
      first_name: student.first_name,
      last_name: student.last_name,
      grade: student.grade,
      email: student.email,
      status: student.status,
    },
    current_device: currentDevice || null,
    assignments,
    damage_history: damage,
  });
});

// ─── CREATE DAMAGE RECORD (from FreshService ticket) ────
// POST /api/tickets
// Body: { ticket_id, student_id, asset_tag, damage_date, part, issue, description }
router.post('/tickets', (req, res) => {
  const db = req.app.locals.db;
  const { ticket_id, student_id, asset_tag, damage_date, part, issue, description } = req.body;

  if (!ticket_id) {
    return res.status(400).json({ success: false, message: 'ticket_id is required.' });
  }

  // Check for duplicate ticket
  const existing = db.prepare('SELECT id FROM damage_history WHERE ticket_id = ?').get(String(ticket_id));
  if (existing) {
    return res.status(409).json({ success: false, message: 'Ticket ' + ticket_id + ' already exists.' });
  }

  // Find student (optional)
  let studentPk = null;
  if (student_id) {
    const student = db.prepare('SELECT id FROM students WHERE student_id = ?').get(String(student_id));
    if (student) studentPk = student.id;
  }

  // Find device by asset tag (try exact, stripped, padded)
  let devicePk = null;
  if (asset_tag) {
    const tag = String(asset_tag).trim();
    let device = db.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(tag);
    if (!device) device = db.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(tag.replace(/^0+/, ''));
    if (!device) device = db.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(tag.padStart(6, '0'));
    if (device) devicePk = device.id;
  }

  db.prepare(`
    INSERT INTO damage_history (device_id, student_id, ticket_id, damage_date, damage_malfunction, symptom, description, asset_tag_raw)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    devicePk,
    studentPk,
    String(ticket_id),
    damage_date || new Date().toISOString().split('T')[0],
    part || null,
    issue || null,
    description || null,
    asset_tag || null
  );

  res.status(201).json({ success: true, message: 'Damage record created for ticket ' + ticket_id + '.' });
});

// ─── UPDATE DEVICE STATUS ───────────────────────────────
// PUT /api/devices/:asset_tag/status
// Body: { status: "Active" | "Pending" | "Lost" }
router.put('/devices/:asset_tag/status', (req, res) => {
  const db = req.app.locals.db;
  const { status } = req.body;
  const validStatuses = ['Active', 'Pending', 'Lost'];

  if (!status || !validStatuses.includes(status)) {
    return res.status(400).json({ success: false, message: 'status must be one of: ' + validStatuses.join(', ') });
  }

  const device = db.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(req.params.asset_tag);
  if (!device) return res.status(404).json({ success: false, message: 'Device not found.' });

  db.prepare("UPDATE devices SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, device.id);
  res.json({ success: true, message: 'Device status updated to ' + status + '.' });
});

// ─── ASSIGN DEVICE (from FreshService) ──────────────────
// POST /api/assign
// Body: { student_id, asset_tag }
router.post('/assign', (req, res) => {
  const db = req.app.locals.db;
  const { student_id, asset_tag } = req.body;

  if (!student_id || !asset_tag) {
    return res.status(400).json({ success: false, message: 'student_id and asset_tag are required.' });
  }

  const student = db.prepare('SELECT * FROM students WHERE student_id = ?').get(String(student_id));
  if (!student) return res.status(404).json({ success: false, message: 'Student not found.' });

  const device = db.prepare('SELECT * FROM devices WHERE asset_tag = ?').get(String(asset_tag).trim());
  if (!device) return res.status(404).json({ success: false, message: 'Device not found.' });

  if (device.current_student_id === student.id) {
    return res.json({ success: true, message: 'Device already assigned to this student.' });
  }

  // Close any current assignment on the device
  if (device.current_student_id) {
    db.prepare("UPDATE device_assignments SET returned_date = date('now') WHERE device_id = ? AND returned_date IS NULL").run(device.id);
    db.prepare("UPDATE devices SET current_student_id = NULL WHERE id = ?").run(device.id);
  }

  // Close student's current device
  const oldDevice = db.prepare('SELECT * FROM devices WHERE current_student_id = ?').get(student.id);
  if (oldDevice && oldDevice.id !== device.id) {
    db.prepare("UPDATE device_assignments SET returned_date = date('now') WHERE device_id = ? AND student_id = ? AND returned_date IS NULL").run(oldDevice.id, student.id);
    db.prepare("UPDATE devices SET current_student_id = NULL, updated_at = datetime('now') WHERE id = ?").run(oldDevice.id);
  }

  db.prepare("INSERT INTO device_assignments (device_id, student_id, assigned_date, assigned_by) VALUES (?, ?, date('now'), 'FreshService')").run(device.id, student.id);
  db.prepare("UPDATE devices SET current_student_id = ?, updated_at = datetime('now') WHERE id = ?").run(student.id, device.id);
  db.prepare("UPDATE students SET needs_device = 0 WHERE id = ?").run(student.id);

  res.status(201).json({ success: true, message: 'Device ' + device.asset_tag + ' assigned to ' + student.first_name + ' ' + student.last_name + '.' });
});

// ─── UNASSIGN DEVICE ────────────────────────────────────
// POST /api/unassign
// Body: { asset_tag }
router.post('/unassign', (req, res) => {
  const db = req.app.locals.db;
  const { asset_tag } = req.body;

  if (!asset_tag) return res.status(400).json({ success: false, message: 'asset_tag is required.' });

  const device = db.prepare('SELECT * FROM devices WHERE asset_tag = ?').get(String(asset_tag).trim());
  if (!device) return res.status(404).json({ success: false, message: 'Device not found.' });
  if (!device.current_student_id) return res.json({ success: true, message: 'Device is already unassigned.' });

  const studentId = device.current_student_id;
  db.prepare("UPDATE device_assignments SET returned_date = date('now') WHERE device_id = ? AND returned_date IS NULL").run(device.id);
  db.prepare("UPDATE devices SET current_student_id = NULL, updated_at = datetime('now') WHERE id = ?").run(device.id);
  db.prepare("UPDATE students SET needs_device = 1 WHERE id = ?").run(studentId);

  res.json({ success: true, message: 'Device ' + device.asset_tag + ' unassigned.' });
});

// ─── EXCHANGE CONFIRM (from FreshService webhook) ───────
// POST /api/exchange/confirm
// Body: { assignment_id } or { ticket_id }
router.post('/exchange/confirm', (req, res) => {
  const db = req.app.locals.db;
  const { assignment_id, ticket_id } = req.body;

  if (!assignment_id && !ticket_id) return res.status(400).json({ success: false, message: 'assignment_id or ticket_id is required.' });

  let assignment;
  if (ticket_id) {
    assignment = db.prepare('SELECT * FROM device_assignments WHERE ticket_id = ?').get(String(ticket_id));
  } else {
    assignment = db.prepare('SELECT * FROM device_assignments WHERE id = ?').get(assignment_id);
  }
  if (!assignment) return res.status(404).json({ success: false, message: 'Assignment not found.' });

  db.prepare("UPDATE devices SET status = 'Active', updated_at = datetime('now') WHERE id = ?").run(assignment.device_id);

  // Set any other Pending devices from this student's history to Active
  db.prepare(`
    UPDATE devices SET status = 'Active', updated_at = datetime('now')
    WHERE status = 'Pending' AND id IN (
      SELECT device_id FROM device_assignments
      WHERE student_id = ? AND device_id != ? AND returned_date IS NOT NULL
    )
  `).run(assignment.student_id, assignment.device_id);

  res.json({ success: true, message: 'Exchange confirmed. Devices set to Active.' });
});

// ─── EXCHANGE REJECT (from FreshService webhook) ────────
// POST /api/exchange/reject
// Body: { assignment_id } or { ticket_id }
router.post('/exchange/reject', (req, res) => {
  const db = req.app.locals.db;
  const { assignment_id, ticket_id } = req.body;

  if (!assignment_id && !ticket_id) return res.status(400).json({ success: false, message: 'assignment_id or ticket_id is required.' });

  let assignment;
  if (ticket_id) {
    assignment = db.prepare('SELECT * FROM device_assignments WHERE ticket_id = ?').get(String(ticket_id));
  } else {
    assignment = db.prepare('SELECT * FROM device_assignments WHERE id = ?').get(assignment_id);
  }
  if (!assignment) return res.status(404).json({ success: false, message: 'Assignment not found.' });

  db.prepare('DELETE FROM device_assignments WHERE id = ?').run(assignment.id);
  db.prepare("UPDATE devices SET current_student_id = NULL, status = 'Active', updated_at = datetime('now') WHERE id = ?").run(assignment.device_id);

  // Restore previous assignment
  const prev = db.prepare(`
    SELECT * FROM device_assignments
    WHERE student_id = ? AND returned_date IS NOT NULL
    ORDER BY returned_date DESC LIMIT 1
  `).get(assignment.student_id);

  if (prev) {
    db.prepare("UPDATE device_assignments SET returned_date = NULL WHERE id = ?").run(prev.id);
    db.prepare("UPDATE devices SET current_student_id = ?, status = 'Active', updated_at = datetime('now') WHERE id = ?").run(assignment.student_id, prev.device_id);
    db.prepare("UPDATE students SET needs_device = 0 WHERE id = ?").run(assignment.student_id);
  } else {
    db.prepare("UPDATE students SET needs_device = 1 WHERE id = ?").run(assignment.student_id);
  }

  res.json({ success: true, message: 'Exchange rejected. Previous assignment restored.' });
});

// ─── LIST ALL TICKETS ───────────────────────────────────
// GET /api/tickets?limit=50&offset=0
router.get('/tickets', (req, res) => {
  const db = req.app.locals.db;
  const limit = Math.min(100, parseInt(req.query.limit) || 50);
  const offset = parseInt(req.query.offset) || 0;

  const total = db.prepare('SELECT COUNT(*) as c FROM damage_history').get().c;
  const tickets = db.prepare(`
    SELECT dh.*, d.asset_tag, s.student_id as sid, s.first_name, s.last_name
    FROM damage_history dh
    LEFT JOIN devices d ON dh.device_id = d.id
    LEFT JOIN students s ON dh.student_id = s.id
    ORDER BY dh.damage_date DESC, dh.id DESC
    LIMIT ? OFFSET ?
  `).all(limit, offset);

  res.json({ success: true, total, tickets });
});

module.exports = router;
