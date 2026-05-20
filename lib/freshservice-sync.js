/**
 * FreshService Sync Module
 * Syncs new tickets incrementally from FreshService by fetching only new tickets since last sync
 * Auto-syncs every 5 minutes to stay updated
 */

const FRESHSERVICE_DOMAIN = 'https://atlanticcountyinstituteofthelpdesk.freshservice.com';

let syncTimer = null;
let statusCheckTimer = null;
let lastSyncResult = { time: null, status: 'never', message: 'No sync has run yet.', newTickets: 0, exchanges: '' };

function getSettings(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const s = {};
  for (const r of rows) s[r.key] = r.value;
  return s;
}

async function fetchJSON(url, apiKey, maxRetries = 5) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await fetch(url, {
      headers: {
        'Authorization': 'Basic ' + Buffer.from(apiKey + ':X').toString('base64'),
      },
    });

    if (res.ok) {
      return res.json();
    }

    if (res.status === 429 && attempt < maxRetries) {
      const retryAfterRaw = res.headers.get('retry-after');
      const retryAfterSec = Number.parseInt(retryAfterRaw, 10);
      const waitMs = Number.isFinite(retryAfterSec) ? Math.max(1000, retryAfterSec * 1000) : 2500;
      await new Promise(r => setTimeout(r, waitMs));
      continue;
    }

    const body = await res.text().catch(() => '');
    throw new Error(`FreshService API ${res.status}: ${res.statusText} — ${body.substring(0, 200)}`);
  }

  throw new Error('FreshService API failed after retries');
}

/**
 * Fetch tickets from FreshService, newest to oldest, stopping once we reach
 * the most recently logged ticket ID in our DB.
 */
async function fetchTickets(apiKey, options = {}) {
  const { stopAtTicketId = null } = options;
  const tickets = [];
  let page = 1;
  let newestTicketId = null;
  let scannedCount = 0;
  let reachedStopTicket = false;

  while (true) {
    const url = `${FRESHSERVICE_DOMAIN}/api/v2/tickets?per_page=100&page=${page}&order_type=desc&order_by=created_at`;
    const data = await fetchJSON(url, apiKey);
    const batch = data.tickets || [];

    if (batch.length === 0) break;

    if (!newestTicketId && batch[0]?.id) newestTicketId = String(batch[0].id);

    for (const t of batch) {
      const tid = String(t.id);
      scannedCount++;

      if (stopAtTicketId && tid === String(stopAtTicketId)) {
        reachedStopTicket = true;
        break;
      }

      tickets.push({
        id: t.id,
        subject: t.subject,
        status: t.status || 1,
        created_at: t.created_at,
      });
    }

    if (reachedStopTicket || batch.length < 100) break;

    page++;
    await new Promise(r => setTimeout(r, 200));
  }

  return { tickets, newestTicketId, scannedCount, reachedStopTicket };
}

function extractTicketFields(requestedItems, subject) {
  let studentId = null;
  let assetTag = null;
  let part = null;
  let issue = null;
  let description = null;

  for (const item of requestedItems) {
    const cf = item.custom_fields || {};
    if (cf.student_id && !studentId) studentId = String(cf.student_id).trim();
    if (cf.asset_tag && !assetTag) assetTag = String(cf.asset_tag).trim();
    if (cf.part && !part) part = String(cf.part).trim();
    if (cf.issue && !issue) issue = String(cf.issue).trim();
    if (cf.brief_description_of_issue && !description) description = String(cf.brief_description_of_issue).trim();
  }

  // Fallback only if custom field is missing.
  if (!studentId) {
    const sidMatch = (subject || '').match(/:\s*(\d{5})\s*:/);
    if (sidMatch) studentId = sidMatch[1];
  }

  if (!issue) {
    const up = (subject || '').toUpperCase();
    if (up.includes('CB-EXCHANGE')) issue = 'Device Exchange';
    else if (up.includes('CB-REPLACEMENT')) issue = 'Device Replacement';
  }

  return { studentId, assetTag, part, issue, description };
}

