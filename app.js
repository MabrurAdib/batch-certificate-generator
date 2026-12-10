/* ==========================================================================
   CertForge Studio — Offline-First Batch Certificate & ZIP Generator PWA
   - Safe Versioned Storage + Legacy Migration + IndexedDB Binary Vault
   - Tab 1: Template Manager (PNG/JPG/SVG + Custom .TTF/.OTF Font Loader)
   - Tab 2: Excel/CSV Importer -> Sanitized $column_name Dynamic Variables
   - Tab 3: Plain Form + Drag Canvas + Cover Patch + Single Preview + Batch ZIP
   ========================================================================== */

const META_STORAGE_KEY = 'certforge_pwa_state_v1';
const LEGACY_STORAGE_KEYS = ['certforge_state', 'certforge_v0', 'certificate_generator_data'];
const IDB_NAME = 'certforge_binary_vault_db';
const IDB_STORE = 'templates_media';
const IDB_VERSION = 1;

const BUILTIN_FONTS = [
  { label: 'Great Vibes (Cursive Script)', value: "'Great Vibes', cursive" },
  { label: 'Alex Brush (Calligraphy)', value: "'Alex Brush', cursive" },
  { label: 'Playfair Display (Classic Serif)', value: "'Playfair Display', Georgia, serif" },
  { label: 'Cinzel (Formal Engraved)', value: "'Cinzel', Georgia, serif" },
  { label: 'Lora (Editorial Serif)', value: "'Lora', Georgia, serif" },
  { label: 'Inter (Clean Sans)', value: "'Inter', Arial, sans-serif" },
  { label: 'Georgia (System Serif)', value: "Georgia, serif" },
  { label: 'Times New Roman', value: "'Times New Roman', serif" }
];

let appState = {
  version: 1,
  theme: 'dark',
  activeTemplateId: null,
  templates: [], // { id, name, mimeType, width, height, createdAt, fields: [], patches: [] }
  customFonts: [], // { id, familyName, fileName }
  participants: [], // Array of objects with sanitized keys: { id, name, uni_name, ... }
  columns: [], // ['id', 'name', 'uni_name']
  exportConfig: {
    filenamePattern: '$id_$name',
    format: 'pdf',
    zipName: 'Event_Certificates'
  }
};

// In-memory cache of loaded HTMLImageElement per templateId
const loadedImageCache = new Map();
let activeFieldId = null;
let activePatchId = null;
let renamingTemplateId = null;
let idbInstance = null;

/* ==========================================================================
   1. SAFE STORAGE & INDEXEDDB MEDIA VAULT (ZERO DATA LOSS ON UPDATES)
   ========================================================================== */
function openMediaDB() {
  return new Promise((resolve, reject) => {
    if (idbInstance) return resolve(idbInstance);
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = (e) => {
      idbInstance = e.target.result;
      resolve(idbInstance);
    };
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(key, value) {
  const db = await openMediaDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put({ key, value });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbGet(key) {
  const db = await openMediaDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(key);
    req.onsuccess = () => resolve(req.result ? req.result.value : null);
    req.onerror = () => reject(req.error);
  });
}

async function idbDelete(key) {
  const db = await openMediaDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function loadAndMigrateMetadata() {
  try {
    let raw = localStorage.getItem(META_STORAGE_KEY);
    if (!raw) {
      for (const oldKey of LEGACY_STORAGE_KEYS) {
        const legacyVal = localStorage.getItem(oldKey);
        if (legacyVal && legacyVal.trim().startsWith('{')) {
          raw = legacyVal;
          localStorage.setItem(META_STORAGE_KEY, raw);
          break;
        }
      }
    }

    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        appState = {
          ...appState,
          ...parsed,
          templates: Array.isArray(parsed.templates) ? parsed.templates : [],
          customFonts: Array.isArray(parsed.customFonts) ? parsed.customFonts : [],
          participants: Array.isArray(parsed.participants) ? parsed.participants : [],
          columns: Array.isArray(parsed.columns) ? parsed.columns : [],
          exportConfig: {
            ...appState.exportConfig,
            ...(parsed.exportConfig || {})
          }
        };
      }
    }
  } catch (err) {
    console.warn('Metadata recovery fallback:', err);
  }
}

function saveMetadata() {
  try {
    localStorage.setItem(META_STORAGE_KEY, JSON.stringify(appState));
  } catch (err) {
    showToast('Storage warning: Please export a JSON backup.');
  }
}

function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(window._cfToast);
  window._cfToast = setTimeout(() => el.classList.add('hidden'), 2600);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ==========================================================================
   2. INITIALIZATION & THEME TOGGLE
   ========================================================================== */
document.addEventListener('DOMContentLoaded', async () => {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  loadAndMigrateMetadata();
  applyTheme(appState.theme || 'dark');

  await restoreCustomFontsFromIDB();
  await hydrateAllTemplateImages();

  bindNavigation();
  bindThemeAndBackup();
  bindTemplateManagerEvents();
  bindParticipantEvents();
  bindStudioEvents();

  renderAll();
});

function applyTheme(theme) {
  appState.theme = theme === 'light' ? 'light' : 'dark';
  document.body.classList.toggle('light-theme', appState.theme === 'light');
  document.getElementById('themeToggleBtn').textContent = appState.theme === 'light' ? '🌙' : '☀️';
}

function bindNavigation() {
  document.querySelectorAll('.main-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      document.querySelectorAll('.main-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === target));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${target}`));

      if (target === 'generate') {
        renderStudioTab();
      }
    });
  });
}

function bindThemeAndBackup() {
  document.getElementById('themeToggleBtn').addEventListener('click', () => {
    applyTheme(appState.theme === 'light' ? 'dark' : 'light');
    saveMetadata();
  });

  document.getElementById('backupModalBtn').addEventListener('click', () => {
    document.getElementById('backupModal').classList.remove('hidden');
  });

  document.querySelectorAll('[data-close-modal]').forEach((el) => {
    el.addEventListener('click', () => {
      document.getElementById(el.dataset.closeModal).classList.add('hidden');
    });
  });

  // Full JSON Backup (includes template DataURLs & custom fonts from IndexedDB)
  document.getElementById('exportFullBackupBtn').addEventListener('click', async () => {
    try {
      const mediaDump = {};
      for (const tpl of appState.templates) {
        const dataUrl = await idbGet(`tpl_${tpl.id}`);
        if (dataUrl) mediaDump[`tpl_${tpl.id}`] = dataUrl;
      }
      for (const fnt of appState.customFonts) {
        const fontData = await idbGet(`font_${fnt.id}`);
        if (fontData) mediaDump[`font_${fnt.id}`] = fontData;
      }

      const payload = {
        backupType: 'CertForge_Full_Backup',
        exportedAt: new Date().toISOString(),
        state: appState,
        media: mediaDump
      };

      const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `CertForge_Backup_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Full backup exported!');
    } catch (err) {
      showToast('Failed to export backup.');
    }
  });

  document.getElementById('importFullBackupInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || !parsed.state) throw new Error('Invalid backup format');

      if (parsed.media && typeof parsed.media === 'object') {
        for (const [k, v] of Object.entries(parsed.media)) {
          await idbPut(k, v);
        }
      }

      appState = {
        ...appState,
        ...parsed.state
      };
      saveMetadata();
      applyTheme(appState.theme);
      await restoreCustomFontsFromIDB();
      await hydrateAllTemplateImages();
      renderAll();
      document.getElementById('backupModal').classList.add('hidden');
      showToast('Backup restored safely!');
    } catch (err) {
      showToast('Invalid JSON backup file.');
    }
    e.target.value = '';
  });
}

