const express = require('express');
const router = express.Router();

// GET /tickets — Show all tickets with duplicate detection
router.get('/', (req, res) => {
  const db = req.app.locals.db;

  try {
    const { search, page, sort } = req.query;
    const perPage = 50;
    const currentPage = Math.max(1, parseInt(page) || 1);
    const sortBy = sort || 'damage_date';

    let where = [];
    let params = [];

    if (search) {
      where.push(`(
        dh.ticket_id LIKE ?
        OR s.student_id LIKE ?
        OR d.asset_tag LIKE ?
        OR dh.symptom LIKE ?
      )`);
      const term = `%${search}%`;
      params.push(term, term, term, term);
    }

    const whereClause = where.length ? 'WHERE ' + where.join(' AND ') : 'WHERE dh.ticket_id IS NOT NULL';

    // Count total
    const totalCount = db.prepare(`
      SELECT COUNT(*) as c FROM damage_history dh
      LEFT JOIN devices d ON dh.device_id = d.id
      LEFT JOIN students s ON dh.student_id = s.id
      ${whereClause}
    `).get(...params).c;

    // Get ALL ticket IDs across entire dataset to detect duplicates globally
    const allTickets = db.prepare(`
      SELECT DISTINCT ticket_id FROM damage_history dh
      LEFT JOIN devices d ON dh.device_id = d.id
      LEFT JOIN students s ON dh.student_id = s.id
      ${whereClause}
    `).all(...params);

    const globalTicketCounts = {};
    allTickets.forEach(t => {
      if (t.ticket_id) {
        globalTicketCounts[t.ticket_id] = (globalTicketCounts[t.ticket_id] || 0) + 1;
      }
    });

    const totalPages = Math.max(1, Math.ceil(totalCount / perPage));
    const offset = (currentPage - 1) * perPage;

    // Fetch tickets from main database
    const tickets = db.prepare(`
      SELECT dh.id, dh.ticket_id, dh.damage_date, dh.created_at,
        dh.damage_malfunction, dh.symptom, dh.description, dh.asset_tag_raw, dh.freshservice_status, dh.resolved,
        d.asset_tag, d.model, d.id as device_pk,
        s.student_id as sid, s.first_name, s.last_name, s.id as student_pk
      FROM damage_history dh
      LEFT JOIN devices d ON dh.device_id = d.id
      LEFT JOIN students s ON dh.student_id = s.id
      ${whereClause}
      ORDER BY CAST(dh.ticket_id AS INTEGER) DESC, dh.damage_date DESC
      LIMIT ? OFFSET ?
    `).all(...params, perPage, offset);

    // Mark duplicates using global count
    tickets.forEach(t => {
      t.isDuplicate = globalTicketCounts[t.ticket_id] > 1;
    });

    res.render('tickets/list', {
      title: 'All Tickets',
      activeTab: 'tickets',
      tickets,
      totalCount,
      currentPage,
      totalPages,
      filters: { search: search || '' },
      sortBy,
    });
  } catch (err) {
    console.error('Error in /tickets:', err);
    res.status(500).render('404', { title: 'Error', activeTab: '' });
  }
});

module.exports = router;

