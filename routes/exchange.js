const express = require('express');
const router = express.Router();

router.get('/', (req, res) => {
  res.render('exchange', {
    title: 'Device Exchange',
    activeTab: 'exchange',
  });
});

// GET /exchange/student-info/:studentId — AJAX endpoint for device info
router.get('/student-info/:studentId', (req, res) => {
  const db = req.app.locals.db;
  const student = db.prepare('SELECT * FROM students WHERE student_id = ?').get(req.params.studentId);
  if (!student) return res.json({ found: false });

  const currentDevice = db.prepare(`
    SELECT d.asset_tag, d.serial_number, d.model, d.status
    FROM devices d WHERE d.current_student_id = ?
  `).get(student.id);

  const assignments = db.prepare(`
    SELECT da.assigned_date, da.returned_date, da.assigned_by,
      d.asset_tag, d.serial_number, d.model, d.status as device_status
    FROM device_assignments da
    JOIN devices d ON da.device_id = d.id
    WHERE da.student_id = ?
    ORDER BY CASE WHEN da.assigned_date = 'Unknown' THEN '0000-00-00' ELSE da.assigned_date END DESC, da.id DESC
  `).all(student.id);

  const damageCount = db.prepare('SELECT COUNT(*) as c FROM damage_history WHERE student_id = ?').get(student.id).c;

  res.json({
    found: true,
    currentDevice: currentDevice || null,
    assignments,
    damageCount,
  });
});

// POST /exchange/assign — assign a device to a student (called via AJAX)
router.post('/assign', express.json(), (req, res) => {
  const db = req.app.locals.db;
  const { student_id, asset_tag, force, ticket_id } = req.body;

  if (!student_id || !asset_tag) {
    return res.json({ success: false, message: 'Student ID and asset tag are required.' });
  }

  // Find student by student_id field
  const student = db.prepare('SELECT * FROM students WHERE student_id = ?').get(String(student_id));
  if (!student) {
    return res.json({ success: false, message: 'Student not found in database.' });
  }

  // Find device by asset_tag
  const newDevice = db.prepare('SELECT * FROM devices WHERE asset_tag = ?').get(String(asset_tag).trim());
  if (!newDevice) {
    return res.json({ success: false, message: 'No device found with asset tag ' + asset_tag + '.' });
  }

  // Guard: don't reassign the same device to the same student
  if (newDevice.current_student_id === student.id) {
    return res.json({ success: false, message: 'Device ' + newDevice.asset_tag + ' is already assigned to this student.' });
  }

  // Check if device is already assigned to someone else
  if (newDevice.current_student_id && newDevice.current_student_id !== student.id) {
    const currentHolder = db.prepare('SELECT * FROM students WHERE id = ?').get(newDevice.current_student_id);
    if (currentHolder && !force) {
      return res.json({
        success: false,
        conflict: true,
        message: 'Device ' + newDevice.asset_tag + ' is currently assigned to ' + currentHolder.first_name + ' ' + currentHolder.last_name + ' (' + currentHolder.student_id + '). Override this assignment?',
        current_holder: {
          name: currentHolder.first_name + ' ' + currentHolder.last_name,
          student_id: currentHolder.student_id,
        }
      });
    }

    // Force override — take device from current holder
    if (currentHolder) {
      // Close current holder's assignment
      db.prepare(`
        UPDATE device_assignments SET returned_date = date('now')
        WHERE device_id = ? AND student_id = ? AND returned_date IS NULL
      `).run(newDevice.id, currentHolder.id);
      db.prepare("UPDATE devices SET current_student_id = NULL WHERE id = ?").run(newDevice.id);
      // Mark current holder as needing a device
      db.prepare("UPDATE students SET needs_device = 1 WHERE id = ?").run(currentHolder.id);
    }
  }

  // Find the student's current device (if any)
  const oldDevice = db.prepare('SELECT * FROM devices WHERE current_student_id = ?').get(student.id);

  // Close the student's current assignment on their old device
  if (oldDevice) {
    db.prepare(`
      UPDATE device_assignments SET returned_date = date('now')
      WHERE device_id = ? AND student_id = ? AND returned_date IS NULL
    `).run(oldDevice.id, student.id);
    db.prepare("UPDATE devices SET current_student_id = NULL WHERE id = ?").run(oldDevice.id);

    // Set old device to Pending
    db.prepare("UPDATE devices SET status = 'Pending', updated_at = datetime('now') WHERE id = ?").run(oldDevice.id);
  }

  // Create new assignment
  db.prepare(`
    INSERT INTO device_assignments (device_id, student_id, assigned_date, assigned_by, ticket_id)
    VALUES (?, ?, date('now'), 'User', ?)
  `).run(newDevice.id, student.id, ticket_id || null);

  // Set new device to Pending and assign to student
  db.prepare("UPDATE devices SET current_student_id = ?, status = 'Pending', updated_at = datetime('now') WHERE id = ?").run(student.id, newDevice.id);

  // Clear needs_device flag for this student since they now have a device
  db.prepare("UPDATE students SET needs_device = 0 WHERE id = ?").run(student.id);

  res.json({ success: true, message: 'Device ' + newDevice.asset_tag + ' assigned to ' + student.first_name + ' ' + student.last_name + '. Both devices set to Pending.' });
});