function renderAll() {
  document.getElementById('templatesCountBadge').textContent = appState.templates.length;
  document.getElementById('participantsCountBadge').textContent = appState.participants.length;
  renderCustomFontsBar();
  renderTemplatesGrid();
  renderParticipantsTab();
  renderStudioTab();
}

/* ==========================================================================
   3. TAB 1: CERTIFICATE TEMPLATES & CUSTOM FONTS
   ========================================================================== */
async function restoreCustomFontsFromIDB() {
  for (const fnt of appState.customFonts) {
    try {
      const dataUrl = await idbGet(`font_${fnt.id}`);
      if (dataUrl) {
        const face = new FontFace(fnt.familyName, `url(${dataUrl})`);
        const loaded = await face.load();
        document.fonts.add(loaded);
      }
    } catch (e) {}
  }
}

async function hydrateAllTemplateImages() {
  for (const tpl of appState.templates) {
    if (!loadedImageCache.has(tpl.id)) {
      const dataUrl = await idbGet(`tpl_${tpl.id}`);
      if (dataUrl) {
        const img = await loadImageFromUrl(dataUrl);
        if (img) loadedImageCache.set(tpl.id, { img, dataUrl });
      }
    }
  }
}

function loadImageFromUrl(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function fileToDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function extractSvgTextFields(svgText, width, height) {
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(svgText, 'image/svg+xml');
    const svgEl = doc.querySelector('svg');
    const viewBox = svgEl ? svgEl.getAttribute('viewBox') : null;
    let vbW = width || 1000;
    let vbH = height || 707;
    if (viewBox) {
      const parts = viewBox.trim().split(/[\s,]+/).map(Number);
      if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
        vbW = parts[2];
        vbH = parts[3];
      }
    }

    const textNodes = Array.from(doc.querySelectorAll('text'));
    if (!textNodes.length) return [];

    return textNodes.map((node, i) => {
      const content = (node.textContent || '').trim();
      const xRaw = parseFloat(node.getAttribute('x') || vbW / 2);
      const yRaw = parseFloat(node.getAttribute('y') || (vbH * (0.3 + i * 0.08)));
      const fontSize = parseFloat(node.getAttribute('font-size') || '28');
      const fill = node.getAttribute('fill') || '#1e293b';
      const anchor = node.getAttribute('text-anchor') || 'middle';
      const align = anchor === 'start' ? 'left' : anchor === 'end' ? 'right' : 'center';

      return {
        id: uid('fld'),
        text: content || `Field ${i + 1}`,
        xPct: Math.min(95, Math.max(5, Number(((xRaw / vbW) * 100).toFixed(1)))),
        yPct: Math.min(95, Math.max(5, Number(((yRaw / vbH) * 100).toFixed(1)))),
        fontSize: Math.max(12, Math.round(fontSize)),
        color: /^#[0-9a-f]{3,8}$/i.test(fill) ? fill : '#1e293b',
        fontFamily: BUILTIN_FONTS[0].value,
        align,
        maxWidthPct: 80
      };
    });
  } catch (e) {
    return [];
  }
}

function bindTemplateManagerEvents() {
  document.getElementById('templateUploadInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    try {
      const dataUrl = await fileToDataURL(file);
      const img = await loadImageFromUrl(dataUrl);
      if (!img) {
        showToast('Could not read certificate image.');
        return;
      }

      const tplId = uid('tpl');
      const cleanName = file.name.replace(/\.[^.]+$/, '');
      const isSvg = file.type === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg');

      let initialFields = [];
      if (isSvg) {
        const svgText = await file.text();
        initialFields = extractSvgTextFields(svgText, img.naturalWidth, img.naturalHeight);
      }

      if (!initialFields.length) {
        initialFields = [
          {
            id: uid('fld'),
            text: '$name',
            xPct: 50,
            yPct: 45,
            fontSize: Math.max(36, Math.round(img.naturalWidth * 0.036)),
            color: '#b8860b',
            fontFamily: BUILTIN_FONTS[0].value,
            align: 'center',
            maxWidthPct: 80
          }
        ];
      }

      await idbPut(`tpl_${tplId}`, dataUrl);
      loadedImageCache.set(tplId, { img, dataUrl });

      const newTpl = {
        id: tplId,
        name: cleanName,
        mimeType: file.type || 'image/png',
        width: img.naturalWidth || 1600,
        height: img.naturalHeight || 1131,
        createdAt: new Date().toLocaleDateString(),
        fields: initialFields,
        patches: []
      };

      appState.templates.unshift(newTpl);
      appState.activeTemplateId = tplId;
      saveMetadata();
      renderAll();
      showToast(`Uploaded "${cleanName}"!`);
    } catch (err) {
      showToast('Error uploading template.');
    }
    e.target.value = '';
  });

  document.getElementById('fontUploadInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const dataUrl = await fileToDataURL(file);
      const familyName = file.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9 _-]/g, '').trim() || 'CustomScriptFont';
      const fontId = uid('fnt');

      const face = new FontFace(familyName, `url(${dataUrl})`);
      const loaded = await face.load();
      document.fonts.add(loaded);

      await idbPut(`font_${fontId}`, dataUrl);
      appState.customFonts.push({ id: fontId, familyName, fileName: file.name });
      saveMetadata();
      renderAll();
      showToast(`Loaded font "${familyName}"!`);
    } catch (err) {
      showToast('Could not load font file. Use .ttf, .otf, or .woff');
    }
    e.target.value = '';
  });

  document.getElementById('renameTemplateForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const tpl = appState.templates.find((t) => t.id === renamingTemplateId);
    const val = document.getElementById('renameTemplateInput').value.trim();
    if (tpl && val) {
      tpl.name = val;
      saveMetadata();
      renderAll();
      showToast('Template renamed!');
    }
    document.getElementById('renameTemplateModal').classList.add('hidden');
    renamingTemplateId = null;
  });
}

