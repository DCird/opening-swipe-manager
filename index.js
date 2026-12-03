const EXTENSION_ID = 'opening-swipe-manager';
const PANEL_ID = 'opening-swipe-manager-panel';
const SETTINGS_DEFAULTS = { version: 1, characters: {}, pending: {} };
let initialized = false;
let observer = null;
let refreshTimer = null;
let selectedCharacterKey = '';
const selectedIndices = new Set();

function clone(value) {
  return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

function context() { return globalThis.SillyTavern?.getContext?.() || null; }
function settings() {
  const c = context();
  if (!c) return SETTINGS_DEFAULTS;
  c.extensionSettings[EXTENSION_ID] ||= clone(SETTINGS_DEFAULTS);
  const s = c.extensionSettings[EXTENSION_ID];
  s.characters ||= {};
  s.pending ||= {};
  return s;
}
function save() { context()?.saveSettingsDebounced?.(); }
function activeCharacter() {
  const c = context();
  const id = c?.characterId;
  return id === undefined ? null : c.characters?.[id] || null;
}
function characterKey(character = activeCharacter()) {
  if (!character) return '';
  return String(character.avatar || character.name || 'unknown');
}
function greetings(character = activeCharacter()) {
  if (!character) return [];
  const data = character.data || character;
  return [String(data.first_mes ?? character.first_mes ?? ''), ...(Array.isArray(data.alternate_greetings) ? data.alternate_greetings.map(String) : [])];
}
function metaFor(key, count) {
  const s = settings();
  const current = s.characters[key] || { items: [], groups: ['默认'] };
  current.items ||= [];
  current.groups = Array.isArray(current.groups) && current.groups.length ? current.groups : ['默认'];
  current.collapsedGroups ||= {};
  for (let i = 0; i < count; i++) current.items[i] ||= { name: `开场白 ${i + 1}`, group: current.groups[0] };
  current.items.length = count;
  current.items.forEach((x, i) => { x.name ||= `开场白 ${i + 1}`; x.group ||= current.groups[0]; x.order = i; });
  s.characters[key] = current;
  return current;
}
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}
function excerpt(text) { return String(text).replace(/\s+/g, ' ').trim().slice(0, 100) || '（空开场白）'; }

