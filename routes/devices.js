const express = require('express');
const router = express.Router();

// Status badge CSS class mapping
function statusClass(status) {
  const map = {
    'Active': 'status-active',
    'Pending': 'status-pending',
    'Lost': 'status-lost',
  };
  return map[status] || '';
}

// GET /devices
router.get('/', (req, res) => {
  const db = req.app.locals.db;
  const { search, status, model, page } = req.query;
  const perPage = 50;
  const currentPage = Math.max(1, parseInt(page) || 1);

  let where = [];
  let params = [];

  if (status) {
    where.push('d.status = ?');
    params.push(status);
  }
  if (model) {
    where.push('d.model = ?');
    params.push(model);
  }
  if (search) {
    where.push("(d.asset_tag LIKE ? OR d.serial_number LIKE ? OR s.first_name || ' ' || s.last_name LIKE ? OR s.student_id LIKE ?)");
    const term = `%${search}%`;
    params.push(term, term, term, term);
  }

  const whereClause = where.length ? 'WHERE ' + where.join(' AND ') : '';

  const countRow = db.prepare(`
    SELECT COUNT(*) as c FROM devices d
    LEFT JOIN students s ON d.current_student_id = s.id
    ${whereClause}
  `).get(...params);

  const totalCount = countRow.c;
  const totalPages = Math.max(1, Math.ceil(totalCount / perPage));
  const offset = (currentPage - 1) * perPage;

  const devices = db.prepare(`
    SELECT d.*, s.first_name, s.last_name, s.student_id as assigned_sid, s.id as student_pk
    FROM devices d
    LEFT JOIN students s ON d.current_student_id = s.id
    ${whereClause}
    ORDER BY d.asset_tag ASC
    LIMIT ? OFFSET ?
  `).all(...params, perPage, offset);

  const models = db.prepare('SELECT DISTINCT model FROM devices ORDER BY model').all().map(r => r.model);
  const statuses = ['Active', 'Pending', 'Lost'];

  // Frequently returned devices — count unique students who reported damage per device
  const freqDeviceMin = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'freq_device_min'").get()?.value) || 2;
  const frequentRows = db.prepare(`
    SELECT d.id as device_pk, d.asset_tag, d.serial_number, d.model,
      COUNT(DISTINCT dh.student_id) as count
    FROM damage_history dh
    JOIN devices d ON dh.device_id = d.id
    WHERE dh.student_id IS NOT NULL
    GROUP BY dh.device_id
    HAVING count >= ?
    ORDER BY count DESC
  `).all(freqDeviceMin);

  res.render('devices/list', {
    title: 'Devices',
    activeTab: 'devices',
    devices,
    totalCount,
    currentPage,
    totalPages,
    models,
    statuses,
    filters: { search: search || '', status: status || '', model: model || '' },
    statusClass,
    frequentDevices: frequentRows,
  });
});

// GET /devices/search-students (AJAX)
router.get('/search-students', (req, res) => {
  const db = req.app.locals.db;
  const q = req.query.q || '';
  if (q.length < 2) return res.json([]);

  const term = `%${q}%`;
  const results = db.prepare(`
    SELECT id, student_id, first_name, last_name, grade
    FROM students
    WHERE status = 'Active'
      AND (student_id LIKE ? OR first_name || ' ' || last_name LIKE ?)
    LIMIT 10
  `).all(term, term);

  res.json(results);
});