function renderCustomFontsBar() {
  const bar = document.getElementById('customFontsBar');
  if (!appState.customFonts.length) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  bar.innerHTML = `<span class="section-label">Custom Fonts:</span>` + appState.customFonts.map((f) => `
    <span class="font-tag">
      ${escapeHtml(f.familyName)}
      <button type="button" style="background:transparent;color:inherit;font-size:11px;" onclick="deleteCustomFont('${escapeHtml(f.id)}')">✕</button>
    </span>
  `).join('');
}

window.deleteCustomFont = async function(fontId) {
  appState.customFonts = appState.customFonts.filter((f) => f.id !== fontId);
  await idbDelete(`font_${fontId}`);
  saveMetadata();
  renderAll();
};

function renderTemplatesGrid() {
  const grid = document.getElementById('templatesGrid');
  const empty = document.getElementById('templatesEmpty');

  if (!appState.templates.length) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }

  empty.classList.add('hidden');
  grid.innerHTML = appState.templates.map((tpl) => {
    const cached = loadedImageCache.get(tpl.id);
    const thumbSrc = cached ? cached.dataUrl : '';
    const isSelected = tpl.id === appState.activeTemplateId;
    return `
      <div class="template-card ${isSelected ? 'selected-tpl' : ''}">
        <img class="template-thumb" src="${thumbSrc}" alt="${escapeHtml(tpl.name)}" />
        <div class="template-card-body">
          <div class="template-card-title">${escapeHtml(tpl.name)}</div>
          <div class="template-card-meta">
            <span>${tpl.width} × ${tpl.height} px</span>
            <span>${(tpl.fields || []).length} field(s)</span>
          </div>
          <div class="btn-row mt-8">
            <button type="button" class="btn-primary btn-sm flex-1" onclick="selectTemplateForStudio('${escapeHtml(tpl.id)}')">Open in Studio</button>
            <button type="button" class="btn-secondary btn-sm" title="Rename" onclick="openRenameTemplate('${escapeHtml(tpl.id)}')">✏️</button>
            <button type="button" class="btn-danger-soft btn-sm" title="Delete" onclick="deleteTemplate('${escapeHtml(tpl.id)}')">🗑️</button>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

window.selectTemplateForStudio = function(tplId) {
  appState.activeTemplateId = tplId;
  saveMetadata();
  document.querySelector('[data-tab="generate"]').click();
};

window.openRenameTemplate = function(tplId) {
  const tpl = appState.templates.find((t) => t.id === tplId);
  if (!tpl) return;
  renamingTemplateId = tplId;
  document.getElementById('renameTemplateInput').value = tpl.name;
  document.getElementById('renameTemplateModal').classList.remove('hidden');
};

window.deleteTemplate = async function(tplId) {
  if (!confirm('Remove this certificate template?')) return;
  appState.templates = appState.templates.filter((t) => t.id !== tplId);
  loadedImageCache.delete(tplId);
  await idbDelete(`tpl_${tplId}`);
  if (appState.activeTemplateId === tplId) {
    appState.activeTemplateId = appState.templates[0]?.id || null;
  }
  saveMetadata();
  renderAll();
  showToast('Template removed.');
};

/* ==========================================================================
   4. TAB 2: EXCEL / CSV ROSTER & DYNAMIC $VARIABLE ENGINE
   ========================================================================== */
function sanitizeColumnName(rawHeader, index) {
  const cleaned = String(rawHeader || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .replace(/^_+|_+$/g, '');
  return cleaned || `col_${index + 1}`;
}

function bindParticipantEvents() {
  document.getElementById('participantExcelInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (!window.XLSX) {
      showToast('Excel parser still loading. Connect online once.');
      return;
    }

    try {
      const buffer = await file.arrayBuffer();
      const wb = XLSX.read(buffer);
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const rawRows = XLSX.utils.sheet_to_json(sheet, { defval: '' });

      if (!rawRows.length) {
        showToast('Excel sheet is empty.');
        return;
      }

      const rawHeaders = Object.keys(rawRows[0]);
      const keyMap = [];
      const seenKeys = new Set();

      rawHeaders.forEach((rawH, idx) => {
        let varKey = sanitizeColumnName(rawH, idx);
        let suffix = 2;
        while (seenKeys.has(varKey)) {
          varKey = `${sanitizeColumnName(rawH, idx)}_${suffix++}`;
        }
        seenKeys.add(varKey);
        keyMap.push({ rawH, varKey });
      });

      const normalizedRows = rawRows
        .map((row) => {
          const obj = {};
          let hasData = false;
          keyMap.forEach(({ rawH, varKey }) => {
            const val = String(row[rawH] ?? '').trim();
            if (val) hasData = true;
            obj[varKey] = val;
          });
          return hasData ? obj : null;
        })
        .filter(Boolean);

      appState.columns = keyMap.map((k) => k.varKey);
      appState.participants = normalizedRows;
      saveMetadata();
      renderAll();
      showToast(`Imported ${normalizedRows.length} participants & ${appState.columns.length} variables!`);
    } catch (err) {
      showToast('Could not read Excel/CSV file.');
    }
    e.target.value = '';
  });

  document.getElementById('loadSampleRosterBtn').addEventListener('click', () => {
    appState.columns = ['id', 'name', 'uni_name', 'event_role'];
    appState.participants = [
      { id: 'N243051', name: 'MD. Mabrur Hossain', uni_name: 'International Islamic University Chittagong', event_role: 'Participant' },
      { id: 'N243018', name: 'Adnan Chowdhury', uni_name: 'University of Chittagong', event_role: 'Debater' },
      { id: 'N243091', name: 'Tasnim Ahmed', uni_name: 'International Islamic University Chittagong', event_role: 'Participant' }
    ];
    saveMetadata();
    renderAll();
    showToast('Loaded sample participant roster!');
  });

  document.getElementById('clearRosterBtn').addEventListener('click', () => {
    if (!appState.participants.length) return;
    if (!confirm('Clear all imported participants?')) return;
    appState.participants = [];
    appState.columns = [];
    saveMetadata();
    renderAll();
    showToast('Participant list cleared.');
  });

  document.getElementById('participantSearchInput').addEventListener('input', renderParticipantsTableOnly);
}

function renderParticipantsTab() {
  const varsBox = document.getElementById('variablesBox');
  const chipsList = document.getElementById('variableChipsList');
  const filterRow = document.getElementById('rosterFilterRow');
  const tableWrap = document.getElementById('participantsTableWrap');
  const empty = document.getElementById('participantsEmpty');

  if (!appState.participants.length || !appState.columns.length) {
    varsBox.classList.add('hidden');
    filterRow.classList.add('hidden');
    tableWrap.classList.add('hidden');
    empty.classList.remove('hidden');
    return;
  }

  empty.classList.add('hidden');
  varsBox.classList.remove('hidden');
  filterRow.classList.remove('hidden');
  tableWrap.classList.remove('hidden');

  document.getElementById('rosterSummaryMeta').textContent = `${appState.participants.length} participants`;
  chipsList.innerHTML = appState.columns.map((col) => `
    <button type="button" class="var-chip" onclick="copyVariableToken('$${escapeHtml(col)}')" title="Click to copy $${escapeHtml(col)}">
      $${escapeHtml(col)}
    </button>
  `).join('');

  renderParticipantsTableOnly();
}

function renderParticipantsTableOnly() {
  const q = document.getElementById('participantSearchInput').value.trim().toLowerCase();
  const thead = document.getElementById('participantsTableHead');
  const tbody = document.getElementById('participantsTableBody');

  thead.innerHTML = `<tr><th style="width:46px;">SL.</th>` +
    appState.columns.map((c) => `<th>$${escapeHtml(c)}</th>`).join('') +
    `</tr>`;

  const filtered = appState.participants.filter((p) => {
    if (!q) return true;
    return appState.columns.some((c) => String(p[c] || '').toLowerCase().includes(q));
  });

  tbody.innerHTML = filtered.slice(0, 200).map((row, idx) => `
    <tr>
      <td>${idx + 1}</td>
      ${appState.columns.map((c) => `<td>${escapeHtml(row[c] || '')}</td>`).join('')}
    </tr>
  `).join('');
}

window.copyVariableToken = function(token) {
  if (navigator.clipboard) {
    navigator.clipboard.writeText(token).catch(() => {});
  }
  showToast(`Copied ${token}`);
};

/* ==========================================================================
   5. TAB 3: CERTIFICATE STUDIO (PLAIN FORM + CANVAS + PATCH + BATCH ZIP)
   ========================================================================== */
function getActiveTemplate() {
  if (!appState.templates.length) return null;
  let tpl = appState.templates.find((t) => t.id === appState.activeTemplateId);
  if (!tpl) {
    tpl = appState.templates[0];
    appState.activeTemplateId = tpl.id;
  }
  tpl.fields = Array.isArray(tpl.fields) ? tpl.fields : [];
  tpl.patches = Array.isArray(tpl.patches) ? tpl.patches : [];
  return tpl;
}

function getSelectedPreviewParticipant() {
  if (!appState.participants.length) {
    const fallback = {};
    appState.columns.forEach((c) => (fallback[c] = `$${c}`));
    if (!fallback.name) fallback.name = 'MD. Mabrur Hossain';
    if (!fallback.id) fallback.id = 'N243051';
    return fallback;
  }
  const idx = parseInt(document.getElementById('previewParticipantSelect').value, 10) || 0;
  return appState.participants[idx] || appState.participants[0];
}

function interpolateVariables(templateStr, participantObj) {
  let out = String(templateStr ?? '');
  if (!participantObj) return out;

  // Sort keys longest-first so $uni_name replaces before $uni
  const keys = Object.keys(participantObj).sort((a, b) => b.length - a.length);
  keys.forEach((key) => {
    const val = String(participantObj[key] ?? '');
    const regex = new RegExp(`\\$${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
    out = out.replace(regex, val);
  });
  return out;
}

