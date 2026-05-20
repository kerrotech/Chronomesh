// Chronomesh Client-Side JS

(function() {
  'use strict';

  // HTML escape helper to prevent XSS
  function esc(str) {
    if (str == null) return '';
    return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  }

  // ── Subtab Switching ──
  document.querySelectorAll('.subtab-button[data-tab]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.preventDefault();
      const panel = btn.closest('.panel');
      panel.querySelectorAll('.subtab-button').forEach(b => b.classList.remove('active'));
      panel.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
      btn.classList.add('active');
      const target = document.getElementById(btn.dataset.tab);
      if (target) target.classList.add('active');
    });
  });

  // ── Panel Toggle ──
  document.querySelectorAll('[data-toggle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.dataset.toggle);
      if (target) target.hidden = !target.hidden;
    });
  });

  // ── Search Typeahead ──
  let debounceTimer;

  function setupSearch(inputId) {
    const input = document.getElementById(inputId);
    if (!input) return;

    const endpoint = input.dataset.searchEndpoint;
    const resultsEl = document.getElementById(inputId + '-results');
    const valueEl = document.getElementById(inputId + '-value');
    const selectedEl = document.getElementById(inputId + '-selected');
    const displayEl = document.getElementById(inputId + '-display');
    const submitBtn = input.closest('form').querySelector('button[type="submit"]');

    input.addEventListener('input', () => {
      clearTimeout(debounceTimer);
      const q = input.value.trim();

      if (q.length < 2) {
        resultsEl.hidden = true;
        resultsEl.innerHTML = '';
        return;
      }

      debounceTimer = setTimeout(() => {
        fetch(endpoint + '?q=' + encodeURIComponent(q))
          .then(r => r.json())
          .then(items => {
            if (!items.length) {
              resultsEl.innerHTML = '<div class="search-dropdown-item meta">No results found</div>';
              resultsEl.hidden = false;
              return;
            }

            resultsEl.innerHTML = items.map(item => {
              // Determine display based on whether it's a student or device
              if (item.student_id) {
                return `<div class="search-dropdown-item" data-id="${esc(item.id)}" data-display="${esc(item.first_name)} ${esc(item.last_name)} (${esc(item.student_id)})">
                  <strong>${esc(item.first_name)} ${esc(item.last_name)}</strong>
                  <span class="meta">${esc(item.student_id)} &middot; Grade ${esc(item.grade)}</span>
                </div>`;
              } else {
                return `<div class="search-dropdown-item" data-id="${esc(item.id)}" data-display="${esc(item.asset_tag)} — ${esc(item.model)}">
                  <strong class="mono">${esc(item.asset_tag)}</strong>
                  <span class="meta">${esc(item.serial_number)} &middot; ${esc(item.model)}</span>
                </div>`;
              }
            }).join('');

            resultsEl.hidden = false;

            // Attach click handlers
            resultsEl.querySelectorAll('.search-dropdown-item[data-id]').forEach(el => {
              el.addEventListener('click', () => {
                valueEl.value = el.dataset.id;
                displayEl.textContent = el.dataset.display;
                selectedEl.hidden = false;
                input.value = '';
                resultsEl.hidden = true;
                resultsEl.innerHTML = '';
                if (submitBtn) submitBtn.disabled = false;
              });
            });
          })
          .catch(() => {
            resultsEl.hidden = true;
          });
      }, 300);
    });

    // Close dropdown on outside click
    document.addEventListener('click', e => {
      if (!input.closest('.search-wrap').contains(e.target)) {
        resultsEl.hidden = true;
      }
    });
  }

  // Initialize search fields
  setupSearch('student-search');
  setupSearch('device-search');

  // ── Clear Search Selection ──
  window.clearSearch = function(inputId) {
    const valueEl = document.getElementById(inputId + '-value');
    const selectedEl = document.getElementById(inputId + '-selected');
    const submitBtn = valueEl.closest('form').querySelector('button[type="submit"]');

    valueEl.value = '';
    selectedEl.hidden = true;
    if (submitBtn) submitBtn.disabled = true;
  };

  // ── Split Action Dropdown (from template) ──
  document.querySelectorAll('.split-action').forEach(action => {
    const toggle = action.querySelector('.split-toggle');
    const menu = action.querySelector('.split-menu');
    if (!toggle || !menu) return;

    toggle.addEventListener('click', e => {
      e.stopPropagation();
      menu.hidden = !menu.hidden;
    });

    document.addEventListener('click', e => {
      if (!action.contains(e.target)) menu.hidden = true;
    });

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') menu.hidden = true;
    });
  });

  // ── Global Nav Search ──
  const navInput = document.getElementById('navSearch');
  const navDropdown = document.getElementById('navSearchDropdown');
  let navTimer;

  const studentSVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/></svg>`;
  const deviceSVG  = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`;

  if (navInput && navDropdown) {
    navInput.addEventListener('input', () => {
      clearTimeout(navTimer);
      const q = navInput.value.trim();
      if (q.length < 2) {
        navDropdown.classList.remove('open');
        navDropdown.innerHTML = '';
        return;
      }
      navTimer = setTimeout(() => {
        fetch('/search?q=' + encodeURIComponent(q))
          .then(r => r.json())
          .then(({ students, devices }) => {
            let html = '';
            if (students.length) {
              html += `<div class="nav-search-section">${studentSVG} Students</div>`;
              html += students.map(s =>
                `<a class="nav-search-item" href="/students/${esc(String(s.id))}">
                  ${studentSVG}
                  <span class="item-name">${esc(s.first_name)} ${esc(s.last_name)}</span>
                  <span class="item-sub">${esc(s.student_id)} &middot; Gr.${esc(String(s.grade))}</span>
                </a>`
              ).join('');
            }
            if (devices.length) {
              html += `<div class="nav-search-section">${deviceSVG} Devices</div>`;
              html += devices.map(d =>
                `<a class="nav-search-item" href="/devices/${esc(String(d.id))}">
                  ${deviceSVG}
                  <span class="item-name">${esc(d.asset_tag)}</span>
                  <span class="item-sub">${esc(d.model)} &middot; ${esc(d.status)}</span>
                </a>`
              ).join('');
            }
            if (!students.length && !devices.length) {
              html = '<div class="nav-search-empty">No results found</div>';
            }
            navDropdown.innerHTML = html;
            navDropdown.classList.add('open');
          })
          .catch(() => navDropdown.classList.remove('open'));
      }, 220);
    });

    navInput.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        navDropdown.classList.remove('open');
        navInput.blur();
      }
    });

    document.addEventListener('click', e => {
      if (!navInput.closest('.nav-center').contains(e.target)) {
        navDropdown.classList.remove('open');
      }
    });
  }

  // ── User Menu Dropdown ──
  const userToggle = document.getElementById('userMenuToggle');
  const userDropdown = document.getElementById('userMenuDropdown');
  if (userToggle && userDropdown) {
    userToggle.addEventListener('click', e => {
      e.stopPropagation();
      userDropdown.classList.toggle('open');
    });
    document.addEventListener('click', e => {
      if (!userToggle.closest('.user-menu').contains(e.target)) {
        userDropdown.classList.remove('open');
      }
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') userDropdown.classList.remove('open');
    });
  }

  // ── Nav Dropdown (Workflows) ──
  document.querySelectorAll('.nav-dropdown-toggle').forEach(toggle => {
    const dropdown = toggle.closest('.nav-dropdown');
    const menu = dropdown.querySelector('.nav-dropdown-menu');
    if (!menu) return;

    toggle.addEventListener('click', e => {
      e.stopPropagation();
      menu.classList.toggle('open');
    });

    document.addEventListener('click', e => {
      if (!dropdown.contains(e.target)) {
        menu.classList.remove('open');
      }
    });

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') menu.classList.remove('open');
    });
  });

  // ── Copy to Clipboard ──
  window.copyToClipboard = function(text) {
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => {
      // Show brief feedback (optional: could add toast/tooltip here)
      console.log('Copied:', text);
    }).catch(err => {
      console.error('Failed to copy:', err);
      // Fallback for older browsers
      const textarea = document.createElement('textarea');
      textarea.value = text;
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
        console.log('Copied (fallback):', text);
      } catch (e) {
        console.error('Fallback copy failed:', e);
      }
      document.body.removeChild(textarea);
    });
  };

})();
