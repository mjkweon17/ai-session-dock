'use strict';

const path = require('node:path');
const { t } = require('./i18n');
const names = Object.freeze({ codex: 'Codex', claude: 'Claude Code' });
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const pinKey = 'aiSessionDock.pinned.v1';

function cleanTitle(value) {
  return typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim() : '';
}

const maxPreviewChars = 80;

function previewTitle(value, fallback) {
  const text = cleanTitle(value);
  if (!text) return fallback;
  if (text.length <= maxPreviewChars) return text;
  const chars = Array.from(text.slice(0, (maxPreviewChars + 1) * 2));
  return chars.length > maxPreviewChars ? chars.slice(0, maxPreviewChars - 1).join('').trimEnd() + '…' : text;
}

function titleProblem(text) {
  if (typeof text !== 'string' || !text.trim()) return t('hostTitleRequired');
  if (/[\x00-\x1f\x7f]/.test(text)) return t('hostTitleSingleLine');
  if (text.trim().length > 200) return t('hostTitleTooLong');
}

function resolveFolder(folder, paths = path) {
  const resolved = paths.resolve(folder);
  if (paths !== path.win32) return resolved;
  // win32.resolve drops the root separator on extended drive and UNC roots.
  const plain = resolved.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\(?=[a-z]:)/i, '');
  if (plain === resolved) return resolved;
  return /^[a-z]:$/i.test(plain) ? plain + '\\' : paths.resolve(plain);
}

function folderKey(folder, paths = path) {
  const resolved = resolveFolder(folder, paths);
  return paths === path.win32 ? resolved.toLowerCase() : resolved;
}

// Codex stores the cwd literally, including drive case and extended prefixes.
function folderVariants(folder, paths = path) {
  const plain = resolveFolder(folder, paths);
  if (paths !== path.win32) return [plain];
  const forms = new Set([plain]);
  if (/^[a-z]:/i.test(plain)) {
    forms.add(plain[0].toUpperCase() + plain.slice(1));
    forms.add(plain[0].toLowerCase() + plain.slice(1));
  }
  for (const form of [...forms]) forms.add(paths.toNamespacedPath(form));
  return [...forms];
}

function sessionMap(source, rows, roots, all) {
  const result = new Map();
  const folders = new Set(roots.map(dir => folderKey(dir)));
  for (const row of rows) {
    if (row.provider !== source || typeof row.id !== 'string' || !uuid.test(row.id)) continue;
    const cwd = row.cwd && path.isAbsolute(row.cwd) ? resolveFolder(row.cwd) : '';
    if (!all && (!cwd || !folders.has(folderKey(cwd)))) continue;
    const key = source + ':' + row.id;
    const title = row.title?.trim() || '';
    const updatedAt = Number.isFinite(row.updatedAt) && row.updatedAt > 0 ? row.updatedAt : 0;
    if (result.has(key) && result.get(key).updatedAt >= updatedAt) continue;
    const item = { key, provider: source, id: row.id, title, cwd, updatedAt };
    if (row.activityPath) item.activityPath = row.activityPath;
    if (row.readOnly) item.readOnly = true;
    result.set(key, item);
  }
  return result;
}

function readPins(store) {
  const value = store.get(pinKey, []);
  return new Set(Array.isArray(value) ? value.filter(k => typeof k === 'string') : []);
}

function activityFields(item, activity) {
  return {
    key: item.key,
    updatedAt: Math.max(item.updatedAt, activity?.updatedAt(item.key) || 0),
    activity: activity?.get(item.key)?.state ?? null
  };
}

function visibleRows(maps, pins, activity) {
  const rows = [];
  for (const sessions of maps.values()) {
    for (const item of sessions.values()) {
      const { key, provider, title, cwd } = item;
      const { updatedAt, activity: state } = activityFields(item, activity);
      const row = {
        key, provider, title: title.replace(/[\x00-\x1f\x7f]/g, ' ') || t('hostUntitled'),
        updatedAt, folder: path.basename(cwd) || t('hostUnknownFolder'), pinned: pins.has(key)
      };
      if (item.readOnly) row.readOnly = true;
      if (state) row.activity = state;
      rows.push(row);
    }
  }
  return rows.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt || a.key.localeCompare(b.key));
}

module.exports = { names, pinKey, cleanTitle, previewTitle, titleProblem, sessionMap, readPins, visibleRows, activityFields, uuid, folderKey, folderVariants };