function sanitizeFilename(rawName) {
  return String(rawName || 'certificate')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[\/\\:*?"<>|]/g, '')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '') || 'certificate';
}

function bindStudioEvents() {
  document.getElementById('studioTemplateSelect').addEventListener('change', (e) => {
    appState.activeTemplateId = e.target.value;
    activeFieldId = null;
    activePatchId = null;
    saveMetadata();
    renderStudioTab();
  });

  document.getElementById('previewParticipantSelect').addEventListener('change', () => {
    renderLiveCanvas();
    updateFilenameSamplePreview();
  });

  document.getElementById('pickLongestNameBtn').addEventListener('click', () => {
    if (!appState.participants.length) return;
    const nameKey = appState.columns.find((c) => /name/i.test(c)) || appState.columns[1] || appState.columns[0];
    let maxIdx = 0;
    let maxLen = -1;
    appState.participants.forEach((p, idx) => {
      const len = String(p[nameKey] || '').length;
      if (len > maxLen) {
        maxLen = len;
        maxIdx = idx;
      }
    });
    document.getElementById('previewParticipantSelect').value = String(maxIdx);
    renderLiveCanvas();
    updateFilenameSamplePreview();
    showToast(`Selected longest name (${maxLen} chars)`);
  });

  document.getElementById('addTextFieldBtn').addEventListener('click', () => {
    const tpl = getActiveTemplate();
    if (!tpl) return;
    const defaultVar = appState.columns.includes('name')
      ? '$name'
      : (appState.columns[0] ? `$${appState.columns[0]}` : '$name');

    const newField = {
      id: uid('fld'),
      text: defaultVar,
      xPct: 50,
      yPct: Math.min(88, 45 + tpl.fields.length * 7),
      fontSize: Math.max(24, Math.round(tpl.width * 0.026)),
      color: '#1e293b',
      fontFamily: BUILTIN_FONTS[0].value,
      align: 'center',
      maxWidthPct: 80
    };
    tpl.fields.push(newField);
    activeFieldId = newField.id;
    activePatchId = null;
    saveMetadata();
    renderStudioTab();
  });

  document.getElementById('addPatchZoneBtn').addEventListener('click', () => {
    const tpl = getActiveTemplate();
    if (!tpl) return;

    // Auto-sample color near center-above-line (x: 32%, y: 44%) to blend with parchment/paper
    const sampledColor = sampleTemplateColor(tpl, 32, 44);
    const newPatch = {
      id: uid('ptc'),
      xPct: 50,
      yPct: 45,
      wPct: 46,
      hPct: 6.5,
      color: sampledColor
    };
    tpl.patches.push(newPatch);
    activePatchId = newPatch.id;
    activeFieldId = null;
    saveMetadata();
    renderStudioTab();
    showToast('Added Cover Patch — drag or adjust W/H % to cover existing sample text');
  });

  const fnInput = document.getElementById('filenamePatternInput');
  fnInput.value = appState.exportConfig.filenamePattern || '$id_$name';
  fnInput.addEventListener('input', () => {
    appState.exportConfig.filenamePattern = fnInput.value;
    saveMetadata();
    updateFilenameSamplePreview();
  });

  const fmtSelect = document.getElementById('outputFormatSelect');
  fmtSelect.value = appState.exportConfig.format || 'pdf';
  fmtSelect.addEventListener('change', () => {
    appState.exportConfig.format = fmtSelect.value;
    saveMetadata();
    updateFilenameSamplePreview();
  });

  const zipInput = document.getElementById('zipArchiveNameInput');
  zipInput.value = appState.exportConfig.zipName || 'Event_Certificates';
  zipInput.addEventListener('input', () => {
    appState.exportConfig.zipName = zipInput.value;
    saveMetadata();
  });

  // Single Preview Modal triggers
  const openSinglePreviewModal = () => {
    const tpl = getActiveTemplate();
    if (!tpl) return;
    const modalSel = document.getElementById('modalPreviewParticipantSelect');
    const mainSel = document.getElementById('previewParticipantSelect');
    modalSel.innerHTML = mainSel.innerHTML;
    modalSel.value = mainSel.value;
    refreshSinglePreviewModalImage();
    document.getElementById('singlePreviewModal').classList.remove('hidden');
  };

  document.getElementById('openFullPreviewBtn').addEventListener('click', openSinglePreviewModal);
  document.getElementById('previewBeforeBatchBtn').addEventListener('click', openSinglePreviewModal);

  document.getElementById('modalPreviewParticipantSelect').addEventListener('change', (e) => {
    document.getElementById('previewParticipantSelect').value = e.target.value;
    refreshSinglePreviewModalImage();
    renderLiveCanvas();
  });

  document.getElementById('downloadSingleSampleBtn').addEventListener('click', async () => {
    const tpl = getActiveTemplate();
    if (!tpl) return;
    const participant = getSelectedPreviewParticipant();
    const fmt = appState.exportConfig.format || 'pdf';
    const baseName = sanitizeFilename(interpolateVariables(appState.exportConfig.filenamePattern || '$id_$name', participant));
    const blob = await renderCertificateBlob(tpl, participant, fmt);
    triggerDownloadBlob(blob, `${baseName}.${fmt}`);
  });

  document.getElementById('approveAndGenerateBatchBtn').addEventListener('click', () => {
    document.getElementById('singlePreviewModal').classList.add('hidden');
    runBatchZipGeneration();
  });

  document.getElementById('generateBatchZipBtn').addEventListener('click', runBatchZipGeneration);
}

function sampleTemplateColor(tpl, xPct, yPct) {
  try {
    const cached = loadedImageCache.get(tpl.id);
    if (!cached) return '#f5f2e9';
    const tmpCanvas = document.createElement('canvas');
    tmpCanvas.width = tpl.width;
    tmpCanvas.height = tpl.height;
    const ctx = tmpCanvas.getContext('2d');
    ctx.drawImage(cached.img, 0, 0, tpl.width, tpl.height);
    const px = Math.min(tpl.width - 1, Math.max(0, Math.round((xPct / 100) * tpl.width)));
    const py = Math.min(tpl.height - 1, Math.max(0, Math.round((yPct / 100) * tpl.height)));
    const [r, g, b] = ctx.getImageData(px, py, 1, 1).data;
    return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
  } catch (e) {
    return '#f5f2e9';
  }
}

function renderStudioTab() {
  const tplSelect = document.getElementById('studioTemplateSelect');
  const partSelect = document.getElementById('previewParticipantSelect');
  const emptyGuard = document.getElementById('studioEmptyGuard');
  const workspace = document.getElementById('studioWorkspace');

  if (!appState.templates.length) {
    emptyGuard.classList.remove('hidden');
    workspace.classList.add('hidden');
    return;
  }

  emptyGuard.classList.add('hidden');
  workspace.classList.remove('hidden');

  const tpl = getActiveTemplate();
  tplSelect.innerHTML = appState.templates.map((t) =>
    `<option value="${escapeHtml(t.id)}" ${t.id === tpl.id ? 'selected' : ''}>${escapeHtml(t.name)}</option>`
  ).join('');

  const prevIdx = partSelect.value || '0';
  if (appState.participants.length) {
    partSelect.innerHTML = appState.participants.map((p, i) => {
      const labelParts = appState.columns.slice(0, 2).map((c) => p[c]).filter(Boolean);
      return `<option value="${i}">${i + 1}. ${escapeHtml(labelParts.join(' — ') || `Participant ${i + 1}`)}</option>`;
    }).join('');
    if (Number(prevIdx) < appState.participants.length) {
      partSelect.value = prevIdx;
    }
  } else {
    partSelect.innerHTML = `<option value="0">Sample Preview (Import Excel in Tab 2)</option>`;
  }

  document.getElementById('canvasDimensionsPill').textContent = `${tpl.width} × ${tpl.height} px`;

  const miniVarBar = document.getElementById('activeVariablesHelper');
  if (appState.columns.length) {
    miniVarBar.innerHTML = `<span class="muted" style="font-size:11px;">Available Variables:</span>` +
      appState.columns.map((c) => `<button type="button" class="mini-var-btn" onclick="copyVariableToken('$${escapeHtml(c)}')">$${escapeHtml(c)}</button>`).join('');
  } else {
    miniVarBar.innerHTML = `<span class="muted" style="font-size:11.5px;">Tip: Import your Excel participant list in Tab 2 to unlock <code>$id</code>, <code>$name</code>, etc.</span>`;
  }

  renderFieldsFormList();
  renderLiveCanvas();
  updateFilenameSamplePreview();
}

function buildFontOptionsHtml(selectedFont) {
  const customOpts = appState.customFonts.map((f) => ({
    label: `${f.familyName} (Custom)`,
    value: `'${f.familyName}', cursive, sans-serif`
  }));
  const all = [...customOpts, ...BUILTIN_FONTS];
  return all.map((opt) =>
    `<option value="${escapeHtml(opt.value)}" ${opt.value === selectedFont ? 'selected' : ''}>${escapeHtml(opt.label)}</option>`
  ).join('');
}

function renderFieldsFormList() {
  const tpl = getActiveTemplate();
  const container = document.getElementById('fieldsFormList');
  if (!tpl) return;

  const varButtonsHtml = appState.columns.map((c) =>
    `<button type="button" class="mini-var-btn" data-insert-var="$${escapeHtml(c)}">+$${escapeHtml(c)}</button>`
  ).join('');

  const patchesHtml = tpl.patches.map((ptc, idx) => `
    <div class="field-editor-card ${ptc.id === activePatchId ? 'selected-field' : ''}" data-patch-card="${escapeHtml(ptc.id)}">
      <div class="field-card-top">
        <span class="field-type-badge patch">🩹 Cover Patch #${idx + 1}</span>
        <div class="btn-row">
          <button type="button" class="btn-secondary btn-sm" onclick="resamplePatchColor('${escapeHtml(ptc.id)}')" title="Auto-pick background color at left edge of patch">Auto-Match BG</button>
          <button type="button" class="btn-danger-soft btn-sm" onclick="removePatch('${escapeHtml(ptc.id)}')">✕</button>
        </div>
      </div>
      <div class="controls-grid-4">
        <label class="mini-control">
          <span>X (%)</span>
          <input type="number" step="0.5" min="0" max="100" value="${ptc.xPct}" oninput="updatePatchProp('${escapeHtml(ptc.id)}', 'xPct', Number(this.value))" />
        </label>
        <label class="mini-control">
          <span>Y (%)</span>
          <input type="number" step="0.5" min="0" max="100" value="${ptc.yPct}" oninput="updatePatchProp('${escapeHtml(ptc.id)}', 'yPct', Number(this.value))" />
        </label>
        <label class="mini-control">
          <span>Width (%)</span>
          <input type="number" step="0.5" min="1" max="100" value="${ptc.wPct}" oninput="updatePatchProp('${escapeHtml(ptc.id)}', 'wPct', Number(this.value))" />
        </label>
        <label class="mini-control">
          <span>Height (%)</span>
          <input type="number" step="0.5" min="1" max="100" value="${ptc.hPct}" oninput="updatePatchProp('${escapeHtml(ptc.id)}', 'hPct', Number(this.value))" />
        </label>
      </div>
      <div class="controls-grid-3">
        <label class="mini-control">
          <span>Patch Color</span>
          <input type="color" value="${escapeHtml(ptc.color)}" oninput="updatePatchProp('${escapeHtml(ptc.id)}', 'color', this.value)" />
        </label>
      </div>
    </div>
  `).join('');

  const fieldsHtml = tpl.fields.map((fld, idx) => `
    <div class="field-editor-card ${fld.id === activeFieldId ? 'selected-field' : ''}" data-field-card="${escapeHtml(fld.id)}">
      <div class="field-card-top">
        <span class="field-type-badge">Text Block #${idx + 1}</span>
        <button type="button" class="btn-danger-soft btn-sm" onclick="removeTextField('${escapeHtml(fld.id)}')">✕</button>
      </div>

      <textarea
        rows="2"
        class="text-input field-text-area"
        data-field-id="${escapeHtml(fld.id)}"
        placeholder="Type text or variables like $name ($id)"
      >${escapeHtml(fld.text)}</textarea>

      ${varButtonsHtml ? `<div class="quick-insert-row" data-for-field="${escapeHtml(fld.id)}">${varButtonsHtml}</div>` : ''}

      <div class="controls-grid-4">
        <label class="mini-control">
          <span>X (%)</span>
          <input type="number" step="0.5" min="0" max="100" value="${fld.xPct}" oninput="updateFieldProp('${escapeHtml(fld.id)}', 'xPct', Number(this.value))" />
        </label>
        <label class="mini-control">
          <span>Y (%)</span>
          <input type="number" step="0.5" min="0" max="100" value="${fld.yPct}" oninput="updateFieldProp('${escapeHtml(fld.id)}', 'yPct', Number(this.value))" />
        </label>
        <label class="mini-control">
          <span>Font Size</span>
          <input type="number" min="8" max="400" value="${fld.fontSize}" oninput="updateFieldProp('${escapeHtml(fld.id)}', 'fontSize', Number(this.value))" />
        </label>
        <label class="mini-control">
          <span>Color</span>
          <input type="color" value="${escapeHtml(fld.color)}" oninput="updateFieldProp('${escapeHtml(fld.id)}', 'color', this.value)" />
        </label>
      </div>

      <div class="controls-grid-3">
        <label class="mini-control" style="grid-column: span 2;">
          <span>Font Style</span>
          <select onchange="updateFieldProp('${escapeHtml(fld.id)}', 'fontFamily', this.value)">
            ${buildFontOptionsHtml(fld.fontFamily)}
          </select>
        </label>
        <label class="mini-control">
          <span>Align</span>
          <select onchange="updateFieldProp('${escapeHtml(fld.id)}', 'align', this.value)">
            <option value="center" ${fld.align === 'center' ? 'selected' : ''}>Center</option>
            <option value="left" ${fld.align === 'left' ? 'selected' : ''}>Left</option>
            <option value="right" ${fld.align === 'right' ? 'selected' : ''}>Right</option>
          </select>
        </label>
      </div>
    </div>
  `).join('');

  container.innerHTML = patchesHtml + fieldsHtml ||
    `<p class="muted" style="text-align:center; padding:16px;">Tap <strong>+ Add Text / Variable Field</strong> above to place variables on the certificate.</p>`;

  // Bind textarea updates without losing cursor focus
  container.querySelectorAll('.field-text-area').forEach((ta) => {
    ta.addEventListener('focus', () => {
      activeFieldId = ta.dataset.fieldId;
      activePatchId = null;
      renderDragHandles();
    });
    ta.addEventListener('input', () => {
      const f = tpl.fields.find((x) => x.id === ta.dataset.fieldId);
      if (f) {
        f.text = ta.value;
        saveMetadata();
        drawCertificateOnCanvas(document.getElementById('certPreviewCanvas'), tpl, getSelectedPreviewParticipant());
      }
    });
  });

  // Bind +$variable insert chips
  container.querySelectorAll('.quick-insert-row').forEach((row) => {
    const fId = row.dataset.forField;
    row.querySelectorAll('[data-insert-var]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ta = container.querySelector(`.field-text-area[data-field-id="${fId}"]`);
        const f = tpl.fields.find((x) => x.id === fId);
        if (!ta || !f) return;
        const token = btn.dataset.insertVar;
        const start = ta.selectionStart ?? ta.value.length;
        const end = ta.selectionEnd ?? ta.value.length;
        const needsSpace = start > 0 && !/\s$/.test(ta.value.slice(0, start));
        const insertion = (needsSpace ? ' ' : '') + token;
        ta.value = ta.value.slice(0, start) + insertion + ta.value.slice(end);
        f.text = ta.value;
        saveMetadata();
        drawCertificateOnCanvas(document.getElementById('certPreviewCanvas'), tpl, getSelectedPreviewParticipant());
        ta.focus();
      });
    });
  });
}

