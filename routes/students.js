const express = require('express');
const router = express.Router();
const multer = require('multer');
const { parse } = require('csv-parse/sync');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

function studentStatusClass(status) {
  const map = {
    'Active': 'status-active',
    'Inactive': 'status-deprov',
    'Graduated': 'status-graduated',
    'Transferred': 'status-transferred',
    'Withdrawn': 'status-withdrawn',
  };
  return map[status] || '';
}

// GET /students
router.get('/', (req, res) => {
  const db = req.app.locals.db;
  const { search, grade, page } = req.query;
  const status = req.query.status !== undefined ? req.query.status : 'Active';

  // Import result from redirect
  let importResult = null;
  if (req.query.import) {
    importResult = {
      status: req.query.import,
      imported: req.query.imported || '0',
      skipped: req.query.skipped || '0',
      msg: req.query.msg || '',
    };
  }
  const perPage = 50;
  const currentPage = Math.max(1, parseInt(page) || 1);

  let where = [];
  let params = [];

  if (status) {
    where.push('s.status = ?');
    params.push(status);
  }
  if (grade) {
    where.push('s.grade = ?');
    params.push(grade);
  }
  if (search) {
    where.push("(s.student_id LIKE ? OR s.first_name || ' ' || s.last_name LIKE ?)");
    const term = `%${search}%`;
    params.push(term, term);
  }

  const whereClause = where.length ? 'WHERE ' + where.join(' AND ') : '';

  const totalCount = db.prepare(`SELECT COUNT(*) as c FROM students s ${whereClause}`).get(...params).c;
  const totalPages = Math.max(1, Math.ceil(totalCount / perPage));
  const offset = (currentPage - 1) * perPage;

  const students = db.prepare(`
    SELECT s.*,
      (SELECT GROUP_CONCAT(d.asset_tag, ', ') FROM devices d WHERE d.current_student_id = s.id) as current_devices,
      (SELECT d.id FROM devices d WHERE d.current_student_id = s.id LIMIT 1) as current_device_id,
      (SELECT COUNT(*) FROM damage_history dh WHERE dh.student_id = s.id) as report_count
    FROM students s
    ${whereClause}
    ORDER BY s.last_name, s.first_name ASC
    LIMIT ? OFFSET ?
  `).all(...params, perPage, offset);

  const grades = ['9','10','11','12'];
  const statuses = ['Active', 'Inactive', 'Graduated', 'Transferred', 'Withdrawn'];

  // Frequent students — total damage reports per student within configured time window
  const freqStudentMin = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'freq_student_min'").get()?.value) || 2;
  const freqStudentDays = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'freq_student_days'").get()?.value) || 90;

  // Count only records within the time window to match repeat offender criteria
  const frequentStudents = db.prepare(`
    SELECT s.id as student_pk, s.student_id, s.first_name, s.last_name, s.grade, s.status,
      (SELECT GROUP_CONCAT(d.asset_tag, ', ') FROM devices d WHERE d.current_student_id = s.id) as current_devices,
      (SELECT d.id FROM devices d WHERE d.current_student_id = s.id LIMIT 1) as current_device_id,
      (SELECT COUNT(*) FROM damage_history dh2 WHERE dh2.student_id = s.id AND dh2.damage_date >= date('now', '-' || ? || ' days')) as count
    FROM students s
    WHERE s.id IN (
      SELECT dh.student_id FROM damage_history dh
      WHERE dh.damage_date >= date('now', '-' || ? || ' days')
      GROUP BY dh.student_id
      HAVING COUNT(*) >= ?
    )
    ORDER BY count DESC
  `).all(freqStudentDays, freqStudentDays, freqStudentMin);

  // Build a set of frequent student PKs for template use
  const frequentStudentIds = new Set(frequentStudents.map(s => s.student_pk));

  // Unassigned students — any active student with no current device assigned
  const unassignedStudents = db.prepare(`
    SELECT s.id as student_pk, s.student_id, s.first_name, s.last_name, s.grade, s.status
    FROM students s
    WHERE s.status = 'Active'
      AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.current_student_id = s.id)
    ORDER BY s.last_name, s.first_name ASC
  `).all();

  res.render('students/list', {
    title: 'Students',
    activeTab: 'students',
    students,
    totalCount,
    currentPage,
    totalPages,
    grades,
    statuses,
    filters: { search: search || '', grade: grade || '', status: status || '' },
    studentStatusClass,
    importResult,
    frequentStudents,
    frequentStudentIds,
    unassignedStudents,
  });
});

// GET /students/search-devices (AJAX)
router.get('/search-devices', (req, res) => {
  const db = req.app.locals.db;
  const q = req.query.q || '';
  if (q.length < 2) return res.json([]);

  const term = `%${q}%`;
  const results = db.prepare(`
    SELECT id, asset_tag, serial_number, model
    FROM devices
    WHERE status = 'Active' AND current_student_id IS NULL
      AND (asset_tag LIKE ? OR serial_number LIKE ?)
    LIMIT 10
  `).all(term, term);

  res.json(results);
});

