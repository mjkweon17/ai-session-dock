'use strict';
(() => {
  const api = acquireVsCodeApi();
  const $ = selector => document.querySelector(selector);
  const scope = $('#scope'), search = $('#search'), clear = $('#clear');
  const main = $('main'), groups = $('#groups'), menu = $('#menu');
  const modifier = /^Mac/i.test(navigator.userAgentData?.platform || navigator.platform) ? '⌘' : 'Ctrl+';
  search.title = t('listSearchShortcuts', { modifier, help: search.title });
  $('[data-command=beside] span').textContent = modifier + 'Enter';
  const filters = [...document.querySelectorAll('nav button')];
  const stateButtons = [...document.querySelectorAll('#states button')];
  const stateEmpty = { open: t('listNoOpen'), running: t('listNoRunning'), unread: t('listNoUnread') };
  const badges = {
    running: { label: t('listRunning'), tip: t('listRunningTip') },
    waiting: { label: t('listWaiting'), tip: t('listWaitingTip') },
    unread: { label: t('listUnread'), tip: t('listUnreadTip') }
  };
  const providers = { codex: 'Codex', claude: 'Claude Code' };
  const sections = [
    { id: 'favorites', label: t('listFavorites') }, { id: 'today', label: t('listToday') },
    { id: 'yesterday', label: t('listYesterday') }, { id: 'week', label: t('listWeek') },
    { id: 'month', label: t('listMonth') }, { id: 'older', label: t('listOlder') }
  ];
  const step = 60;
  const saved = api.getState();
  let revision = saved?.revision ?? 0;
  // Earlier versions persisted Korean headings. Keep their state when switching languages.
  const legacyGroups = new Map([
    ['고정됨', 'favorites'], ['즐겨찾기', 'favorites'], ['오늘', 'today'], ['어제', 'yesterday'],
    ['지난 7일', 'week'], ['지난 30일', 'month'], ['이전', 'older']
  ]);
  const collapsed = new Set((saved?.collapsed || []).map(name => legacyGroups.get(name) || name));
  const filteredCollapsed = new Set();
  let openOnly = saved?.openOnly === true || saved?.stateFilter === 'open';
  let stateFilter = ['running', 'unread'].includes(saved?.stateFilter) ? saved.stateFilter : '';
  let tabs = new Map();
  let filter = Object.hasOwn(providers, saved?.filter) ? saved.filter : 'all';
  let initialLoad = true;
  let data = { items: [], loading: ['codex', 'claude'], problems: [], scope: 'workspace' };
  let menuRow, limits = new Map();
  const post = (action, key) => api.postMessage({ action, key });
  const save = () => api.setState({ revision, filter, openOnly, stateFilter, collapsed: [...collapsed] });
  const isFiltering = () => Boolean(openOnly || stateFilter || search.value.trim());
  const groupState = item => item.activity === 'waiting' ? 'running' : item.activity;
  const matchesState = (item, open) => (!openOnly || open) && (!stateFilter || groupState(item) === stateFilter);
  const favoriteLabel = pinned => pinned ? t('listRemoveFavorite') : t('listAddFavorite');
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
    $('[data-command=rename]').hidden = Boolean(byKey.get(row.dataset.key)?.readOnly);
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
    const buttons = [...menu.querySelectorAll('button:not([hidden])')];
    const index = buttons.indexOf(document.activeElement) + (event.key === 'ArrowDown' ? 1 : -1);
    buttons[(index + buttons.length) % buttons.length].focus();
  };
  document.addEventListener('pointerdown', event => { if (!menu.contains(event.target)) closeMenu(); });
  window.addEventListener('blur', () => { closeMenu(); releasePointer(); });
  window.addEventListener('resize', () => closeMenu());
  main.onscroll = () => closeMenu();

  // Compare local calendar dates, including when the day has 23 or 25 hours.
  const day = date => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
  const timeFormat = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' });
  const dateFormat = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
  const yearFormat = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' });
  const tooltipFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' });
  function section(item, today) {
    if (item.pinned) return 0;
    const age = today - item.calendarDay;
    return age <= 0 ? 1 : age === 1 ? 2 : age < 7 ? 3 : age < 30 ? 4 : 5;
  }
  function when(date, now) {
    const age = day(now) - day(date);
    if (age <= 0) return timeFormat.format(date);
    if (age === 1) return t('listYesterday');
    return (now.getFullYear() === date.getFullYear() ? dateFormat : yearFormat).format(date);
  }

  function markTab(row) {
    const state = tabs.get(row.dataset.key);
    const leaving = row.classList.contains('leaving');
    if (row.dataset.tab === state && !leaving) return;
    const open = row.firstElementChild;
    const tab = state === 'active' ? t('listActiveTab') : state === 'open' ? t('listOpenTab') : '';
    const note = [tab, leaving && t('listLeaving')].filter(Boolean).join(' · ');
    if (tab) row.dataset.tab = state;
    else delete row.dataset.tab;
    open.title = open.dataset.tooltip + (note ? ' · ' + note : '');
    if (note) open.setAttribute('aria-description', note);
    else open.removeAttribute('aria-description');
  }

  let byKey = new Map();
  const rowCache = new Map();
  const groupViews = new Map();
  const countFormat = new Intl.NumberFormat(locale);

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

  function indexItems(items) {
    const next = new Map();
    const indexed = items.map(item => {
      const previous = byKey.get(item.key);
      const same = previous && previous.title === item.title && previous.folder === item.folder &&
        previous.provider === item.provider && previous.pinned === item.pinned &&
        previous.updatedAt === item.updatedAt && previous.activity === item.activity &&
        previous.readOnly === item.readOnly;
      const value = same ? previous : {
        ...item, searchTitle: item.title.normalize().toLowerCase(), calendarDay: day(new Date(item.updatedAt))
      };
      next.set(item.key, value);
      return value;
    });
    byKey = next;
    return indexed;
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
    const edit = tool('edit', t('listRename'), () => post('rename', key));
    actions.append(
      pin, edit,
      tool('more', t('listActions'), e => {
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
    return { row, open, title, meta, folder, time, pin, edit };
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
      view.edit.hidden = Boolean(item.readOnly);
      pin.title = favoriteLabel(item.pinned);
      pin.setAttribute('aria-label', pin.title);
      pin.setAttribute('aria-pressed', String(item.pinned));
      setText(folder, item.folder);
      const date = item.updatedAt ? new Date(item.updatedAt) : null;
      const timestamp = date ? when(date, now) : '';
      setText(time, timestamp);
      const badge = badges[item.activity];
      if (badge) {
        if (!view.badge) {
          view.badge = el('span', 'status');
          meta.append(view.badge);
        }
        view.badge.className = 'status ' + item.activity;
        setText(view.badge, badge.label);
        view.badge.title = badge.tip;
      } else if (view.badge) {
        view.badge.remove();
        view.badge = null;
      }
      const label = providers[item.provider] + ' · ' + item.title + '\n' + item.folder;
      open.setAttribute('aria-label', [label, item.pinned && t('listFavorite'), timestamp, item.activity === 'unread' ? t('listUnreadDescription') : badge?.label].filter(Boolean).join(' '));
      open.dataset.tooltip = label + (date ? ' · ' + tooltipFormat.format(date) : '');
      if (item.readOnly && !data.private) open.dataset.tooltip += ' · ' + t('listReadOnly');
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
    const { id, label } = sections[index];
    const heading = el('button', 'group');
    heading.append(icon('arrow'));
    if (index === 0) {
      const star = icon('pin');
      star.classList.add('star');
      heading.append(star);
    }
    const count = el('span', '');
    heading.append(label, count);
    const entries = el('div', 'entries');
    const more = el('button', 'load-more');
    heading.onclick = () => {
      entries.hidden = !entries.hidden;
      heading.setAttribute('aria-expanded', String(!entries.hidden));
      const target = isFiltering() ? filteredCollapsed : collapsed;
      if (entries.hidden) target.add(id);
      else target.delete(id);
      if (target === collapsed) save();
    };
    more.onclick = () => {
      const limit = limits.get(id) || step;
      limits.set(id, limit + step);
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
        const state = groupState(item);
        if ((!openOnly || open) && (state === 'running' || state === 'unread')) states[state]++;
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
      const { id } = sections[index];
      let view = groupViews.get(id);
      if (!items.length) {
        if (view) view.entries.replaceChildren();
        return;
      }
      if (!view) {
        view = createGroup(index);
        groupViews.set(id, view);
      }
      const { heading, count, entries, more } = view;
      const expanded = !(isFiltering() ? filteredCollapsed : collapsed).has(id);
      heading.setAttribute('aria-expanded', String(expanded));
      setText(count, countFormat.format(items.length));
      entries.hidden = !expanded;
      const limit = limits.get(id) || step;
      const rows = items.slice(0, limit).map(item => rowFor(item, now, today, query, titleWidth));
      if (items.length > limit) {
        setText(more, t('listMore', { count: countFormat.format(items.length - limit) }));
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
      const missing = data.providers?.length === 0;
      $('#empty p').textContent = missing ? t('listNoProviders')
        : pending ? t('listLoading')
        : openOnly && stateFilter ? (stateFilter === 'running'
          ? t('listNoOpenRunning') : t('listNoOpenUnread'))
        : hasState && !query && filter === 'all' ? stateEmpty[stateFilter || 'open']
        : filtered ? t('listNoMatch')
        : data.noFolder ? t('listNoFolder') : t('listEmpty');
      const action = $('#empty button');
      action.hidden = !missing && (pending || (!filtered && scope.value === 'all'));
      action.textContent = missing ? t('listSetup') : hasState ? t('listClearStatus') : filtered ? t('listClearFilters') : t('listShowAll');
      action.onclick = () => {
        if (missing) post('setup');
        else if (hasState) selectState('');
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
      if (!data.private) post('rename', row.dataset.key);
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
    const cleared = message.revision && message.revision !== revision;
    const maskChanged = !!message.private !== !!data.private;
    if (cleared || maskChanged) {
      closeMenu();
      search.value = '';
      clear.hidden = true;
      filteredCollapsed.clear();
      limits.clear();
      for (const key of rowCache.keys()) forgetRow(key);
    }
    if (cleared) {
      revision = message.revision;
      filter = 'all';
      openOnly = false;
      stateFilter = '';
      collapsed.clear();
      save();
    }
    $('#privacy').hidden = !message.private;
    const reset = cleared || maskChanged || message.scope !== data.scope;
    const available = message.providers || Object.keys(providers);
    if (!available.includes(filter)) filter = 'all';
    for (const button of filters) {
      button.hidden = button.dataset.provider !== 'all' && !available.includes(button.dataset.provider);
    }
    $('nav').hidden = !available.length;
    $('#new').disabled = !available.length;
    $('#new').title = available.length
      ? t('listStart', { providers: available.map(key => providers[key]).join(t('listOr')) })
      : t('listInstall');
    if (reset || !message.items.length) initialLoad = true;
    data = { ...message, items: indexItems(message.items) };
    for (const key of rowCache.keys()) if (!byKey.has(key)) forgetRow(key);
    scope.value = data.scope;
    const loading = data.loading.map(p => providers[p]).join(', ');
    setText($('#progress'), loading ? t('listLoadingFrom', { providers: loading }) : '');
    $('#alerts').replaceChildren(...data.problems.map(text => el('p', '', text)));
    render(reset, !reset && !initialLoad);
    if (!data.loading.length) initialLoad = false;
  });
  render();
  const closeMcp = setupMcp(api, () => closeUsage());
  const closeUsage = setupUsage(api, () => closeMcp());
  post('ready');
})();