window.updateFieldProp = function(fieldId, key, val) {
  const tpl = getActiveTemplate();
  if (!tpl) return;
  const f = tpl.fields.find((x) => x.id === fieldId);
  if (!f) return;
  f[key] = val;
  activeFieldId = fieldId;
  activePatchId = null;
  saveMetadata();
  renderLiveCanvas();
};

window.removeTextField = function(fieldId) {
  const tpl = getActiveTemplate();
  if (!tpl) return;
  tpl.fields = tpl.fields.filter((x) => x.id !== fieldId);
  saveMetadata();
  renderStudioTab();
};

window.updatePatchProp = function(patchId, key, val) {
  const tpl = getActiveTemplate();
  if (!tpl) return;
  const p = tpl.patches.find((x) => x.id === patchId);
  if (!p) return;
  p[key] = val;
  activePatchId = patchId;
  activeFieldId = null;
  saveMetadata();
  renderLiveCanvas();
};

window.resamplePatchColor = function(patchId) {
  const tpl = getActiveTemplate();
  if (!tpl) return;
  const p = tpl.patches.find((x) => x.id === patchId);
  if (!p) return;
  const sampleX = Math.max(2, p.xPct - p.wPct / 2 - 2);
  p.color = sampleTemplateColor(tpl, sampleX, p.yPct);
  saveMetadata();
  renderStudioTab();
  showToast('Sampled nearby paper color!');
};

