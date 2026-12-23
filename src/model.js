'use strict';

const path = require('node:path');
const names = Object.freeze({ codex: 'Codex', claude: 'Claude Code' });
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const pinKey = 'aiSessionDock.pinned.v1';

function titleProblem(text) {
  if (typeof text !== 'string' || !text.trim()) return '제목을 입력하세요.';
  if (/[\x00-\x1f\x7f]/.test(text)) return '제목은 한 줄로 입력하세요.';
  if (text.trim().length > 200) return '제목은 200자까지 입력할 수 있습니다.';
}

function sessionMap(source, rows, roots, all) {
  const result = new Map();
  for (const row of rows) {
    if (row.provider !== source || typeof row.id !== 'string' || !uuid.test(row.id)) continue;
    const cwd = row.cwd && path.isAbsolute(row.cwd) ? path.resolve(row.cwd) : '';
    if (!all && !roots.includes(cwd)) continue;
    const key = source + ':' + row.id;
    const title = row.title?.trim() || '제목 없는 대화';
    const updatedAt = Number.isFinite(row.updatedAt) && row.updatedAt > 0 ? row.updatedAt : 0;
    if (result.has(key) && result.get(key).updatedAt >= updatedAt) continue;
    const item = { key, provider: source, id: row.id, title, cwd, updatedAt };
    if (source === 'codex' && row.activityPath) item.activityPath = row.activityPath;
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
      const row = { key, provider, title: title.replace(/[\x00-\x1f\x7f]/g, ' '), updatedAt, folder: path.basename(cwd) || '위치 미상', pinned: pins.has(key) };
      if (state) row.activity = state;
      rows.push(row);
    }
  }
  return rows.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt || a.key.localeCompare(b.key));
}

module.exports = { names, pinKey, titleProblem, sessionMap, readPins, visibleRows, activityFields, uuid };
