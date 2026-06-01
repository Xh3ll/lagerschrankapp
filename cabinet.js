'use strict';

(function () {
  const COLS      = 5;
  const ROWS      = 60;
  const CELL_SIZE = 36;
  const GAP       = 2;
  const MIN_ZOOM  = 0.5;
  const MAX_ZOOM  = 4.0;
  const ZOOM_STEP = 0.25;
  const LOCAL_ZOOM_KEY = 'cabinet_zoom';
  const GROUP_ZOOM_KEY = 'cabinet_zoom_group';

  const DEFAULT_DATA = {
    types: {},
    cabinets: [
      { id: 1, name: 'Schrank 1', items: [], nextItemId: 1, zoom: 2, groupId: null },
    ],
    groups: [],
    nextGroupId: 1,
  };

  let cabinetStore    = JSON.parse(JSON.stringify(DEFAULT_DATA));
  let activeCabinetId = 1;
  let activeGroupId   = null;
  let nextCabinetId   = 2;
  let dragState       = null;
  let paletteRotation = {};

  let minimizedGroups = new Set(
    JSON.parse(localStorage.getItem('cab_minimized_groups') || '[]')
  );

  // ── Helpers ────────────────────────────────────────────────────────────────

  function esc(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function types() { return cabinetStore.types || {}; }

  // ── Persistence ────────────────────────────────────────────────────────────

  async function loadCabinetData() {
    try {
      const stored = await window.electronAPI.loadData();
      if (stored && stored.cabinets) {
        cabinetStore = stored;
      } else {
        cabinetStore = JSON.parse(JSON.stringify(DEFAULT_DATA));
      }
    } catch {
      cabinetStore = JSON.parse(JSON.stringify(DEFAULT_DATA));
    }
    normalizeCabinetStore();
  }

  function saveCabinetData() {
    window.electronAPI.saveData(cabinetStore).catch(() => {});
  }

  // ── Normalization ──────────────────────────────────────────────────────────

  function normalizeCabinetStore() {
    if (!cabinetStore.types)       cabinetStore.types       = {};
    if (!cabinetStore.cabinets?.length) {
      cabinetStore.cabinets = JSON.parse(JSON.stringify(DEFAULT_DATA.cabinets));
    }
    if (!cabinetStore.groups)      cabinetStore.groups      = [];
    if (!cabinetStore.nextGroupId) cabinetStore.nextGroupId = 1;

    for (const cab of cabinetStore.cabinets) {
      if (!cab.items)                cab.items      = [];
      if (!cab.zoom)                 cab.zoom       = 2;
      if (!cab.cols)                 cab.cols       = COLS;
      if (!cab.rows)                 cab.rows       = ROWS;
      if (cab.groupId === undefined) cab.groupId    = null;
      if (!cab.nextItemId) {
        const ids = cab.items.map(i => i.id);
        cab.nextItemId = ids.length ? Math.max(...ids) + 1 : 1;
      }
    }

    const validIds = cabinetStore.cabinets.map(c => c.id);
    if (!validIds.includes(activeCabinetId)) activeCabinetId = cabinetStore.cabinets[0].id;
    nextCabinetId = Math.max(...validIds) + 1;
  }

  // ── Cabinet / Zoom Helpers ─────────────────────────────────────────────────

  function activeCabinet() {
    return (cabinetStore.cabinets || []).find(c => c.id === activeCabinetId)
      || cabinetStore.cabinets[0];
  }

  function cabinetById(id) {
    return (cabinetStore.cabinets || []).find(c => c.id === id);
  }

  function getLocalZoomFor(cabId) {
    const v = localStorage.getItem(`${LOCAL_ZOOM_KEY}_${cabId}`);
    return v !== null ? parseFloat(v) : 2;
  }

  function getLocalZoom()    { return getLocalZoomFor(activeCabinetId); }
  function setLocalZoom(z)   { localStorage.setItem(`${LOCAL_ZOOM_KEY}_${activeCabinetId}`, String(z)); }

  function getGroupZoom(gid) {
    const v = localStorage.getItem(`${GROUP_ZOOM_KEY}_${gid}`);
    return v !== null ? parseFloat(v) : 2;
  }
  function setGroupZoom(gid, z) { localStorage.setItem(`${GROUP_ZOOM_KEY}_${gid}`, String(z)); }

  function effectiveSizesFor(cabId) {
    let zoom;
    if (activeGroupId !== null) {
      const cab = cabinetById(cabId);
      zoom = (cab && cab.groupId === activeGroupId) ? getGroupZoom(activeGroupId) : getLocalZoomFor(cabId);
    } else {
      zoom = getLocalZoomFor(cabId);
    }
    const cell = Math.round(CELL_SIZE * zoom);
    const gap  = Math.max(1, Math.round(GAP * zoom));
    return { cell, gap, step: cell + gap, zoom };
  }

  // ── Collision & Item CRUD ──────────────────────────────────────────────────

  function canPlaceIn(cabId, col, row, w, h, excludeId = null) {
    const cab = cabinetById(cabId);
    if (!cab) return false;
    if (col < 0 || row < 0 || col + w > cab.cols || row + h > cab.rows) return false;
    return !(cab.items || []).some(item => {
      if (item.id === excludeId) return false;
      const t = types()[item.type];
      if (!t) return false;
      const iw = item.rotated ? t.h : t.w;
      const ih = item.rotated ? t.w : t.h;
      return col < item.col + iw && col + w > item.col &&
             row < item.row + ih && row + h > item.row;
    });
  }

  function placeItem(cabId, type, col, row, label, rotated) {
    const cab = cabinetById(cabId);
    if (!cab) return;
    const t = types()[type];
    if (!t) return;
    const w = rotated ? t.h : t.w;
    const h = rotated ? t.w : t.h;
    if (!canPlaceIn(cabId, col, row, w, h)) return;
    cab.items.push({ id: cab.nextItemId++, type, label: label || '', col, row, rotated: !!rotated });
    saveCabinetData();
    renderCabinet();
  }

  function moveItemIn(cabId, id, col, row) {
    const cab  = cabinetById(cabId);
    if (!cab) return;
    const item = (cab.items || []).find(i => i.id === id);
    if (!item) return;
    const t = types()[item.type];
    if (!t) return;
    const w = item.rotated ? t.h : t.w;
    const h = item.rotated ? t.w : t.h;
    if (!canPlaceIn(cabId, col, row, w, h, id)) return;
    item.col = col;
    item.row = row;
    saveCabinetData();
    renderCabinet();
  }

  function removeItemIn(cabId, id) {
    const cab = cabinetById(cabId);
    if (!cab) return;
    cab.items = (cab.items || []).filter(i => i.id !== id);
    saveCabinetData();
    renderCabinet();
  }

  async function editLabel(cabId, id) {
    const cab  = cabinetById(cabId);
    const item = (cab?.items || []).find(i => i.id === id);
    if (!item) return;
    const label = await window.showPrompt('Label:', item.label || '');
    if (label === null) return;
    item.label = label.trim();
    saveCabinetData();
    renderCabinet();
  }

  async function rotateItem(cabId, id) {
    const cab  = cabinetById(cabId);
    const item = (cab?.items || []).find(i => i.id === id);
    if (!item) return;
    const t = types()[item.type];
    if (!t || t.w === t.h) return;
    const newRotated = !item.rotated;
    const w = newRotated ? t.h : t.w;
    const h = newRotated ? t.w : t.h;
    if (!canPlaceIn(cabId, item.col, item.row, w, h, id)) { window.showAlert('Kein Platz zum Drehen.'); return; }
    item.rotated = newRotated;
    saveCabinetData();
    renderCabinet();
  }

  // ── Context Menu ───────────────────────────────────────────────────────────

  function showContextMenu(x, y, options) {
    document.getElementById('cab-context-menu')?.remove();
    const menu = document.createElement('div');
    menu.id        = 'cab-context-menu';
    menu.className = 'cab-context-menu';
    menu.style.left = x + 'px';
    menu.style.top  = y + 'px';

    const dismiss = (e) => {
      if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('click', dismiss); }
    };

    for (const opt of options) {
      if (opt.separator) {
        const sep = document.createElement('div');
        sep.className = 'cab-context-sep';
        menu.appendChild(sep);
        continue;
      }
      if (opt.colorPicker !== undefined) {
        const label = document.createElement('label');
        label.className = 'cab-context-item';
        label.style.cssText = 'cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:8px;';
        const span = document.createElement('span');
        span.textContent = opt.label;
        const inp = document.createElement('input');
        inp.type  = 'color';
        inp.value = opt.colorPicker;
        inp.style.cssText = 'width:18px;height:18px;padding:0;border:1px solid var(--border);border-radius:3px;cursor:pointer;flex-shrink:0;';
        label.appendChild(span);
        label.appendChild(inp);
        inp.addEventListener('change', () => {
          menu.remove(); document.removeEventListener('click', dismiss); opt.action(inp.value);
        });
        menu.appendChild(label);
      } else {
        const el = document.createElement('div');
        el.className   = 'cab-context-item';
        el.textContent = opt.label;
        el.addEventListener('click', () => { menu.remove(); document.removeEventListener('click', dismiss); opt.action(); });
        menu.appendChild(el);
      }
    }

    document.body.appendChild(menu);
    setTimeout(() => document.addEventListener('click', dismiss), 0);
  }

  function clearPreview() {
    document.querySelectorAll('.drop-ok, .drop-bad').forEach(c => c.classList.remove('drop-ok', 'drop-bad'));
  }

  // ── Drag & Drop ────────────────────────────────────────────────────────────

  function createGhost(label, color, width, height) {
    const ghost = document.createElement('div');
    ghost.style.cssText = `position:fixed;pointer-events:none;z-index:9999;opacity:0.8;
      border-radius:3px;box-shadow:0 4px 14px rgba(0,0,0,.45);background:${color};
      color:#fff;font-weight:600;font-size:11px;text-shadow:0 1px 2px rgba(0,0,0,.5);
      overflow:hidden;white-space:nowrap;text-overflow:ellipsis;padding:2px 5px;
      box-sizing:border-box;display:flex;align-items:center;justify-content:center;
      width:${width}px;height:${height}px;`;
    ghost.textContent = label;
    return ghost;
  }

  function positionGhost(ghost, cx, cy) {
    ghost.style.left = (cx + 12) + 'px';
    ghost.style.top  = (cy + 12) + 'px';
  }

  function getGridUnderCursor(cx, cy) {
    if (dragState?.ghostEl) dragState.ghostEl.style.visibility = 'hidden';
    const el = document.elementFromPoint(cx, cy);
    if (dragState?.ghostEl) dragState.ghostEl.style.visibility = '';
    if (!el) return null;
    const gridEl = el.closest('.cab-grid');
    if (!gridEl) return null;
    const cabId = parseInt(gridEl.dataset.cabId, 10);
    return { gridEl, cabId: isNaN(cabId) ? activeCabinetId : cabId };
  }

  function onPointerMove(e) {
    if (!dragState) return;
    positionGhost(dragState.ghostEl, e.clientX, e.clientY);
    const hit = getGridUnderCursor(e.clientX, e.clientY);
    clearPreview();

    if (hit) {
      const { gridEl, cabId } = hit;
      activeCabinetId = cabId;
      const { step } = effectiveSizesFor(cabId);
      const rect = gridEl.getBoundingClientRect();
      const col  = Math.floor((e.clientX - rect.left) / step);
      const row  = Math.floor((e.clientY - rect.top)  / step);
      const pc   = col - dragState.offsetCol;
      const pr   = row - dragState.offsetRow;
      const excl = (dragState.source === 'placed' && dragState.cabinetId === cabId) ? dragState.itemId : null;
      const ok   = canPlaceIn(cabId, pc, pr, dragState.w, dragState.h, excl);
      for (let dc = 0; dc < dragState.w; dc++) {
        for (let dr = 0; dr < dragState.h; dr++) {
          const cell = gridEl.querySelector(`.cab-cell[data-col="${pc+dc}"][data-row="${pr+dr}"]`);
          if (cell) cell.classList.add(ok ? 'drop-ok' : 'drop-bad');
        }
      }
    }

    const trash = document.getElementById('cabinet-trash-zone');
    if (trash && dragState.source === 'placed') {
      const tr   = trash.getBoundingClientRect();
      const over = e.clientX >= tr.left && e.clientX <= tr.right && e.clientY >= tr.top && e.clientY <= tr.bottom;
      trash.classList.toggle('drag-over', over);
    }
  }

  function onPointerUp(e) {
    if (!dragState || e.button !== 0) return;
    const hit = getGridUnderCursor(e.clientX, e.clientY);

    if (hit) {
      const { gridEl, cabId } = hit;
      const { step } = effectiveSizesFor(cabId);
      const rect = gridEl.getBoundingClientRect();
      const col  = Math.floor((e.clientX - rect.left) / step);
      const row  = Math.floor((e.clientY - rect.top)  / step);
      const pc   = col - dragState.offsetCol;
      const pr   = row - dragState.offsetRow;
      if (dragState.source === 'palette') {
        const lbl = (document.getElementById('cabinet-label-input')?.value || '').trim();
        placeItem(cabId, dragState.type, pc, pr, lbl, dragState.rotated);
        const inp = document.getElementById('cabinet-label-input');
        if (inp) inp.value = '';
      } else if (dragState.source === 'placed') {
        moveItemIn(cabId, dragState.itemId, pc, pr);
      }
    } else if (dragState.source === 'placed') {
      const trash = document.getElementById('cabinet-trash-zone');
      if (trash) {
        const tr = trash.getBoundingClientRect();
        if (e.clientX >= tr.left && e.clientX <= tr.right && e.clientY >= tr.top && e.clientY <= tr.bottom) {
          removeItemIn(dragState.cabinetId ?? activeCabinetId, dragState.itemId);
        }
      }
    }
    endDrag();
  }

  function endDrag() {
    if (!dragState) return;
    clearPreview();
    dragState.ghostEl?.remove();
    dragState.sourceEl?.classList.remove('dragging');
    dragState = null;
    const trash = document.getElementById('cabinet-trash-zone');
    if (trash) trash.classList.remove('drag-active', 'drag-over');
  }

  // ── Groups ─────────────────────────────────────────────────────────────────

  async function addGroup() {
    const name = await window.showPrompt('Name der neuen Gruppe:', `Gruppe ${(cabinetStore.groups?.length || 0) + 1}`);
    if (!name?.trim()) return;
    if (!cabinetStore.groups)      cabinetStore.groups      = [];
    if (!cabinetStore.nextGroupId) cabinetStore.nextGroupId = 1;
    cabinetStore.groups.push({ id: cabinetStore.nextGroupId++, name: name.trim() });
    saveCabinetData();
    renderCabinetTabs();
  }

  async function renameGroup(id) {
    const group = (cabinetStore.groups || []).find(g => g.id === id);
    if (!group) return;
    const name = await window.showPrompt('Neuer Name:', group.name);
    if (!name?.trim()) return;
    group.name = name.trim();
    saveCabinetData();
    renderCabinetTabs();
    if (activeGroupId === id) renderCabinet();
  }

  async function deleteGroup(id) {
    const group = (cabinetStore.groups || []).find(g => g.id === id);
    if (!group) return;
    const ok = await window.showConfirm(`Gruppe "${group.name}" löschen? Die Schränke bleiben erhalten.`, true);
    if (!ok) return;
    for (const cab of cabinetStore.cabinets) { if (cab.groupId === id) cab.groupId = null; }
    cabinetStore.groups = (cabinetStore.groups || []).filter(g => g.id !== id);
    if (activeGroupId === id) activeGroupId = null;
    saveCabinetData();
    renderCabinetTabs();
    renderCabinet();
  }

  function toggleGroupMinimized(groupId) {
    if (minimizedGroups.has(groupId)) minimizedGroups.delete(groupId);
    else minimizedGroups.add(groupId);
    localStorage.setItem('cab_minimized_groups', JSON.stringify([...minimizedGroups]));
    renderCabinetTabs();
  }

  function assignCabinetToGroup(cabinetId, groupId) {
    const cab = cabinetById(cabinetId);
    if (!cab) return;
    cab.groupId = groupId;
    saveCabinetData();
    renderCabinetTabs();
    renderCabinet();
  }

  function switchToGroup(groupId) {
    activeGroupId   = groupId;
    const firstCab  = (cabinetStore.cabinets || []).find(c => c.groupId === groupId);
    if (firstCab) activeCabinetId = firstCab.id;
    paletteRotation = {};
    renderCabinetTabs();
    renderPalette();
    renderCabinet();
  }

  // ── Cabinet Management ─────────────────────────────────────────────────────

  function makeCabinetTab(cab, grouped) {
    const isActive = cab.id === activeCabinetId && activeGroupId === null;
    const btn = document.createElement('button');
    btn.className   = 'cabinet-tab' + (grouped ? ' cabinet-tab-grouped' : '') + (isActive ? ' active' : '');
    btn.textContent = cab.name;
    btn.addEventListener('click', () => { activeGroupId = null; switchCabinet(cab.id); });
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const items = [
        { label: '✏ Umbenennen',   action: () => renameCabinet(cab.id) },
        { label: '⤢ Größe ändern', action: () => resizeCabinet(cab.id) },
        { label: '✕ Löschen',      action: () => deleteCabinet(cab.id) },
      ];
      const groups = cabinetStore.groups || [];
      if (groups.length > 0) {
        items.push({ separator: true });
        for (const g of groups) {
          const inGroup = cab.groupId === g.id;
          items.push({ label: (inGroup ? '✓ ' : '  ') + g.name, action: () => assignCabinetToGroup(cab.id, inGroup ? null : g.id) });
        }
        if (cab.groupId !== null) items.push({ label: '  Keine Gruppe', action: () => assignCabinetToGroup(cab.id, null) });
      }
      showContextMenu(e.clientX, e.clientY, items);
    });
    return btn;
  }

  function renderCabinetTabs() {
    const bar = document.getElementById('cabinet-tab-bar');
    if (!bar) return;
    bar.innerHTML = '';

    const cabs   = cabinetStore.cabinets || [];
    const groups = cabinetStore.groups   || [];

    const row1 = document.createElement('div');
    row1.className = 'cab-tab-row';
    for (const cab of cabs.filter(c => !c.groupId)) row1.appendChild(makeCabinetTab(cab, false));
    const addCabBtn = document.createElement('button');
    addCabBtn.className   = 'cabinet-tab-add';
    addCabBtn.textContent = '+ Schrank';
    addCabBtn.addEventListener('click', addCabinet);
    row1.appendChild(addCabBtn);
    bar.appendChild(row1);

    {
      const row2 = document.createElement('div');
      row2.className = 'cab-tab-row cab-tab-row--groups';
      for (const group of groups) {
        const isMin = minimizedGroups.has(group.id);
        const groupBtn = document.createElement('button');
        groupBtn.className   = 'cabinet-tab cabinet-group-tab' + (activeGroupId === group.id ? ' active' : '') + (isMin ? ' minimized' : '');
        groupBtn.textContent = (isMin ? '▸ ' : '▾ ') + group.name;
        groupBtn.addEventListener('click', () => {
          if (minimizedGroups.has(group.id)) toggleGroupMinimized(group.id);
          else switchToGroup(group.id);
        });
        groupBtn.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          showContextMenu(e.clientX, e.clientY, [
            { label: '✏ Umbenennen',                          action: () => renameGroup(group.id)          },
            { label: isMin ? '▾ Maximieren' : '▸ Minimieren', action: () => toggleGroupMinimized(group.id) },
            { label: '✕ Löschen',                             action: () => deleteGroup(group.id)          },
          ]);
        });
        row2.appendChild(groupBtn);
        if (!isMin) {
          for (const cab of cabs.filter(c => c.groupId === group.id)) row2.appendChild(makeCabinetTab(cab, true));
        }
      }
      const addGrpBtn = document.createElement('button');
      addGrpBtn.className   = 'cabinet-tab-add';
      addGrpBtn.textContent = '+ Gruppe';
      addGrpBtn.addEventListener('click', addGroup);
      row2.appendChild(addGrpBtn);
      bar.appendChild(row2);
    }
  }

  function switchCabinet(id) {
    activeGroupId   = null;
    activeCabinetId = id;
    paletteRotation = {};
    renderCabinetTabs();
    renderPalette();
    renderCabinet();
  }

  async function addCabinet() {
    const name = await window.showPrompt('Name des neuen Schranks:', `Schrank ${cabinetStore.cabinets.length + 1}`);
    if (!name?.trim()) return;
    const colsStr = await window.showPrompt('Breite in Spalten (1–20):', String(COLS));
    if (colsStr === null) return;
    const rowsStr = await window.showPrompt('Höhe in Reihen (1–200):', String(ROWS));
    if (rowsStr === null) return;
    const cols = Math.max(1, Math.min(20,  parseInt(colsStr) || COLS));
    const rows = Math.max(1, Math.min(200, parseInt(rowsStr) || ROWS));
    const newCab = { id: nextCabinetId++, name: name.trim(), cols, rows, items: [], nextItemId: 1, zoom: 1, groupId: null };
    cabinetStore.cabinets.push(newCab);
    saveCabinetData();
    switchCabinet(newCab.id);
  }

  async function resizeCabinet(id) {
    const cab = cabinetById(id);
    if (!cab) return;
    const colsStr = await window.showPrompt('Breite in Spalten (1–20):', String(cab.cols || COLS));
    if (colsStr === null) return;
    const rowsStr = await window.showPrompt('Höhe in Reihen (1–200):', String(cab.rows || ROWS));
    if (rowsStr === null) return;
    cab.cols = Math.max(1, Math.min(20,  parseInt(colsStr) || (cab.cols || COLS)));
    cab.rows = Math.max(1, Math.min(200, parseInt(rowsStr) || (cab.rows || ROWS)));
    saveCabinetData();
    renderCabinet();
  }

  async function renameCabinet(id) {
    const cab = cabinetById(id);
    if (!cab) return;
    const name = await window.showPrompt('Neuer Name:', cab.name);
    if (!name?.trim()) return;
    cab.name = name.trim();
    saveCabinetData();
    renderCabinetTabs();
  }

  async function deleteCabinet(id) {
    if ((cabinetStore.cabinets || []).length <= 1) { window.showAlert('Mindestens ein Schrank muss vorhanden sein.'); return; }
    const cab = cabinetStore.cabinets.find(c => c.id === id);
    const ok = await window.showConfirm(`Schrank "${cab?.name || ''}" und alle seine Items löschen?`, true);
    if (!ok) return;
    cabinetStore.cabinets = cabinetStore.cabinets.filter(c => c.id !== id);
    if (activeCabinetId === id) { activeCabinetId = cabinetStore.cabinets[0].id; paletteRotation = {}; }
    if (activeGroupId !== null && !cabinetStore.cabinets.some(c => c.groupId === activeGroupId)) activeGroupId = null;
    saveCabinetData();
    renderCabinetTabs();
    renderPalette();
    renderCabinet();
  }

  // ── Zoom ───────────────────────────────────────────────────────────────────

  function renderZoomControl() {
    const zoom = activeGroupId !== null ? getGroupZoom(activeGroupId) : getLocalZoom();
    const el   = document.getElementById('cabinet-zoom-val');
    if (el) el.textContent = Math.round(zoom * 100) + '%';
    const btnM = document.querySelector('.zoom-btn[data-dir="-"]');
    const btnP = document.querySelector('.zoom-btn[data-dir="+"]');
    if (btnM) btnM.disabled = zoom <= MIN_ZOOM;
    if (btnP) btnP.disabled = zoom >= MAX_ZOOM;
  }

  function zoomCabinet(delta) {
    if (activeGroupId !== null) {
      const cur  = getGroupZoom(activeGroupId);
      const next = Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cur + delta)) / ZOOM_STEP) * ZOOM_STEP;
      if (next === cur) return;
      setGroupZoom(activeGroupId, next);
    } else {
      const cur  = getLocalZoom();
      const next = Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cur + delta)) / ZOOM_STEP) * ZOOM_STEP;
      if (next === cur) return;
      setLocalZoom(next);
    }
    renderZoomControl();
    renderCabinet();
  }

  // ── Custom Types ───────────────────────────────────────────────────────────

  async function addCustomType() {
    const name = await window.showPrompt('Name des Item-Typs:');
    if (!name?.trim()) return;
    const wStr = await window.showPrompt('Breite in Kästchen (1–5):', '1');
    if (wStr === null) return;
    const hStr = await window.showPrompt('Höhe in Kästchen (1–10):', '1');
    if (hStr === null) return;
    const w   = Math.max(1, Math.min(5,  parseInt(wStr) || 1));
    const h   = Math.max(1, Math.min(10, parseInt(hStr) || 1));
    const key = name.trim().toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '') || ('type_' + Date.now());
    const hue = Math.floor(Math.random() * 360);
    cabinetStore.types[key] = { label: name.trim(), w, h, color: `hsl(${hue},55%,42%)` };
    saveCabinetData();
    renderPalette();
  }

  function removeCustomType(key) {
    delete cabinetStore.types[key];
    saveCabinetData();
    renderPalette();
  }

  // ── Palette ────────────────────────────────────────────────────────────────

  function renderPalette() {
    const palette = document.getElementById('cabinet-palette');
    if (!palette) return;
    palette.innerHTML = '';

    const typeEntries = Object.entries(types());
    if (typeEntries.length === 0) {
      const hint = document.createElement('div');
      hint.className   = 'palette-empty-hint';
      hint.textContent = 'Noch keine Typen. Klicke auf „+ Typ".';
      palette.appendChild(hint);
      return;
    }

    for (const [key, t] of typeEntries) {
      const rotated   = !!paletteRotation[key];
      const dispW     = rotated ? t.h : t.w;
      const dispH     = rotated ? t.w : t.h;
      const canRotate = t.w !== t.h;
      const el = document.createElement('div');
      el.className    = 'palette-item' + (rotated ? ' rotated' : '');
      el.dataset.type = key;

      let inner = `<span class="palette-swatch" style="background:${t.color}"></span>`
                + `<span class="palette-name">${esc(t.label)}</span>`
                + `<span class="palette-size">${dispW}&#215;${dispH}</span>`;
      if (canRotate) inner += `<button class="palette-rotate${rotated ? ' active' : ''}" title="Drehen">&#8635;</button>`;
      inner += `<button class="palette-del" title="Typ löschen">&#10005;</button>`;
      el.innerHTML = inner;

      el.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        if (e.target.closest('.palette-del') || e.target.closest('.palette-rotate')) return;
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        const r = !!paletteRotation[key];
        const w = r ? t.h : t.w;
        const h = r ? t.w : t.h;
        const ghost = createGhost(t.label, t.color, 80, 28);
        positionGhost(ghost, e.clientX, e.clientY);
        document.body.appendChild(ghost);
        dragState = { source: 'palette', type: key, w, h, offsetCol: 0, offsetRow: 0, rotated: r, ghostEl: ghost, sourceEl: el };
        el.classList.add('dragging');
        document.getElementById('cabinet-trash-zone')?.classList.add('drag-active');
      });
      el.querySelector('.palette-rotate')?.addEventListener('click', (e) => {
        e.stopPropagation(); paletteRotation[key] = !paletteRotation[key]; renderPalette();
      });
      el.querySelector('.palette-del')?.addEventListener('click', (e) => {
        e.stopPropagation(); removeCustomType(key);
      });
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showContextMenu(e.clientX, e.clientY, [
          { label: '✏ Umbenennen', action: async () => {
            const name = await window.showPrompt('Neuer Name:', t.label);
            if (!name?.trim()) return;
            t.label = name.trim();
            saveCabinetData(); renderPalette(); renderCabinet();
          }},
          { label: '🎨 Farbe ändern', colorPicker: cssColorToHex(t.color), action: (c) => {
            t.color = c; saveCabinetData(); renderPalette(); renderCabinet();
          }},
          { separator: true },
          { label: '✕ Typ entfernen', action: () => removeCustomType(key) },
        ]);
      });
      palette.appendChild(el);
    }
  }

  // ── Color helpers ──────────────────────────────────────────────────────────

  function hslToHex(h, s, l) {
    s /= 100; l /= 100;
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue2rgb = t => {
      if (t < 0) t += 1; if (t > 1) t -= 1;
      if (t < 1/6) return p + (q - p) * 6 * t;
      if (t < 1/2) return q;
      if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
      return p;
    };
    h /= 360;
    const toHex = n => Math.round(hue2rgb(n) * 255).toString(16).padStart(2, '0');
    return `#${toHex(h + 1/3)}${toHex(h)}${toHex(h - 1/3)}`;
  }

  function cssColorToHex(color) {
    if (!color) return '#888888';
    if (/^#[0-9a-fA-F]{6}$/.test(color)) return color.toLowerCase();
    const m = color.match(/hsl\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)%\s*,\s*(\d+(?:\.\d+)?)%/);
    if (m) return hslToHex(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]));
    return '#888888';
  }

  // ── Grid Builder ───────────────────────────────────────────────────────────

  function buildGridDom(cab, gridEl) {
    const { cell, gap, step, zoom } = effectiveSizesFor(cab.id);
    const cols = cab.cols || COLS;
    const rows = cab.rows || ROWS;

    gridEl.className     = 'cab-grid';
    gridEl.dataset.cabId = cab.id;
    gridEl.style.gridTemplateColumns = `repeat(${cols}, ${cell}px)`;
    gridEl.style.gap                 = `${gap}px`;
    gridEl.style.width               = `${cols * step - gap}px`;
    gridEl.style.setProperty('--cell-sz',   `${cell}px`);
    gridEl.style.setProperty('--cell-font', `${Math.max(6, Math.round(7 * zoom))}px`);
    gridEl.innerHTML = '';

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const cellEl = document.createElement('div');
        cellEl.className   = 'cab-cell';
        cellEl.dataset.col = col;
        cellEl.dataset.row = row;
        gridEl.appendChild(cellEl);
      }
    }

    for (const item of cab.items || []) {
      const t = types()[item.type];
      if (!t) continue;
      const w = item.rotated ? t.h : t.w;
      const h = item.rotated ? t.w : t.h;
      const el = document.createElement('div');
      el.className  = 'cab-item';
      el.dataset.id = item.id;
      el.style.left   = `${item.col * step}px`;
      el.style.top    = `${item.row * step}px`;
      el.style.width  = `${w * cell + (w - 1) * gap}px`;
      el.style.height = `${h * cell + (h - 1) * gap}px`;
      el.style.setProperty('background', t.color, 'important');

      const displayLabel = item.label || t.label;
      el.innerHTML = `<span class="cab-label">${esc(displayLabel)}</span>`;
      if (item.label) el.innerHTML += `<span class="cab-type">${esc(t.label)}</span>`;
      if (t.fontSize) el.querySelector('.cab-label').style.fontSize = t.fontSize + 'px';

      el.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        const { step: s, cell: c, gap: g } = effectiveSizesFor(cab.id);
        const rect      = el.getBoundingClientRect();
        const offsetCol = Math.max(0, Math.min(w - 1, Math.floor((e.clientX - rect.left) / s)));
        const offsetRow = Math.max(0, Math.min(h - 1, Math.floor((e.clientY - rect.top)  / s)));
        const ghost = createGhost(item.label || t.label, t.color, w * c + (w - 1) * g, h * c + (h - 1) * g);
        positionGhost(ghost, e.clientX, e.clientY);
        document.body.appendChild(ghost);
        dragState = { source: 'placed', itemId: item.id, cabinetId: cab.id, w, h, offsetCol, offsetRow, ghostEl: ghost, sourceEl: el };
        activeCabinetId = cab.id;
        document.getElementById('cabinet-trash-zone')?.classList.add('drag-active');
        requestAnimationFrame(() => el.classList.add('dragging'));
      });
      gridEl.appendChild(el);
    }
  }

  function attachGridDragDrop(gridEl, cabIdOrFn) {
    const getCabId = typeof cabIdOrFn === 'function' ? cabIdOrFn : () => cabIdOrFn;
    gridEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const cabId  = getCabId();
      activeCabinetId = cabId;
      const itemEl = e.target.closest('.cab-item');
      if (!itemEl) return;
      const id      = +itemEl.dataset.id;
      const typeKey = cabinetById(cabId)?.items?.find(i => i.id === id)?.type;
      const t       = typeKey ? types()[typeKey] : null;
      const opts = [
        { label: '✏ Label bearbeiten', action: () => editLabel(cabId, id)  },
        { label: '↻ Drehen',           action: () => rotateItem(cabId, id) },
      ];
      if (t) {
        opts.push({ separator: true });
        opts.push({
          label: '🎨 Farbe ändern',
          colorPicker: cssColorToHex(t.color),
          action: (c) => { t.color = c; saveCabinetData(); renderPalette(); renderCabinet(); },
        });
        opts.push({
          label: '🔤 Schriftgröße ändern',
          action: async () => {
            const { zoom } = effectiveSizesFor(cabId);
            const def = Math.max(6, Math.round(7 * zoom));
            const input = await window.showPrompt(`Schriftgröße in px (leer = Standard, ${def}px):`, String(t.fontSize || ''));
            if (input === null) return;
            const size = parseInt(input.trim(), 10);
            if (!isNaN(size) && size >= 4 && size <= 72) t.fontSize = size;
            else delete t.fontSize;
            saveCabinetData(); renderCabinet();
          },
        });
      }
      showContextMenu(e.clientX, e.clientY, opts);
    });
  }

  // ── Capacity ───────────────────────────────────────────────────────────────

  function calcCapacity(cab) {
    const total = (cab.cols || COLS) * (cab.rows || ROWS);
    const used  = (cab.items || []).reduce((sum, item) => {
      const t = types()[item.type];
      if (!t) return sum;
      return sum + (item.rotated ? t.h : t.w) * (item.rotated ? t.w : t.h);
    }, 0);
    return { total, used, free: total - used, pct: total > 0 ? Math.round(used / total * 100) : 0 };
  }

  function barClass(pct) {
    return 'cap-bar-fill' + (pct >= 90 ? ' cap-full' : pct >= 70 ? ' cap-warn' : '');
  }

  function renderCapacity(cab) {
    const el = document.getElementById('cabinet-capacity');
    if (!el) return;
    const { total, used, free, pct } = calcCapacity(cab);
    el.innerHTML = `
      <div class="cap-info">
        <span class="cap-label">${esc(cab.name)}</span>
        <span class="cap-numbers">${used}&thinsp;/&thinsp;${total} belegt &mdash; ${free} frei</span>
        <span class="cap-pct">${pct}&thinsp;%</span>
      </div>
      <div class="cap-bar"><div class="${barClass(pct)}" style="width:${pct}%"></div></div>`;
  }

  function renderCapacitySmall(cab, el) {
    const { total, used, pct } = calcCapacity(cab);
    el.innerHTML = `
      <div class="cap-info cap-info-small">
        <span class="cap-numbers">${used}&thinsp;/&thinsp;${total}</span>
        <span class="cap-pct">${pct}&thinsp;%</span>
      </div>
      <div class="cap-bar"><div class="${barClass(pct)}" style="width:${pct}%"></div></div>`;
  }

  function renderGroupCapacity(groupCabs) {
    const el    = document.getElementById('cabinet-capacity');
    const group = (cabinetStore.groups || []).find(g => g.id === activeGroupId);
    if (!el || !group) return;
    let totalAll = 0, usedAll = 0;
    for (const cab of groupCabs) { const { total, used } = calcCapacity(cab); totalAll += total; usedAll += used; }
    const pct  = totalAll > 0 ? Math.round(usedAll / totalAll * 100) : 0;
    const free = totalAll - usedAll;
    el.innerHTML = `
      <div class="cap-info">
        <span class="cap-label">Gruppe: ${esc(group.name)}</span>
        <span class="cap-numbers">${usedAll}&thinsp;/&thinsp;${totalAll} belegt &mdash; ${free} frei</span>
        <span class="cap-pct">${pct}&thinsp;%</span>
      </div>
      <div class="cap-bar"><div class="${barClass(pct)}" style="width:${pct}%"></div></div>`;
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  function renderCabinet() {
    const singleScroll = document.getElementById('cabinet-grid')?.parentElement;
    const groupView    = document.getElementById('cab-group-view');

    if (activeGroupId !== null) {
      if (singleScroll) singleScroll.style.display = 'none';
      if (groupView)    groupView.style.display     = 'flex';
      renderGroupView();
      renderZoomControl();
      return;
    }

    if (singleScroll) singleScroll.style.display = '';
    if (groupView)    groupView.style.display     = 'none';

    const grid = document.getElementById('cabinet-grid');
    if (!grid) return;

    const cab           = activeCabinet();
    const { step, gap } = effectiveSizesFor(cab.id);
    const savedScroll   = singleScroll ? singleScroll.scrollTop : 0;

    buildGridDom(cab, grid);
    if (singleScroll) {
      singleScroll.style.maxHeight = `${10 * step - gap + 2}px`;
      singleScroll.scrollTop = savedScroll;
    }

    renderZoomControl();
    renderCapacity(cab);
  }

  function renderGroupView() {
    const groupView = document.getElementById('cab-group-view');
    if (!groupView) return;

    const savedScrolls = {};
    groupView.querySelectorAll('.cab-group-scroll[data-cab-id]').forEach(el => {
      savedScrolls[el.dataset.cabId] = el.scrollTop;
    });
    groupView.innerHTML = '';

    const groupCabs = (cabinetStore.cabinets || []).filter(c => c.groupId === activeGroupId);
    if (groupCabs.length === 0) {
      groupView.innerHTML = '<div class="cab-group-empty">Keine Schränke in dieser Gruppe.<br>Rechtsklick auf einen Schrank-Tab → Gruppe zuweisen.</div>';
      renderGroupCapacity([]);
      return;
    }

    for (const cab of groupCabs) {
      const col = document.createElement('div');
      col.className = 'cab-group-col';

      const label = document.createElement('div');
      label.className   = 'cab-group-col-name';
      label.textContent = cab.name;
      col.appendChild(label);

      const { step, gap } = effectiveSizesFor(cab.id);
      const scrollDiv = document.createElement('div');
      scrollDiv.className       = 'cab-scroll cab-group-scroll';
      scrollDiv.style.maxHeight = `${10 * step - gap + 2}px`;
      scrollDiv.dataset.cabId   = cab.id;

      const gridEl = document.createElement('div');
      buildGridDom(cab, gridEl);
      attachGridDragDrop(gridEl, cab.id);

      scrollDiv.appendChild(gridEl);
      col.appendChild(scrollDiv);

      const capDiv = document.createElement('div');
      capDiv.className = 'cab-group-cap';
      renderCapacitySmall(cab, capDiv);
      col.appendChild(capDiv);

      groupView.appendChild(col);
      if (savedScrolls[cab.id]) scrollDiv.scrollTop = savedScrolls[cab.id];
    }
    renderGroupCapacity(groupCabs);
  }

  // ── Init ───────────────────────────────────────────────────────────────────

  async function initCabinet() {
    await loadCabinetData();

    const firstGroup = (cabinetStore.groups || [])[0];
    if (firstGroup) {
      activeGroupId = firstGroup.id;
      const firstCab = (cabinetStore.cabinets || []).find(c => c.groupId === firstGroup.id);
      if (firstCab) activeCabinetId = firstCab.id;
    }

    renderCabinetTabs();
    renderPalette();
    renderCabinet();

    document.getElementById('add-custom-type-btn')?.addEventListener('click', addCustomType);
    document.querySelector('.zoom-btn[data-dir="-"]')?.addEventListener('click', () => zoomCabinet(-ZOOM_STEP));
    document.querySelector('.zoom-btn[data-dir="+"]')?.addEventListener('click', () => zoomCabinet(ZOOM_STEP));

    const grid = document.getElementById('cabinet-grid');
    if (grid) attachGridDragDrop(grid, () => activeCabinetId);

    document.addEventListener('pointermove',   onPointerMove);
    document.addEventListener('pointerup',     onPointerUp);
    document.addEventListener('pointercancel', endDrag);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') endDrag(); });
    document.addEventListener('wheel', (e) => {
      if (!dragState) return;
      const scrollEl = e.target.closest('.cab-scroll');
      if (!scrollEl) return;
      e.preventDefault();
      scrollEl.scrollTop += e.deltaY;
    }, { passive: false });
  }

  window.initCabinet = initCabinet;
})();