// GET /students/:id
router.get('/:id', (req, res) => {
  const db = req.app.locals.db;
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(req.params.id);
  if (!student) return res.status(404).render('404', { title: 'Not Found', activeTab: 'students' });

  const currentDevices = db.prepare('SELECT * FROM devices WHERE current_student_id = ?').all(req.params.id);

  const assignments = db.prepare(`
    SELECT da.*, d.asset_tag, d.serial_number, d.model, d.id as device_pk
    FROM device_assignments da
    JOIN devices d ON da.device_id = d.id
    WHERE da.student_id = ?
    ORDER BY CASE WHEN da.assigned_date = 'Unknown' THEN '0000-00-00' ELSE da.assigned_date END DESC, da.id DESC
  `).all(req.params.id);

  // Damage history: all damage reports filed under this student's ID
  const damageHistory = db.prepare(`
    SELECT dh.*, d.asset_tag, d.id as device_pk, dh.asset_tag_raw
    FROM damage_history dh
    LEFT JOIN devices d ON dh.device_id = d.id
    WHERE dh.student_id = ?
    ORDER BY dh.damage_date DESC
  `).all(req.params.id);

  // Normalize invalid assets: if no matched device, mark as 'Invalid Asset'
  damageHistory.forEach(d => {
    if (d.asset_tag_raw && d.asset_tag_raw !== 'Invalid Asset' && !d.device_pk) {
      d.asset_tag_raw = 'Invalid Asset';
    }
  });

  // Keep all claims for this student, but suppress duplicate asset tags.
  // If a row has no asset tag or is an invalid asset, keep it.
  const seenAssetTags = new Set();
  const displayDamageHistory = damageHistory.filter((row) => {
    const rawTag = row.asset_tag_raw || row.asset_tag || '';
    const assetTag = String(rawTag).trim().toUpperCase();
    if (!assetTag || assetTag === 'INVALID ASSET') return true;
    if (seenAssetTags.has(assetTag)) return false;
    seenAssetTags.add(assetTag);
    return true;
  });

  // Check if student is a repeat offender (configured threshold + time window)
  const freqStudentMin = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'freq_student_min'").get()?.value) || 2;
  const freqStudentDays = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'freq_student_days'").get()?.value) || 90;
  const damageCount = displayDamageHistory.length;

  // Only count incidents within the specified time window
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - freqStudentDays);
  const recentDamageCount = displayDamageHistory.filter(d => {
    const dmgDate = new Date(d.damage_date);
    return dmgDate >= cutoffDate;
  }).length;

  const isRepeatOffender = recentDamageCount >= freqStudentMin;

  // Create damage-only history with time since last damage
  const mergedHistory = [];
  for (let i = 0; i < displayDamageHistory.length; i++) {
    const current = displayDamageHistory[i];
    let timeSinceLast = null;

    if (i > 0) {
      const prev = displayDamageHistory[i - 1];
      const currDate = new Date(current.damage_date);
      const prevDate = new Date(prev.damage_date);
      const diffMs = prevDate.getTime() - currDate.getTime();
      const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));

      if (diffDays > 0) {
        if (diffDays > 365) {
          timeSinceLast = Math.round(diffDays / 365) + ' yr';
        } else if (diffDays > 30) {
          timeSinceLast = Math.round(diffDays / 30) + ' mo';
        } else if (diffDays > 7) {
          timeSinceLast = Math.round(diffDays / 7) + ' wks';
        } else {
          timeSinceLast = diffDays + (diffDays === 1 ? ' day' : ' days');
        }
      }
    }

    mergedHistory.push({
      type: 'damage',
      timeSinceLast,
      ...current
    });
  }

  res.render('students/detail', {
    title: `${student.first_name} ${student.last_name}`,
    activeTab: 'students',
    student,
    currentDevices,
    assignments,
    damageHistory,
    mergedHistory,
    isRepeatOffender,
    studentStatusClass,
  });
});

// POST /students/:id/edit
router.post('/:id/edit', (req, res) => {
  const db = req.app.locals.db;
  const { notes } = req.body;
  db.prepare('UPDATE students SET notes = ? WHERE id = ?').run(notes || null, req.params.id);
  res.redirect(`/students/${req.params.id}`);
});

// POST /students/:id/assign-device
router.post('/:id/assign-device', (req, res) => {
  const db = req.app.locals.db;
  const studentId = req.params.id;
  const deviceId = req.body.device_id;

  if (!deviceId) return res.redirect(`/students/${studentId}`);

  const device = db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId);
  if (!device) return res.redirect(`/students/${studentId}`);

  // Guard: don't reassign the same device to the same student
  if (device.current_student_id === parseInt(studentId)) {
    return res.redirect(`/students/${studentId}`);
  }

  // Close current assignment on the device if someone else has it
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

  res.redirect(`/students/${studentId}`);
});