// GET /devices/:id
router.get('/:id', (req, res) => {
  const db = req.app.locals.db;
  const device = db.prepare('SELECT * FROM devices WHERE id = ?').get(req.params.id);
  if (!device) return res.status(404).render('404', { title: 'Not Found', activeTab: 'devices' });

  let currentStudent = null;
  if (device.current_student_id) {
    currentStudent = db.prepare('SELECT * FROM students WHERE id = ?').get(device.current_student_id);
  }

  const assignments = db.prepare(`
    SELECT da.*, s.first_name, s.last_name, s.student_id as sid, s.id as student_pk
    FROM device_assignments da
    JOIN students s ON da.student_id = s.id
    WHERE da.device_id = ?
    ORDER BY CASE WHEN da.assigned_date = 'Unknown' THEN '0000-00-00' ELSE da.assigned_date END DESC, da.id DESC
  `).all(req.params.id);

  const damageHistory = db.prepare(`
    SELECT dh.*, s.student_id as sid, s.id as student_pk, s.first_name, s.last_name
    FROM damage_history dh
    LEFT JOIN students s ON dh.student_id = s.id
    WHERE dh.device_id = ?
    ORDER BY dh.damage_date DESC, dh.id DESC
  `).all(req.params.id);

  // Normalize invalid assets for display
  damageHistory.forEach(d => {
    if (d.asset_tag_raw && d.asset_tag_raw !== 'Invalid Asset' && !d.device_id) {
      d.asset_tag_raw = 'Invalid Asset';
    }
  });

  // Build merged history: damage records + assignment records sorted by date DESC
  const mergedHistory = [];
  for (const d of damageHistory) {
    mergedHistory.push({ type: 'damage', sortDate: d.damage_date || '0000-00-00', ...d });
  }
  for (const a of assignments) {
    mergedHistory.push({
      type: 'assignment',
      sortDate: a.assigned_date === 'Unknown' ? '0000-00-00' : a.assigned_date,
      ...a,
    });
  }
  mergedHistory.sort((a, b) => (b.sortDate > a.sortDate ? 1 : b.sortDate < a.sortDate ? -1 : 0));

  // Frequent returns check
  const freqDeviceMin = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'freq_device_min'").get()?.value) || 2;
  const freqRow = db.prepare(`
    SELECT COUNT(DISTINCT student_id) as count FROM damage_history
    WHERE device_id = ? AND student_id IS NOT NULL
  `).get(req.params.id);
  const isFrequentDevice = (freqRow?.count || 0) >= freqDeviceMin;
  const freqDeviceCount = freqRow?.count || 0;

  res.render('devices/detail', {
    title: `Device ${device.asset_tag}`,
    activeTab: 'devices',
    device,
    currentStudent,
    assignments,
    damageHistory,
    mergedHistory,
    statusClass,
    isFrequentDevice,
    freqDeviceCount,
  });
});

// POST /devices/:id/assign
router.post('/:id/assign', (req, res) => {
  const db = req.app.locals.db;
  const deviceId = req.params.id;
  const studentId = req.body.student_id;

  if (!studentId) return res.redirect(`/devices/${deviceId}`);

  const device = db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId);
  if (!device) return res.redirect('/devices');

  // Guard: don't reassign the same device to the same student
  if (device.current_student_id === parseInt(studentId)) {
    return res.redirect(`/devices/${deviceId}`);
  }

  // Close current assignment on this device if someone else has it
  if (device.current_student_id) {
    db.prepare(`
      UPDATE device_assignments SET returned_date = date('now')
      WHERE device_id = ? AND returned_date IS NULL
    `).run(deviceId);
  }

  // Close the student's current assignment on their OLD device (if any)
  const oldDevice = db.prepare('SELECT * FROM devices WHERE current_student_id = ?').get(studentId);
  if (oldDevice && oldDevice.id !== parseInt(deviceId)) {
    db.prepare(`
      UPDATE device_assignments SET returned_date = date('now')
      WHERE device_id = ? AND student_id = ? AND returned_date IS NULL
    `).run(oldDevice.id, studentId);
    db.prepare("UPDATE devices SET current_student_id = NULL, updated_at = datetime('now') WHERE id = ?").run(oldDevice.id);
  }

  // Create new assignment
  db.prepare(`
    INSERT INTO device_assignments (device_id, student_id, assigned_date, assigned_by)
    VALUES (?, ?, date('now'), 'Admin')
  `).run(deviceId, studentId);

  // Update device
  db.prepare("UPDATE devices SET current_student_id = ?, updated_at = datetime('now') WHERE id = ?").run(studentId, deviceId);

  // Clear needs_device flag
  db.prepare("UPDATE students SET needs_device = 0 WHERE id = ?").run(studentId);

  res.redirect(`/devices/${deviceId}`);
});

// POST /devices/:id/unassign
router.post('/:id/unassign', (req, res) => {
  const db = req.app.locals.db;
  const deviceId = req.params.id;

  db.prepare(`
    UPDATE device_assignments SET returned_date = date('now')
    WHERE device_id = ? AND returned_date IS NULL
  `).run(deviceId);

  db.prepare("UPDATE devices SET current_student_id = NULL, updated_at = datetime('now') WHERE id = ?").run(deviceId);

  res.redirect(`/devices/${deviceId}`);
});