window.removePatch = function(patchId) {
  const tpl = getActiveTemplate();
  if (!tpl) return;
  tpl.patches = tpl.patches.filter((x) => x.id !== patchId);
  saveMetadata();
  renderStudioTab();
};

/* ==========================================================================
   6. CANVAS RENDERING ENGINE & DRAG-AND-DROP HANDLES
   ========================================================================== */
function drawCertificateOnCanvas(canvas, tpl, participant) {
  const cached = loadedImageCache.get(tpl.id);
  if (!cached) return;

  canvas.width = tpl.width;
  canvas.height = tpl.height;
  const ctx = canvas.getContext('2d');

  // 1. Draw base certificate artwork
  ctx.clearRect(0, 0, tpl.width, tpl.height);
  ctx.drawImage(cached.img, 0, 0, tpl.width, tpl.height);

  // 2. Draw cover patches (with soft feathered shadow edge so it blends into parchment)
  (tpl.patches || []).forEach((ptc) => {
    const w = (ptc.wPct / 100) * tpl.width;
    const h = (ptc.hPct / 100) * tpl.height;
    const x = (ptc.xPct / 100) * tpl.width - w / 2;
    const y = (ptc.yPct / 100) * tpl.height - h / 2;

    ctx.save();
    ctx.fillStyle = ptc.color || '#f5f2e9';
    ctx.shadowColor = ptc.color || '#f5f2e9';
    ctx.shadowBlur = Math.max(8, Math.round(tpl.width * 0.008));
    ctx.fillRect(x, y, w, h);
    ctx.restore();
  });

  // 3. Draw dynamic text fields with auto-fit width scaling & multi-line support
  (tpl.fields || []).forEach((fld) => {
    const resolvedText = interpolateVariables(fld.text, participant);
    if (!resolvedText) return;

    const x = (fld.xPct / 100) * tpl.width;
    const y = (fld.yPct / 100) * tpl.height;
    const maxW = ((fld.maxWidthPct || 82) / 100) * tpl.width;

    ctx.save();
    ctx.fillStyle = fld.color || '#1e293b';
    ctx.textAlign = fld.align || 'center';
    ctx.textBaseline = 'middle';

    const lines = resolvedText.split(/\r?\n/);
    let fontSize = fld.fontSize || 36;
    ctx.font = `${fontSize}px ${fld.fontFamily || 'serif'}`;

    // Auto-shrink font size slightly if a single participant's name exceeds maxWidthPct
    const widestLine = Math.max(...lines.map((l) => ctx.measureText(l).width));
    if (widestLine > maxW && widestLine > 0) {
      fontSize = Math.max(12, Math.floor(fontSize * (maxW / widestLine)));
      ctx.font = `${fontSize}px ${fld.fontFamily || 'serif'}`;
    }

    const lineHeight = fontSize * 1.24;
    const startY = y - ((lines.length - 1) * lineHeight) / 2;

    lines.forEach((line, i) => {
      ctx.fillText(line, x, startY + i * lineHeight);
    });
    ctx.restore();
  });
}

