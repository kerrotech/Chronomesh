const express = require('express');
const router = express.Router();

router.get('/', (req, res) => {
  const db = req.app.locals.db;

  const stats = {
    totalDevices: db.prepare('SELECT COUNT(*) as c FROM devices').get().c,
    activeDevices: db.prepare("SELECT COUNT(*) as c FROM devices WHERE status = 'Active'").get().c,
    assignedDevices: db.prepare('SELECT COUNT(*) as c FROM devices WHERE current_student_id IS NOT NULL').get().c,
    unassignedActive: db.prepare("SELECT COUNT(*) as c FROM devices WHERE current_student_id IS NULL AND status = 'Active'").get().c,
    lost: db.prepare("SELECT COUNT(*) as c FROM devices WHERE status = 'Lost'").get().c,
    activeStudents: db.prepare("SELECT COUNT(*) as c FROM students WHERE status = 'Active'").get().c,
    totalStudents: db.prepare('SELECT COUNT(*) as c FROM students').get().c,
  };

  const recentAssignments = db.prepare(`
    SELECT da.*, d.asset_tag, d.id as device_id, s.first_name, s.last_name, s.student_id as sid, s.id as student_pk
    FROM device_assignments da
    JOIN devices d ON da.device_id = d.id
    JOIN students s ON da.student_id = s.id
    ORDER BY da.created_at DESC, da.id DESC
    LIMIT 10
  `).all();

  const recentDamage = db.prepare(`
    SELECT dh.*, d.asset_tag, d.id as device_pk
    FROM damage_history dh
    LEFT JOIN devices d ON dh.device_id = d.id
    ORDER BY dh.damage_date DESC, dh.id DESC
    LIMIT 10
  `).all();

  res.render('dashboard', {
    title: 'Dashboard',
    activeTab: 'dashboard',
    stats,
    recentAssignments,
    recentDamage,
  });
});

router.get('/queue', (req, res) => {
  res.render('queue', {
    title: 'Chromebook Queue',
    activeTab: 'queue',
  });
});

module.exports = router;
