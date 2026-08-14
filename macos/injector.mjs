import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(SCRIPT_DIR, '..');
const ASSET_ROOT = path.join(PACKAGE_ROOT, 'assets');
const COMMANDS = new Set(['apply', 'remove', 'verify', 'inspect', 'screenshot', 'watch']);
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const VERSION = '2.0.0';

function parseArgs(argv) {
  const opts = { command: 'verify', port: 9349, output: null, readyFile: null, enable: false, interval: 1200 };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (COMMANDS.has(v)) opts.command = v;
    else if (v === '--port') opts.port = Number(argv[++i]);
    else if (v === '--output') opts.output = path.resolve(argv[++i]);
    else if (v === '--ready-file') opts.readyFile = path.resolve(argv[++i]);
    else if (v === '--enable') opts.enable = true;
    else if (v === '--interval') opts.interval = Number(argv[++i]);
    else throw new Error(`Unknown arg: ${v}`);
  }
  if (!Number.isInteger(opts.port) || opts.port < 1024 || opts.port > 65535) throw new Error('port out of range');
  return opts;
}

function isMainUrl(url) {
  const base = 'app://-/index.html';
  if (url === base) return true;
  const q = url.indexOf('?');
  return q > 0 && url.slice(0, q) === base;
}

function validateTarget(t, port) {
  if (t?.type !== 'page' || !isMainUrl(t.url)) return null;
  let ws;
  try { ws = new URL(t.webSocketDebuggerUrl); } catch { return null; }
  if (ws.protocol !== 'ws:' || !LOOPBACK.has(ws.hostname) || Number(ws.port) !== port) return null;
  if (!/^\/devtools\/page\/[A-Za-z0-9._-]+$/.test(ws.pathname)) return null;
  return { ...t, wsUrl: ws.href };
}