async function backfillIncompleteTickets(db, apiKey) {
  const rows = db.prepare(`
    SELECT id, ticket_id, student_id, asset_tag_raw, damage_malfunction, symptom, description
    FROM damage_history
    WHERE ticket_id IS NOT NULL
      AND (
        student_id IS NULL
        OR asset_tag_raw IS NULL
        OR trim(asset_tag_raw) = ''
        OR asset_tag_raw = 'Invalid Asset'
      )
    ORDER BY id DESC
  `).all();

  if (!rows.length) return 0;

  const update = db.prepare(`
    UPDATE damage_history
    SET student_id = ?, asset_tag_raw = ?, damage_malfunction = ?, symptom = ?, description = ?
    WHERE id = ?
  `);

  let updated = 0;
  for (const row of rows) {
    const requestedItems = await fetchRequestedItems(apiKey, row.ticket_id);
    if (!requestedItems.length) continue;

    const fields = extractTicketFields(requestedItems, '');
    if (!fields.studentId && !fields.assetTag && !fields.part && !fields.issue && !fields.description) continue;

    let studentPk = row.student_id;
    if (!studentPk && fields.studentId) {
      let student = db.prepare('SELECT id FROM students WHERE student_id = ?').get(fields.studentId);
      if (!student) {
        try {
          db.prepare(`
            INSERT INTO students (student_id, first_name, last_name, grade, email, status)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(fields.studentId, 'Unknown', 'Student', '9', `${fields.studentId}@placeholder.edu`, 'Active');
          student = db.prepare('SELECT id FROM students WHERE student_id = ?').get(fields.studentId);
        } catch {
          student = db.prepare('SELECT id FROM students WHERE student_id = ?').get(fields.studentId);
        }
      }
      if (student) studentPk = student.id;
    }

    // Validate asset tag against known devices; mark invalid if not found
    let backfillAsset = fields.assetTag || row.asset_tag_raw || null;
    if (backfillAsset && backfillAsset !== 'Invalid Asset') {
      const tagClean = backfillAsset.replace(/^0+/, '');
      const found = db.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(backfillAsset)
        || db.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(tagClean)
        || db.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(backfillAsset.padStart(6, '0'));
      if (!found) backfillAsset = 'Invalid Asset';
    }

    update.run(
      studentPk || null,
      backfillAsset,
      fields.part || row.part || null,
      fields.issue || row.issue || null,
      fields.description || row.description || null,
      row.id
    );
    updated++;
    await new Promise(r => setTimeout(r, 200));
  }

  return updated;
}

/**
 * Fetch requested items for a specific ticket (custom fields — same as r2.py).
 */
async function fetchRequestedItems(apiKey, ticketId) {
  try {
    const data = await fetchJSON(`${FRESHSERVICE_DOMAIN}/api/v2/tickets/${ticketId}/requested_items`, apiKey);
    return data.requested_items || [];
  } catch (e) {
    // Some FreshService tickets legitimately have no requested_items endpoint.
    if (String(e.message || '').includes('API 404')) {
      return [];
    }
    console.error(`  Failed to fetch requested items for ticket ${ticketId}:`, e.message);
    return [];
  }
}

/**
 * Fetch conversations (notes) for a ticket.
 * Returns array of conversation objects with body_text.
 */
async function fetchConversations(apiKey, ticketId) {
  try {
    const data = await fetchJSON(`${FRESHSERVICE_DOMAIN}/api/v2/tickets/${ticketId}/conversations`, apiKey);
    return data.conversations || [];
  } catch (e) {
    console.error(`  Failed to fetch conversations for ticket ${ticketId}:`, e.message);
    return [];
  }
}

/**
 * Dedicated 5-minute status check: refresh status of all open/pending tickets
 * This runs independently to ensure ticket statuses stay current with FreshService.
 */
async function checkAndUpdateTicketStatuses(db, apiKey) {
  try {
    const activeTickets = db.prepare(`
      SELECT DISTINCT ticket_id FROM damage_history
      WHERE resolved = 0 AND ticket_id IS NOT NULL
        AND (freshservice_status = 2 OR freshservice_status = 3)
      ORDER BY id DESC LIMIT 500
    `).all();

    if (!activeTickets.length) {
      console.log('[Status Check] No active tickets to check');
      return;
    }

    console.log(`[Status Check] Checking ${activeTickets.length} active ticket(s) against FreshService...`);

    const markResolved = db.prepare(`UPDATE damage_history SET resolved = 1, freshservice_status = ? WHERE ticket_id = ?`);
    const updateStatus = db.prepare(`UPDATE damage_history SET freshservice_status = ? WHERE ticket_id = ?`);
    const headers = { Authorization: `Basic ${Buffer.from(apiKey + ':X').toString('base64')}`, 'Content-Type': 'application/json' };

    let updated = 0;
    let closed = 0;
    let errors = 0;

    for (const row of activeTickets) {
      try {
        const resp = await fetch(`${FRESHSERVICE_DOMAIN}/api/v2/tickets/${row.ticket_id}`, { headers });

        if (!resp.ok) {
          console.log(`  [!] Ticket #${row.ticket_id}: HTTP ${resp.status}`);
          errors++;
          continue;
        }

        const data = await resp.json();
        const status = data.ticket?.status;

        if (status !== undefined) {
          if (status >= 4) {
            console.log(`  [✓] Ticket #${row.ticket_id}: Status updated from 2/3 to ${status} (Closed) — removed from queue`);
            markResolved.run(status, row.ticket_id);
            closed++;
          } else if (status !== 2 && status !== 3) {
            console.log(`  [→] Ticket #${row.ticket_id}: Status changed to ${status}`);
            updateStatus.run(status, row.ticket_id);
            updated++;
          }
        } else {
          console.log(`  [?] Ticket #${row.ticket_id}: No status in response`);
          errors++;
        }
        await new Promise(r => setTimeout(r, 80));
      } catch (err) {
        console.error(`  [✗] Ticket #${row.ticket_id}: ${err.message}`);
        errors++;
      }
    }

    console.log(`[Status Check] Complete: ${updated} updated, ${closed} closed, ${errors} errors`);
  } catch (err) {
    console.error('[Status Check] Fatal error:', err.message);
  }
}

/**
 * Check active tickets (status 2 or 3) against FreshService for status updates.
 * Mark resolved if status becomes >= 4.
 * Also update the freshservice_status column with the actual status.
 */
async function checkResolvedTickets(db, apiKey) {
  const activeTickets = db.prepare(`
    SELECT DISTINCT ticket_id FROM damage_history
    WHERE resolved = 0 AND ticket_id IS NOT NULL
      AND (freshservice_status = 2 OR freshservice_status = 3)
    ORDER BY id DESC LIMIT 500
  `).all();
  if (!activeTickets.length) return;
  const markResolved = db.prepare(`UPDATE damage_history SET resolved = 1, freshservice_status = ? WHERE ticket_id = ?`);
  const updateStatus = db.prepare(`UPDATE damage_history SET freshservice_status = ? WHERE ticket_id = ?`);
  const headers = { Authorization: `Basic ${Buffer.from(apiKey + ':X').toString('base64')}`, 'Content-Type': 'application/json' };
  for (const row of activeTickets) {
    try {
      const resp = await fetch(`${FRESHSERVICE_DOMAIN}/api/v2/tickets/${row.ticket_id}`, { headers });
      if (!resp.ok) continue;
      const data = await resp.json();
      const status = data.ticket?.status;
      if (status) {
        if (status >= 4) {
          console.log(`  [✓] Ticket #${row.ticket_id}: Status updated to ${status} (closed) — removed from queue`);
          markResolved.run(status, row.ticket_id);
        } else {
          updateStatus.run(status, row.ticket_id);
        }
      }
      await new Promise(r => setTimeout(r, 80));
    } catch {}
  }
}

/**
 * Check pending exchanges — look at ticket notes for SC: 1 (success) or SC: 0 (failure).
 */
async function checkPendingExchanges(db, apiKey) {
  // Find all assignments with a ticket_id where the device is still Pending
  const pendingAssignments = db.prepare(`
    SELECT da.id as assignment_id, da.ticket_id, da.device_id, da.student_id,
      d.asset_tag, s.student_id as sid, s.first_name, s.last_name
    FROM device_assignments da
    JOIN devices d ON da.device_id = d.id
    JOIN students s ON da.student_id = s.id
    WHERE da.ticket_id IS NOT NULL
      AND da.returned_date IS NULL
      AND d.status = 'Pending'
  `).all();

  if (pendingAssignments.length === 0) return { confirmed: 0, rejected: 0 };

  console.log(`[FreshService Sync] Checking ${pendingAssignments.length} pending exchange(s)...`);

  let confirmed = 0;
  let rejected = 0;

  for (const pa of pendingAssignments) {
    const conversations = await fetchConversations(apiKey, pa.ticket_id);

    // Check all notes for SC: 1 or SC: 0
    let swapResult = null;
    for (const conv of conversations) {
      const text = (conv.body_text || conv.body || '').trim();
      if (text.includes('SC: 1')) {
        swapResult = 'success';
        break;
      }
      if (text.includes('SC: 0')) {
        swapResult = 'failure';
        break;
      }
    }

    if (!swapResult) continue; // No resolution note yet

    if (swapResult === 'success') {
      // Confirm: new device → Active, old device (Pending, returned) → Active
      console.log(`  [✓] Ticket #${pa.ticket_id}: Exchange confirmed (SC: 1) — ${pa.sid} / ${pa.asset_tag}`);

      db.prepare("UPDATE devices SET status = 'Active', updated_at = datetime('now') WHERE id = ?").run(pa.device_id);

      // Set any other Pending devices from this student's returned assignments to Active
      db.prepare(`
        UPDATE devices SET status = 'Active', updated_at = datetime('now')
        WHERE status = 'Pending' AND id IN (
          SELECT device_id FROM device_assignments
          WHERE student_id = ? AND device_id != ? AND returned_date IS NOT NULL
        )
      `).run(pa.student_id, pa.device_id);

      confirmed++;

    } else {
      // Reject: delete new assignment, restore old one
      console.log(`  [✗] Ticket #${pa.ticket_id}: Exchange rejected (SC: 0) — ${pa.sid} / ${pa.asset_tag}`);

      // Delete the new (pending) assignment
      db.prepare('DELETE FROM device_assignments WHERE id = ?').run(pa.assignment_id);

      // Clear student from new device and set to Active (unassigned)
      db.prepare("UPDATE devices SET current_student_id = NULL, status = 'Active', updated_at = datetime('now') WHERE id = ?").run(pa.device_id);

      // Find the most recent returned assignment for this student (the old device)
      const prev = db.prepare(`
        SELECT * FROM device_assignments
        WHERE student_id = ? AND returned_date IS NOT NULL
        ORDER BY returned_date DESC LIMIT 1
      `).get(pa.student_id);

      if (prev) {
        // Reopen the old assignment
        db.prepare("UPDATE device_assignments SET returned_date = NULL WHERE id = ?").run(prev.id);
        db.prepare("UPDATE devices SET current_student_id = ?, status = 'Active', updated_at = datetime('now') WHERE id = ?").run(pa.student_id, prev.device_id);
        db.prepare("UPDATE students SET needs_device = 0 WHERE id = ?").run(pa.student_id);
      } else {
        db.prepare("UPDATE students SET needs_device = 1 WHERE id = ?").run(pa.student_id);
      }

      rejected++;
    }

    await new Promise(r => setTimeout(r, 200));
  }

  return { confirmed, rejected };
}

/**
 * Main sync function — fetches tickets from FreshService and imports them,
 * then checks pending exchanges for resolution.
 */
async function syncTickets(db, options = {}) {
  const { allTime = false } = options;
  const settings = getSettings(db);
  const fsApiKey = settings.fs_api_key;

  if (!fsApiKey) {
    lastSyncResult = { time: new Date().toISOString(), status: 'error', message: 'FreshService API key not configured.', newTickets: 0, exchanges: '' };
    return lastSyncResult;
  }

  try {
    console.log('[FreshService Sync] Starting ticket sync...');

    // Find existing tickets we already have
    const existingTickets = new Set(
      db.prepare('SELECT DISTINCT ticket_id FROM damage_history WHERE ticket_id IS NOT NULL').all().map(r => r.ticket_id)
    );

    // Most recently logged ticket in our DB (sync boundary)
    const lastLoggedTicketId = db.prepare(`
      SELECT MAX(CAST(ticket_id AS INTEGER)) as max_id
      FROM damage_history
      WHERE ticket_id IS NOT NULL AND ticket_id GLOB '[0-9]*'
    `).get()?.max_id;

    // Fetch only tickets newer than our last logged ticket.
    const stopAtTicketId = allTime ? null : lastLoggedTicketId;
    const ticketScan = await fetchTickets(fsApiKey, { stopAtTicketId });
    const tickets = ticketScan.tickets;

    if (ticketScan.newestTicketId) {
      console.log(`[FreshService Sync] Newest FreshService ticket: #${ticketScan.newestTicketId}`);
    } else {
      console.log('[FreshService Sync] No tickets returned from FreshService');
    }

    if (stopAtTicketId) {
      console.log(`[FreshService Sync] Scanned ${ticketScan.scannedCount} ticket(s) from newest back to last logged ticket #${stopAtTicketId}`);
    } else {
      console.log(`[FreshService Sync] Scanned ${ticketScan.scannedCount} ticket(s) from newest (initial sync boundary not set)`);
    }

    let newCount = 0;
    let skippedCount = 0;

    const insertDamage = db.prepare(`
      INSERT INTO damage_history (device_id, student_id, ticket_id, damage_date, damage_malfunction, symptom, description, asset_tag_raw, freshservice_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const ticket of tickets) {
      const ticketId = String(ticket.id);

      if (existingTickets.has(ticketId)) {
        skippedCount++;
        continue;
      }

      // Only process CB-EXCHANGE and CB-REPLACEMENT tickets — check before API call
      const subject = ticket.subject || '';
      const subjectUpper = subject.toUpperCase();
      if (!subjectUpper.includes('CB-EXCHANGE') && !subjectUpper.includes('CB-REPLACEMENT')) {
        skippedCount++;
        continue;
      }

      // Fetch requested items (custom fields) for this ticket
      const requestedItems = await fetchRequestedItems(fsApiKey, ticket.id);

      const createdDate = ticket.created_at ? ticket.created_at.split('T')[0] : new Date().toISOString().split('T')[0];
      const ticketStatus = ticket.status || 1;

      const extracted = extractTicketFields(requestedItems, subject);
      const studentId = extracted.studentId;
      let assetTag = extracted.assetTag;
      const part = extracted.part;
      const issue = extracted.issue;
      const description = extracted.description;

      // Respect requested_items custom_fields for student mapping.
      if (!studentId) {
        skippedCount++;
        continue;
      }

      // Find student PK
      let studentPk = null;
      if (studentId) {
        let student = db.prepare('SELECT id FROM students WHERE student_id = ?').get(studentId);
        if (!student) {
          // Create missing student (for historical tickets from students no longer in system)
          try {
            db.prepare(`
              INSERT INTO students (student_id, first_name, last_name, grade, email, status)
              VALUES (?, ?, ?, ?, ?, ?)
            `).run(studentId, 'Unknown', 'Student', '9', `${studentId}@placeholder.edu`, 'Active');
            student = db.prepare('SELECT id FROM students WHERE student_id = ?').get(studentId);
          } catch (e) {
            // Ignore if student already exists (race condition)
            student = db.prepare('SELECT id FROM students WHERE student_id = ?').get(studentId);
          }
        }
        if (student) studentPk = student.id;
      }

      // Find device PK by asset tag (try exact, stripped zeros, padded)
      let devicePk = null;
      if (assetTag) {
        const tag = assetTag.replace(/^0+/, '');
        let device = db.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(assetTag);
        if (!device) device = db.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(tag);
        if (!device) device = db.prepare('SELECT id FROM devices WHERE asset_tag = ?').get(assetTag.padStart(6, '0'));
        if (device) devicePk = device.id;
      }

      // If asset was provided but no matching device found, mark it invalid
      if (assetTag && assetTag !== 'Invalid Asset' && !devicePk) {
        assetTag = 'Invalid Asset';
      }

      insertDamage.run(
        devicePk,
        studentPk,
        ticketId,
        createdDate,
        part,
        issue,
        description || null,
        assetTag || null,
        ticketStatus
      );

      existingTickets.add(ticketId);
      newCount++;
      console.log(`  [+] Ticket #${ticketId}: student=${studentId || '?'}, asset=${assetTag || '?'}, part=${part || '?'}, issue=${issue || '?'}, status=${ticketStatus}`);

      await new Promise(r => setTimeout(r, 250));
    }

    // Check unresolved tickets for closure in FreshService (status >= 4 = resolved/closed)
    await checkResolvedTickets(db, fsApiKey);

    // Backfill is expensive and touches historical tickets; run only on all-time/manual sync.
    const backfilled = allTime ? await backfillIncompleteTickets(db, fsApiKey) : 0;

    // Check pending exchanges for resolution via ticket notes
    const exchangeResult = await checkPendingExchanges(db, fsApiKey);

    const ticketMsg = `Synced ${newCount} new ticket(s), skipped ${skippedCount} non-matching/existing, backfilled ${backfilled} incomplete.`;
    const exchangeMsg = (exchangeResult.confirmed || exchangeResult.rejected)
      ? ` Exchanges: ${exchangeResult.confirmed} confirmed, ${exchangeResult.rejected} rejected.`
      : '';

    const fullMsg = ticketMsg + exchangeMsg;
    console.log(`[FreshService Sync] ${fullMsg}`);
    lastSyncResult = {
      time: new Date().toISOString(),
      status: 'success',
      message: fullMsg,
      newTickets: newCount,
      exchanges: exchangeMsg.trim(),
    };
    return lastSyncResult;

  } catch (err) {
    const msg = 'Sync failed: ' + err.message;
    console.error('[FreshService Sync]', msg);
    lastSyncResult = { time: new Date().toISOString(), status: 'error', message: msg, newTickets: 0, exchanges: '' };
    return lastSyncResult;
  }
}

function getLastSyncResult() {
  return lastSyncResult;
}

function startAutoSync(db) {
  if (syncTimer) clearInterval(syncTimer);
  syncTimer = setInterval(() => syncTickets(db), 5 * 60 * 1000);
  console.log('[FreshService Sync] Auto-sync enabled (every 5 minutes)');

  // Start dedicated status check (also every 5 minutes, but offset slightly)
  if (statusCheckTimer) clearInterval(statusCheckTimer);
  statusCheckTimer = setInterval(async () => {
    const settings = getSettings(db);
    if (settings.fs_api_key) {
      await checkAndUpdateTicketStatuses(db, settings.fs_api_key);
    }
  }, 5 * 60 * 1000);
  console.log('[Status Check] Auto-check enabled (every 5 minutes)');
}

function stopAutoSync() {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
  if (statusCheckTimer) {
    clearInterval(statusCheckTimer);
    statusCheckTimer = null;
  }
}

module.exports = { syncTickets, checkAndUpdateTicketStatuses, startAutoSync, stopAutoSync, getLastSyncResult };