function renderLiveCanvas() {
  const tpl = getActiveTemplate();
  if (!tpl) return;
  const canvas = document.getElementById('certPreviewCanvas');
  drawCertificateOnCanvas(canvas, tpl, getSelectedPreviewParticipant());
  renderDragHandles();
}

function renderDragHandles() {
  const tpl = getActiveTemplate();
  const overlay = document.getElementById('canvasOverlayLayer');
  if (!tpl || !overlay) return;

  const patchHandles = (tpl.patches || []).map((ptc, i) => `
    <div
      class="drag-handle-box patch-handle ${ptc.id === activePatchId ? 'active-handle' : ''}"
      data-drag-type="patch"
      data-item-id="${escapeHtml(ptc.id)}"
      style="left:${ptc.xPct}%; top:${ptc.yPct}%; width:${ptc.wPct}%; height:${ptc.hPct}%;"
    >
      <span class="drag-tag-label">🩹 Patch #${i + 1}</span>
    </div>
  `).join('');

  const fieldHandles = (tpl.fields || []).map((fld, i) => `
    <div
      class="drag-handle-box ${fld.id === activeFieldId ? 'active-handle' : ''}"
      data-drag-type="field"
      data-item-id="${escapeHtml(fld.id)}"
      style="left:${fld.xPct}%; top:${fld.yPct}%;"
    >
      <span class="drag-tag-label">#${i + 1} ${escapeHtml((fld.text || '').slice(0, 18))}</span>
    </div>
  `).join('');

  overlay.innerHTML = patchHandles + fieldHandles;

  overlay.querySelectorAll('.drag-handle-box').forEach((handle) => {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);

      const type = handle.dataset.dragType;
      const itemId = handle.dataset.itemId;
      const stageRect = document.getElementById('canvasStage').getBoundingClientRect();

      if (type === 'field') {
        activeFieldId = itemId;
        activePatchId = null;
      } else {
        activePatchId = itemId;
        activeFieldId = null;
      }

      const onMove = (moveEvt) => {
        const xPct = Math.min(98, Math.max(2, Number((((moveEvt.clientX - stageRect.left) / stageRect.width) * 100).toFixed(1))));
        const yPct = Math.min(98, Math.max(2, Number((((moveEvt.clientY - stageRect.top) / stageRect.height) * 100).toFixed(1))));

        if (type === 'field') {
          const f = tpl.fields.find((x) => x.id === itemId);
          if (f) {
            f.xPct = xPct;
            f.yPct = yPct;
          }
        } else {
          const p = tpl.patches.find((x) => x.id === itemId);
          if (p) {
            p.xPct = xPct;
            p.yPct = yPct;
          }
        }

        handle.style.left = `${xPct}%`;
        handle.style.top = `${yPct}%`;
        drawCertificateOnCanvas(document.getElementById('certPreviewCanvas'), tpl, getSelectedPreviewParticipant());
      };

      const onUp = () => {
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
        saveMetadata();
        renderFieldsFormList();
        renderDragHandles();
      };

      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
    });
  });
}

