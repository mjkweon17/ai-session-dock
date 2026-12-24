'use strict';

function setupUsage(api, onExpand) {
  const panel = document.getElementById('usage');
  const $ = selector => panel.querySelector(selector);
  const toggle = $('#usage-toggle'), clock = $('#usage-clock'), refresh = $('#usage-refresh');
  const updated = $('#usage-updated'), summary = $('#usage-summary'), accounts = $('#usage-accounts');
  const names = { codex: 'Codex', claude: 'Claude Code' };
  const reasons = { login: t('usageLogin'), unsupported: t('usageUnsupported'), unavailable: t('usageUnavailable') };
  const formatter = new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short',
    hourCycle: 'h23', hour: '2-digit', minute: '2-digit', timeZoneName: 'shortOffset'
  });
  const zone = formatter.resolvedOptions().timeZone;
  const zoneLabel = zone === 'Asia/Seoul' ? 'KST' : t('usageLocal');
  clock.title = t('usageSwitchClock', { zone });
  const units = unitDisplay => Object.fromEntries(['day', 'hour', 'minute'].map(unit =>
    [unit, new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay }).format]));
  const shortUnits = units('narrow'), fullUnits = units('long');
  let expanded, relative, data;
  let hiddenVersion = -1;

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function period(minutes, format = shortUnits) {
    if (minutes === 10080) return t('usageWeekly');
    if (minutes === 1440) return t('usageDaily');
    if (minutes % 1440 === 0) return format.day(minutes / 1440);
    return minutes % 60 === 0 ? format.hour(minutes / 60) : format.minute(minutes);
  }

  function percent(row, now) {
    if (row?.remaining == null || (row.reset && row.reset <= now)) return '—';
    if (row.remaining > 0 && row.remaining < 1) return '<1%';
    if (row.remaining < 100 && row.remaining > 99) return '>99%';
    return Math.round(row.remaining) + '%';
  }

  function localTime(timestamp) {
    const parts = Object.fromEntries(formatter.formatToParts(timestamp).map(p => [p.type, p.value]));
    return { day: parts.year + '-' + parts.month + '-' + parts.day,
      date: t('usageDate', parts),
      time: parts.hour + ':' + parts.minute, offset: parts.timeZoneName };
  }

  function resetTime(at, now, countdown, format = shortUnits) {
    if (!at) return '—';
    if (at <= now) return t('usageStale');
    if (!countdown) {
      const reset = localTime(at);
      return (reset.day === localTime(now).day ? t('usageToday') : reset.date) + ' ' + reset.time;
    }
    const minutes = Math.ceil((at - now) / 60000);
    const hours = Math.floor(minutes / 60);
    if (hours >= 24) return format.day(Math.floor(hours / 24)) + ' ' + format.hour(hours % 24);
    return (hours ? format.hour(hours) + ' ' : '') + format.minute(minutes % 60);
  }

  function logo() {
    const icon = el('span', 'logo');
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }

  function windowLabel(row, hasModels) {
    const duration = period(row.minutes);
    if (row.model) return t('usageModelPeriod', { period: duration, model: row.model });
    return hasModels && row.minutes === 10080 ? t('usageWeeklyTotal') : duration;
  }

  function windowRow(row, now, hasModels) {
    const line = el('div', 'usage-window');
    const label = windowLabel(row, hasModels);
    if (row.model) {
      line.classList.add('model-window');
      line.title = t('usageModelHint', { model: row.model });
    }
    const track = el('span', 'usage-track');
    track.setAttribute('aria-hidden', 'true');
    const value = percent(row, now);
    if (value !== '—') {
      const bar = el('i', '');
      bar.style.width = row.remaining + '%';
      track.append(bar);
    }
    const reset = el('time', '', resetTime(row.reset, now, relative));
    reset.title = row.reset ? resetTime(row.reset, now, false) + ' · ' + zone + ' (' + localTime(row.reset).offset + ')' : t('usageResetUnknown');
    if (relative && row.reset > now) reset.setAttribute('aria-label', resetTime(row.reset, now, true, fullUnits));
    const windowName = el('span', '', label);
    if (!row.model && row.minutes !== 10080) windowName.title = period(row.minutes, fullUnits);
    line.append(windowName, track, el('span', 'percent', value), reset);
    return line;
  }

  function forgetEmail() {
    const values = {};
    for (const [key, { email, ...value }] of Object.entries(data.values)) values[key] = value;
    data = { ...data, values };
  }

  function account(key, value, now, idle) {
    const block = el('section', 'usage-account ' + key);
    const title = el('div', 'account');
    title.append(logo(), el('strong', '', names[key]));
    if (value?.plan) title.append(el('span', 'plan', value.plan));
    if (value?.email) title.append(el('span', 'email', value.email));
    if (value) title.title = t('usageCheckedAt', { time: localTime(value.checkedAt).time, zone });
    block.append(title);
    if (value?.windows.length) {
      const hasModels = value.windows.some(row => row.model);
      for (const row of value.windows) block.append(windowRow(row, now, hasModels));
    } else {
      const hint = idle ? t('usageManualHint') : t('usageChecking');
      block.append(el('div', 'usage-problem', value ? reasons[value.reason] || reasons.unavailable : hint));
    }
    return block;
  }

  function render() {
    if (!data) return;
    const hidden = !expanded || document.hidden || data.mode === 'off';
    if (hidden && Number.isInteger(data.identityVersion)) hiddenVersion = Math.max(hiddenVersion, data.identityVersion);
    if (hidden || data.identityVersion <= hiddenVersion) forgetEmail();
    const { values } = data;
    const now = Date.now();
    const keys = Object.keys(names).filter(key => !data.providers || data.providers.includes(key));
    panel.classList.toggle('single-provider', keys.length === 1);
    if (!keys.length || data.mode === 'off') {
      panel.hidden = true;
      updated.textContent = '';
      accounts.replaceChildren();
      summary.replaceChildren();
      return;
    }
    const pending = data.pending.filter(key => keys.includes(key));
    refresh.title = keys.length === 1 ? t('usageRefreshProvider', { provider: names[keys[0]] }) : t('usageRefreshAll');
    const compact = keys.map(key => {
      const rows = (values[key]?.windows || []).filter(row => !row.model);
      return rows.find(row => percent(row, now) !== '—') || rows[0];
    });
    const shared = compact[0] && compact.every(row => row?.minutes === compact[0].minutes);
    const label = shared ? t('usagePeriodLeft', { period: period(compact[0].minutes) }) : t('usageLeft');
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.querySelector('strong').textContent = expanded ? t('usageHeading') : label;
    toggle.title = expanded ? t('usageCollapse') : t('usageExpand');
    $('#usage-details').hidden = !expanded;
    updated.hidden = refresh.hidden = !expanded;
    summary.hidden = expanded;
    refresh.disabled = pending.length > 0;
    const last = Math.max(...keys.map(key => values[key]?.checkedAt || 0));
    const idle = data.mode && !pending.length && !last;
    updated.textContent = idle ? t('usageStale') : pending.length || !last ? t('usageChecking') : t('usageUpdated', { time: localTime(last).time });
    clock.querySelector('span').textContent = relative ? t('usageCountdown') : t('usageResetAt', { zone: zoneLabel });
    clock.setAttribute('aria-pressed', String(relative));
    if (expanded) {
      summary.replaceChildren();
      const scroll = $('#usage-details').scrollTop;
      accounts.replaceChildren(...keys.map(key => account(key, values[key], now, idle)));
      $('#usage-details').scrollTop = scroll;
    } else {
      accounts.replaceChildren();
      summary.replaceChildren(...keys.map((key, index) => {
        const brief = el('span', 'brief ' + key);
        const row = compact[index];
        const value = pending.includes(key) && !row ? '…' : percent(row, now);
        const duration = row ? period(row.minutes) : '';
        brief.append(logo(), el('span', 'brief-name', key === 'codex' ? 'Codex' : 'Claude'));
        if (!shared && duration) brief.append(el('span', '', duration));
        brief.append(el('b', '', value));
        const rows = values[key]?.windows || [];
        const hasModels = rows.some(row => row.model);
        brief.title = hasModels
          ? [names[key], ...rows.map(r => t('usageBriefValue', { period: windowLabel(r, true), value: percent(r, now) }))].join('\n')
          : t('usageBriefProvider', { provider: names[key], period: duration, value });
        brief.setAttribute('aria-label', brief.title);
        return brief;
      }));
    }
    panel.hidden = false;
  }

  function save() {
    render();
    api.postMessage({ action: 'usageView', expanded, relative });
  }

  toggle.onclick = () => {
    expanded = !expanded;
    if (expanded) onExpand();
    save();
  };
  clock.onclick = () => { relative = !relative; save(); };
  refresh.onclick = () => api.postMessage({ action: 'usageRefresh' });
  window.addEventListener('message', event => {
    if (event.data?.type !== 'usage') return;
    data = event.data;
    if (data.reset || expanded === undefined) expanded = data.view.expanded;
    if (data.reset || relative === undefined) relative = data.view.relative;
    render();
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) render(); });
  setInterval(() => { if (!document.hidden && data) render(); }, 30_000);
  api.postMessage({ action: 'usageReady' });
  return () => {
    if (data?.providers?.length === 0 || expanded === false) return;
    expanded = false;
    if (data) save();
  };
}
