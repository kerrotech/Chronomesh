const express = require('express');
const router = express.Router();

// GET /tickets
router.get('/', (req, res) => {
  const db = req.app.locals.db;
  const { search, page } = req.query;
  const perPage = 50;
  const currentPage = Math.max(1, parseInt(page) || 1);

  let where = [];
  let params = [];

  if (search) {
    where.push(`(
      dh.ticket_id LIKE ?
      OR dh.asset_tag_raw LIKE ?
      OR s.student_id LIKE ?
      OR s.first_name || ' ' || s.last_name LIKE ?
    )`);
    const term = `%${search}%`;
    params.push(term, term, term, term);
  }

  const whereClause = where.length ? 'WHERE ' + where.join(' AND ') : '';

  const totalCount = db.prepare(`
    SELECT COUNT(*) as c
    FROM damage_history dh
    LEFT JOIN students s ON dh.student_id = s.id
    ${whereClause}
  `).get(...params).c;

  const totalPages = Math.max(1, Math.ceil(totalCount / perPage));
  const offset = (currentPage - 1) * perPage;

  const tickets = db.prepare(`
    SELECT dh.*, d.asset_tag, d.id as device_pk,
      s.first_name, s.last_name, s.student_id as sid, s.id as student_pk
    FROM damage_history dh
    LEFT JOIN devices d ON dh.device_id = d.id
    LEFT JOIN students s ON dh.student_id = s.id
    ${whereClause}
    ORDER BY dh.damage_date DESC, dh.id DESC
    LIMIT ? OFFSET ?
  `).all(...params, perPage, offset);

  res.render('tickets/list', {
    title: 'Tickets',
    activeTab: 'tickets',
    tickets,
    totalCount,
    currentPage,
    totalPages,
    filters: { search: search || '' },
  });
});

module.exports = router;