// POST /api/exchange/confirm — FreshService confirms exchange was successful
// Sets new device to Active, old device to Active (now unassigned)
router.post('/api/confirm', express.json(), (req, res) => {
  const db = req.app.locals.db;
  const { assignment_id, ticket_id } = req.body;

  let assignment;
  if (ticket_id) {
    assignment = db.prepare('SELECT * FROM device_assignments WHERE ticket_id = ?').get(String(ticket_id));
  } else if (assignment_id) {
    assignment = db.prepare('SELECT * FROM device_assignments WHERE id = ?').get(assignment_id);
  }

  if (!assignment_id && !ticket_id) {
    return res.status(400).json({ success: false, message: 'assignment_id or ticket_id is required.' });
  }
  if (!assignment) {
    return res.status(404).json({ success: false, message: 'Assignment not found.' });
  }

  // Set the assigned device to Active
  db.prepare("UPDATE devices SET status = 'Active', updated_at = datetime('now') WHERE id = ?").run(assignment.device_id);

  // Find and set any other Pending device previously held by this student to Active
  db.prepare(`
    UPDATE devices SET status = 'Active', updated_at = datetime('now')
    WHERE status = 'Pending' AND id IN (
      SELECT device_id FROM device_assignments
      WHERE student_id = ? AND device_id != ? AND returned_date IS NOT NULL
    )
  `).run(assignment.student_id, assignment.device_id);

  res.json({ success: true, message: 'Exchange confirmed. Devices set to Active.' });
});

// POST /api/exchange/reject — FreshService rejects exchange, revert assignment
// Removes new assignment, reopens old assignment, both devices back to Active
router.post('/api/reject', express.json(), (req, res) => {
  const db = req.app.locals.db;
  const { assignment_id, ticket_id } = req.body;

  let assignment;
  if (ticket_id) {
    assignment = db.prepare('SELECT * FROM device_assignments WHERE ticket_id = ?').get(String(ticket_id));
  } else if (assignment_id) {
    assignment = db.prepare('SELECT * FROM device_assignments WHERE id = ?').get(assignment_id);
  }

  if (!assignment_id && !ticket_id) {
    return res.status(400).json({ success: false, message: 'assignment_id or ticket_id is required.' });
  }
  if (!assignment) {
    return res.status(404).json({ success: false, message: 'Assignment not found.' });
  }

  // Remove the new assignment
  db.prepare('DELETE FROM device_assignments WHERE id = ?').run(assignment.id);

  // Clear student from new device and set to Active
  db.prepare("UPDATE devices SET current_student_id = NULL, status = 'Active', updated_at = datetime('now') WHERE id = ?").run(assignment.device_id);

  // Find the most recent returned assignment for this student (the old device)
  const previousAssignment = db.prepare(`
    SELECT * FROM device_assignments
    WHERE student_id = ? AND returned_date IS NOT NULL
    ORDER BY returned_date DESC
    LIMIT 1
  `).get(assignment.student_id);

  if (previousAssignment) {
    // Reopen the old assignment
    db.prepare("UPDATE device_assignments SET returned_date = NULL WHERE id = ?").run(previousAssignment.id);

    // Reassign student to old device and set to Active
    db.prepare("UPDATE devices SET current_student_id = ?, status = 'Active', updated_at = datetime('now') WHERE id = ?").run(assignment.student_id, previousAssignment.device_id);
  }

  res.json({ success: true, message: 'Exchange rejected. Previous assignment restored.' });
});

module.exports = router;
