export const CONSOLE_JS_CORE = `
  const $ = (id) => document.getElementById(id);
  const state = {
    account: null,
    relayId: '',
    myEndpoints: [],
    enrollmentTokens: [],
    accounts: [],
    allEndpoints: [],
    activeRooms: 0,
    activeTab: 'overview',
    resetTargetId: null,
  };

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  function applyTheme(theme) {
    const resolved = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', resolved);
    const icon = resolved === 'dark' ? '/favicon.svg?theme=dark' : '/favicon.svg';
    document.querySelector('.brand-mark img').src = icon;
    document.querySelector('link[rel=icon]').href = icon;
    localStorage.setItem('tokenfly-relay-theme', resolved);
    const btn = $('theme-toggle');
    if (btn) btn.textContent = resolved === 'dark' ? '浅色模式' : '深色模式';
  }

  const savedTheme = localStorage.getItem('tokenfly-relay-theme')
    || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  applyTheme(savedTheme);
  $('theme-toggle').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('请求失败 (' + res.status + ')'));
    return data;
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      showToast('已复制' + (label ? ' ' + label : ''));
    } catch {
      showToast('复制失败，请手动选中复制');
    }
  }

  function genPassword(len = 16) {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
    const bytes = new Uint8Array(len);
    crypto.getRandomValues(bytes);
    let out = '';
    for (let i = 0; i < len; i++) out += chars[bytes[i] % chars.length];
    return out;
  }

  function fmtTime(ms) {
    if (!ms) return '-';
    try {
      return new Date(ms).toLocaleString();
    } catch {
      return '-';
    }
  }

  function shortId(id) {
    if (!id || id.length <= 14) return id || '-';
    return id.slice(0, 8) + '...' + id.slice(-6);
  }

  function makeBadge(text, cls) {
    const span = document.createElement('span');
    span.className = 'badge ' + cls;
    span.textContent = text;
    return span;
  }

  function statusBadge(item) {
    if (item.revoked) return makeBadge('已吊销', 'danger');
    if (item.online) return makeBadge('在线', 'ok');
    return makeBadge('离线', 'neutral');
  }

  function setTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll('.tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('hidden', panel.dataset.panel !== tab);
    });
  }

  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => setTab(btn.dataset.tab));
  });

`;
