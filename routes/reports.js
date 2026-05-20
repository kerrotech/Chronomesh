const express = require('express');
const router = express.Router();

// Helper to format status
function getStatusLabel(status) {
  const map = { 1: 'Open', 2: 'Open', 3: 'Pending', 4: 'Closed', 5: 'Closed' };
  return map[status] || 'Unknown';
}

// GET /students/:id/damage-report
router.get('/students/:id/damage-report', (req, res) => {
  const db = req.app.locals.db;
  const studentId = parseInt(req.params.id);

  try {
    const student = db.prepare('SELECT * FROM students WHERE id = ?').get(studentId);
    if (!student) return res.status(404).render('404');

    const damageHistory = db.prepare(`
      SELECT dh.*, d.asset_tag, d.model, d.serial_number
      FROM damage_history dh
      LEFT JOIN devices d ON dh.device_id = d.id
      WHERE dh.student_id = ?
      ORDER BY dh.damage_date DESC
    `).all(studentId);

    const currentDevices = db.prepare(`
      SELECT d.*, da.assigned_date
      FROM devices d
      JOIN device_assignments da ON d.id = da.device_id
      WHERE da.student_id = ? AND da.returned_date IS NULL
      ORDER BY da.assigned_date DESC
    `).all(studentId);

    res.render('reports/student-damage-report', {
      student,
      damageHistory,
      currentDevices,
      formatDate: (dateStr) => {
        if (!dateStr) return '—';
        const date = new Date(dateStr);
        return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
      },
      getStatusLabel,
      title: `Damage Report - ${student.first_name} ${student.last_name}`,
    });
  } catch (err) {
    console.error('Error generating student damage report:', err);
    res.status(500).render('404');
  }
});

// GET /devices/:id/damage-report
router.get('/devices/:id/damage-report', (req, res) => {
  const db = req.app.locals.db;
  const deviceId = parseInt(req.params.id);

  try {
    const device = db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId);
    if (!device) return res.status(404).render('404');

    const damageHistory = db.prepare(`
      SELECT dh.*, s.student_id, s.first_name, s.last_name
      FROM damage_history dh
      LEFT JOIN students s ON dh.student_id = s.id
      WHERE dh.device_id = ?
      ORDER BY dh.damage_date DESC
    `).all(deviceId);

    const currentStudent = db.prepare(`
      SELECT s.* FROM students s
      JOIN device_assignments da ON s.id = da.student_id
      WHERE da.device_id = ? AND da.returned_date IS NULL
      LIMIT 1
    `).get(deviceId);

    res.render('reports/device-damage-report', {
      device,
      damageHistory,
      currentStudent,
      formatDate: (dateStr) => {
        if (!dateStr) return '—';
        const date = new Date(dateStr);
        return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
      },
      getStatusLabel,
      title: `Damage Report - ${device.asset_tag}`,
    });
  } catch (err) {
    console.error('Error generating device damage report:', err);
    res.status(500).render('404');
  }
});

module.exports = router;