function updateFilenameSamplePreview() {
  const pattern = document.getElementById('filenamePatternInput').value || '$id_$name';
  const fmt = document.getElementById('outputFormatSelect').value || 'pdf';
  const sampleParticipant = getSelectedPreviewParticipant();
  const sampleFile = sanitizeFilename(interpolateVariables(pattern, sampleParticipant)) + '.' + fmt;
  document.getElementById('filenameSamplePreview').innerHTML = `Sample output: <code>${escapeHtml(sampleFile)}</code>`;
}

function refreshSinglePreviewModalImage() {
  const tpl = getActiveTemplate();
  if (!tpl) return;
  const participant = getSelectedPreviewParticipant();
  const offCanvas = document.createElement('canvas');
  drawCertificateOnCanvas(offCanvas, tpl, participant);
  document.getElementById('modalPreviewImage').src = offCanvas.toDataURL('image/png');
}

/* ==========================================================================
   7. BATCH PDF / PNG / JPG RENDERING & ZIP PACKAGING
   ========================================================================== */
function canvasToBlob(canvas, mimeType, quality = 0.94) {
  return new Promise((resolve) => canvas.toBlob(resolve, mimeType, quality));
}

async function renderCertificateBlob(tpl, participant, format) {
  const offCanvas = document.createElement('canvas');
  drawCertificateOnCanvas(offCanvas, tpl, participant);

  if (format === 'png') {
    return await canvasToBlob(offCanvas, 'image/png');
  }

  if (format === 'jpg') {
    return await canvasToBlob(offCanvas, 'image/jpeg', 0.94);
  }

  // PDF generation via jsPDF matching exact certificate aspect ratio
  const { jsPDF } = window.jspdf;
  const isLandscape = tpl.width >= tpl.height;
  const pdf = new jsPDF({
    orientation: isLandscape ? 'landscape' : 'portrait',
    unit: 'px',
    format: [tpl.width, tpl.height],
    compress: true
  });

  const imgData = offCanvas.toDataURL('image/jpeg', 0.95);
  pdf.addImage(imgData, 'JPEG', 0, 0, tpl.width, tpl.height, undefined, 'FAST');
  return pdf.output('blob');
}

function triggerDownloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function runBatchZipGeneration() {
  const tpl = getActiveTemplate();
  if (!tpl) {
    showToast('Select or upload a certificate template first.');
    return;
  }
  if (!appState.participants.length) {
    showToast('Import an Excel participant list in Tab 2 first.');
    return;
  }
  if (!window.JSZip || (appState.exportConfig.format === 'pdf' && !window.jspdf)) {
    showToast('PDF/ZIP libraries still loading. Connect online once.');
    return;
  }

  const total = appState.participants.length;
  const format = appState.exportConfig.format || 'pdf';
  const pattern = appState.exportConfig.filenamePattern || '$id_$name';
  const zipBaseName = sanitizeFilename(appState.exportConfig.zipName || 'Event_Certificates');

  const progressWrap = document.getElementById('batchProgressWrap');
  const progressLabel = document.getElementById('batchProgressLabel');
  const progressPercent = document.getElementById('batchProgressPercent');
  const progressFill = document.getElementById('batchProgressFill');
  const genBtn = document.getElementById('generateBatchZipBtn');

  genBtn.disabled = true;
  progressWrap.classList.remove('hidden');

  try {
    const zip = new JSZip();
    const usedNames = new Map();

    for (let i = 0; i < total; i++) {
      const participant = appState.participants[i];
      let baseName = sanitizeFilename(interpolateVariables(pattern, participant));

      // Prevent duplicate filename collisions inside the ZIP
      const seenCount = usedNames.get(baseName.toLowerCase()) || 0;
      usedNames.set(baseName.toLowerCase(), seenCount + 1);
      if (seenCount > 0) {
        baseName = `${baseName}_${seenCount + 1}`;
      }

      const fileBlob = await renderCertificateBlob(tpl, participant, format);
      zip.file(`${baseName}.${format}`, fileBlob);

      const pct = Math.round(((i + 1) / total) * 100);
      progressLabel.textContent = `Generating ${i + 1} / ${total} (${baseName}.${format})`;
      progressPercent.textContent = `${pct}%`;
      progressFill.style.width = `${pct}%`;

      // Yield to UI thread every 3 certificates so mobile browsers stay smooth
      if ((i + 1) % 3 === 0) {
        await new Promise((r) => setTimeout(r, 15));
      }
    }

    progressLabel.textContent = 'Compressing into ZIP archive...';
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    triggerDownloadBlob(zipBlob, `${zipBaseName}.zip`);
    showToast(`Downloaded ${zipBaseName}.zip (${total} files)!`);
  } catch (err) {
    console.error(err);
    showToast('Error during batch generation.');
  } finally {
    genBtn.disabled = false;
    setTimeout(() => progressWrap.classList.add('hidden'), 2500);
  }
}
