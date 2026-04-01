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

})();