// POST /devices/:id/edit
router.post('/:id/edit', (req, res) => {
  const db = req.app.locals.db;
  const deviceId = req.params.id;
  const { status, notes } = req.body;

  const device = db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId);
  if (!device) return res.redirect('/devices');

  // If changing to non-assignable status, auto-unassign
  if (status === 'Lost' && device.current_student_id) {
    db.prepare(`
      UPDATE device_assignments SET returned_date = date('now')
      WHERE device_id = ? AND returned_date IS NULL
    `).run(deviceId);
    db.prepare("UPDATE devices SET current_student_id = NULL WHERE id = ?").run(deviceId);
  }

  db.prepare(`
    UPDATE devices SET status = ?, notes = ?, updated_at = datetime('now') WHERE id = ?
  `).run(status, notes || null, deviceId);

  res.redirect(`/devices/${deviceId}`);
});

// POST /devices/:id/delete-assignment/:assignmentId
router.post('/:id/delete-assignment/:assignmentId', (req, res) => {
  const db = req.app.locals.db;
  const deviceId = req.params.id;
  const assignmentId = req.params.assignmentId;

  const assignment = db.prepare('SELECT * FROM device_assignments WHERE id = ? AND device_id = ?').get(assignmentId, deviceId);
  if (assignment && assignment.assigned_by !== 'System') {
    const wasCurrent = !assignment.returned_date;
    const affectedStudentId = assignment.student_id;

    if (wasCurrent) {
      // Only reset status/assignment if this was the active assignment
      db.prepare("UPDATE devices SET current_student_id = NULL, updated_at = datetime('now') WHERE id = ?").run(deviceId);
    }
    // Don't change device status for historical deletions

    db.prepare('DELETE FROM device_assignments WHERE id = ?').run(assignmentId);

    // Check if the freed device is the most recent device for any unassigned student
    const freedDeviceId = assignment.device_id;
    const candidateForDevice = db.prepare(`
      SELECT da.id as assignment_id, da.student_id, da.device_id
      FROM device_assignments da
      JOIN students s ON da.student_id = s.id
      LEFT JOIN devices d2 ON d2.current_student_id = s.id
      WHERE da.device_id = ?
        AND da.student_id != ?
        AND d2.id IS NULL
        AND da.id = (
          SELECT da2.id FROM device_assignments da2
          WHERE da2.student_id = da.student_id
          ORDER BY CASE WHEN da2.returned_date IS NULL THEN '9999-12-31' ELSE da2.returned_date END DESC, da2.id DESC
          LIMIT 1
        )
      LIMIT 1
    `).get(freedDeviceId, affectedStudentId);

    const deviceNowFree = db.prepare('SELECT current_student_id FROM devices WHERE id = ?').get(freedDeviceId);
    if (candidateForDevice && (!deviceNowFree || !deviceNowFree.current_student_id)) {
      db.prepare("UPDATE device_assignments SET returned_date = NULL WHERE id = ?").run(candidateForDevice.assignment_id);
      db.prepare("UPDATE devices SET current_student_id = ?, status = 'Active', updated_at = datetime('now') WHERE id = ?").run(candidateForDevice.student_id, freedDeviceId);
      db.prepare("UPDATE students SET needs_device = 0 WHERE id = ?").run(candidateForDevice.student_id);
    }

    // If we deleted the current assignment, try to fall back to the student's next most recent device
    if (wasCurrent && affectedStudentId) {
      const prevAssignment = db.prepare(`
        SELECT da.*, d.current_student_id as dev_current_student
        FROM device_assignments da
        JOIN devices d ON da.device_id = d.id
        WHERE da.student_id = ?
        ORDER BY CASE WHEN da.returned_date IS NULL THEN '9999-12-31' ELSE da.returned_date END DESC, da.id DESC
        LIMIT 1
      `).get(affectedStudentId);

      if (prevAssignment) {
        if (prevAssignment.dev_current_student && prevAssignment.dev_current_student !== affectedStudentId) {
          // Previous device belongs to someone else
          db.prepare("UPDATE students SET needs_device = 1 WHERE id = ?").run(affectedStudentId);
        } else {
          // Reassign previous device
          db.prepare("UPDATE device_assignments SET returned_date = NULL WHERE id = ?").run(prevAssignment.id);
          db.prepare("UPDATE devices SET current_student_id = ?, status = 'Active', updated_at = datetime('now') WHERE id = ?").run(affectedStudentId, prevAssignment.device_id);
          db.prepare("UPDATE students SET needs_device = 0 WHERE id = ?").run(affectedStudentId);
        }
      } else {
        db.prepare("UPDATE students SET needs_device = 1 WHERE id = ?").run(affectedStudentId);
      }
    }
  }

  res.redirect(`/devices/${deviceId}`);
});

module.exports = router;
