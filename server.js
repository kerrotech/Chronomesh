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

// Routes
app.use('/', require('./routes/dashboard'));
app.use('/devices', require('./routes/devices'));
app.use('/students', require('./routes/students'));
app.use('/tickets', require('./routes/tickets'));
app.use('/exchange', require('./routes/exchange'));
app.use('/admin', require('./routes/admin'));
app.use('/api', require('./routes/api'));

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
