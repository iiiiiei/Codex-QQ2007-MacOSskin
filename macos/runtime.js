(() => {
  'use strict';

  // ===== 常量 =====
  const CONFIG_KEY = '__CODEX_2007_CONFIG__';
  const STATE_KEY = '__CODEX_2007_STATE__';
  const DISABLED_KEY = 'codex-2007-disabled';
  const STYLE_ID = 'codex-2007-style';
  const OVERLAY_ID = 'qq2007-overlay';
  const MODE_HOME = 'home';
  const MODE_NORMAL = 'normal';

  const config = window[CONFIG_KEY];
  if (!config || typeof config.css !== 'string' || !config.assets) {
    return { pass: false, reason: 'missing-config' };
  }
  if (localStorage.getItem(DISABLED_KEY) === '1') return { pass: false, reason: 'disabled' };

  if (window[STATE_KEY] && typeof window[STATE_KEY].cleanup === 'function') {
    window[STATE_KEY].cleanup({ restoreText: true });
  }

  const state = {
    version: config.version || '2.0.0',
    mode: MODE_HOME,
    observer: null,
    timers: new Set(),
    lastAgentState: 'online',
    qqClock: '--:--',
    overlayReady: false,
  };
  window[STATE_KEY] = state;

  const byId = (id) => document.getElementById(id);
  const create = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (typeof text === 'string') el.textContent = text;
    return el;
  };
  const makeImage = (src, alt, className) => {
    const img = create('img', className || '');
    img.src = src;
    img.alt = alt;
    img.draggable = false;
    return img;
  };
  const normalize = (v) => (v || '').replace(/\s+/g, ' ').trim();
  const setText = (node, value) => { if (node && node.textContent !== value) node.textContent = value; };
  const setTimer = (fn, delay) => {
    const t = window.setTimeout(() => { state.timers.delete(t); fn(); }, delay);
    state.timers.add(t);
    return t;
  };
  const clearTimers = () => {
    for (const t of state.timers) { window.clearTimeout(t); window.clearInterval(t); }
    state.timers.clear();
  };

  const isVisible = (el) => {
    if (!(el instanceof Element)) return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';
  };

  // ===== 原生控件查找 =====
  const findButton = ({ aria = [], text = [], within = document } = {}) => {
    const buttons = Array.from(within.querySelectorAll('button, [role="button"]'));
    return buttons.find((b) => {
      if (b.closest(`#${OVERLAY_ID}`)) return false;
      if (!isVisible(b)) return false;
      const a = normalize(b.getAttribute('aria-label'));
      const t = normalize(b.textContent);
      return aria.some((p) => p.test(a)) || text.some((p) => p.test(t));
    }) || null;
  };
  const nativeActions = {
    newTask: () => findButton({ aria: [/新建任务/i, /new task/i], text: [/^新建任务$/i] }),
    scheduled: () => findButton({ aria: [/已安排/i, /scheduled/i] }),
    plugins: () => findButton({ aria: [/插件/i, /plugins?/i] }),
    sites: () => findButton({ aria: [/站点/i, /sites?/i] }),
    pullRequests: () => findButton({ aria: [/拉取请求/i, /pull requests?/i] }),
    profile: () => findButton({ aria: [/个人资料/i, /profile/i, /账户/i, /account/i] }),
    search: () => findButton({ aria: [/^搜索$/i, /^search$/i] }),
  };
  const invoke = (action, fallback) => {
    const t = typeof action === 'function' ? action() : null;
    if (t instanceof HTMLElement) { t.click(); return true; }
    if (typeof fallback === 'function') return Boolean(fallback());
    return false;
  };

  // ===== 覆盖层构建（一次性，幂等） =====
  const installStyle = () => {
    byId(STYLE_ID)?.remove();
    const style = create('style');
    style.id = STYLE_ID;
    style.textContent = config.css;
    (document.head || document.documentElement).appendChild(style);
  };
  const setAssetVars = () => {
    const s = document.documentElement.style;
    s.setProperty('--qq2007-title-bg', `url("${config.assets.titleBg}")`);
    s.setProperty('--qq2007-toolbar-bg', `url("${config.assets.toolbarBg}")`);
    s.setProperty('--qq2007-panel-header-bg', `url("${config.assets.panelHeaderBg}")`);
    s.setProperty('--qq2007-status-bg', `url("${config.assets.statusBg}")`);
    s.setProperty('--qq2007-send-bg', `url("${config.assets.sendButton}")`);
    s.setProperty('--qq2007-folder-bg', `url("${config.assets.folderIcon}")`);
  };

  const makeTitlebar = () => {
    const bar = create('div');
    bar.id = 'qq2007-window-title';
    const identity = create('div', 'qq2007-title-identity');
    identity.appendChild(makeImage(config.assets.penguin2007, 'Codex企鹅'));
    const text = create('span', '', 'Codex 2007 - 新建任务');
    text.dataset.qqSessionTitle = 'true';
    identity.appendChild(text);
    bar.appendChild(identity);
    return bar;
  };

  const addToolButton = (container, def) => {
    const btn = create('button', 'qq2007-tool-button');
    btn.type = 'button';
    btn.title = def.title;
    btn.setAttribute('aria-label', def.title);
    btn.dataset.nativeAction = def.key;
    btn.appendChild(makeImage(config.assets[def.asset], ''));
    btn.appendChild(create('span', '', def.label));
    btn.addEventListener('click', () => invoke(def.action, def.fallback));
    container.appendChild(btn);
  };

  const makeToolbar = () => {
    const bar = create('nav');
    bar.id = 'qq2007-toolbar';
    bar.setAttribute('aria-label', 'Codex 2007 功能工具栏');
    const defs = [
      { key: 'new-task', label: '新建任务', title: '新建任务', asset: 'toolNew', action: nativeActions.newTask },
      { key: 'scheduled', label: '已安排', title: '打开已安排任务', asset: 'toolScheduled', action: nativeActions.scheduled },
      { key: 'plugins', label: '插件', title: '打开插件', asset: 'toolPlugins', action: nativeActions.plugins },
      { key: 'sites', label: '站点', title: '打开站点', asset: 'toolSites', action: nativeActions.sites },
      { key: 'pull-requests', label: '拉取请求', title: '打开拉取请求', asset: 'toolPullRequests', action: nativeActions.pullRequests },
      { key: 'chat', label: '聊天', title: '聚焦当前聊天', asset: 'toolChat', action: null, fallback: () => {
        const input = document.querySelector('.composer-surface-chrome textarea, .composer-surface-chrome [contenteditable="true"]');
        if (input instanceof HTMLElement) { input.focus(); return true; }
        return false;
      } },
    ];
    for (const d of defs) addToolButton(bar, d);
    return bar;
  };

  const makeLeft = () => {
    const wrap = create('div');
    wrap.id = 'qq2007-left';
    const header = create('button', 'qq2007-left-header');
    header.type = 'button';
    header.title = 'Codex 用户资料';
    header.appendChild(makeImage(config.assets.penguin2007, 'Codex企鹅'));
    header.appendChild(create('strong', '', 'Codex'));
    header.appendChild(makeImage(config.assets.caret, '', 'qq2007-left-caret'));
    header.addEventListener('click', () => invoke(nativeActions.profile));
    const profile = create('div', 'qq2007-left-profile');
    const user = create('button', 'qq2007-left-user');
    user.type = 'button';
    user.title = '打开 Codex 个人资料';
    user.appendChild(makeImage(config.assets.penguin2007, 'Codex企鹅'));
    const copy = create('span', 'qq2007-left-user-copy');
    copy.appendChild(create('strong', '', 'Codex 程序员'));
    const meta = create('span', 'qq2007-left-user-meta');
    const dot = makeImage(config.assets.onlineIcon, '', 'qq2007-status-icon');
    dot.dataset.qqAgentDot = 'left';
    const status = create('span', '', '在线');
    status.dataset.qqAgentStatus = 'left';
    const balance = create('span', '', 'Q币余额 --');
    balance.dataset.qqCoinBalance = 'left';
    meta.append(dot, status, balance);
    copy.appendChild(meta);
    user.appendChild(copy);
    user.addEventListener('click', () => invoke(nativeActions.profile));
    const search = create('button', 'qq2007-left-search');
    search.type = 'button';
    search.title = '搜索任务与项目';
    search.appendChild(makeImage(config.assets.searchIcon, ''));
    search.appendChild(create('span', '', '搜索...'));
    search.addEventListener('click', () => invoke(nativeActions.search));
    wrap.append(header, profile, search);
    // 列表区透出原生任务列表：skin 不绘制列表内容，只留一个空的容器占位。
    const listSlot = create('div', 'qq2007-left-list-slot');
    listSlot.setAttribute('aria-hidden', 'true');
    wrap.appendChild(listSlot);
    return wrap;
  };

  const makeRight = () => {
    const panel = create('aside');
    panel.id = 'qq2007-right-panel';
    panel.setAttribute('aria-label', 'Codex 好友');
    const header = create('div', 'qq2007-right-header');
    header.appendChild(create('strong', '', 'Codex 好友'));
    header.appendChild(makeImage(config.assets.rightControls, '', 'qq2007-right-controls'));
    const stage = create('div', 'qq2007-bot-stage');
    stage.appendChild(makeImage(config.assets.botStage, 'Codex 小蓝'));
    const identity = create('div', 'qq2007-bot-identity');
    identity.appendChild(makeImage(config.assets.onlineIcon, '', 'qq2007-status-icon'));
    identity.appendChild(create('strong', '', 'Codex 小蓝'));
    const level = create('span', 'qq2007-level-badge', 'LV 待同步');
    level.dataset.qqLevel = 'right';
    identity.appendChild(level);
    const signature = create('div', 'qq2007-signature');
    signature.appendChild(create('strong', '', '代码有问题？找我！'));
    signature.appendChild(create('span', '', '我是你的智能伙伴 Codex'));
    const friendHeader = create('div', 'qq2007-friends-header');
    friendHeader.appendChild(create('strong', '', '我的好友 (1/1)'));
    friendHeader.querySelector('strong').dataset.qqFriendCount = 'true';
    const friendSearch = create('button', 'qq2007-friend-search');
    friendSearch.type = 'button';
    friendSearch.appendChild(create('span', '', '查找好友...'));
    friendSearch.appendChild(makeImage(config.assets.searchIcon, ''));
    friendSearch.addEventListener('click', () => invoke(nativeActions.search));
    panel.append(header, stage, identity, signature, friendHeader, friendSearch);
    return panel;
  };

  const makeStatusbar = () => {
    const bar = create('footer');
    bar.id = 'qq2007-statusbar';
    const left = create('div', 'qq2007-status-left');
    left.appendChild(makeImage(config.assets.statusIcons, 'Codex 快捷图标'));
    const right = create('div', 'qq2007-status-right');
    right.appendChild(makeImage(config.assets.shield, '安全'));
    right.appendChild(create('span', '', '安全'));
    right.appendChild(makeImage(config.assets.signal, '本机连接'));
    const agent = create('span', 'qq2007-agent-state', '在线');
    agent.dataset.qqAgentStatus = 'statusbar';
    right.appendChild(agent);
    right.appendChild(makeImage(config.assets.flower, ''));
    const lv = create('span', 'qq2007-level-status', 'LV 待同步');
    lv.dataset.qqLevel = 'statusbar';
    right.appendChild(lv);
    const clock = create('time', 'qq2007-clock', '--:--');
    clock.dataset.qqClock = 'true';
    right.appendChild(clock);
    bar.append(left, right);
    return bar;
  };

  const buildOverlay = () => {
    let overlay = byId(OVERLAY_ID);
    if (!overlay) {
      overlay = create('div');
      overlay.id = OVERLAY_ID;
      overlay.setAttribute('aria-label', 'Codex 2007 视觉层');
      (document.body || document.documentElement).appendChild(overlay);
    }
    const ensure = (id, maker) => { if (!byId(id)) overlay.appendChild(maker()); };
    ensure('qq2007-window-title', makeTitlebar);
    ensure('qq2007-toolbar', makeToolbar);
    ensure('qq2007-left', makeLeft);
    ensure('qq2007-right-panel', makeRight);
    ensure('qq2007-statusbar', makeStatusbar);
    state.overlayReady = Boolean(
      byId('qq2007-window-title') && byId('qq2007-toolbar') && byId('qq2007-left')
      && byId('qq2007-right-panel') && byId('qq2007-statusbar'),
    );
    return state.overlayReady;
  };

  // ===== 动态文本（只改文本，不重建节点） =====
  const updateClock = () => {
    const now = new Date();
    const clock = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    state.qqClock = clock;
    for (const n of document.querySelectorAll('[data-qq-clock]')) { setText(n, clock); n.dateTime = now.toISOString(); }
  };

  const detectAgentState = () => {
    if (!navigator.onLine) return 'away';
    const stop = Array.from(document.querySelectorAll('button')).find((b) => {
      if (!isVisible(b) || b.closest(`#${OVERLAY_ID}`)) return false;
      return /停止|stop/i.test(`${normalize(b.getAttribute('aria-label'))} ${normalize(b.textContent)}`);
    });
    if (stop) return 'busy';
    return document.hidden ? 'away' : 'online';
  };
  const stateLabel = (v) => ({ online: '在线', busy: '忙碌', away: '离开' }[v] || '离开');
  const updateAgentState = () => {
    const next = detectAgentState();
    state.lastAgentState = next;
    const label = stateLabel(next);
    for (const n of document.querySelectorAll('[data-qq-agent-status]')) setText(n, label);
    for (const n of document.querySelectorAll('[data-qq-agent-dot]')) n.dataset.state = next;
  };

  // ===== 模式检测与切换（observer 只检测，绝不重建 overlay） =====
  const hasRealSession = () => {
    const composer = document.querySelector('.composer-surface-chrome');
    return Boolean(composer && composer.querySelector('textarea, [contenteditable="true"]'));
  };

  const reconcileMode = () => {
    const next = hasRealSession() ? MODE_NORMAL : MODE_HOME;
    if (next !== state.mode) {
      state.mode = next;
      // overlay 始终存在；模式只影响 overlay 中间区域的 class，不重建任何节点。
      const overlay = byId(OVERLAY_ID);
      if (overlay) overlay.dataset.mode = next;
    }
  };

  // ===== 清理 =====
  state.cleanup = ({ restoreText = true } = {}) => {
    state.observer?.disconnect();
    state.observer = null;
    clearTimers();
    for (const id of [OVERLAY_ID, STYLE_ID]) byId(id)?.remove();
    document.documentElement.classList.remove('codex-2007');
    for (const p of ['--qq2007-title-bg', '--qq2007-toolbar-bg', '--qq2007-panel-header-bg', '--qq2007-status-bg', '--qq2007-send-bg', '--qq2007-folder-bg']) {
      document.documentElement.style.removeProperty(p);
    }
    if (window[STATE_KEY] === state) delete window[STATE_KEY];
  };

  // ===== 启动 =====
  installStyle();
  setAssetVars();
  document.documentElement.classList.add('codex-2007');
  const qqPlatform = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '') ? 'mac' : 'windows';
  document.documentElement.dataset.qq2007Platform = qqPlatform;

  const ready = buildOverlay();
  if (ready) {
    state.mode = hasRealSession() ? MODE_NORMAL : MODE_HOME;
    byId(OVERLAY_ID).dataset.mode = state.mode;
    updateClock();
    updateAgentState();
    // observer：只监听结构变化用于模式切换，overlay 内容从不重建。
    state.observer = new MutationObserver(() => { reconcileMode(); });
    state.observer.observe(document.documentElement, { childList: true, subtree: true });
    // 独立轻量定时器：只改文本。
    const tick = window.setInterval(() => {
      updateClock();
      updateAgentState();
    }, 1000);
    state.timers.add(tick);
    document.addEventListener('visibilitychange', updateAgentState);
    window.addEventListener('online', updateAgentState);
    window.addEventListener('offline', updateAgentState);
    setTimer(() => {
      // 首次渲染后通知就绪（供 verify 采样）
      state.overlayReady = true;
    }, 0);
  }

  return {
    pass: ready,
    reason: ready ? null : 'overlay-not-ready',
    version: state.version,
    mode: state.mode,
    overlayReady: state.overlayReady,
  };
})()