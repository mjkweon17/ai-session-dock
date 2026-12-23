'use strict';

function setupUsage(api, onExpand) {
  const panel = document.getElementById('usage');
  const $ = selector => panel.querySelector(selector);
  const toggle = $('#usage-toggle'), clock = $('#usage-clock'), refresh = $('#usage-refresh');
  const updated = $('#usage-updated'), summary = $('#usage-summary'), accounts = $('#usage-accounts');
  const names = { codex: 'Codex', claude: 'Claude Code' };
  const reasons = { login: '로그인 필요', unsupported: '이 계정의 한도 정보가 제공되지 않습니다.', unavailable: '한도 조회 불가' };
  const formatter = new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short',
    hourCycle: 'h23', hour: '2-digit', minute: '2-digit'
  });
  let expanded, relative, data;

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function period(minutes) {
    if (minutes === 10080) return '주간';
    if (minutes === 1440) return '일간';
    if (minutes % 1440 === 0) return minutes / 1440 + '일';
    return minutes % 60 === 0 ? minutes / 60 + '시간' : minutes + '분';
  }

  function percent(row, now) {
    if (row?.remaining == null || (row.reset && row.reset <= now)) return '—';
    if (row.remaining > 0 && row.remaining < 1) return '<1%';
    if (row.remaining < 100 && row.remaining > 99) return '>99%';
    return Math.round(row.remaining) + '%';
  }

  function kst(timestamp) {
    const parts = Object.fromEntries(formatter.formatToParts(timestamp).map(p => [p.type, p.value]));
    return { day: parts.year + '-' + parts.month + '-' + parts.day,
      date: parts.month + '/' + parts.day + ' (' + parts.weekday + ')',
      time: parts.hour + ':' + parts.minute };
  }

  function resetTime(at, now, countdown) {
    if (!at) return '—';
    if (at <= now) return '갱신 필요';
    if (!countdown) {
      const reset = kst(at);
      return (reset.day === kst(now).day ? '오늘' : reset.date) + ' ' + reset.time;
    }
    const minutes = Math.ceil((at - now) / 60000);
    const hours = Math.floor(minutes / 60);
    if (hours >= 24) return Math.floor(hours / 24) + '일 ' + hours % 24 + '시간';
    return (hours ? hours + '시간 ' : '') + minutes % 60 + '분';
  }

  function logo() {
    const icon = el('span', 'logo');
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }

  function windowRow(row, now) {
    const line = el('div', 'usage-window');
    const track = el('span', 'usage-track');
    track.setAttribute('aria-hidden', 'true');
    const value = percent(row, now);
    if (value !== '—') {
      const bar = el('i', '');
      bar.style.width = row.remaining + '%';
      track.append(bar);
    }
    const reset = el('time', '', resetTime(row.reset, now, relative));
    reset.title = row.reset ? '한국 시간 · ' + resetTime(row.reset, now, false) : '초기화 시각 미제공';
    line.append(el('span', '', period(row.minutes)), track, el('span', 'percent', value), reset);
    return line;
  }

  function account(key, value, now) {
    const block = el('section', 'usage-account ' + key);
    const title = el('div', 'account');
    title.append(logo(), el('strong', '', names[key]));
    if (value?.email) title.append(el('span', 'email', value.email));
    if (value) title.title = kst(value.checkedAt).time + ' 조회 (KST)';
    block.append(title);
    if (value?.windows.length) {
      for (const row of value.windows) block.append(windowRow(row, now));
    } else {
      block.append(el('div', 'usage-problem', value ? reasons[value.reason] || reasons.unavailable : '확인 중…'));
    }
    return block;
  }

  function render() {
    if (!data) return;
    const { values, pending } = data;
    const now = Date.now();
    const keys = Object.keys(names);
    const compact = keys.map(key => {
      const rows = values[key]?.windows || [];
      return rows.find(row => percent(row, now) !== '—') || rows[0];
    });
    const shared = compact[0] && compact[0].minutes === compact[1]?.minutes;
    const label = shared ? period(compact[0].minutes) + ' 잔여' : '잔여';
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.querySelector('strong').textContent = expanded ? '남은 사용량' : label;
    toggle.title = expanded ? '사용량 접기' : '사용량 펼치기';
    $('#usage-details').hidden = !expanded;
    updated.hidden = refresh.hidden = !expanded;
    summary.hidden = expanded;
    refresh.disabled = pending.length > 0;
    const last = Math.max(...keys.map(key => values[key]?.checkedAt || 0));
    updated.textContent = pending.length || !last ? '확인 중…' : '최근 조회 ' + kst(last).time;
    clock.querySelector('span').textContent = relative ? '초기화까지' : '초기화 (KST)';
    clock.setAttribute('aria-pressed', String(relative));
    if (expanded) {
      const scroll = $('#usage-details').scrollTop;
      accounts.replaceChildren(...keys.map(key => account(key, values[key], now)));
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
        brief.title = names[key] + ' ' + duration + ' 잔여 ' + value;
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
    expanded ??= data.view.expanded;
    relative ??= data.view.relative;
    render();
  });
  setInterval(() => { if (!document.hidden && data) render(); }, 30_000);
  api.postMessage({ action: 'usageReady' });
  return () => {
    if (expanded === false) return;
    expanded = false;
    if (data) save();
  };
}
