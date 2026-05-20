const express = require('express');
const router = express.Router();
const { syncTickets, getLastSyncResult } = require('../lib/freshservice-sync');

function getSettings(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const settings = {};
  for (const r of rows) settings[r.key] = r.value;
  return settings;
}

// GET /admin
router.get('/', (req, res) => {
  const db = req.app.locals.db;
  const settings = getSettings(db);
  const saved = req.query.saved === '1';
  const synced = req.query.synced === '1';
  const lastSync = getLastSyncResult();

  res.render('admin', {
    title: 'Admin Settings',
    activeTab: 'admin',
    settings,
    saved,
    synced,
    lastSync,
  });
});

// POST /admin/sync — trigger manual FreshService sync
router.post('/sync', async (req, res) => {
  const db = req.app.locals.db;
  try {
    await syncTickets(db);
    res.redirect('/admin?synced=1');
  } catch (err) {
    console.error('Manual sync failed:', err);
    res.redirect('/admin?synced=1');
  }
});

// POST /admin
router.post('/', (req, res) => {
  const db = req.app.locals.db;
  const { freq_device_min, freq_student_min, freq_student_days, api_key, fs_api_key } = req.body;

  const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');

  if (freq_device_min) upsert.run('freq_device_min', String(Math.max(1, parseInt(freq_device_min) || 2)));
  if (freq_student_min) upsert.run('freq_student_min', String(Math.max(1, parseInt(freq_student_min) || 2)));
  if (freq_student_days) upsert.run('freq_student_days', String(Math.max(1, parseInt(freq_student_days) || 90)));
  if (api_key) upsert.run('api_key', String(api_key).trim());
  if (fs_api_key) upsert.run('fs_api_key', String(fs_api_key).trim());

  res.redirect('/admin?saved=1');
});

