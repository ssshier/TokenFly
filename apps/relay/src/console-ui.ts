export const CONSOLE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>TokenFly Relay 控制台</title>
  <link rel="stylesheet" href="/app.css" />
</head>
<body>
  <main class="shell">
    <header class="topbar">
      <div>
        <h1>TokenFly Relay</h1>
        <p class="subtitle">端到端加密中继控制面板（中继不持有任何业务明文密钥）</p>
      </div>
      <div id="userBadge" class="user-badge hidden">
        <span id="userLabel"></span>
        <button id="logoutBtn" class="btn secondary" type="button">退出</button>
      </div>
    </header>

    <section id="loginView" class="card auth-card">
      <h2>登录中继服务器</h2>
      <form id="loginForm" class="stack">
        <label>账号 <input id="loginUser" name="username" autocomplete="username" required placeholder="admin" /></label>
        <label>密码 <input id="loginPass" name="password" type="password" autocomplete="current-password" required /></label>
        <p id="loginError" class="error hidden"></p>
        <button class="btn primary" type="submit">登录</button>
      </form>
    </section>

    <section id="appView" class="hidden stack">
      <div class="card">
        <div class="row-between">
          <div>
            <h2>生成设备注册令牌（64 位）</h2>
            <p class="muted">可用于手机配对页面的「中继注册令牌」或电脑端 <code>--relay-admin-token</code>（默认 15 分钟内有效、最多使用 2 次）</p>
          </div>
          <button id="mintTokenBtn" class="btn primary" type="button">生成令牌</button>
        </div>
        <div id="mintedBox" class="token-box hidden">
          <code id="mintedToken"></code>
          <span id="mintedMeta" class="muted"></span>
        </div>
      </div>

      <div class="card">
        <div class="row-between">
          <h2>我的已登记端点</h2>
          <button id="refreshMyEndpointsBtn" class="btn secondary" type="button">刷新</button>
        </div>
        <table>
          <thead><tr><th>端点 ID</th><th>标签</th><th>状态</th><th>登记时间</th><th>操作</th></tr></thead>
          <tbody id="myEndpointsBody"></tbody>
        </table>
      </div>

      <div id="adminSection" class="hidden stack">
        <div class="card">
          <div class="row-between">
            <h2>账号管理（Admin）</h2>
            <button id="refreshAdminBtn" class="btn secondary" type="button">刷新</button>
          </div>
          <form id="createAccountForm" class="inline-form">
            <input id="newUsername" required placeholder="用户名 / 邮箱" />
            <input id="newDisplayName" placeholder="显示名（可选）" />
            <input id="newPassword" type="password" required minlength="12" placeholder="初始密码（>= 12 位）" />
            <select id="newRole">
              <option value="user">普通账号 (user)</option>
              <option value="admin">管理员 (admin)</option>
            </select>
            <button class="btn primary" type="submit">添加账号</button>
          </form>
          <p id="adminMsg" class="error hidden"></p>
          <table>
            <thead><tr><th>账号</th><th>显示名</th><th>角色</th><th>端点数</th><th>状态</th><th>操作</th></tr></thead>
            <tbody id="accountsBody"></tbody>
          </table>
        </div>

        <div class="card">
          <h2>全站端点监控（Admin）</h2>
          <table>
            <thead><tr><th>端点 ID</th><th>所属账号</th><th>标签</th><th>状态</th><th>操作</th></tr></thead>
            <tbody id="allEndpointsBody"></tbody>
          </table>
        </div>
      </div>
    </section>
  </main>
  <script src="/app.js"></script>
