'use strict';
(() => {
  const api = acquireVsCodeApi();
  const $ = selector => document.querySelector(selector);
  const scope = $('#scope'), search = $('#search'), clear = $('#clear');
  const main = $('main'), groups = $('#groups'), menu = $('#menu');
  const filters = [...document.querySelectorAll('nav button')];
  const stateButtons = [...document.querySelectorAll('#states button')];
  const stateEmpty = { open: '열린 탭이 없습니다.', running: '작업 중인 세션이 없습니다.', unread: '미확인 응답이 없습니다.' };
  const providers = { codex: 'Codex', claude: 'Claude Code' };
  const sections = ['즐겨찾기', '오늘', '어제', '지난 7일', '지난 30일', '이전'];
  const step = 60;
  const saved = api.getState();
  const collapsed = new Set((saved?.collapsed || []).map(name => name === '고정됨' ? sections[0] : name));
  const filteredCollapsed = new Set();
  let openOnly = saved?.openOnly === true || saved?.stateFilter === 'open';
  let stateFilter = ['running', 'unread'].includes(saved?.stateFilter) ? saved.stateFilter : '';
  let tabs = new Map();
  let filter = Object.hasOwn(providers, saved?.filter) ? saved.filter : 'all';
  let initialLoad = true;
  let data = { items: [], loading: ['codex', 'claude'], problems: [], scope: 'workspace' };
  let menuRow, limits = new Map();
  const post = (action, key) => api.postMessage({ action, key });
  const save = () => api.setState({ filter, openOnly, stateFilter, collapsed: [...collapsed] });
  const isFiltering = () => Boolean(openOnly || stateFilter || search.value.trim());
  const matchesState = (item, open) => (!openOnly || open) && (!stateFilter || item.activity === stateFilter);
  const favoriteLabel = pinned => pinned ? '즐겨찾기 해제' : '즐겨찾기 추가';
  const openSession = (key, event) => post(event.ctrlKey || event.metaKey ? 'beside' : 'open', key);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function icon(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    const use = document.createElementNS(ns, 'use');
    svg.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', '#' + name + '-icon');
    svg.append(use);
    return svg;
  }

  function tool(name, label, activate) {
    const button = el('button', 'icon ' + name);
    button.title = label;
    button.setAttribute('aria-label', label);
    button.append(icon(name));
    button.onclick = activate;
    return button;
  }

  function closeMenu(restore = false) {
    if (!menuRow) return;
    const previous = menuRow;
    menuRow = undefined;
    menu.hidden = true;
    previous.classList.remove('selected');
    if (restore) previous.querySelector('.open').focus({ preventScroll: true });
    if (pendingOrder) queueMicrotask(flushOrder);
  }

  function showMenu(row, x, y) {
    closeMenu();
    menuRow = row;
    row.classList.add('selected');
    $('[data-command=pin]').textContent = favoriteLabel(row.dataset.pinned === 'true');
    menu.hidden = false;
    menu.style.left = Math.max(0, Math.min(x, innerWidth - menu.offsetWidth - 4)) + 'px';
    menu.style.top = Math.max(0, Math.min(y, innerHeight - menu.offsetHeight - 4)) + 'px';
    menu.querySelector('button').focus({ preventScroll: true });
  }

  menu.onclick = event => {
    const button = event.target.closest('button');
    if (!button || !menuRow) return;
    const key = menuRow.dataset.key;
    closeMenu(true);
    post(button.dataset.command, key);
  };
  menu.onkeydown = event => {
    if (event.key === 'Tab') return closeMenu(true);
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...menu.querySelectorAll('button')];
    const index = buttons.indexOf(document.activeElement) + (event.key === 'ArrowDown' ? 1 : -1);
    buttons[(index + buttons.length) % buttons.length].focus();
  };
  document.addEventListener('pointerdown', event => { if (!menu.contains(event.target)) closeMenu(); });
  window.addEventListener('blur', () => { closeMenu(); releasePointer(); });
  window.addEventListener('resize', () => closeMenu());
  main.onscroll = () => closeMenu();

  // Compare local calendar dates, including when the day has 23 or 25 hours.
  const day = date => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
  const timeFormat = new Intl.DateTimeFormat('ko-KR', { hour: 'numeric', minute: '2-digit' });
  function section(item, today) {
    if (item.pinned) return 0;
    const age = today - item.calendarDay;
    return age <= 0 ? 1 : age === 1 ? 2 : age < 7 ? 3 : age < 30 ? 4 : 5;
  }
  function when(date, now) {
    const age = day(now) - day(date);
    if (age <= 0) return timeFormat.format(date);
    if (age === 1) return '어제';
    return (now.getFullYear() === date.getFullYear() ? '' : date.getFullYear() + '년 ') +
      (date.getMonth() + 1) + '월 ' + date.getDate() + '일';
  }

  function markTab(row) {
    const state = tabs.get(row.dataset.key);
    const leaving = row.classList.contains('leaving');
    if (row.dataset.tab === state && !leaving) return;
    const open = row.firstElementChild;
    const tab = state === 'active' ? '현재 탭' : state === 'open' ? '열린 탭' : '';
    const note = [tab, leaving && '상태가 바뀌어 마우스가 목록을 벗어나면 숨겨집니다.'].filter(Boolean).join(' · ');
    if (tab) row.dataset.tab = state;
    else delete row.dataset.tab;
    open.title = open.dataset.tooltip + (note ? ' · ' + note : '');
    if (note) open.setAttribute('aria-description', note);
    else open.removeAttribute('aria-description');
  }

  const byKey = new Map();
  const rowCache = new Map();
  const groupViews = new Map();
  const countFormat = new Intl.NumberFormat('ko-KR');

  // The tool buttons, scrollbar and sidebar width can all change the space
  // available for a match. Observe only search results, never measure per row.
  const titleResize = new ResizeObserver(entries => {
    for (const { target, contentRect } of entries) {
      const view = rowCache.get(target.closest('.row')?.dataset.key);
      if (view?.title === target && view.query && contentRect.width > 0 && view.width !== contentRect.width) {
        view.width = contentRect.width;
        paintSearchTitle(target, view.fullTitle, view.query, view.width);
      }
    }
  });
  function forgetRow(key) {
    titleResize.unobserve(rowCache.get(key).title);
    rowCache.delete(key);
  }

  function indexItem(item) {
    const value = { ...item, searchTitle: item.title.normalize().toLowerCase(),
      calendarDay: day(new Date(item.updatedAt)) };
    byKey.set(value.key, value);
    return value;
  }

  function createRow(key, provider) {
    const row = el('div', 'row ' + provider);
    row.dataset.key = key;
    const open = el('button', 'open');
    const title = el('span', 'title');
    title.dir = 'auto';
    const meta = el('span', 'meta'), folder = el('span', 'folder'), time = el('time', '');
    meta.append(folder, time);
    const copy = el('span', 'copy');
    copy.append(title, meta);
    const logo = el('span', 'logo');
    logo.setAttribute('aria-hidden', 'true');
    open.append(logo, copy);
    open.onclick = event => openSession(key, event);
    const actions = el('div', 'row-tools');
    const pin = tool('pin', favoriteLabel(false), () => post('pin', key));
    actions.append(
      pin,
      tool('edit', '제목 변경 (F2)', () => post('rename', key)),
      tool('more', '세션 작업', e => {
        const rect = e.currentTarget.getBoundingClientRect();
        showMenu(row, rect.right - 175, rect.bottom);
      })
    );
    row.oncontextmenu = event => {
      event.preventDefault();
      const rect = open.getBoundingClientRect();
      showMenu(row, event.clientX || rect.left, event.clientY || rect.bottom);
    };
    row.append(open, actions);
    return { row, open, title, meta, folder, time, pin };
  }

  function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }

  function rowFor(item, now, today, query, titleWidth) {
    let view = rowCache.get(item.key);
    if (!view) {
      view = createRow(item.key, item.provider);
      rowCache.set(item.key, view);
    }
    const { row, open, title, folder, meta, time, pin } = view;
    const leaving = pendingOrder && !matchesState(item, tabs.has(item.key));
    if (row.classList.contains('leaving') !== leaving) {
      row.classList.toggle('leaving', leaving);
      view.item = null;
    }
    if (view.fullTitle !== item.title || view.query !== query) {
      if (query && !view.query) titleResize.observe(title);
      if (!query && view.query) titleResize.unobserve(title);
      view.width = query ? view.width || titleWidth : 0;
      view.fullTitle = item.title;
      view.query = query;
      paintSearchTitle(title, item.title, query, view.width);
    }
    if (view.item !== item || view.today !== today) {
      view.item = item;
      view.today = today;
      row.dataset.pinned = String(item.pinned);
      pin.title = favoriteLabel(item.pinned);
      pin.setAttribute('aria-label', pin.title);
      pin.setAttribute('aria-pressed', String(item.pinned));
      setText(folder, item.folder);
      const date = item.updatedAt ? new Date(item.updatedAt) : null;
      const timestamp = date ? when(date, now) : '';
      setText(time, timestamp);
      const status = item.activity === 'running' ? '작업 중' : item.activity === 'unread' ? '완료' : '';
      if (status) {
        if (!view.badge) {
          view.badge = el('span', 'status');
          meta.append(view.badge);
        }
        view.badge.className = 'status ' + item.activity;
        setText(view.badge, status);
        view.badge.title = item.activity === 'unread' ? '새 응답이 도착했습니다. 세션을 열면 표시가 사라집니다.' : '응답을 작성하거나 도구를 실행 중입니다.';
      } else if (view.badge) {
        view.badge.remove();
        view.badge = null;
      }
      const label = providers[item.provider] + ' · ' + item.title + '\n' + item.folder;
      open.setAttribute('aria-label', [label, item.pinned && '즐겨찾기', timestamp, status === '완료' ? '완료, 미확인' : status].filter(Boolean).join(' '));
      open.dataset.tooltip = label + (date ? ' · ' + date.toLocaleString('ko-KR') : '');
      open.title = open.dataset.tooltip;
      delete row.dataset.tab;
      open.removeAttribute('aria-description');
    }
    markTab(row);
    return row;
  }

  // Remove stale children before moving anything. Prepending a single session
  // must not detach all the other rows or disturb their keyboard focus.
  function reconcile(parent, children) {
    const wanted = new Set(children);
    for (const child of [...parent.children]) if (!wanted.has(child)) child.remove();
    let next = parent.firstElementChild;
    for (const child of children) {
      if (child === next) next = next.nextElementSibling;
      else parent.insertBefore(child, next);
    }
  }

  function createGroup(index) {
    const name = sections[index];
    const heading = el('button', 'group');
    heading.append(icon('arrow'));
    if (index === 0) {
      const star = icon('pin');
      star.classList.add('star');
      heading.append(star);
    }
    const count = el('span', '');
    heading.append(name, count);
    const entries = el('div', 'entries');
    const more = el('button', 'load-more');
    heading.onclick = () => {
      entries.hidden = !entries.hidden;
      heading.setAttribute('aria-expanded', String(!entries.hidden));
      const target = isFiltering() ? filteredCollapsed : collapsed;
      if (entries.hidden) target.add(name);
      else target.delete(name);
      if (target === collapsed) save();
    };
    more.onclick = () => {
      const limit = limits.get(name) || step;
      limits.set(name, limit + step);
      render(false, pendingOrder);
      entries.children[limit]?.querySelector('.open')?.focus({ preventScroll: true });
    };
    return { heading, count, entries, more };
  }

  // Incoming messages always update the model. While the pointer is over the
  // list keep the current visual order (including day groups) for existing
  // hits. A favorite change or an explicit filter action applies immediately.
  let pointerInside = false, pendingOrder = false, displayed = [];
  function flushOrder() {
    if (pendingOrder && !pointerInside && !menuRow) render();
  }
  function releasePointer() {
    pointerInside = false;
    flushOrder();
  }
  main.onpointerenter = event => { if (event.pointerType !== 'touch') pointerInside = true; };
  main.onpointerleave = releasePointer;
  main.onpointercancel = releasePointer;
  window.addEventListener('focus', () => { pointerInside = main.matches(':hover'); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { closeMenu(); releasePointer(); }
  });

  function layoutFor(buckets, automatic) {
    pendingOrder = false;
    if (!automatic || !(pointerInside || menuRow) || !displayed.some(bucket => bucket.length)) return buckets;
    // Keep the slots of sessions that just changed status too. Otherwise,
    // completing the row above the cursor could move a different one under it.
    // Never keep a removed session or defer a deliberate pin or title edit.
    const stable = displayed.map(bucket => bucket.map(old => byKey.get(old.key)));
    if (stable.some((bucket, i) => bucket.some((item, j) =>
      !item || item.pinned !== displayed[i][j].pinned || item.title !== displayed[i][j].title))) return buckets;
    pendingOrder = buckets.some((bucket, i) => bucket.length !== stable[i].length ||
      bucket.some((item, j) => item !== stable[i][j]));
    return pendingOrder ? stable : buckets;
  }

  const visibleRows = () => groups.querySelectorAll('.entries:not([hidden]) .row');
  function inViewport(row) {
    const bounds = row.getBoundingClientRect(), viewport = main.getBoundingClientRect();
    return bounds.bottom > viewport.top && bounds.top < viewport.bottom;
  }
  function render(reset = false, automatic = false) {
    const active = document.activeElement;
    const focusedRow = active.closest('.row') || (menu.contains(active) ? menuRow : null);
    const usingKeyboard = focusedRow && !menuRow && active.matches(':focus-visible') && inViewport(focusedRow);
    const previousIndex = focusedRow ? [...visibleRows()].indexOf(focusedRow) : -1;
    const scroll = reset ? 0 : main.scrollTop;
    const now = new Date(), today = day(now);
    const query = search.value.normalize().trim().toLowerCase();
    const titleWidth = query ? main.clientWidth - (innerWidth <= 250 ? 43 : 53) : 0;
    const buckets = sections.map(() => []);
    const counts = { all: 0, codex: 0, claude: 0 };
    const states = { open: 0, running: 0, unread: 0 };
    clear.hidden = !search.value;
    for (const item of data.items) {
      if (query && !item.searchTitle.includes(query)) continue;
      const selected = filter === 'all' || filter === item.provider;
      const open = tabs.has(item.key);
      if (selected) {
        if (open) states.open++;
        if ((!openOnly || open) && (item.activity === 'running' || item.activity === 'unread')) states[item.activity]++;
      }
      if (!matchesState(item, open)) continue;
      counts.all++;
      counts[item.provider]++;
      if (selected) buckets[section(item, today)].push(item);
    }
    for (const button of stateButtons) {
      const state = button.dataset.state;
      button.setAttribute('aria-pressed', String(state === 'open' ? openOnly : state === stateFilter));
      setText(button.querySelector('span'), countFormat.format(states[state]));
    }
    for (const button of filters) {
      const provider = button.dataset.provider;
      button.setAttribute('aria-pressed', String(provider === filter));
      setText(button.querySelector('span'), countFormat.format(counts[provider]));
    }
    const loading = data.loading.map(p => providers[p]).join(', ');
    const content = [];
    displayed = layoutFor(buckets, automatic);
    displayed.forEach((items, index) => {
      const name = sections[index];
      let view = groupViews.get(name);
      if (!items.length) {
        if (view) view.entries.replaceChildren();
        return;
      }
      if (!view) {
        view = createGroup(index);
        groupViews.set(name, view);
      }
      const { heading, count, entries, more } = view;
      const expanded = !(isFiltering() ? filteredCollapsed : collapsed).has(name);
      heading.setAttribute('aria-expanded', String(expanded));
      setText(count, countFormat.format(items.length));
      entries.hidden = !expanded;
      const limit = limits.get(name) || step;
      const rows = items.slice(0, limit).map(item => rowFor(item, now, today, query, titleWidth));
      if (items.length > limit) {
        setText(more, '더 보기 (' + countFormat.format(items.length - limit) + ')');
        rows.push(more);
      }
      reconcile(entries, rows);
      content.push(heading, entries);
    });
    reconcile(groups, content);
    // Retain a small working set for backspacing and quick filter switches.
    if (rowCache.size > step * 3) {
      for (const [key, view] of rowCache) {
        if (!view.row.isConnected) forgetRow(key);
        if (rowCache.size <= step * 3) break;
      }
    }
    if (menuRow && (reset || !menuRow.isConnected)) closeMenu();
    const empty = $('#empty');
    empty.hidden = content.length > 0;
    if (!empty.hidden) {
      const pending = loading && (filter === 'all' || data.loading.includes(filter));
      const hasState = openOnly || stateFilter;
      const filtered = query || filter !== 'all' || hasState;
      $('#empty p').textContent = pending ? '세션을 불러오는 중…'
        : openOnly && stateFilter ? (stateFilter === 'running'
          ? '열린 탭 중 작업 중인 세션이 없습니다.' : '열린 탭에 미확인 응답이 없습니다.')
        : hasState && !query && filter === 'all' ? stateEmpty[stateFilter || 'open']
        : filtered ? '조건에 맞는 세션이 없습니다.'
        : data.noFolder ? '열린 작업 폴더가 없습니다.' : '표시할 세션이 없습니다.';
      const action = $('#empty button');
      action.hidden = pending || (!filtered && scope.value === 'all');
      action.textContent = hasState ? '상태 필터 해제' : filtered ? '검색 및 필터 초기화' : '모든 프로젝트 보기';
      action.onclick = () => {
        if (hasState) selectState('');
        else if (filtered) { filter = 'all'; search.value = ''; save(); refilter(); }
        else { scope.value = 'all'; scope.onchange(); }
      };
    }
    main.scrollTop = scroll;
    if (previousIndex >= 0 && document.activeElement !== active) {
      const rows = visibleRows();
      const nearest = rows[Math.min(previousIndex, rows.length - 1)];
      const target = focusedRow.isConnected && !focusedRow.parentElement.hidden
        ? focusedRow.querySelector('.open') : nearest?.querySelector('.open');
      (target || $('#states [aria-pressed=true]') || search).focus({ preventScroll: true });
    }
    if (usingKeyboard && !pointerInside && document.activeElement.closest('.row')) {
      document.activeElement.scrollIntoView({ block: 'nearest' });
    }
  }

  function refilter() { limits.clear(); filteredCollapsed.clear(); render(true); }
  function selectState(state) {
    if (state === 'open') openOnly = !openOnly;
    else if (state) stateFilter = state === stateFilter ? '' : state;
    else { stateFilter = ''; openOnly = false; }
    save();
    refilter();
  }
  for (const button of stateButtons) button.onclick = () => selectState(button.dataset.state);
  search.oninput = refilter;
  clear.onclick = () => { search.value = ''; search.focus(); refilter(); };
  scope.onchange = () => {
    limits.clear();
    filteredCollapsed.clear();
    main.scrollTop = 0;
    api.postMessage({ action: 'scope', scope: scope.value });
  };
  $('#new').onclick = () => post('new');
  for (const button of filters) {
    button.onclick = () => { filter = button.dataset.provider; save(); refilter(); };
  }

  document.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    const key = event.key;
    const row = event.target.closest('.row') ?? menuRow;
    if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === 'f') {
      closeMenu();
      search.focus();
      search.select();
    } else if (key === 'Escape' && menuRow) closeMenu(true);
    else if (key === 'Escape' && search.value) clear.click();
    else if (key === 'Escape' && (openOnly || stateFilter)) selectState('');
    else if (key === 'Enter' && (event.target === search || event.target.matches('.row > .open'))) {
      const target = row || groups.querySelector('.entries:not([hidden]) .row');
      if (target && !event.repeat) openSession(target.dataset.key, event);
    } else if (key === 'F2' && row) {
      closeMenu(true);
      post('rename', row.dataset.key);
    } else if (row && !menuRow && ['ArrowDown', 'ArrowUp'].includes(key)) {
      const next = row.nextElementSibling;
      if (key === 'ArrowDown' && next?.matches('.load-more')) {
        next.click();
        document.activeElement.scrollIntoView({ block: 'nearest' });
      } else {
        const list = [...visibleRows()];
        const index = list.indexOf(row) + (key === 'ArrowDown' ? 1 : -1);
        if (index < 0) search.focus();
        else list[index]?.querySelector('.open').focus();
      }
    } else if (key === 'ArrowDown' && event.target === search) {
      groups.querySelector('.entries:not([hidden]) .open')?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  });

  function applyActivity(changes) {
    let changed = false, reorder = false;
    for (const change of changes) {
      const item = byKey.get(change.key);
      if (!item) continue; // A different scope may have replaced the list.
      const activity = change.activity || undefined;
      if (item.updatedAt === change.updatedAt && item.activity === activity) continue;
      if (change.updatedAt !== item.updatedAt) {
        item.updatedAt = change.updatedAt;
        item.calendarDay = day(new Date(item.updatedAt));
        reorder = true;
      }
      item.activity = activity;
      const view = rowCache.get(item.key);
      if (view) view.item = null;
      changed = true;
    }
    if (!changed) return;
    if (reorder) data.items.sort((a,b) => Number(b.pinned) - Number(a.pinned) ||
      b.updatedAt - a.updatedAt || a.key.localeCompare(b.key));
    render(false, true);
  }

  window.addEventListener('message', ({ data: message }) => {
    if (message?.type === 'activity') return applyActivity(message.changes);
    if (message?.type !== 'sessions' && message?.type !== 'tabs') return;
    const previous = tabs;
    tabs = new Map(message.tabs || []);
    if (message.type === 'tabs') {
      const membershipChanged = tabs.size !== previous.size || [...tabs.keys()].some(key => !previous.has(key));
      if (membershipChanged && openOnly) return render(false, true);
      for (const key of new Set([...previous.keys(), ...tabs.keys()])) {
        const view = rowCache.get(key);
        if (view && previous.get(key) !== tabs.get(key)) markTab(view.row);
      }
      if (membershipChanged) {
        const query = search.value.normalize().trim().toLowerCase();
        let count = 0;
        for (const key of tabs.keys()) {
          const item = byKey.get(key);
          if (item && (filter === 'all' || filter === item.provider) && item.searchTitle.includes(query)) count++;
        }
        setText($('#states [data-state=open] span'), countFormat.format(count));
      }
      return;
    }
    const reset = message.scope !== data.scope;
    if (reset || !message.items.length) initialLoad = true;
    byKey.clear();
    data = { ...message, items: message.items.map(indexItem) };
    for (const key of rowCache.keys()) if (!byKey.has(key)) forgetRow(key);
    scope.value = data.scope;
    const loading = data.loading.map(p => providers[p]).join(', ');
    setText($('#progress'), loading ? loading + ' 불러오는 중' : '');
    $('#alerts').replaceChildren(...data.problems.map(text => el('p', '', text)));
    render(reset, !reset && !initialLoad);
    if (!data.loading.length) initialLoad = false;
  });
  render();
  const closeMcp = setupMcp(api, () => closeUsage());
  const closeUsage = setupUsage(api, () => closeMcp());
  post('ready');
})();
