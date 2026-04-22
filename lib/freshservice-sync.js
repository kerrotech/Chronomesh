/**
 * FreshService Sync Module
 * Polls FreshService for tickets with subject "CB-EXCHANGE" or "CB-REPLACEMENT",
 * fetches their requested items (custom fields), and creates damage_history records.
 * Also checks pending device exchanges for ticket resolution (SC: 1 / SC: 0 in notes).
 */

const FRESHSERVICE_DOMAIN = 'https://atlanticcountyinstituteofthelpdesk.freshservice.com';

let syncTimer = null;
let lastSyncResult = { time: null, status: 'never', message: 'No sync has run yet.', newTickets: 0, exchanges: '' };

function getSettings(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const s = {};
  for (const r of rows) s[r.key] = r.value;
  return s;
}

async function fetchJSON(url, apiKey) {
  const res = await fetch(url, {
    headers: {
      'Authorization': 'Basic ' + Buffer.from(apiKey + ':X').toString('base64'),
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`FreshService API ${res.status}: ${res.statusText} — ${body.substring(0, 200)}`);
  }
  return res.json();
}

/**
 * Fetch tickets newer than lastKnownId, filtering by subject CB-EXCHANGE or CB-REPLACEMENT.
 * Stops paginating as soon as it hits a ticket ID <= lastKnownId.
 */
async function fetchTickets(apiKey, lastKnownId) {
  const tickets = [];
  let page = 1;
  let hasMore = true;

  while (hasMore) {
    const url = `${FRESHSERVICE_DOMAIN}/api/v2/tickets?per_page=100&page=${page}&order_type=desc&order_by=created_at`;
    const data = await fetchJSON(url, apiKey);
    const batch = data.tickets || [];

    let hitKnown = false;
    for (const t of batch) {
      // Stop once we reach a ticket we've already seen
      if (lastKnownId && t.id <= lastKnownId) {
        hitKnown = true;
        break;
      }
      const subject = (t.subject || '').toUpperCase();
      if (subject.includes('CB-EXCHANGE') || subject.includes('CB-REPLACEMENT')) {
        tickets.push(t);
      }
    }

    if (hitKnown || batch.length < 100) {
      hasMore = false;
    } else {
      page++;
      if (page > 20) hasMore = false;
    }

    await new Promise(r => setTimeout(r, 200));
  }

  return tickets;
}

/**
 * Fetch requested items for a specific ticket (custom fields — same as r2.py).
 */
async function fetchRequestedItems(apiKey, ticketId) {
  try {
    const data = await fetchJSON(`${FRESHSERVICE_DOMAIN}/api/v2/tickets/${ticketId}/requested_items`, apiKey);
    return data.requested_items || [];
  } catch (e) {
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
 * Check unresolved tickets against FreshService — mark resolved if status >= 4.
 * Also update the freshservice_status column with the actual status.
 */
async function checkResolvedTickets(db, apiKey) {
  const unresolved = db.prepare(`
    SELECT DISTINCT ticket_id FROM damage_history
    WHERE resolved = 0 AND ticket_id IS NOT NULL
    ORDER BY id DESC LIMIT 200
  `).all();
  if (!unresolved.length) return;
  const markResolved = db.prepare(`UPDATE damage_history SET resolved = 1, freshservice_status = ? WHERE ticket_id = ?`);
  const updateStatus = db.prepare(`UPDATE damage_history SET freshservice_status = ? WHERE ticket_id = ?`);
  const headers = { Authorization: `Basic ${Buffer.from(apiKey + ':X').toString('base64')}`, 'Content-Type': 'application/json' };
  for (const row of unresolved) {
    try {
      const resp = await fetch(`https://acitech.freshservice.com/api/v2/tickets/${row.ticket_id}`, { headers });
      if (!resp.ok) continue;
      const data = await resp.json();
      const status = data.ticket?.status;
      if (status) {
        if (status >= 4) {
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
async function syncTickets(db) {
  const settings = getSettings(db);
  const fsApiKey = settings.fs_api_key;

  if (!fsApiKey) {
    lastSyncResult = { time: new Date().toISOString(), status: 'error', message: 'FreshService API key not configured.', newTickets: 0, exchanges: '' };
    return lastSyncResult;
  }

  try {
    console.log('[FreshService Sync] Starting ticket sync...');

    // Find the highest ticket ID we already have — only fetch newer ones
    const existingTickets = new Set(
      db.prepare('SELECT DISTINCT ticket_id FROM damage_history WHERE ticket_id IS NOT NULL').all().map(r => r.ticket_id)
    );
    const maxRow = db.prepare('SELECT MAX(CAST(ticket_id AS INTEGER)) as max_id FROM damage_history WHERE ticket_id IS NOT NULL').get();
    const lastKnownId = maxRow?.max_id || 0;

    console.log(`[FreshService Sync] Last known ticket ID: ${lastKnownId || 'none'}`);

    // Fetch only tickets newer than our latest
    const tickets = await fetchTickets(fsApiKey, lastKnownId);
    console.log(`[FreshService Sync] Found ${tickets.length} new CB-EXCHANGE/CB-REPLACEMENT tickets`);

    let newCount = 0;
    let skippedCount = 0;

    const insertDamage = db.prepare(`
      INSERT INTO damage_history (device_id, student_id, ticket_id, damage_date, part, issue, description, asset_tag_raw)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const ticket of tickets) {
      const ticketId = String(ticket.id);

      if (existingTickets.has(ticketId)) {
        skippedCount++;
        continue;
      }

      // Fetch requested items (custom fields) — same as r2.py
      const requestedItems = await fetchRequestedItems(fsApiKey, ticket.id);

      const subject = ticket.subject || '';
      const createdDate = ticket.created_at ? ticket.created_at.split('T')[0] : new Date().toISOString().split('T')[0];

      // Extract from custom fields — exact field names from FreshService
      let studentId = null;
      let assetTag = null;
      let part = null;
      let issue = null;
      let description = null;

      for (const item of requestedItems) {
        const cf = item.custom_fields || {};

        // Direct field matches from the FreshService service catalog
        if (cf.student_id) studentId = String(cf.student_id).trim();
        if (cf.asset_tag) assetTag = String(cf.asset_tag).trim();
        if (cf.part) part = String(cf.part).trim();
        if (cf.issue) issue = String(cf.issue).trim();
        if (cf.brief_description_of_issue) description = String(cf.brief_description_of_issue).trim();
      }

      // Fallback: try to extract from ticket subject
      if (!studentId) {
        const sidMatch = subject.match(/:\s*(\d{5})\s*:/);
        if (sidMatch) studentId = sidMatch[1];
      }

      // Default issue from subject type
      if (!issue) {
        if (subject.toUpperCase().includes('CB-EXCHANGE')) issue = 'Device Exchange';
        else if (subject.toUpperCase().includes('CB-REPLACEMENT')) issue = 'Device Replacement';
      }

      // Find student PK
      let studentPk = null;
      if (studentId) {
        const student = db.prepare('SELECT id FROM students WHERE student_id = ?').get(studentId);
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

      insertDamage.run(
        devicePk,
        studentPk,
        ticketId,
        createdDate,
        part,
        issue,
        description || null,
        assetTag || null
      );

      existingTickets.add(ticketId);
      newCount++;
      console.log(`  [+] Ticket #${ticketId}: student=${studentId || '?'}, asset=${assetTag || '?'}, part=${part || '?'}, issue=${issue || '?'}`);

      await new Promise(r => setTimeout(r, 100));
    }

    // Check unresolved tickets for closure in FreshService (status >= 4 = resolved/closed)
    await checkResolvedTickets(db, fsApiKey);

    // Check pending exchanges for resolution via ticket notes
    const exchangeResult = await checkPendingExchanges(db, fsApiKey);

    const ticketMsg = `Synced ${newCount} new tickets, skipped ${skippedCount} existing.`;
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

/**
 * Start automatic polling every 5 minutes.
 */
function startAutoSync(db) {
  if (syncTimer) clearInterval(syncTimer);
  syncTimer = setInterval(() => syncTickets(db), 5 * 60 * 1000);
  console.log('[FreshService Sync] Auto-sync enabled (every 5 minutes)');
}

function stopAutoSync() {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
}

function getLastSyncResult() {
  return lastSyncResult;
}

module.exports = { syncTickets, startAutoSync, stopAutoSync, getLastSyncResult };