// GET /admin/export-devices — CSV of all devices with damage history
router.get('/export-devices', (req, res) => {
  const db = req.app.locals.db;

  const devices = db.prepare(`
    SELECT d.asset_tag, d.serial_number, d.model, d.status,
      s.student_id as current_student_id, s.first_name as current_first, s.last_name as current_last
    FROM devices d
    LEFT JOIN students s ON d.current_student_id = s.id
    ORDER BY d.asset_tag ASC
  `).all();

  const damage = db.prepare(`
    SELECT dh.ticket_id, dh.damage_date, dh.damage_malfunction, dh.symptom, dh.description, dh.asset_tag_raw,
      d.asset_tag, s.student_id, s.first_name, s.last_name
    FROM damage_history dh
    LEFT JOIN devices d ON dh.device_id = d.id
    LEFT JOIN students s ON dh.student_id = s.id
    ORDER BY d.asset_tag ASC, dh.damage_date DESC
  `).all();

  function esc(val) {
    if (val == null) return '';
    const s = String(val);
    return s.includes(',') || s.includes('"') || s.includes('\n') ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  let csv = 'Asset Tag,Serial Number,Model,Status,Current Student ID,Current Student Name,Ticket ID,Damage Date,Damage/Malfunction,Symptom,Description\n';

  // Build a map of damage records by asset_tag
  const damageByDevice = {};
  for (const d of damage) {
    const key = d.asset_tag || d.asset_tag_raw || '';
    if (!damageByDevice[key]) damageByDevice[key] = [];
    damageByDevice[key].push(d);
  }

  for (const dev of devices) {
    const records = damageByDevice[dev.asset_tag] || [];
    if (records.length === 0) {
      csv += [dev.asset_tag, dev.serial_number, dev.model, dev.status,
        dev.current_student_id || '', dev.current_first ? dev.current_first + ' ' + dev.current_last : '',
        '', '', '', '', ''].map(esc).join(',') + '\n';
    } else {
      for (const r of records) {
        csv += [dev.asset_tag, dev.serial_number, dev.model, dev.status,
          dev.current_student_id || '', dev.current_first ? dev.current_first + ' ' + dev.current_last : '',
          r.ticket_id || '', r.damage_date || '', r.damage_malfunction || '', r.symptom || '', r.description || ''].map(esc).join(',') + '\n';
      }
    }
  }

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="devices_export.csv"');
  res.send(csv);
});

// GET /admin/export-students — CSV of all students with assignments and damage history
router.get('/export-students', (req, res) => {
  const db = req.app.locals.db;

  const students = db.prepare(`
    SELECT s.student_id, s.first_name, s.last_name, s.grade, s.email, s.status
    FROM students s
    ORDER BY s.last_name, s.first_name ASC
  `).all();

  const assignments = db.prepare(`
    SELECT da.assigned_date, da.returned_date, da.assigned_by,
      d.asset_tag, d.serial_number, d.model,
      s.student_id
    FROM device_assignments da
    JOIN devices d ON da.device_id = d.id
    JOIN students s ON da.student_id = s.id
    ORDER BY s.student_id ASC, da.assigned_date DESC
  `).all();

  const damage = db.prepare(`
    SELECT dh.ticket_id, dh.damage_date, dh.damage_malfunction, dh.symptom, dh.description,
      d.asset_tag, dh.asset_tag_raw,
      s.student_id
    FROM damage_history dh
    LEFT JOIN devices d ON dh.device_id = d.id
    LEFT JOIN students s ON dh.student_id = s.id
    ORDER BY s.student_id ASC, dh.damage_date DESC
  `).all();

  function esc(val) {
    if (val == null) return '';
    const s = String(val);
    return s.includes(',') || s.includes('"') || s.includes('\n') ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  // Index by student_id
  const assignBySid = {};
  for (const a of assignments) {
    if (!assignBySid[a.student_id]) assignBySid[a.student_id] = [];
    assignBySid[a.student_id].push(a);
  }
  const damageBySid = {};
  for (const d of damage) {
    if (!damageBySid[d.student_id]) damageBySid[d.student_id] = [];
    damageBySid[d.student_id].push(d);
  }

  let csv = 'Student ID,First Name,Last Name,Grade,Email,Status,Record Type,Asset Tag,Serial Number,Model,Assigned Date,Returned Date,Assigned By,Ticket ID,Damage Date,Damage/Malfunction,Symptom,Description\n';

  for (const st of students) {
    const aRecs = assignBySid[st.student_id] || [];
    const dRecs = damageBySid[st.student_id] || [];

    if (aRecs.length === 0 && dRecs.length === 0) {
      csv += [st.student_id, st.first_name, st.last_name, st.grade, st.email, st.status,
        '', '', '', '', '', '', '', '', '', '', '', ''].map(esc).join(',') + '\n';
    }

    for (const a of aRecs) {
      csv += [st.student_id, st.first_name, st.last_name, st.grade, st.email, st.status,
        'Assignment', a.asset_tag, a.serial_number, a.model, a.assigned_date, a.returned_date || '', a.assigned_by || '',
        '', '', '', '', ''].map(esc).join(',') + '\n';
    }

    for (const d of dRecs) {
      csv += [st.student_id, st.first_name, st.last_name, st.grade, st.email, st.status,
        'Damage', d.asset_tag || d.asset_tag_raw || '', '', '', '', '', '',
        d.ticket_id || '', d.damage_date || '', d.damage_malfunction || '', d.symptom || '', d.description || ''].map(esc).join(',') + '\n';
    }
  }

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="students_export.csv"');
  res.send(csv);
});

// GET /admin/export-damage-history — raw damage_history table as CSV
router.get('/export-damage-history', (req, res) => {
  const db = req.app.locals.db;
  const records = db.prepare(`
    SELECT id, student_id, device_id, ticket_id, damage_date, damage_malfunction, symptom, description,
           asset_tag_raw, resolved, freshservice_status
    FROM damage_history
    ORDER BY damage_date DESC
  `).all();

  let csv = 'ID,Student ID,Device ID,Ticket ID,Damage Date,Damage/Malfunction,Symptom,Description,Asset Tag Raw,Resolved,FreshService Status\n';
  for (const r of records) {
    const row = [
      r.id,
      r.student_id,
      r.device_id,
      r.ticket_id,
      r.damage_date,
      r.damage_malfunction,
      r.symptom,
      r.description,
      r.asset_tag_raw,
      r.resolved,
      r.freshservice_status
    ].map(v => {
      if (v === null || v === undefined) return '';
      const s = String(v);
      return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(',');
    csv += row + '\n';
  }

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="damage_history_export.csv"');
  res.send(csv);
});

module.exports = router;
