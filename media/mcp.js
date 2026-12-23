'use strict';

function setupMcp(api, closeUsage) {
  const panel = document.getElementById('mcp');
  const $ = selector => panel.querySelector(selector);
  const toggle = $('#mcp-toggle'), refresh = $('#mcp-refresh'), details = $('#mcp-details');
  const summary = $('#mcp-summary'), list = $('#mcp-list'), notice = $('#mcp-notice');
  const folder = $('#mcp-folder'), folders = $('#mcp-folders'), time = $('#mcp-time');
  const providers = ['codex','claude'];
  const names = {codex:'Codex', claude:'Claude Code'};
  const states = {
    connected:'연결', auth:'인증 필요', failed:'실패', pending:'초기화 지연', disabled:'비활성',
    unknown:'미확인', absent:'미등록', checking:'확인 중', offline:'조회 불가'
  };
  const advice = {
    auth:'인증을 마친 뒤 ↻로 다시 확인하세요.',
    failed:'연결에 실패했습니다. 서버 실행 상태와 연결 설정을 확인하세요.',
    disabled:'설정에서 사용 중지한 서버입니다.',
    unknown:'연결을 확인하지 못했습니다. 잠시 후 다시 확인하세요.',
    pending:'마지막 조회 시 초기화가 끝나지 않았습니다. 다시 확인하세요.',
    offline:'목록을 가져오지 못했습니다. 설치 및 로그인 상태를 확인하세요.',
    absent:'확인한 설정에 등록되어 있지 않습니다.',
    checking:'연결을 확인하고 있습니다.'
  };
  const issues = ['auth', 'failed', 'unknown', 'pending'];
  const fmt = new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',hourCycle:'h23',hour:'2-digit',minute:'2-digit'});
  let data, expanded = false, selected = '', staleTimer, requested;
  $('.mcp-labels span:last-child').title = 'Claude Code 사용자 설정과 폴더별 로컬 설정 기준 · 프로젝트 .mcp.json 제외';
  $('.mcp-labels span:nth-child(2)').title = 'Codex의 현재 폴더 설정에 명시된 서버 기준';

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function drawSummary(key) {
    const value = data.values[key];
    const short = key === 'codex' ? 'Codex' : 'Claude';
    const brief = el('span', 'mcp-brief ' + key);
    const icon = el('span','logo');
    icon.setAttribute('aria-hidden','true');
    const servers = value?.servers || [];
    const connected = servers.filter(row => row.state === 'connected').length;
    const busy = data.pending.includes(key);
    const label = busy ? '…' : !value || value.unavailable ? '—' : !servers.length ? '없음'
      : connected+'/'+servers.length + (value.partial ? '+' : '');
    const status = busy ? '확인 중' : !value ? '확인 전' : value.unavailable ? '조회 불가'
      : '등록 ' + servers.length + '개 중 ' + connected + '개 연결';
    brief.classList.toggle('mcp-alert', !busy && (value?.unavailable || value?.partial || servers.some(row=>issues.includes(row.state))));
    brief.append(icon, el('span','mcp-provider', short), el('b','',label));
    brief.title = names[key] + ' · ' + status + (value ? ' · ' + fmt.format(value.checkedAt) + ' KST' : '');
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
    }).sort((a,b)=>Number(b.alert)-Number(a.alert) || a.name.localeCompare(b.name,'ko'));
  }

  function detailFor(cells) {
    const detail = el('div','mcp-detail');
    detail.id = 'mcp-selected';
    cells.forEach(({state, tools}, index)=>{
      const name = names[providers[index]];
      if (state !== 'connected') {
        detail.append(el('p',issues.includes(state) ? 'mcp-advice' : '',name+' · '+advice[state]));
      } else if (!tools?.length) {
        detail.append(el('p','',name+' · '+(tools?'도구 0개':'도구 목록 미제공')));
      } else {
        const disclosure = el('details','mcp-tools');
        disclosure.append(el('summary','',name + ' · 도구 ' + tools.length + '개'));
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
    button.title = name + ' · 상태 및 도구 보기';
    button.setAttribute('aria-expanded', String(selected === name));
    button.setAttribute('aria-label',name+' · '+cells.map((cell,i)=>names[providers[i]]+' '+states[cell.state]).join(' · '));
    if (selected === name) button.setAttribute('aria-controls','mcp-selected');
    for (const [i,{state}] of cells.entries()) {
      const cell = el('span','mcp-cell mcp-'+state,states[state]);
      if (state === 'absent' && i === 1) cell.title = 'Claude Code 사용자·로컬 설정에 없음 · 프로젝트 .mcp.json 제외';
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
    const label = data.pending.length ? '확인 중…' : checks.length
      ? (stale ? '갱신 필요 · ' : '최근 조회 ') + fmt.format(Math.max(...checks)) : '확인 전';
    time.textContent = label;
    time.title = '한국 시간 · 현재 폴더의 별도 조회 결과입니다. 열린 탭의 상태는 다를 수 있습니다.';
    summary.classList.toggle('mcp-old', stale && !data.pending.length);
    toggle.title = (expanded ? 'MCP 접기' : 'MCP 연결 확인 · 등록한 서버가 실행될 수 있습니다.') + ' · ' + label;
    if (checks.length && remaining > 0 && !data.pending.length) staleTimer = setTimeout(showAge, remaining+20);
  }

  function render() {
    if (!data) return;
    panel.hidden = false;
    toggle.setAttribute('aria-expanded',String(expanded));
    details.hidden = !expanded;
    refresh.disabled = data.pending.length > 0;
    if (!data.pending.length && !Object.keys(data.values).length) {
      summary.replaceChildren(el('span','mcp-first','펼쳐서 확인'));
    } else summary.replaceChildren(...providers.map(drawSummary));
    showAge();
    if (!expanded) {
      selected = '';
      list.replaceChildren();
      return;
    }
    const multiple = data.folders.length > 1;
    folder.hidden = multiple;
    folders.hidden = !multiple;
    folder.textContent = data.folders[data.index];
    folder.title = folder.textContent + ' · 작업 폴더 기준';
    if (multiple) {
      folders.replaceChildren(...data.folders.map((name,i)=>new Option((i+1)+'. '+name,String(i))));
      folders.selectedIndex = data.index;
    }
    const scroll = details.scrollTop;
    const focused = document.activeElement.closest('.mcp-server')?.dataset.server;
    const rows = serverRows();
    const failed = providers.filter(k=>data.values[k]?.unavailable && !data.pending.includes(k));
    const partial = providers.filter(k=>data.values[k]?.partial && !data.pending.includes(k));
    notice.textContent = failed.length ? failed.map(k=>names[k]).join(' · ')+' 목록 조회 불가'
      : partial.length ? partial.map(k=>names[k]).join(' · ')+' 일부 서버 이름 확인 불가'
      : !rows.length ? data.pending.length ? '등록된 서버를 확인하고 있습니다…' : '확인한 설정에 등록된 MCP 서버가 없습니다.' : '';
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
    if (!message.reset && requested !== undefined && requested !== message.expanded) return;
    requested = undefined;
    if (data?.index !== message.index) { selected=''; details.scrollTop=0; }
    data = message;
    expanded = data.expanded;
    render();
  });
  return () => { if (expanded) setExpanded(false); };
}
