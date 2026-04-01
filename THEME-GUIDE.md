# Theme Guide

## Quick Start
Copy this folder into any new project. Open `index.html` to see every component. Link `styles.css` from your pages.

```html
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;700&family=IBM+Plex+Mono:wght@400;500&display=swap" rel="stylesheet" />
<link rel="stylesheet" href="styles.css" />
```

## Design Tokens (CSS Custom Properties)

| Variable      | Value     | Usage                          |
|---------------|-----------|--------------------------------|
| `--bg`        | `#0d1117` | Page background (dark)         |
| `--panel`     | `#161c24` | Card/panel backgrounds         |
| `--ink`       | `#ebf1f8` | Primary text (near-white)      |
| `--muted`     | `#98a6b8` | Secondary text (blue-grey)     |
| `--line`      | `#2b3646` | Borders and dividers           |
| `--accent`    | `#2bc9a3` | Primary accent (teal)          |
| `--accent-2`  | `#ffb35c` | Secondary accent (amber)       |
| `--danger`    | `#ff6161` | Destructive actions (red)      |

## Fonts
- **UI text**: `"Inter", sans-serif` (400, 500, 700)
- **Code/data**: `"IBM Plex Mono", monospace` (400, 500) — use class `.mono`

## Page Structure
```
body (flex column)
├── nav.site-nav > .nav-inner
├── header.page-header > .page-header-inner
├── main.page-main (grid, flex:1)
│   ├── section.panel
│   ├── section.panel
│   └── ...
└── footer.site-footer > .footer-inner
```

Max content width: `min(1200px, 96vw)` — applied to `.nav-inner`, `.page-header-inner`, `.page-main`, `.footer-inner`, `.footer-bottom`.

## Components

### Panel (Card)
```html
<section class="panel">
  <div class="panel-head">
    <h2>Title</h2>
    <span>Subtitle</span>
  </div>
  <!-- content here -->
</section>
```

### Buttons
| Class              | Look                          |
|--------------------|-------------------------------|
| `.button`          | Teal filled (primary)         |
| `.button-link`     | Darker teal filled            |
| `.button-ghost`    | Teal outline, transparent bg  |
| `.button-danger`   | Red filled                    |
| `.button-add`      | Primary + gap for plus icon   |
| `.btn-sm`          | Smaller size modifier         |
| `.is-active`       | Active/selected state         |

### Form Grid
```html
<div class="form-grid">
  <label>Field <input type="text" /></label>
  <label>Field <input type="text" /></label>
  <label class="full">Full Width <textarea></textarea></label>
  <div class="form-actions"><button class="button">Save</button></div>
</div>
```
- 2-column grid by default, collapses to 1 column on mobile
- `.full` spans both columns
- `.form-spacer` adds vertical breathing room

### Table
```html
<div class="table-wrap">
  <table>
    <thead><tr><th>Header</th></tr></thead>
    <tbody><tr><td>Cell</td></tr></tbody>
  </table>
</div>
```

### Tabs
```html
<div class="tabs-container">
  <a class="tab-button active" href="#">Active</a>
  <a class="tab-button" href="#">Inactive</a>
</div>
```
- **Subtabs** (pill style): `.subtabs-container` > `.subtab-button`

### Chip Grid
```html
<div class="customer-chips">
  <a class="chip" href="#"><strong>Title</strong><span>Info</span></a>
</div>
```

### Summary Grid (Key-Value)
```html
<div class="vehicle-summary">
  <div class="vehicle-summary-item">
    <span class="vehicle-summary-label">Label</span>
    <strong>Value</strong>
  </div>
</div>
```

### Empty State
```html
<div class="empty"><p>No items yet.</p></div>
```

### Breadcrumbs
```html
<div class="breadcrumb">
  <a href="/">Home</a>
  <span class="breadcrumb-sep">/</span>
  <span>Current</span>
</div>
```

### Split Action (Button + Dropdown)
```html
<div class="split-action">
  <a class="button split-main" href="#">Action</a>
  <button class="button split-toggle">&#9662;</button>
  <div class="split-menu" hidden>
    <a class="split-menu-item" href="#">Option</a>
  </div>
</div>
```

## Utility Classes
| Class          | Purpose                        |
|----------------|--------------------------------|
| `.meta`        | Muted small text               |
| `.mono`        | Monospace font for codes/data  |
| `.subtle-link` | Soft teal underlined link      |
| `.full`        | Span full grid width           |
| `[hidden]`     | Hide element (`display:none`)  |

## Responsive
Single breakpoint at `max-width: 760px`:
- Content width narrows to `min(96vw, 680px)`
- Form grids collapse to 1 column
- Footer collapses to 1 column
- Tables scroll horizontally at 680px min-width
