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

  // Closed ticket counts (resolved = 1)
  const now = new Date();
  const todayStr  = now.toISOString().slice(0, 10);
  const weekStart = new Date(now); weekStart.setDate(now.getDate() - 6);
  const weekStr   = weekStart.toISOString().slice(0, 10);
  const monthStart = new Date(now); monthStart.setDate(now.getDate() - 29);
  const monthStr  = monthStart.toISOString().slice(0, 10);

  const closedToday = db.prepare(`SELECT COUNT(*) as c FROM damage_history WHERE COALESCE(resolved,0) = 1 AND ticket_id IS NOT NULL AND damage_date >= ?`).get(todayStr).c;
  const closedWeek  = db.prepare(`SELECT COUNT(*) as c FROM damage_history WHERE COALESCE(resolved,0) = 1 AND ticket_id IS NOT NULL AND damage_date >= ?`).get(weekStr).c;
  const closedMonth = db.prepare(`SELECT COUNT(*) as c FROM damage_history WHERE COALESCE(resolved,0) = 1 AND ticket_id IS NOT NULL AND damage_date >= ?`).get(monthStr).c;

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
    closedToday,
    closedWeek,
    closedMonth,
    recentAssignments,
    recentDamage,
  });
});

router.get('/queue', async (req, res) => {
  const db = req.app.locals.db;

  // Get settings for API key
  const settings = {};
  const settingRows = db.prepare('SELECT key, value FROM settings').all();
  for (const r of settingRows) settings[r.key] = r.value;

  const apiKey = settings.fs_api_key;
  const FRESHSERVICE_DOMAIN = 'https://atlanticcountyinstituteofthelpdesk.freshservice.com';

  let validTicketIds = [];

  // If API key is configured, try to check fresh statuses
  if (apiKey) {
    try {
      // Get unresolved tickets with status 1-3 (Open, Pending, On Hold)
      const openTickets = db.prepare(`
        SELECT DISTINCT ticket_id FROM damage_history
        WHERE ticket_id IS NOT NULL
          AND resolved = 0
          AND (freshservice_status = 1 OR freshservice_status = 2 OR freshservice_status = 3)
      `).all();

      validTicketIds = openTickets.map(t => t.ticket_id);
      console.log(`[Queue] Found ${validTicketIds.length} active tickets (status 1-3) from damage history`);
    } catch (err) {
      console.error('[Queue] Error filtering by status:', err.message);
    }
  }

  let rows = [];

  if (validTicketIds.length > 0) {
    // Use the ticket IDs with status 2 (Pending) or 3 (On Hold)
    const placeholders = validTicketIds.map(() => '?').join(',');
    rows = db.prepare(`
      SELECT
        dh.id, dh.ticket_id, dh.damage_date, dh.created_at,
        dh.part, dh.issue, dh.description, dh.asset_tag_raw, dh.freshservice_status,
        d.asset_tag, d.model, d.id as device_pk, d.status as device_status,
        s.first_name, s.last_name, s.student_id as sid, s.id as student_pk, s.grade
      FROM damage_history dh
      LEFT JOIN devices d ON dh.device_id = d.id
      LEFT JOIN students s ON dh.student_id = s.id
      WHERE dh.ticket_id IN (${placeholders}) AND dh.ticket_id IS NOT NULL
      ORDER BY dh.damage_date DESC, dh.id DESC
      LIMIT 500
    `).all(...validTicketIds);
  } else {
    // Fallback: use status 1-3 filter even without API key
    rows = db.prepare(`
      SELECT
        dh.id, dh.ticket_id, dh.damage_date, dh.created_at,
        dh.part, dh.issue, dh.description, dh.asset_tag_raw, dh.freshservice_status,
        d.asset_tag, d.model, d.id as device_pk, d.status as device_status,
        s.first_name, s.last_name, s.student_id as sid, s.id as student_pk, s.grade
      FROM damage_history dh
      LEFT JOIN devices d ON dh.device_id = d.id
      LEFT JOIN students s ON dh.student_id = s.id
      WHERE dh.ticket_id IS NOT NULL AND COALESCE(dh.resolved, 0) = 0 AND (dh.freshservice_status = 1 OR dh.freshservice_status = 2 OR dh.freshservice_status = 3)
      ORDER BY dh.damage_date DESC, dh.id DESC
      LIMIT 500
    `).all();
  }

  // Group by grade (12, 11, 10, 9, then unknowns)
  // grade is TEXT in SQLite — parse to int for comparison
  const byGrade = { 12: [], 11: [], 10: [], 9: [], other: [] };
  for (const t of rows) {
    const g = t.grade !== null && t.grade !== undefined ? parseInt(t.grade, 10) : null;
    if (g === 12 || g === 11 || g === 10 || g === 9) byGrade[g].push(t);
    else byGrade.other.push(t);
  }

  res.render('queue', {
    title: 'Chromebook Queue',
    activeTab: 'queue',
    tickets: rows,
    byGrade,
  });
});

// API endpoint to fetch FreshService ticket statuses
router.get('/api/freshservice-statuses', async (req, res) => {
  const db = req.app.locals.db;
  const ticketIds = (req.query.tickets || '').split(',').map(id => id.trim()).filter(Boolean);

  if (!ticketIds.length) return res.json({});

  const settings = {};
  const rows = db.prepare('SELECT key, value FROM settings').all();
  for (const r of rows) settings[r.key] = r.value;

  const apiKey = settings.fs_api_key;
  if (!apiKey) return res.json({}); // No API key configured

  const FRESHSERVICE_DOMAIN = 'https://atlanticcountyinstituteofthelpdesk.freshservice.com';
  const statusMap = {};
  const statusLabels = { 1: 'Open', 2: 'Pending', 3: 'On Hold', 4: 'Resolved', 5: 'Closed' };

  try {
    // Fetch status for each ticket
    for (const ticketId of ticketIds) {
      try {
        const res = await fetch(`${FRESHSERVICE_DOMAIN}/api/v2/tickets/${ticketId}`, {
          headers: {
            'Authorization': 'Basic ' + Buffer.from(apiKey + ':X').toString('base64'),
          },
        });

        if (res.ok) {
          const data = await res.json();
          const status = data.ticket?.status || 1;
          statusMap[ticketId] = statusLabels[status] || 'Unknown';
        } else {
          statusMap[ticketId] = 'Unknown';
        }
      } catch (err) {
        statusMap[ticketId] = 'Unknown';
      }
    }
  } catch (err) {
    console.error('Error fetching FreshService statuses:', err);
  }

  res.json(statusMap);
});

module.exports = router;
