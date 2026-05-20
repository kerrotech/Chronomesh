const express = require('express');
const path = require('path');
const Database = require('better-sqlite3');
const expressLayouts = require('express-ejs-layouts');
const morgan = require('morgan');
const { startAutoSync } = require('./lib/freshservice-sync');

const app = express();
const PORT = process.env.PORT || 3000;

// Database
const db = new Database(path.join(__dirname, 'db', 'chronomesh.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Schema migrations
try { db.exec(`ALTER TABLE damage_history ADD COLUMN resolved INTEGER DEFAULT 0`); } catch {}
try { db.exec(`ALTER TABLE students ADD COLUMN notes TEXT`); } catch {}
try { db.exec(`ALTER TABLE damage_history ADD COLUMN freshservice_status INTEGER DEFAULT 1`); } catch {}
try { db.exec(`ALTER TABLE damage_history RENAME COLUMN part TO damage_malfunction`); } catch {}
try { db.exec(`ALTER TABLE damage_history RENAME COLUMN issue TO symptom`); } catch {}

// Normalize invalid asset tags: asset_tag_raw exists but no device match
try {
  db.exec(`
    UPDATE damage_history SET asset_tag_raw = 'Invalid Asset'
    WHERE asset_tag_raw IS NOT NULL
      AND trim(asset_tag_raw) != ''
      AND asset_tag_raw != 'Invalid Asset'
      AND device_id IS NULL
  `);
} catch {}

// View engine
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(expressLayouts);
app.set('layout', 'layout');

// Middleware
app.use(morgan('dev'));
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.urlencoded({ extended: true }));

// Make db available to routes
app.locals.db = db;

// Helper: format date for display
app.locals.formatDate = function(dateStr) {
  if (!dateStr) return '';
  if (dateStr === 'Unknown') return 'Unknown';
  const d = new Date(dateStr + 'T00:00:00');
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

// Helper: calculate duration between two dates
app.locals.formatDuration = function(startDate, endDate) {
  if (!startDate) return '';
  const start = new Date(startDate === 'Unknown' ? '2000-01-01' : startDate);
  const end = endDate ? new Date(endDate) : new Date();
  const diffMs = end - start;
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays < 21) {
    return diffDays + ' day' + (diffDays !== 1 ? 's' : '');
  } else if (diffDays < 90) {
    const weeks = Math.floor(diffDays / 7);
    return weeks + ' week' + (weeks !== 1 ? 's' : '');
  } else if (diffDays < 730) {
    const months = Math.floor(diffDays / 30);
    return months + ' month' + (months !== 1 ? 's' : '');
  } else {
    const years = Math.floor(diffDays / 365);
    return years + ' year' + (years !== 1 ? 's' : '');
  }
};

// Helper: build query string preserving params
app.locals.buildQuery = function(params, overrides) {
  const merged = { ...params, ...overrides };
  const parts = [];
  for (const [k, v] of Object.entries(merged)) {
    if (v !== undefined && v !== null && v !== '') {
      parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
    }
  }
  return parts.length ? '?' + parts.join('&') : '';
};

// Helper: format number with commas
app.locals.formatNum = function(n) {
  return Number(n).toLocaleString();
};

// Global nav search — returns { students, devices }
app.get('/search', (req, res) => {
  const q = (req.query.q || '').trim();
  if (q.length < 2) return res.json({ students: [], devices: [] });
  const like = `%${q}%`;
  const students = db.prepare(`
    SELECT id, student_id, first_name, last_name, grade, status
    FROM students
    WHERE student_id LIKE ? OR first_name LIKE ? OR last_name LIKE ?
       OR (first_name || ' ' || last_name) LIKE ?
    LIMIT 6
  `).all(like, like, like, like);
  const devices = db.prepare(`
    SELECT id, asset_tag, serial_number, model, status
    FROM devices
    WHERE asset_tag LIKE ? OR serial_number LIKE ?
    LIMIT 6
  `).all(like, like);
  res.json({ students, devices });
});

// Coming soon page
app.get('/coming-soon', (req, res) => {
  res.render('coming-soon', { title: 'Coming Soon', activeTab: '' });
});

// Routes
app.use('/', require('./routes/dashboard'));
app.use('/devices', require('./routes/devices'));
app.use('/students', require('./routes/students'));
app.use('/tickets', require('./routes/tickets'));
app.use('/exchange', require('./routes/exchange'));
app.use('/admin', require('./routes/admin'));
app.use('/about', require('./routes/about'));
app.use('/auth', require('./routes/auth'));
app.use('/api', require('./routes/api'));
app.use('/', require('./routes/reports'));

// 404
app.use((req, res) => {
  res.status(404).render('404', { title: 'Not Found', activeTab: '' });
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  if (req.path.startsWith('/api/')) {
    return res.status(500).json({ success: false, message: 'Internal server error.' });
  }
  res.status(500).render('404', { title: 'Error', activeTab: '' });
});

// Graceful shutdown
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
});
process.on('unhandledRejection', (err) => {
  console.error('Unhandled rejection:', err);
});

app.listen(PORT, () => {
  console.log(`Chronomesh running at http://localhost:${PORT}`);
  startAutoSync(db);
});
