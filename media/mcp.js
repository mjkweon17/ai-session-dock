'use strict';

function setupMcp(api, closeUsage) {
  const panel = document.getElementById('mcp');
  const $ = selector => panel.querySelector(selector);
  const toggle = $('#mcp-toggle'), refresh = $('#mcp-refresh'), details = $('#mcp-details');
  const summary = $('#mcp-summary'), list = $('#mcp-list'), notice = $('#mcp-notice');
  const folder = $('#mcp-folder'), folders = $('#mcp-folders'), time = $('#mcp-time');
  const names = {codex:'Codex', claude:'Claude Code'};
  const columns = Object.keys(names);
  const labels = [...panel.querySelectorAll('.mcp-labels span')].slice(1);
  let providers = columns;
  const states = {
    connected:t('mcpConnected'), auth:t('mcpAuth'), failed:t('mcpFailed'), pending:t('mcpPending'), disabled:t('mcpDisabled'),
    unknown:t('mcpUnknown'), absent:t('mcpAbsent'), checking:t('mcpChecking'), offline:t('mcpOffline')
  };
  const advice = {
    auth:t('mcpAdviceAuth'), failed:t('mcpAdviceFailed'), disabled:t('mcpAdviceDisabled'),
    unknown:t('mcpAdviceUnknown'), pending:t('mcpAdvicePending'), offline:t('mcpAdviceOffline'),
    absent:t('mcpAdviceAbsent'), checking:t('mcpAdviceChecking')
  };
  const issues = ['auth', 'failed', 'unknown', 'pending'];
  const fmt = new Intl.DateTimeFormat(locale,{hourCycle:'h23',hour:'2-digit',minute:'2-digit'});
  const zone = fmt.resolvedOptions().timeZone;
  const zoneLabel = zone === 'Asia/Seoul' ? 'KST' : zone;
  let data, expanded = false, selected = '', staleTimer, requested;
  $('.mcp-labels span:last-child').title = t('mcpClaudeScope');
  $('.mcp-labels span:nth-child(2)').title = t('mcpCodexScope');

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function counts(value) {
    if (!value?.servers) return value;
    const { checkedAt, servers, partial } = value;
    return { checkedAt, partial, total:servers.length,
      connected:servers.filter(row=>row.state==='connected').length,
      alert:servers.some(row=>issues.includes(row.state)) };
  }

  function drawSummary(key) {
    const value = counts(data.values[key]);
    const short = key === 'codex' ? 'Codex' : 'Claude';
    const brief = el('span', 'mcp-brief ' + key);
    const icon = el('span','logo');
    icon.setAttribute('aria-hidden','true');
    const { connected, total } = value || {};
    const busy = data.pending.includes(key);
    const label = busy ? '…' : !value || value.unavailable ? '—' : !total ? t('mcpNone')
      : connected+'/'+total + (value.partial ? '+' : '');
    const status = busy ? states.checking : !value ? t('mcpUnchecked') : value.unavailable ? states.offline
      : t('mcpConnectionCount', { total, connected });
    brief.classList.toggle('mcp-alert', !busy && (value?.unavailable || value?.partial || value?.alert));
    brief.append(icon, el('span','mcp-provider', short), el('b','',label));
    brief.title = names[key] + ' · ' + status + (value ? ' · ' + fmt.format(value.checkedAt) + ' ' + zoneLabel : '');
    brief.setAttribute('aria-label',brief.title);
    return brief;
  }

  function serverRows() {
    const byProvider = providers.map(key=>new Map((data.values[key]?.servers || []).map(row=>[row.name,row])));
    const names = new Set(byProvider.flatMap(map=>[...map.keys()]));
    return [...names].map(name=>{
      const cells = providers.map((key,i)=>{
        if (data.pending.includes(key)) return {state:'checking'};
        if (!data.values[key] || data.values[key].unavailable) return {state:'offline'};
        return byProvider[i].get(name) || {state:data.values[key].partial ? 'unknown' : 'absent'};
      });
      return {name,cells,alert:cells.some(cell=>issues.includes(cell.state))};
    }).sort((a,b)=>Number(b.alert)-Number(a.alert) || a.name.localeCompare(b.name,locale));
  }

  function detailFor(cells) {
    const detail = el('div','mcp-detail');
    detail.id = 'mcp-selected';
    cells.forEach(({state, tools}, index)=>{
      const name = names[providers[index]];
      if (state !== 'connected') {
        detail.append(el('p',issues.includes(state) ? 'mcp-advice' : '',name+' · '+advice[state]));
      } else if (!tools?.length) {
        detail.append(el('p','',name+' · '+(tools ? t('mcpTools', {count:0}) : t('mcpNoToolsList'))));
      } else {
        const disclosure = el('details','mcp-tools');
        const count = tools.length;
        const toolCount = count === 1 ? t('mcpOneTool', { count }) : t('mcpTools', { count });
        disclosure.append(el('summary','',name + ' · ' + toolCount));
        disclosure.ontoggle = () => {
          if (!disclosure.open || disclosure.childElementCount > 1) return;
          const ul = el('ul','');
          for (const tool of tools) ul.append(el('li','',tool));
          disclosure.append(ul);
        };
        detail.append(disclosure);
      }
    });
    return detail;
  }

  function serverButton({name,cells}) {
    const button = el('button','mcp-columns mcp-server');
    const label = el('span','mcp-name');
    label.append(el('i','mcp-arrow'), el('span','',name));
    button.append(label);
    button.dataset.server = name;
    button.title = t('mcpServerDetails', { server: name });
    button.setAttribute('aria-expanded', String(selected === name));
    button.setAttribute('aria-label',name+' · '+cells.map((cell,i)=>names[providers[i]]+' '+states[cell.state]).join(' · '));
    if (selected === name) button.setAttribute('aria-controls','mcp-selected');
    for (const [i,{state}] of cells.entries()) {
      const cell = el('span','mcp-cell mcp-'+state,states[state]);
      if (state === 'absent' && providers[i] === 'claude') cell.title = t('mcpClaudeAbsent');
      button.append(cell);
    }
    button.onclick = () => {
      const prior = list.querySelector('button[aria-expanded=true]');
      prior?.setAttribute('aria-expanded','false');
      prior?.removeAttribute('aria-controls');
      $('#mcp-selected')?.remove();
      selected = selected === name ? '' : name;
      if (selected) {
        button.setAttribute('aria-expanded','true');
        button.setAttribute('aria-controls','mcp-selected');
        button.after(detailFor(cells));
        const detail = $('#mcp-selected');
        const bottom = details.getBoundingClientRect().bottom;
        const fromTop = button.getBoundingClientRect().top - details.getBoundingClientRect().top;
        if (detail.getBoundingClientRect().bottom > bottom && fromTop > 0) {
          details.scrollTop += Math.min(fromTop, detail.getBoundingClientRect().bottom-bottom+4);
        }
      }
    };
    return button;
  }

  function showAge() {
    clearTimeout(staleTimer);
    const checks = providers.map(key=>data.values[key]?.checkedAt).filter(Boolean);
    const oldest = Math.min(...checks);
    const remaining = oldest + data.ttl - Date.now();
    const stale = checks.length > 0 && remaining <= 0;
    const latest = checks.length ? fmt.format(Math.max(...checks)) : '';
    const label = data.pending.length ? t('mcpCheckingNow') : !checks.length ? t('mcpUnchecked')
      : stale ? t('mcpStale', { time: latest }) : t('mcpUpdated', { time: latest });
    time.textContent = label;
    time.title = t('mcpCheckScope', { zone });
    summary.classList.toggle('mcp-old', stale && !data.pending.length);
    toggle.title = (expanded ? t('mcpCollapse') : t('mcpExpand')) + ' · ' + label;
    if (checks.length && remaining > 0 && !data.pending.length) staleTimer = setTimeout(showAge, remaining+20);
  }

  function render() {
    if (!data) return;
    panel.hidden = data.private === true || providers.length === 0;
    panel.classList.toggle('single-provider', providers.length === 1);
    labels.forEach((label, i) => { label.hidden = !providers.includes(columns[i]); });
    toggle.setAttribute('aria-expanded',String(expanded));
    details.hidden = !expanded;
    if (!expanded) {
      selected = '';
      list.replaceChildren();
      notice.textContent = '';
      folder.textContent = '';
      folder.removeAttribute('title');
      folders.replaceChildren();
      data.folders = [];
      data.values = Object.fromEntries(Object.entries(data.values).map(([key,value])=>[key,counts(value)]));
    }
    if (panel.hidden) {
      clearTimeout(staleTimer);
      time.textContent = '';
      toggle.removeAttribute('title');
      summary.replaceChildren();
      return;
    }
    refresh.disabled = data.pending.length > 0;
    if (!data.pending.length && !providers.some(key => data.values[key])) {
      summary.replaceChildren(el('span','mcp-first',t('mcpFirst')));
    } else summary.replaceChildren(...providers.map(drawSummary));
    showAge();
    if (!expanded) return;
    const multiple = data.folders.length > 1;
    folder.hidden = multiple;
    folders.hidden = !multiple;
    const name = data.folders[data.index];
    folder.textContent = t('mcpFolderLabel', { name });
    folder.title = t('mcpFolderHint', { name });
    if (multiple) {
      folders.replaceChildren(...data.folders.map((name,i)=>new Option((i+1)+'. '+name,String(i))));
      folders.selectedIndex = data.index;
    } else folders.replaceChildren();
    if (providers.some(key => Number.isInteger(data.values[key]?.total))) {
      selected = '';
      list.replaceChildren();
      $('.mcp-labels').hidden = true;
      notice.textContent = data.pending.length ? t('mcpLoadingServers') : t('mcpExpired');
      return;
    }
    const scroll = details.scrollTop;
    const focused = document.activeElement.closest('.mcp-server')?.dataset.server;
    const rows = serverRows();
    const failed = providers.filter(k=>data.values[k]?.unavailable && !data.pending.includes(k));
    const partial = providers.filter(k=>data.values[k]?.partial && !data.pending.includes(k));
    notice.textContent = failed.length ? t('mcpFailure', { providers: failed.map(k=>names[k]).join(' · ') })
      : partial.length ? t('mcpPartial', { providers: partial.map(k=>names[k]).join(' · ') })
      : !rows.length ? data.pending.length ? t('mcpLoadingServers') : t('mcpNoServers') : '';
    $('.mcp-labels').hidden = !rows.length;
    if (!rows.some(row=>row.name===selected)) selected = '';
    const content = document.createDocumentFragment();
    let focus;
    for (const row of rows) {
      const button = serverButton(row);
      content.append(button);
      if (focused === row.name) focus = button;
      if (selected === row.name) content.append(detailFor(row.cells));
    }
    list.replaceChildren(content);
    details.scrollTop = scroll;
    focus?.focus({preventScroll:true});
  }

  function setExpanded(value, force = false) {
    if (value) closeUsage();
    requested = value;
    expanded = value;
    if (!value) render();
    api.postMessage(force ? {action:'mcpRefresh'} : {action:'mcpView',expanded:value});
  }

  toggle.onclick = () => setExpanded(!expanded);
  refresh.onclick = () => setExpanded(true,true);
  folders.onchange = () => api.postMessage({action:'mcpFolder',index:folders.selectedIndex});
  window.addEventListener('message', ({data:message})=>{
    if (message?.type !== 'mcp') return;
    if (!message.reset && !message.private && requested !== undefined && requested !== message.expanded) return;
    requested = undefined;
    if (data?.index !== message.index) { selected=''; details.scrollTop=0; }
    providers = columns.filter(key => !message.providers || message.providers.includes(key));
    data = { ...message, pending: message.pending.filter(key => providers.includes(key)) };
    expanded = !message.private && providers.length > 0 && data.expanded;
    render();
  });
  return () => { if (expanded) setExpanded(false); };
}