// POST /students/import-csv
router.post('/import-csv', upload.single('csv'), (req, res) => {
  const db = req.app.locals.db;

  if (!req.file) {
    return res.redirect('/students?import=error&msg=No+file+uploaded');
  }

  try {
    const records = parse(req.file.buffer, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      bom: true,
    });

    const upsert = db.prepare(`
      INSERT INTO students (student_id, first_name, last_name, grade, email, status)
      VALUES (@student_id, @first_name, @last_name, @grade, @email, 'Active')
      ON CONFLICT(student_id) DO UPDATE SET
        first_name = excluded.first_name,
        last_name  = excluded.last_name,
        grade      = excluded.grade,
        email      = excluded.email
    `);

    let imported = 0;
    let skipped = 0;

    const runImport = db.transaction((rows) => {
      for (const row of rows) {
        const studentId = (row.StudentId || '').trim();
        const firstName = (row.FirstName || '').trim();
        const lastName = (row.LastName || '').trim();
        const grade = (row.Grade || '').trim().replace(/^0+/, '');
        const email = (row.StudentEmail || '').trim();

        if (!studentId || !firstName || !lastName || !grade) {
          skipped++;
          continue;
        }

        upsert.run({
          student_id: studentId,
          first_name: firstName,
          last_name: lastName,
          grade: grade,
          email: email || `${studentId}@placeholder.org`,
        });
        imported++;
      }
    });

    runImport(records);

    res.redirect(`/students?import=success&imported=${imported}&skipped=${skipped}`);
  } catch (err) {
    console.error('CSV import error:', err);
    res.redirect('/students?import=error&msg=' + encodeURIComponent(err.message));
  }
});

// POST /students/:id/delete-assignment/:assignmentId
router.post('/:id/delete-assignment/:assignmentId', (req, res) => {
  const db = req.app.locals.db;
  const studentId = req.params.id;
  const assignmentId = req.params.assignmentId;

  const assignment = db.prepare('SELECT * FROM device_assignments WHERE id = ? AND student_id = ?').get(assignmentId, studentId);
  if (assignment && assignment.assigned_by !== 'System') {
    const wasCurrent = !assignment.returned_date;

    if (wasCurrent) {
      // Only clear assignment if this was the active one
      db.prepare("UPDATE devices SET current_student_id = NULL, updated_at = datetime('now') WHERE id = ?").run(assignment.device_id);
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
    `).get(freedDeviceId, studentId);

    // Check device is not currently assigned to anyone
    const deviceNowFree = db.prepare('SELECT current_student_id FROM devices WHERE id = ?').get(freedDeviceId);
    if (candidateForDevice && (!deviceNowFree || !deviceNowFree.current_student_id)) {
      db.prepare("UPDATE device_assignments SET returned_date = NULL WHERE id = ?").run(candidateForDevice.assignment_id);
      db.prepare("UPDATE devices SET current_student_id = ?, status = 'Active', updated_at = datetime('now') WHERE id = ?").run(candidateForDevice.student_id, freedDeviceId);
      db.prepare("UPDATE students SET needs_device = 0 WHERE id = ?").run(candidateForDevice.student_id);
    }

    // If we deleted the current assignment, try to fall back to the next most recent device
    if (wasCurrent) {
      const prevAssignment = db.prepare(`
        SELECT da.*, d.current_student_id as dev_current_student
        FROM device_assignments da
        JOIN devices d ON da.device_id = d.id
        WHERE da.student_id = ?
        ORDER BY CASE WHEN da.returned_date IS NULL THEN '9999-12-31' ELSE da.returned_date END DESC, da.id DESC
        LIMIT 1
      `).get(studentId);

      if (prevAssignment) {
        // Check if that device is currently assigned to someone else
        if (prevAssignment.dev_current_student && prevAssignment.dev_current_student !== parseInt(studentId)) {
          // Device belongs to someone else — student gets no device
          db.prepare("UPDATE students SET needs_device = 1 WHERE id = ?").run(studentId);
        } else {
          // Reassign the previous device to this student
          db.prepare("UPDATE device_assignments SET returned_date = NULL WHERE id = ?").run(prevAssignment.id);
          db.prepare("UPDATE devices SET current_student_id = ?, status = 'Active', updated_at = datetime('now') WHERE id = ?").run(studentId, prevAssignment.device_id);
          db.prepare("UPDATE students SET needs_device = 0 WHERE id = ?").run(studentId);
        }
      } else {
        // No previous assignment at all — student needs a device
        db.prepare("UPDATE students SET needs_device = 1 WHERE id = ?").run(studentId);
      }
    }
  }

  res.redirect(`/students/${studentId}`);
});

module.exports = router;