</body>
</html>
`;

export const CONSOLE_CSS = `:root {
  color-scheme: light dark;
  --bg: #f6f7f9;
  --card: #ffffff;
  --ink: #111418;
  --muted: #5d6775;
  --border: #dfe3ea;
  --accent: #1677ff;
  --danger: #d93025;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0f1216;
    --card: #171b22;
    --ink: #f1f3f5;
    --muted: #9aa4b2;
    --border: #2a313c;
    --accent: #4c8dff;
    --danger: #ff6b6b;
  }
}
* { box-sizing: border-box; }
body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--ink); line-height: 1.5; }
.shell { max-width: 980px; margin: 0 auto; padding: 24px 16px 64px; }
.topbar { display: flex; justify-content: space-between; align-items: center; gap: 16px; margin-bottom: 20px; }
.topbar h1 { margin: 0; font-size: 22px; }
.subtitle { margin: 4px 0 0; font-size: 13px; color: var(--muted); }
.user-badge { display: flex; align-items: center; gap: 10px; }
.card { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 18px; }
.auth-card { max-width: 420px; margin: 48px auto; }
.stack { display: flex; flex-direction: column; gap: 14px; }
.row-between { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
label { display: flex; flex-direction: column; gap: 6px; font-size: 14px; }
input, select { padding: 9px 12px; border: 1px solid var(--border); border-radius: 9px; background: transparent; color: var(--ink); font-size: 14px; }
.inline-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 12px 0; }
.btn { border: none; border-radius: 999px; padding: 9px 16px; font-size: 13px; font-weight: 600; cursor: pointer; }
.btn.primary { background: var(--accent); color: #fff; }
.btn.secondary { background: transparent; border: 1px solid var(--border); color: var(--ink); }
.btn.danger { background: transparent; border: 1px solid var(--danger); color: var(--danger); padding: 4px 10px; font-size: 12px; }
.token-box { margin-top: 10px; padding: 10px 12px; border: 1px dashed var(--border); border-radius: 10px; word-break: break-all; display: flex; flex-direction: column; gap: 4px; }
table { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 8px; }
th, td { text-align: left; padding: 9px 8px; border-bottom: 1px solid var(--border); }
.muted { color: var(--muted); font-size: 12px; }
.error { color: var(--danger); font-size: 13px; margin: 0; }
.hidden { display: none !important; }
`;

export const CONSOLE_JS = `(() => {
  const qs = (id) => document.getElementById(id);
  let currentAccount = null;

  async function api(path, options = {}) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('Request failed (' + res.status + ')'));
    return data;
  }

  function show(el, on) { el.classList.toggle('hidden', !on); }

  function statusText(item) {
    if (item.revoked) return '已吊销';
    return item.online ? '在线' : '离线';
  }

  function renderEndpoints(tbody, items, revokePrefix) {
    tbody.textContent = '';
    for (const item of items) {
      const tr = document.createElement('tr');
      const cols = [
        item.id.slice(0, 12) + '…',
        ...(revokePrefix.includes('/admin/') ? [item.ownerUsername || '-'] : []),
        item.label || '-',
        statusText(item),
        ...(revokePrefix.includes('/account/') ? [new Date(item.createdAt).toLocaleString()] : []),
      ];
      for (const val of cols) {
        const td = document.createElement('td');
        td.textContent = val;
        tr.appendChild(td);
      }
      const actionTd = document.createElement('td');
      if (!item.revoked) {
        const btn = document.createElement('button');
        btn.className = 'btn danger';
        btn.textContent = '吊销';
        btn.onclick = async () => {
          await api(revokePrefix + item.id + '/revoke', { method: 'POST', body: '{}' });
          await refreshAll();
        };
        actionTd.appendChild(btn);
      }
      tr.appendChild(actionTd);
      tbody.appendChild(tr);
    }
  }

  async function refreshAll() {
    if (!currentAccount) return;
    const mine = await api('/api/v1/account/endpoints', { method: 'GET' });
    renderEndpoints(qs('myEndpointsBody'), mine.items || [], '/api/v1/account/endpoints/');
    if (currentAccount.role === 'admin') {
      const [accounts, allEndpoints] = await Promise.all([
        api('/api/v1/admin/accounts', { method: 'GET' }),
        api('/api/v1/admin/endpoints', { method: 'GET' }),
      ]);
      const tbody = qs('accountsBody');
      tbody.textContent = '';
      for (const acc of accounts.items || []) {
        const tr = document.createElement('tr');
        for (const text of [acc.username, acc.displayName, acc.role, String(acc.endpointCount), acc.disabled ? '已禁用' : '正常']) {
          const td = document.createElement('td');
          td.textContent = text;
          tr.appendChild(td);
        }
        const td = document.createElement('td');
        if (acc.id !== currentAccount.id) {
          const toggle = document.createElement('button');
          toggle.className = 'btn secondary';
          toggle.textContent = acc.disabled ? '启用' : '禁用';
          toggle.onclick = async () => {
            await api('/api/v1/admin/accounts/' + acc.id, { method: 'PATCH', body: JSON.stringify({ disabled: !acc.disabled }) });
            await refreshAll();
          };
          const del = document.createElement('button');
          del.className = 'btn danger';
          del.textContent = '删除';
          del.onclick = async () => {
            await api('/api/v1/admin/accounts/' + acc.id, { method: 'DELETE', body: '{}' });
            await refreshAll();
          };
          td.append(toggle, ' ', del);
        } else {
          td.textContent = '当前登录';
        }
        tr.appendChild(td);
        tbody.appendChild(tr);
      }
      renderEndpoints(qs('allEndpointsBody'), allEndpoints.items || [], '/api/v1/admin/endpoints/');
    }
  }

  async function bootstrap() {
    try {
      const me = await api('/api/v1/auth/me', { method: 'GET' });
      currentAccount = me.account;
      qs('userLabel').textContent = me.account.username + ' (' + me.account.role + ')';
      show(qs('loginView'), false);
      show(qs('appView'), true);
      show(qs('userBadge'), true);
      show(qs('adminSection'), me.account.role === 'admin');
      await refreshAll();
    } catch {
      currentAccount = null;
      show(qs('loginView'), true);
      show(qs('appView'), false);
      show(qs('userBadge'), false);
    }
  }

  qs('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    show(qs('loginError'), false);
    try {
      await api('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: qs('loginUser').value, password: qs('loginPass').value }),
      });
      qs('loginPass').value = '';
      await bootstrap();
    } catch (err) {
      qs('loginError').textContent = err.message;
      show(qs('loginError'), true);
    }
  });

  qs('logoutBtn').addEventListener('click', async () => {
    await api('/api/v1/auth/logout', { method: 'POST', body: '{}' }).catch(() => {});
    await bootstrap();
  });

  qs('mintTokenBtn').addEventListener('click', async () => {
    const res = await api('/api/v1/account/enrollment-tokens', { method: 'POST', body: JSON.stringify({ maxUses: 2 }) });
    qs('mintedToken').textContent = res.token;
    qs('mintedMeta').textContent = '可用次数: ' + res.remainingUses + ' · 过期时间: ' + new Date(res.expiresAt).toLocaleTimeString();
    show(qs('mintedBox'), true);
  });

  qs('refreshMyEndpointsBtn').addEventListener('click', refreshAll);
  qs('refreshAdminBtn').addEventListener('click', refreshAll);

  qs('createAccountForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    show(qs('adminMsg'), false);
    try {
      await api('/api/v1/admin/accounts', {
        method: 'POST',
        body: JSON.stringify({
          username: qs('newUsername').value,
          displayName: qs('newDisplayName').value || undefined,
          password: qs('newPassword').value,
          role: qs('newRole').value,
        }),
      });
      qs('newUsername').value = '';
      qs('newDisplayName').value = '';
      qs('newPassword').value = '';
      await refreshAll();
    } catch (err) {
      qs('adminMsg').textContent = err.message;
      show(qs('adminMsg'), true);
    }
  });

  void bootstrap();
})();
`;