async function selectOpening(index) {
  const c = context();
  const list = c?.chat;
  const message = list?.[0];
  if (!message || message.is_user || !Array.isArray(message.swipes)) {
    const key = characterKey();
    settings().pending[key] = Number(index);
    save();
    toast('已记录：新建聊天时会使用这个开场白');
    return;
  }
  const target = Math.max(0, Math.min(Number(index), message.swipes.length - 1));
  const current = Number(message.swipe_id ?? 0);
  if (current !== target) {
    if (typeof c.swipe?.to === 'function') {
      // Luker/ST 的直接定位接口：一次切到目标，禁用翻页动画。
      const direction = target > current ? 'right' : 'left';
      await c.swipe.to(null, direction, {
        message,
        forceSwipeId: target,
        forceDuration: 0,
      });
    } else {
      // 旧版宿主没有 swipe.to 时保留兼容路径。
      let guard = 0;
      while ((message.swipe_id ?? 0) < target && guard++ < 100) await c.swipe?.right?.(null, { message });
      guard = 0;
      while ((message.swipe_id ?? 0) > target && guard++ < 100) await c.swipe?.left?.(null, { message });
    }
  }
  const key = characterKey();
  delete settings().pending[key];
  save();
  scheduleRender();
}
function toast(text) { globalThis.toastr?.info?.(text, '开场白管理') || console.info(text); }
function currentMeta() {
  const key = characterKey();
  return metaFor(key, greetings().length);
}
function deleteGroup(groupName) {
  const meta = currentMeta();
  if (meta.groups.length <= 1) { toast('至少保留一个分组'); return; }
  const fallback = meta.groups.find(group => group !== groupName) || '默认';
  if (!meta.groups.includes(fallback)) meta.groups.push(fallback);
  meta.items.forEach(item => { if (item.group === groupName) item.group = fallback; });
  meta.groups = meta.groups.filter(group => group !== groupName);
  delete meta.collapsedGroups[groupName];
  save();
  scheduleRender();
}
function bulkMove(groupName) {
  const meta = currentMeta();
  if (!selectedIndices.size) { toast('请先勾选开场白'); return; }
  selectedIndices.forEach(index => {
    if (meta.items[index]) meta.items[index].group = groupName;
  });
  selectedIndices.clear();
  save();
  scheduleRender();
}
function bulkRemove() {
  const meta = currentMeta();
  const fallback = meta.groups.includes('默认') ? '默认' : meta.groups[0];
  bulkMove(fallback);
}
function render() {
  const host = document.querySelector('#send_form') || document.querySelector('#chat');
  if (!host) return;
  const character = activeCharacter();
  const key = characterKey(character);
  if (key !== selectedCharacterKey) {
    selectedIndices.clear();
    selectedCharacterKey = key;
  }
  const list = greetings(character);
  let panel = document.getElementById(PANEL_ID);
  if (!character || !list.length) { panel?.remove(); return; }
  const meta = metaFor(key, list.length);
  const current = context()?.chat?.[0]?.swipe_id ?? settings().pending[key] ?? 0;
  const groups = [...new Set(meta.items.map(x => x.group || '默认'))];
  const body = groups.map(group => {
    const rows = meta.items.map((item, index) => item.group === group ? `<div class="osm-row"><input class="osm-select" type="checkbox" data-select-index="${index}" ${selectedIndices.has(index) ? 'checked' : ''} aria-label="选择${escapeHtml(item.name)}"><button class="osm-item ${index === current ? 'is-current' : ''}" data-index="${index}" title="${escapeHtml(list[index])}"><span class="osm-name">${escapeHtml(item.name)}</span><span class="osm-preview">${escapeHtml(excerpt(list[index]))}</span></button><input class="osm-edit-name" data-name-index="${index}" value="${escapeHtml(item.name)}" aria-label="开场白名称"><select class="osm-edit-group" data-group-index="${index}" aria-label="开场白分组">${meta.groups.map(g => `<option ${g === item.group ? 'selected' : ''}>${escapeHtml(g)}</option>`).join('')}</select></div>` : '').join('');
    const isOpen = !meta.collapsedGroups[group];
    return `<details class="osm-group" data-group-name="${escapeHtml(group)}" ${isOpen ? 'open' : ''}><summary><span>${escapeHtml(group)} <span class="osm-group-count">${meta.items.filter(item => item.group === group).length}</span></span><button type="button" class="osm-delete-group" data-delete-group="${escapeHtml(group)}">删除分组</button></summary>${rows}</details>`;
  }).join('');
  if (!panel) {
    panel = document.createElement('details');
    panel.id = PANEL_ID;
    panel.open = false;
    host.prepend(panel);
    panel.addEventListener('click', event => {
      const deleteButton = event.target.closest('[data-delete-group]');
      if (deleteButton) {
        event.preventDefault();
        event.stopPropagation();
        deleteGroup(deleteButton.dataset.deleteGroup);
        return;
      }
      const button = event.target.closest('[data-index]');
      if (button) selectOpening(Number(button.dataset.index));
      if (event.target.closest('[data-add-group]')) {
        const name = prompt('新分组名称');
        const meta = currentMeta();
        if (name?.trim() && !meta.groups.includes(name.trim())) { meta.groups.push(name.trim()); save(); scheduleRender(); }
      }
      if (event.target.closest('[data-bulk-move]')) {
        const target = panel.querySelector('[data-bulk-group]')?.value;
        if (target) bulkMove(target);
      }
      if (event.target.closest('[data-bulk-remove]')) bulkRemove();
    });
    panel.addEventListener('toggle', event => {
      const group = event.target.closest('[data-group-name]');
      if (!group) return;
      const name = group.dataset.groupName;
      meta.collapsedGroups[name] = !group.open;
      save();
    }, true);
    panel.addEventListener('change', event => {
      const selectedInput = event.target.closest('[data-select-index]');
      const nameInput = event.target.closest('[data-name-index]');
      const groupInput = event.target.closest('[data-group-index]');
      if (selectedInput) {
        const index = Number(selectedInput.dataset.selectIndex);
        if (selectedInput.checked) selectedIndices.add(index); else selectedIndices.delete(index);
      }
      if (nameInput) {
        const index = Number(nameInput.dataset.nameIndex);
        meta.items[index].name = nameInput.value.trim() || `开场白 ${index + 1}`;
        save();
      }
      if (groupInput) {
        const index = Number(groupInput.dataset.groupIndex);
        meta.items[index].group = groupInput.value;
        save();
      }
    });
  }
  const bulkGroups = meta.groups.map(group => `<option value="${escapeHtml(group)}">${escapeHtml(group)}</option>`).join('');
  panel.innerHTML = `<summary>开场白选择 <span class="osm-count">${list.length} 个</span></summary><div class="osm-body"><div class="osm-tools"><button type="button" data-add-group>新建分组</button><select data-bulk-group aria-label="批量加入目标分组">${bulkGroups}</select><button type="button" data-bulk-move>批量加入</button><button type="button" data-bulk-remove>批量移出</button></div>${body}</div>`;
}
function scheduleRender() { clearTimeout(refreshTimer); refreshTimer = setTimeout(render, 50); }
function onEvent() { scheduleRender(); }
function observe() {
  const host = document.querySelector('#send_form') || document.querySelector('#chat');
  if (!host) return;
  observer?.disconnect?.();
  observer = new MutationObserver(records => {
    const panel = document.getElementById(PANEL_ID);
    const onlyOwnPanelChanges = panel && records.every(record => panel.contains(record.target));
    if (!onlyOwnPanelChanges) scheduleRender();
  });
  observer.observe(host, { childList: true, subtree: true });
}
async function applyPending() {
  const key = characterKey();
  const target = settings().pending[key];
  if (target === undefined) return;
  const message = context()?.chat?.[0];
  if (!message || !Array.isArray(message.swipes)) return;
  await selectOpening(target);
}
async function init() {
  if (initialized) return;
  initialized = true;
  const c = context();
  if (!c) return;
  settings();
  const types = c.event_types || c.eventTypes || {};
  for (const name of ['APP_READY', 'CHAT_CHANGED', 'CHAT_LOADED', 'CHARACTER_PAGE_LOADED', 'MESSAGE_SWIPED']) {
    if (types[name]) c.eventSource?.on?.(types[name], onEvent);
  }
  if (types.CHAT_CHANGED) c.eventSource?.on?.(types.CHAT_CHANGED, () => setTimeout(applyPending, 150));
  observe();
  scheduleRender();
}
export async function onActivate() { await init(); }
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true }); else init();
