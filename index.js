const EXTENSION_ID = 'opening-swipe-manager';
const PANEL_ID = 'opening-swipe-manager-panel';
const SETTINGS_DEFAULTS = { version: 1, characters: {}, pending: {} };
let initialized = false;
let observer = null;
let refreshTimer = null;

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
function render() {
  const host = document.querySelector('#send_form') || document.querySelector('#chat');
  if (!host) return;
  const character = activeCharacter();
  const key = characterKey(character);
  const list = greetings(character);
  let panel = document.getElementById(PANEL_ID);
  if (!character || !list.length) { panel?.remove(); return; }
  const meta = metaFor(key, list.length);
  const current = context()?.chat?.[0]?.swipe_id ?? settings().pending[key] ?? 0;
  const groups = [...new Set(meta.items.map(x => x.group || '默认'))];
  const body = groups.map(group => {
    const rows = meta.items.map((item, index) => item.group === group ? `<div class="osm-row"><button class="osm-item ${index === current ? 'is-current' : ''}" data-index="${index}" title="${escapeHtml(list[index])}"><span class="osm-name">${escapeHtml(item.name)}</span><span class="osm-preview">${escapeHtml(excerpt(list[index]))}</span></button><input class="osm-edit-name" data-name-index="${index}" value="${escapeHtml(item.name)}" aria-label="开场白名称"><select class="osm-edit-group" data-group-index="${index}" aria-label="开场白分组">${meta.groups.map(g => `<option ${g === item.group ? 'selected' : ''}>${escapeHtml(g)}</option>`).join('')}</select></div>` : '').join('');
    const isOpen = !meta.collapsedGroups[group];
    return `<details class="osm-group" data-group-name="${escapeHtml(group)}" ${isOpen ? 'open' : ''}><summary>${escapeHtml(group)} <span class="osm-group-count">${meta.items.filter(item => item.group === group).length}</span></summary>${rows}</details>`;
  }).join('');
  if (!panel) {
    panel = document.createElement('details');
    panel.id = PANEL_ID;
    panel.open = false;
    host.prepend(panel);
    panel.addEventListener('click', event => {
      const button = event.target.closest('[data-index]');
      if (button) selectOpening(Number(button.dataset.index));
      if (event.target.closest('[data-add-group]')) {
        const name = prompt('新分组名称');
        if (name?.trim()) { meta.groups.push(name.trim()); save(); scheduleRender(); }
      }
    });
    panel.addEventListener('toggle', event => {
      const group = event.target.closest('[data-group-name]');
      if (!group) return;
      const name = group.dataset.groupName;
      meta.collapsedGroups[name] = !group.open;
      save();
    }, true);
    panel.addEventListener('change', event => {
      const nameInput = event.target.closest('[data-name-index]');
      const groupInput = event.target.closest('[data-group-index]');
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
  panel.innerHTML = `<summary>开场白选择 <span class="osm-count">${list.length} 个</span></summary><div class="osm-body"><div class="osm-tools"><button type="button" data-add-group>新建分组</button></div>${body}</div>`;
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