async function discoverTarget(port) {
  const ac = new AbortController();
  const to = setTimeout(() => ac.abort(), 4000);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/list`, { redirect: 'error', signal: ac.signal });
    if (!r.ok) throw new Error(`CDP HTTP ${r.status}`);
    const list = await r.json();
    if (!Array.isArray(list)) throw new Error('not an array');
    const verified = list.map((t) => validateTarget(t, port)).filter(Boolean)
      .sort((a, b) => (a.url === 'app://-/index.html' ? 0 : 1) - (b.url === 'app://-/index.html' ? 0 : 1))[0];
    if (!verified) throw new Error(`No verified renderer on :${port}`);
    return verified;
  } finally { clearTimeout(to); }
}

class Session {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.pending = new Map();
    this.nextId = 1;
    this.closed = false;
  }
  async open() {
    await new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('WS open timeout')), 5000);
      this.ws.addEventListener('open', () => { clearTimeout(to); resolve(); }, { once: true });
      this.ws.addEventListener('error', () => { clearTimeout(to); reject(new Error('WS open failed')); }, { once: true });
    });
    this.ws.addEventListener('message', (e) => {
      let m;
      try { m = JSON.parse(String(e.data)); } catch { return; }
      if (!m.id) return;
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.to);
      if (m.error) p.rej(new Error(`${m.error.message} (${m.error.code})`));
      else p.res(m.result);
    });
    this.ws.addEventListener('close', () => {
      this.closed = true;
      for (const p of this.pending.values()) { clearTimeout(p.to); p.rej(new Error('WS closed')); }
      this.pending.clear();
    });
    await this.send('Runtime.enable');
    await this.send('Page.enable');
    return this;
  }
  send(method, params = {}, timeoutMs = 10000) {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('WS not open'));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const to = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, to });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: false });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'eval error');
    return r.result?.value;
  }
  close() { this.closed = true; try { this.ws.close(); } catch {} }
}

async function dataUrl(filePath, mime) {
  const buf = await fs.readFile(filePath);
  return `data:${mime};base64,${buf.toString('base64')}`;
}

async function buildBootstrap(assetRoot) {
  const [css, runtime] = await Promise.all([
    fs.readFile(path.join(SCRIPT_DIR, 'skin.css'), 'utf8'),
    fs.readFile(path.join(SCRIPT_DIR, 'runtime.js'), 'utf8'),
  ]);
  const assetFiles = {
    titleBg: 'codex2007-title-bg.png',
    toolbarBg: 'codex2007-toolbar-bg.png',
    panelHeaderBg: 'codex2007-panel-header-bg.png',
    statusBg: 'codex2007-status-bg.png',
    penguin2007: 'codex2007-penguin.png',
    toolNew: 'codex2007-tool-new.png',
    toolScheduled: 'codex2007-tool-scheduled.png',
    toolPlugins: 'codex2007-tool-plugins.png',
    toolSites: 'codex2007-tool-sites.png',
    toolPullRequests: 'codex2007-tool-pr.png',
    toolChat: 'codex2007-tool-chat.png',
    botStage: 'codex2007-bot-stage.png',
    botStageAnimated: 'codex2007-bot-stage.gif',
    friendStage: 'qq-retro-stage.png',
    friendStageAnimated: 'qq-retro-stage.gif',
    statusIcons: 'codex2007-status-icons.png',
    shield: 'codex2007-shield.png',
    signal: 'codex2007-signal.png',
    flower: 'codex2007-flower.png',
    composerEmoji: 'codex2007-composer-emoji.png',
    composerImage: 'codex2007-composer-image.png',
    composerAttach: 'codex2007-composer-attach.png',
    sendButton: 'codex2007-send.png',
    onlineIcon: 'codex2007-online.png',
    panelTools: 'codex2007-panel-tools.png',
    caret: 'codex2007-caret.png',
    rightControls: 'codex2007-right-controls.png',
    searchIcon: 'codex2007-search.png',
    folderIcon: 'codex2007-folder.png',
    levelStar: 'qq-level-star.png',
    levelMoon: 'qq-level-moon.png',
    levelSun: 'qq-level-sun.png',
    levelCrown: 'qq-level-crown.png',
    windowControls: 'codex2007-window-controls.png',
  };
  const assets = Object.fromEntries(await Promise.all(
    Object.entries(assetFiles).map(async ([k, f]) => [k, await dataUrl(path.join(assetRoot, f), f.endsWith('.gif') ? 'image/gif' : 'image/png')]),
  ));
  const config = { version: VERSION, assets, css };
  const cfg = JSON.stringify(config).replaceAll('<', '\\u003c');
  return `(() => { window.__CODEX_2007_CONFIG__ = ${cfg}; return (${runtime}); })()`;
}

// Soft verify: only checks the overlay exists and is visible. No pixel-perfect
// checks, no full-rebuild on transient failures. Returns { pass, status }.
const verifyExpr = `(() => {
  const cfg = window.__CODEX_2007_CONFIG__;
  const overlay = document.getElementById('qq2007-overlay');
  const rect = overlay?.getBoundingClientRect();
  const overlayVisible = overlay && rect.width > 10 && rect.height > 10 && getComputedStyle(overlay).display !== 'none';
  const mainSurface = document.querySelector('main.main-surface');
  const composer = document.querySelector('.composer-surface-chrome');
  const hasRealSession = Boolean(composer && composer.querySelector('textarea, [contenteditable="true"]'));
  const state = window.__CODEX_2007_STATE__;
  return {
    pass: Boolean(overlayVisible && state),
    mode: hasRealSession ? 'normal' : 'home',
    overlayVisible,
    overlayW: rect ? Math.round(rect.width) : 0,
    overlayH: rect ? Math.round(rect.height) : 0,
    hasRealSession,
    version: state?.version ?? null,
    agentState: state?.lastAgentState ?? null,
    clock: state?.qqClock ?? null,
  };
})()`;

const removeExpr = `(() => {
  const s = window.__CODEX_2007_STATE__;
  if (s && typeof s.cleanup === 'function') s.cleanup({ restoreText: true });
  delete window.__CODEX_2007_CONFIG__;
  return { pass: true };
})()`;

const inspectExpr = `(() => {
  const root = document.getElementById('root');
  const aside = document.querySelector('aside.app-shell-left-panel');
  const main = document.querySelector('main.main-surface');
  const composer = document.querySelector('.composer-surface-chrome');
  const overlay = document.getElementById('qq2007-overlay');
  return {
    readyState: document.readyState,
    selectors: {
      root: root ? 1 : 0,
      leftPanel: aside ? 1 : 0,
      mainSurface: main ? 1 : 0,
      composer: composer ? 1 : 0,
    },
    overlay: overlay ? overlay.getBoundingClientRect() : null,
  };
})()`;

async function screenshot(session, outPath) {
  const r = await session.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, fromSurface: true }, 30000);
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, Buffer.from(r.data, 'base64'));
  return { pass: true, output: outPath };
}

async function applyUntilReady(session, bootstrap, timeoutMs = 30000) {
  const start = Date.now();
  let applied, verified;
  while (Date.now() - start < timeoutMs) {
    applied = await session.eval(bootstrap);
    verified = await session.eval(verifyExpr);
    if (applied?.pass && verified?.pass) {
      return { pass: true, applied, verified, readyAfterMs: Date.now() - start };
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Skin not ready in ${timeoutMs}ms: ${JSON.stringify({ applied, verified })}`);
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function watch(opts, bootstrap) {
  let stopped = false, active = null, firstEnable = opts.enable, lastErr = null;
  const stop = () => { stopped = true; active?.session.close(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  while (!stopped) {
    try {
      const target = await discoverTarget(opts.port);
      const changed = !active || active.target.id !== target.id || active.session.closed;
      if (changed) {
        active?.session.close();
        const session = await new Session(target.wsUrl).open();
        const applied = await applyUntilReady(session, bootstrap);
        firstEnable = false;
        active = { target, session };
        lastErr = null;
        const ready = { pass: true, mode: 'watch', pid: process.pid, port: opts.port, targetId: target.id, applied };
        if (opts.readyFile) await writeJson(opts.readyFile, ready);
        else await writeJson(null, ready);
      } else {
        const verified = await active.session.eval(verifyExpr);
        if (!verified?.pass) {
          // Soft: on transient failure, just log and wait. Don't full-rebuild.
          process.stderr.write(`[codex-2007-watch] verify transient: ${JSON.stringify(verified)}\n`);
        }
      }
    } catch (err) {
      active?.session.close();
      active = null;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg !== lastErr) { process.stderr.write(`[codex-2007-watch] ${msg}\n`); lastErr = msg; }
    }
    if (!stopped) await delay(opts.interval);
  }
  if (opts.readyFile) { try { await fs.unlink(opts.readyFile); } catch {} }
}

async function writeJson(outPath, val) {
  const json = `${JSON.stringify(val, null, 2)}\n`;
  if (outPath) { await fs.mkdir(path.dirname(outPath), { recursive: true }); await fs.writeFile(outPath, json, 'utf8'); }
  else process.stdout.write(json);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const needsBootstrap = opts.command === 'apply' || opts.command === 'watch';
  const bootstrap = needsBootstrap ? await buildBootstrap(ASSET_ROOT) : null;

  if (opts.command === 'watch') { await watch(opts, bootstrap); return; }

  const { target, session } = await connect(opts);
  try {
    if (opts.command === 'apply') {
      const applied = await applyUntilReady(session, bootstrap);
      const verified = await session.eval(verifyExpr);
      await writeJson(opts.output, { pass: applied.pass, command: 'apply', targetId: target.id, applied, verified });
      if (!applied.pass) process.exitCode = 2;
      return;
    }
    if (opts.command === 'remove') {
      const r = await session.eval(removeExpr);
      await writeJson(opts.output, { command: 'remove', targetId: target.id, ...r });
      if (!r.pass) process.exitCode = 2;
      return;
    }
    if (opts.command === 'verify') {
      const verified = await session.eval(verifyExpr);
      await writeJson(opts.output, { command: 'verify', targetId: target.id, ...verified });
      if (!verified.pass) process.exitCode = 2;
      return;
    }
    if (opts.command === 'inspect') {
      const inspected = await session.eval(inspectExpr);
      await writeJson(opts.output, { command: 'inspect', targetId: target.id, ...inspected });
      return;
    }
    if (opts.command === 'screenshot') {
      await writeJson(null, await screenshot(session, opts.output));
    }
  } finally { session.close(); }
}

async function connect(opts) {
  const target = await discoverTarget(opts.port);
  const session = await new Session(target.wsUrl).open();
  return { target, session };
}

main().catch((err) => { process.stderr.write(`${err.stack || String(err)}\n`); process.exitCode = 1; });