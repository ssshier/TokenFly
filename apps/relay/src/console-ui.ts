export const CONSOLE_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="wing-gradient" gradientUnits="userSpaceOnUse" x1="80" y1="120" x2="420" y2="400">
      <stop offset="0" stop-color="#10A37F"/>
      <stop offset="0.5" stop-color="#079DDF"/>
      <stop offset="1" stop-color="#087DB2"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="112" fill="#FFFFFF"/>
  <g transform="translate(9 -22)">
    <g transform="rotate(18 256 256)">
      <path d="M106,168 H368 C386,168 398,180 402,198 L403,204 H118 C110,204 104,198 104,190 V176 C104,171 105,168 106,168 Z" fill="url(#wing-gradient)"/>
      <path d="M141,174 L126,184 Q123,186 123,188 Q123,190 126,192 L141,202 L146,195 L136,188 L146,181 Z" fill="#FFFFFF"/>
      <path d="M155,174 L170,184 Q173,186 173,188 Q173,190 170,192 L155,202 L150,195 L160,188 L150,181 Z" fill="#FFFFFF"/>
      <path d="M184,168 H194 V204 H184 Z" fill="#FFFFFF"/>
      <path d="M215,181 H355 Q360,181 360,186 V186 Q360,191 355,191 H215 Q210,191 210,186 V186 Q210,181 215,181 Z" fill="#FFFFFF"/>
      <path d="M150,214 H405 L411,254 H160 C153,254 148,249 148,242 V220 C148,216 149,214 150,214 Z" fill="url(#wing-gradient)"/>
      <path d="M175,229 H309 Q314,229 314,234 V234 Q314,239 309,239 H175 Q170,239 170,234 V234 Q170,229 175,229 Z" fill="#FFFFFF"/>
      <path d="M329,214 H339 V254 H329 Z" fill="#FFFFFF"/>
      <path d="M355,221 L371,231 Q374,234 371,237 L355,247 L350,240 L360,234 L350,228 Z" fill="#FFFFFF"/>
      <path d="M380,238 H388 Q392,238 392,242 V242 Q392,246 388,246 H380 Q376,246 376,242 V242 Q376,238 380,238 Z" fill="#FFFFFF"/>
      <path d="M188,264 H413 L419,302 H198 C191,302 186,297 186,290 V270 C186,266 187,264 188,264 Z" fill="url(#wing-gradient)"/>
      <path d="M211,278 H289 Q294,278 294,283 V283 Q294,288 289,288 H211 Q206,288 206,283 V283 Q206,278 211,278 Z" fill="#FFFFFF"/>
      <path d="M306,264 H316 V302 H306 Z" fill="#FFFFFF"/>
      <path d="M336,278 H390 Q395,278 395,283 V283 Q395,288 390,288 H336 Q331,288 331,283 V283 Q331,278 336,278 Z" fill="#FFFFFF"/>
      <path d="M226,312 H420 L430,374 C431,381 423,385 417,380 C397,362 374,354 342,354 H236 C229,354 224,349 224,342 V318 C224,314 225,312 226,312 Z" fill="url(#wing-gradient)"/>
      <path d="M244,329 H270 C281,329 284,318 299,318 H317 V326 H300 C293,326 290,330 286,333 H354 V341 H244 Z" fill="#FFFFFF"/>
      <path d="M321,322 A5,5 0 1,0 331,322 A5,5 0 1,0 321,322 Z" fill="#FFFFFF"/>
      <path d="M361,335 A9,9 0 1,0 379,335 A9,9 0 1,0 361,335 Z" fill="#FFFFFF"/>
    </g>
    <path d="M87,164 H95 Q98,164 98,167 V175 Q98,178 95,178 H87 Q84,178 84,175 V167 Q84,164 87,164 Z M108,183 H118 Q122,183 122,187 V197 Q122,201 118,201 H108 Q104,201 104,197 V187 Q104,183 108,183 Z M79,207 H87 Q90,207 90,210 V218 Q90,221 87,221 H79 Q76,221 76,218 V210 Q76,207 79,207 Z M124,216 H134 Q137,216 137,219 V229 Q137,232 134,232 H124 Q121,232 121,229 V219 Q121,216 124,216 Z M103,241 H115 Q119,241 119,245 V257 Q119,261 115,261 H103 Q99,261 99,257 V245 Q99,241 103,241 Z M138,258 H146 Q149,258 149,261 V269 Q149,272 146,272 H138 Q135,272 135,269 V261 Q135,258 138,258 Z M125,282 H135 Q139,282 139,286 V296 Q139,300 135,300 H125 Q121,300 121,296 V286 Q121,282 125,282 Z M158,300 H166 Q169,300 169,303 V311 Q169,314 166,314 H158 Q155,314 155,311 V303 Q155,300 158,300 Z M179,320 H186 Q189,320 189,323 V330 Q189,333 186,333 H179 Q176,333 176,330 V323 Q176,320 179,320 Z" fill="url(#wing-gradient)"/>
  </g>
</svg>`;

export const CONSOLE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>TokenFly Relay Console</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <link rel="stylesheet" href="/app.css" />
</head>
<body>
  <div id="app" class="shell">
    <header class="topbar">
      <div class="brand">
        <div class="brand-mark" aria-hidden="true">
          <img src="/favicon.svg" alt="" width="36" height="36" />
        </div>
        <div>
          <div class="brand-title">TokenFly Relay</div>
          <div class="brand-sub">中继服务与账号设备管理台</div>
        </div>
      </div>

      <div class="topbar-actions">
        <button id="theme-toggle" class="pill-btn ghost" type="button" title="切换明暗主题">切换主题</button>
        <div id="user-bar" class="user-bar hidden">
          <span id="user-badge" class="user-pill"></span>
          <button id="refresh-btn" class="pill-btn ghost" type="button">刷新</button>
          <button id="logout-btn" class="pill-btn ghost" type="button">退出登录</button>
        </div>
      </div>
    </header>

    <div id="toast" class="toast hidden" role="status" aria-live="polite"></div>

    <main id="login-view" class="login-wrap">
      <section class="card login-card">
        <div class="login-head">
          <div class="eyebrow">RELAY ACCESS</div>
          <h1>登录中继控制台</h1>
          <p class="muted">使用管理员或成员账号登录，管理可连接此中继服务器的 TokenFly 账号与设备。</p>
        </div>
        <form id="login-form" class="form-stack">
          <label class="field">
            <span>登录邮箱</span>
            <input id="login-username" name="username" inputmode="email" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="254" placeholder="admin@example.com" required />
          </label>
          <label class="field">
            <span>密码</span>
            <input id="login-password" name="password" type="password" autocomplete="current-password" placeholder="输入账号密码" required />
          </label>
          <button type="submit" class="pill-btn primary full">登录控制台</button>
        </form>
        <p id="login-error" class="error-text"></p>
      </section>
    </main>

    <main id="console-view" class="console hidden">
      <section class="relay-banner card">
        <div class="relay-meta-group">
          <div class="relay-meta-item">
            <span class="meta-label">中继地址 (Relay URL)</span>
            <div class="copy-row">
              <code id="relay-url-text">-</code>
              <button id="copy-url-btn" class="chip-btn" type="button">复制</button>
            </div>
          </div>
          <div class="relay-meta-item">
            <span class="meta-label">中继标识 (Relay ID)</span>
            <div class="copy-row">
              <code id="relay-id-text">-</code>
              <button id="copy-id-btn" class="chip-btn" type="button">复制</button>
            </div>
          </div>
        </div>
        <div class="relay-status-pill">
          <span class="status-dot online"></span>
          <span>服务运行中</span>
        </div>
      </section>

      <section id="kpi-grid" class="kpi-grid">
        <div class="kpi-card card">
          <div class="kpi-label">我的设备</div>
          <div class="kpi-value" id="kpi-my-devices">0</div>
          <div class="kpi-sub" id="kpi-my-online">0 台在线</div>
        </div>
        <div class="kpi-card card admin-only hidden">
          <div class="kpi-label">账号总数</div>
          <div class="kpi-value" id="kpi-accounts">0</div>
          <div class="kpi-sub" id="kpi-accounts-sub">0 个启用</div>
        </div>
        <div class="kpi-card card admin-only hidden">
          <div class="kpi-label">全站设备</div>
          <div class="kpi-value" id="kpi-all-devices">0</div>
          <div class="kpi-sub" id="kpi-all-online">0 台在线</div>
        </div>
        <div class="kpi-card card admin-only hidden">
          <div class="kpi-label">活跃中继房间</div>
          <div class="kpi-value" id="kpi-rooms">0</div>
          <div class="kpi-sub">端到端加密转发</div>
        </div>
      </section>

      <nav class="tabs" role="tablist">
        <button class="tab active" data-tab="overview" type="button">我的设备与连接</button>
        <button class="tab admin-only hidden" data-tab="accounts" type="button">账号管理</button>
        <button class="tab admin-only hidden" data-tab="all-devices" type="button">全站设备</button>
        <button class="tab admin-only hidden" data-tab="ice-config" type="button">ICE / TURN</button>
        <button class="tab" data-tab="security" type="button">账号安全</button>
      </nav>

      <!-- Tab: Overview & My Devices -->
      <section class="tab-panel" data-panel="overview">
        <div class="grid-two">
          <div class="card">
            <div class="card-head">
              <div>
                <h2>快速连接指南</h2>
                <p class="muted">TokenFly 桌面端和 CLI 均支持直接使用账号密码按需连接中继，不再需要 Admin Token。</p>
              </div>
            </div>
            <div class="guide-steps">
              <div class="guide-step">
                <div class="step-num">1</div>
                <div>
                  <div class="step-title">桌面端配对</div>
                  <div class="muted small">点击左下角「配对手机」，填写本中继地址与您的用户名、密码，勾选「记住账号密码」即可自动重连。</div>
                </div>
              </div>
              <div class="guide-step">
                <div class="step-num">2</div>
                <div>
                  <div class="step-title">CLI 命令行连接</div>
                  <div class="cmd-box">
                    <code id="cli-connect-cmd">tokenfly relay connect ...</code>
                    <button id="copy-cli-btn" class="chip-btn" type="button">复制</button>
                  </div>
                  <div class="muted small">请将 YOUR_PASSWORD 替换为当前账号密码。</div>
                </div>
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-head">
              <div>
                <h2>一次性注册令牌 (可选)</h2>
                <p class="muted">适合无交互脚本或 CI 环境临时注册设备端点，默认 10 分钟内有效。</p>
              </div>
            </div>
            <form id="enrollment-form" class="inline-form">
              <label class="field compact">
                <span>可用次数</span>
                <input id="enroll-uses" type="number" min="1" max="50" value="1" />
              </label>
              <label class="field compact">
                <span>有效期 (分钟)</span>
                <input id="enroll-ttl" type="number" min="1" max="1440" value="10" />
              </label>
              <button type="submit" class="pill-btn primary">生成令牌</button>
            </form>
            <div id="enroll-output" class="token-box hidden"></div>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <div>
              <h2>我的已注册设备</h2>
              <p class="muted">查看当前账号下已连接或历史配对的电脑与手机端点。</p>
            </div>
            <div class="toolbar">
              <input id="my-device-search" class="search-input" type="search" placeholder="搜索设备名称或端点 ID..." />
              <select id="my-device-filter" class="select-input">
                <option value="all">全部状态</option>
                <option value="online">仅在线</option>
                <option value="active">未吊销</option>
                <option value="revoked">已吊销</option>
              </select>
            </div>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>端点 ID</th>
                  <th>设备名称</th>
                  <th>状态</th>
                  <th>最后活跃</th>
                  <th class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody id="my-endpoints-body"></tbody>
            </table>
          </div>
        </div>
      </section>

      <!-- Tab: Admin Accounts -->
      <section class="tab-panel hidden" data-panel="accounts">
        <div class="card">
          <div class="card-head">
            <div>
              <h2>创建新账号</h2>
              <p class="muted">添加成员账号后，对方即可在 TokenFly 桌面端或 CLI 中使用该账号密码连接中继。</p>
            </div>
          </div>
          <form id="create-account-form" class="create-grid">
            <label class="field">
              <span>邮箱</span>
              <input id="new-username" type="email" autocomplete="off" maxlength="254" placeholder="name@example.com" required />
            </label>
            <label class="field">
              <span>显示名称</span>
              <input id="new-display" placeholder="例如 张三的 Mac" />
            </label>
            <label class="field">
              <span>角色</span>
              <select id="new-role">
                <option value="user">普通成员 (user)</option>
                <option value="admin">管理员 (admin)</option>
              </select>
            </label>
            <label class="field">
              <span>初始密码 (至少 8 位)</span>
              <div class="input-with-btn">
                <input id="new-password" type="text" minlength="8" placeholder="输入或生成强密码" required />
                <button id="gen-password-btn" class="chip-btn" type="button">随机生成</button>
              </div>
            </label>
            <div class="create-actions">
              <button type="submit" class="pill-btn primary">添加账号</button>
            </div>
          </form>
          <div id="created-account-banner" class="token-box hidden"></div>
        </div>

        <div class="card">
          <div class="card-head">
            <div>
              <h2>账号列表</h2>
              <p class="muted">支持按邮箱搜索、启停账号、重置密码、调整权限与删除。</p>
            </div>
            <div class="toolbar">
              <input id="account-search" class="search-input" type="search" placeholder="搜索邮箱或显示名..." />
              <select id="account-filter" class="select-input">
                <option value="all">全部账号</option>
                <option value="active">已启用</option>
                <option value="disabled">已禁用</option>
                <option value="admin">仅管理员</option>
              </select>
            </div>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>账号</th>
                  <th>角色</th>
                  <th>状态</th>
                  <th>设备数</th>
                  <th>创建时间</th>
                  <th class="col-actions">管理操作</th>
                </tr>
              </thead>
              <tbody id="accounts-body"></tbody>
            </table>
          </div>
        </div>
      </section>

      <!-- Tab: Admin All Devices -->
      <section class="tab-panel hidden" data-panel="all-devices">
        <div class="card">
          <div class="card-head">
            <div>
              <h2>全站设备端点</h2>
              <p class="muted">查看所有账号已注册的设备连接状态，可随时强制吊销并断开连接。</p>
            </div>
            <div class="toolbar">
              <input id="all-device-search" class="search-input" type="search" placeholder="搜索邮箱、设备名或端点 ID..." />
              <select id="all-device-filter" class="select-input">
                <option value="all">全部状态</option>
                <option value="online">仅在线</option>
                <option value="active">未吊销</option>
                <option value="revoked">已吊销</option>
              </select>
            </div>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>端点 ID</th>
                  <th>所属账号</th>
                  <th>设备名称</th>
                  <th>状态</th>
                  <th>最后活跃</th>
                  <th class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody id="all-endpoints-body"></tbody>
            </table>
          </div>
        </div>
      </section>

      <!-- Tab: Admin ICE / TURN Config -->
      <section class="tab-panel hidden" data-panel="ice-config">
        <div class="card narrow-card">
          <div class="card-head">
            <div>
              <h2>STUN / TURN 集中配置</h2>
              <p class="muted">统一管理 WebRTC 穿透服务器。支持仅 STUN、自建 coturn 动态 HMAC 凭据，或公共/第三方静态 TURN 凭据。</p>
            </div>
          </div>
          <form id="ice-config-form" class="form-stack">
            <label class="field">
              <span>STUN 服务器地址（每行一个）</span>
              <textarea id="ice-stun-urls" class="mono-area" rows="2" placeholder="stun:stun.cloudflare.com:3478"></textarea>
            </label>
            <label class="checkbox-row">
              <input id="ice-default-stun" type="checkbox" />
              <span>未配置 STUN 地址时使用默认公共 STUN</span>
            </label>
            <label class="field">
              <span>TURN 模式</span>
              <select id="ice-turn-mode">
                <option value="none">不使用 TURN（仅 STUN 直连 + Relay 兜底）</option>
                <option value="coturn_hmac">自建 coturn（HMAC-SHA1 动态短期凭据）</option>
                <option value="static">公共 / 第三方 TURN（静态用户名与密码）</option>
              </select>
            </label>
            <label class="field">
              <span>TURN 服务器地址（每行一个）</span>
              <textarea id="ice-turn-urls" class="mono-area" rows="2" placeholder="turn:turn.example.com:3478?transport=udp"></textarea>
            </label>
            <div id="ice-coturn-fields" class="form-stack hidden">
              <label class="field">
                <span>coturn static-auth-secret（留空保留已保存值）</span>
                <input id="ice-turn-secret" type="password" autocomplete="off" placeholder="输入共享密钥" />
              </label>
              <label class="field">
                <span>动态凭据有效期（秒，60-86400）</span>
                <input id="ice-turn-ttl" type="number" min="60" max="86400" value="3600" />
              </label>
            </div>
            <div id="ice-static-fields" class="form-stack hidden">
              <label class="field">
                <span>TURN 用户名</span>
                <input id="ice-turn-username" type="text" autocomplete="off" placeholder="username" />
              </label>
              <label class="field">
                <span>TURN 凭据（留空保留已保存值）</span>
                <input id="ice-turn-credential" type="password" autocomplete="off" placeholder="credential" />
              </label>
            </div>
            <div id="ice-config-hint" class="muted small"></div>
            <div>
              <button type="submit" class="pill-btn primary">保存 ICE / TURN 配置</button>
            </div>
          </form>
        </div>
      </section>

      <!-- Tab: Security -->
      <section class="tab-panel hidden" data-panel="security">
        <div class="card narrow-card">
          <div class="card-head">
            <div>
              <h2>修改登录密码</h2>
              <p class="muted">修改密码后将自动退出当前会话，已保存密码的客户端需要更新新密码。</p>
            </div>
          </div>
          <form id="change-password-form" class="form-stack">
            <label class="field">
              <span>当前密码</span>
              <input id="cur-password" type="password" autocomplete="current-password" required />
            </label>
            <label class="field">
              <span>新密码 (至少 8 位)</span>
              <input id="next-password" type="password" minlength="8" autocomplete="new-password" required />
            </label>
            <label class="field">
              <span>确认新密码</span>
              <input id="confirm-password" type="password" minlength="8" autocomplete="new-password" required />
            </label>
            <div>
              <button type="submit" class="pill-btn primary">更新密码</button>
            </div>
          </form>
        </div>
      </section>
    </main>
  </div>

  <!-- Password Reset Modal -->
  <div id="reset-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true">
    <div class="modal card">
      <div class="modal-head">
        <h3 id="reset-modal-title">重置账号密码</h3>
        <button id="reset-modal-close" class="chip-btn" type="button">关闭</button>
      </div>
      <form id="reset-password-form" class="form-stack">
        <p class="muted small">重置后该账号的所有旧登录会话将立即失效。</p>
        <label class="field">
          <span>新密码 (至少 8 位)</span>
          <div class="input-with-btn">
            <input id="reset-password-input" type="text" minlength="8" required />
            <button id="reset-gen-btn" class="chip-btn" type="button">随机生成</button>
          </div>
        </label>
        <div class="modal-actions">
          <button id="reset-cancel-btn" class="pill-btn ghost" type="button">取消</button>
          <button type="submit" class="pill-btn primary">确认重置</button>
        </div>
      </form>
    </div>
  </div>

  <script src="/app.js"></script>
</body>
</html>`;

export const CONSOLE_CSS = `:root {
  --bg: #f6f8fa;
  --surface: #ffffff;
  --surface-subtle: #f1f5f9;
  --border: #e2e8f0;
  --border-strong: #cbd5e1;
  --text: #0f172a;
  --text-secondary: #475569;
  --muted: #64748b;
  --accent: #079ddf;
  --accent-hover: #0584bc;
  --accent-soft: rgba(7, 157, 223, 0.12);
  --ok: #10a37f;
  --ok-soft: rgba(16, 163, 127, 0.13);
  --warn: #d97706;
  --warn-soft: rgba(217, 119, 6, 0.14);
  --danger: #dc2626;
  --danger-soft: rgba(220, 38, 38, 0.12);
  --shadow: 0 1px 2px rgba(15, 23, 42, 0.05), 0 8px 24px rgba(15, 23, 42, 0.04);
  --radius: 16px;
  --radius-pill: 999px;
  --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

[data-theme="dark"] {
  --bg: #0b0f14;
  --surface: #121821;
  --surface-subtle: #18212d;
  --border: #233041;
  --border-strong: #32445c;
  --text: #f1f5f9;
  --text-secondary: #cbd5e1;
  --muted: #94a3b8;
  --accent: #0aa4e8;
  --accent-hover: #2cb5f2;
  --accent-soft: rgba(10, 164, 232, 0.16);
  --ok: #19c37d;
  --ok-soft: rgba(25, 195, 125, 0.16);
  --warn: #f59e0b;
  --warn-soft: rgba(245, 158, 11, 0.16);
  --danger: #f87171;
  --danger-soft: rgba(248, 113, 113, 0.16);
  --shadow: 0 2px 10px rgba(0, 0, 0, 0.35);
}

* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}

.hidden { display: none !important; }
.muted { color: var(--muted); margin: 0; }
.small { font-size: 12.5px; }
.error-text { color: var(--danger); font-size: 13px; margin: 10px 0 0; min-height: 18px; }

.shell {
  max-width: 1120px;
  margin: 0 auto;
  padding: 20px 20px 48px;
}

.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 20px;
  flex-wrap: wrap;
}

.brand {
  display: flex;
  align-items: center;
  gap: 12px;
}
.brand-mark {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid var(--border);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.1);
  flex-shrink: 0;
}
.brand-mark img { width: 100%; height: 100%; display: block; }
.brand-title { font-size: 17px; font-weight: 700; letter-spacing: -0.01em; }
.brand-sub { font-size: 12px; color: var(--muted); }

.topbar-actions, .user-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.user-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 12px;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 12.5px;
  font-weight: 600;
}

.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 20px;
  box-shadow: var(--shadow);
}

.card + .card { margin-top: 16px; }
.narrow-card { max-width: 520px; }

.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}

h1 { margin: 4px 0 6px; font-size: 22px; letter-spacing: -0.02em; }
h2 { margin: 0 0 4px; font-size: 16px; font-weight: 650; }
h3 { margin: 0; font-size: 15px; font-weight: 650; }

.eyebrow {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--accent);
}

.login-wrap {
  min-height: 70vh;
  display: flex;
  align-items: center;
  justify-content: center;
}

.login-card {
  width: 100%;
  max-width: 400px;
  padding: 28px;
}

.login-head { margin-bottom: 20px; }

.form-stack { display: flex; flex-direction: column; gap: 14px; }

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 550;
  color: var(--text-secondary);
}

.field.compact { min-width: 120px; flex: 1; }

input, select, textarea {
  width: 100%;
  background: var(--surface-subtle);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 9px 12px;
  font-size: 13.5px;
  font-family: inherit;
  outline: none;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}
select {
  appearance: none;
  -webkit-appearance: none;
  padding-right: 34px;
  cursor: pointer;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%2364748b' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 12px center;
  background-size: 12px 12px;
}
[data-theme="dark"] select {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%2394a3b8' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
}
.mono-area { font-family: var(--font-mono); font-size: 12.5px; resize: vertical; }
.checkbox-row { display: flex; align-items: center; gap: 8px; }
.checkbox-row input { width: auto; }

input:focus, select:focus, textarea:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.input-with-btn {
  display: flex;
  gap: 6px;
  align-items: center;
}
.input-with-btn input { flex: 1; }

.pill-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 16px;
  border-radius: var(--radius-pill);
  border: 1px solid transparent;
  font-size: 13px;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  transition: background 120ms ease, opacity 120ms ease, border-color 120ms ease;
}

.pill-btn.full { width: 100%; padding: 10px 18px; }
.pill-btn.primary { background: var(--accent); color: #fff; }
.pill-btn.primary:hover { background: var(--accent-hover); }
.pill-btn.ghost { background: var(--surface); border-color: var(--border); color: var(--text); }
.pill-btn.ghost:hover { background: var(--surface-subtle); }

.chip-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px 10px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 550;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
}
.chip-btn:hover { background: var(--surface-subtle); color: var(--text); border-color: var(--border-strong); }
.chip-btn.danger { color: var(--danger); border-color: rgba(220, 38, 38, 0.35); }
.chip-btn.danger:hover { background: var(--danger-soft); }

.relay-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}

.relay-meta-group {
  display: flex;
  gap: 24px;
  flex-wrap: wrap;
}

.relay-meta-item { display: flex; flex-direction: column; gap: 4px; }
.meta-label { font-size: 11.5px; color: var(--muted); font-weight: 550; }

.copy-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

code {
  font-family: var(--font-mono);
  font-size: 12.5px;
  background: var(--surface-subtle);
  padding: 2px 7px;
  border-radius: 7px;
  word-break: break-all;
}

.relay-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 12px;
  border-radius: var(--radius-pill);
  background: var(--ok-soft);
  color: var(--ok);
  font-size: 12.5px;
  font-weight: 600;
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  display: inline-block;
  background: var(--muted);
}
.status-dot.online { background: var(--ok); box-shadow: 0 0 0 3px var(--ok-soft); }

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 12px;
  margin-bottom: 18px;
  align-items: stretch;
}
.kpi-grid .card + .card { margin-top: 0; }

.kpi-card { padding: 16px 18px; }
.kpi-label { font-size: 12px; color: var(--muted); font-weight: 550; }
.kpi-value { font-size: 26px; font-weight: 700; margin: 4px 0 2px; letter-spacing: -0.02em; }
.kpi-sub { font-size: 12px; color: var(--text-secondary); }

.tabs {
  display: flex;
  gap: 6px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--border);
  padding-bottom: 10px;
  flex-wrap: wrap;
}

.tab {
  padding: 7px 14px;
  border-radius: var(--radius-pill);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
}
.tab:hover { background: var(--surface-subtle); color: var(--text); }
.tab.active { background: var(--accent-soft); color: var(--accent); border-color: rgba(7, 157, 223, 0.25); }

.grid-two {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 16px;
  margin-bottom: 16px;
}
.grid-two .card + .card { margin-top: 0; }

.guide-steps { display: flex; flex-direction: column; gap: 14px; }
.guide-step { display: flex; gap: 12px; align-items: flex-start; }
.step-num {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 12px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-top: 2px;
}
.step-title { font-weight: 600; font-size: 13.5px; margin-bottom: 2px; }

.cmd-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 6px;
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 6px 8px;
}
.cmd-box code { background: transparent; padding: 0; font-size: 12px; }

.inline-form {
  display: flex;
  gap: 10px;
  align-items: flex-end;
  flex-wrap: wrap;
}

.create-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 12px;
  align-items: end;
}
.create-actions { display: flex; justify-content: flex-start; }

.token-box {
  margin-top: 12px;
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--accent-soft);
  border: 1px solid rgba(7, 157, 223, 0.28);
  font-size: 12.5px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.toolbar {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.search-input { width: 220px; padding: 7px 14px; border-radius: var(--radius-pill); }
.select-input {
  width: auto;
  min-width: 120px;
  padding: 7px 38px 7px 16px;
  border-radius: var(--radius-pill);
  background-position: right 16px center;
}

.table-wrap { width: 100%; overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td {
  text-align: left;
  padding: 11px 10px;
  border-bottom: 1px solid var(--border);
  vertical-align: middle;
}
th {
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
  white-space: nowrap;
}
tbody tr:hover { background: var(--surface-subtle); }
.col-actions { text-align: right; white-space: nowrap; }
.action-group { display: inline-flex; gap: 6px; justify-content: flex-end; flex-wrap: wrap; }

.badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: var(--radius-pill);
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
}
.badge.ok { background: var(--ok-soft); color: var(--ok); }
.badge.info { background: var(--accent-soft); color: var(--accent); }
.badge.warn { background: var(--warn-soft); color: var(--warn); }
.badge.danger { background: var(--danger-soft); color: var(--danger); }
.badge.neutral { background: var(--surface-subtle); color: var(--muted); }

.empty-cell {
  text-align: center;
  color: var(--muted);
  padding: 28px 12px;
}

.toast {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 50;
  padding: 10px 16px;
  border-radius: 12px;
  background: var(--text);
  color: var(--bg);
  font-size: 13px;
  font-weight: 550;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.22);
}

.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  z-index: 60;
}
.modal { width: 100%; max-width: 420px; }
.modal-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
.modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px; }
`;

export const CONSOLE_JS = `(() => {
  const $ = (id) => document.getElementById(id);
  const state = {
    account: null,
    relayId: '',
    myEndpoints: [],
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

  function renderKpis() {
    const myOnline = state.myEndpoints.filter((e) => e.online && !e.revoked).length;
    $('kpi-my-devices').textContent = String(state.myEndpoints.length);
    $('kpi-my-online').textContent = myOnline + ' 台在线';

    if (state.account && state.account.role === 'admin') {
      const enabledAccounts = state.accounts.filter((a) => !a.disabled).length;
      const allOnline = state.allEndpoints.filter((e) => e.online && !e.revoked).length;
      $('kpi-accounts').textContent = String(state.accounts.length);
      $('kpi-accounts-sub').textContent = enabledAccounts + ' 个启用 / ' + (state.accounts.length - enabledAccounts) + ' 个禁用';
      $('kpi-all-devices').textContent = String(state.allEndpoints.length);
      $('kpi-all-online').textContent = allOnline + ' 台在线';
      $('kpi-rooms').textContent = String(state.activeRooms);
    }
  }

  function filterEndpoints(list, query, filter) {
    const q = (query || '').trim().toLowerCase();
    return list.filter((item) => {
      if (filter === 'online' && (!item.online || item.revoked)) return false;
      if (filter === 'active' && item.revoked) return false;
      if (filter === 'revoked' && !item.revoked) return false;
      if (!q) return true;
      return (item.id || '').toLowerCase().includes(q)
        || (item.label || '').toLowerCase().includes(q)
        || (item.ownerUsername || '').toLowerCase().includes(q);
    });
  }

  function renderMyEndpoints() {
    const tbody = $('my-endpoints-body');
    tbody.textContent = '';
    const filtered = filterEndpoints(state.myEndpoints, $('my-device-search').value, $('my-device-filter').value);
    if (filtered.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 5;
      td.className = 'empty-cell';
      td.textContent = '暂无匹配的设备端点';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    for (const item of filtered) {
      const tr = document.createElement('tr');
      const tdId = document.createElement('td');
      const code = document.createElement('code');
      code.textContent = shortId(item.id);
      code.title = item.id;
      tdId.appendChild(code);

      const tdLabel = document.createElement('td');
      const roleTag = item.deviceRole === 'host' ? '主机' : (item.deviceRole === 'client' ? '客户端' : '');
      const labelWrap = document.createElement('div');
      labelWrap.style.display = 'flex';
      labelWrap.style.alignItems = 'center';
      labelWrap.style.gap = '6px';
      labelWrap.style.flexWrap = 'wrap';
      if (roleTag) {
        const pill = document.createElement('span');
        pill.className = 'badge ' + (item.deviceRole === 'host' ? 'online' : 'offline');
        pill.textContent = roleTag;
        labelWrap.appendChild(pill);
      }
      const labelText = document.createElement('span');
      labelText.textContent = item.label || '未命名设备';
      labelWrap.appendChild(labelText);
      if (item.deviceId) {
        const devCode = document.createElement('code');
        devCode.textContent = shortId(item.deviceId);
        devCode.title = '设备 ID: ' + item.deviceId;
        labelWrap.appendChild(devCode);
      }
      tdLabel.appendChild(labelWrap);

      const tdStatus = document.createElement('td');
      tdStatus.appendChild(statusBadge(item));

      const tdSeen = document.createElement('td');
      tdSeen.textContent = fmtTime(item.lastSeenAt || item.createdAt);

      const tdAct = document.createElement('td');
      tdAct.className = 'col-actions';
      if (!item.revoked) {
        const btn = document.createElement('button');
        btn.className = 'chip-btn danger';
        btn.textContent = '吊销';
        btn.addEventListener('click', async () => {
          if (!confirm('确认吊销设备 ' + (item.label || shortId(item.id)) + '？')) return;
          try {
            await api('/api/v1/account/endpoints/' + item.id + '/revoke', { method: 'POST', body: '{}' });
            showToast('设备已吊销');
            await refresh();
          } catch (err) {
            showToast(err.message);
          }
        });
        tdAct.appendChild(btn);
      } else {
        tdAct.textContent = '-';
      }

      tr.append(tdId, tdLabel, tdStatus, tdSeen, tdAct);
      tbody.appendChild(tr);
    }
  }

  function renderAccounts() {
    const tbody = $('accounts-body');
    tbody.textContent = '';
    const q = ($('account-search').value || '').trim().toLowerCase();
    const filter = $('account-filter').value;
    const endpointCounts = new Map();
    for (const ep of state.allEndpoints) {
      if (!ep.revoked && ep.accountId) {
        endpointCounts.set(ep.accountId, (endpointCounts.get(ep.accountId) || 0) + 1);
      }
    }

    const filtered = state.accounts.filter((acc) => {
      if (filter === 'active' && acc.disabled) return false;
      if (filter === 'disabled' && !acc.disabled) return false;
      if (filter === 'admin' && acc.role !== 'admin') return false;
      if (!q) return true;
      return (acc.username || '').toLowerCase().includes(q)
        || (acc.displayName || '').toLowerCase().includes(q);
    });

    if (filtered.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 6;
      td.className = 'empty-cell';
      td.textContent = '暂无匹配的账号';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    for (const acc of filtered) {
      const tr = document.createElement('tr');
      const tdName = document.createElement('td');
      const strong = document.createElement('div');
      strong.style.fontWeight = '600';
      strong.textContent = acc.username;
      const sub = document.createElement('div');
      sub.className = 'muted small';
      sub.textContent = acc.displayName && acc.displayName !== acc.username ? acc.displayName : 'ID: ' + shortId(acc.id);
      tdName.append(strong, sub);

      const tdRole = document.createElement('td');
      tdRole.appendChild(makeBadge(acc.role === 'admin' ? '管理员' : '普通成员', acc.role === 'admin' ? 'info' : 'neutral'));

      const tdStatus = document.createElement('td');
      tdStatus.appendChild(makeBadge(acc.disabled ? '已禁用' : '已启用', acc.disabled ? 'warn' : 'ok'));

      const tdCount = document.createElement('td');
      tdCount.textContent = String(endpointCounts.get(acc.id) || 0);

      const tdCreated = document.createElement('td');
      tdCreated.textContent = fmtTime(acc.createdAt);

      const tdAct = document.createElement('td');
      tdAct.className = 'col-actions';
      const group = document.createElement('div');
      group.className = 'action-group';

      const resetBtn = document.createElement('button');
      resetBtn.className = 'chip-btn';
      resetBtn.textContent = '重置密码';
      resetBtn.addEventListener('click', () => openResetModal(acc));
      group.appendChild(resetBtn);

      if (acc.id !== state.account.id) {
        const roleBtn = document.createElement('button');
        roleBtn.className = 'chip-btn';
        roleBtn.textContent = acc.role === 'admin' ? '设为成员' : '设为管理员';
        roleBtn.addEventListener('click', async () => {
          try {
            const nextRole = acc.role === 'admin' ? 'user' : 'admin';
            await api('/api/v1/admin/accounts/' + acc.id, { method: 'PATCH', body: JSON.stringify({ role: nextRole }) });
            showToast('已更新角色');
            await refresh();
          } catch (err) {
            showToast(err.message);
          }
        });
        group.appendChild(roleBtn);

        const toggleBtn = document.createElement('button');
        toggleBtn.className = 'chip-btn';
        toggleBtn.textContent = acc.disabled ? '启用' : '禁用';
        toggleBtn.addEventListener('click', async () => {
          try {
            await api('/api/v1/admin/accounts/' + acc.id, { method: 'PATCH', body: JSON.stringify({ disabled: !acc.disabled }) });
            showToast(acc.disabled ? '账号已启用' : '账号已禁用并断开设备');
            await refresh();
          } catch (err) {
            showToast(err.message);
          }
        });
        group.appendChild(toggleBtn);

        const delBtn = document.createElement('button');
        delBtn.className = 'chip-btn danger';
        delBtn.textContent = '删除';
        delBtn.addEventListener('click', async () => {
          if (!confirm('确认删除账号 ' + acc.username + '？其所有设备将被立即吊销。')) return;
          try {
            await api('/api/v1/admin/accounts/' + acc.id, { method: 'DELETE' });
            showToast('账号已删除');
            await refresh();
          } catch (err) {
            showToast(err.message);
          }
        });
        group.appendChild(delBtn);
      }

      tdAct.appendChild(group);
      tr.append(tdName, tdRole, tdStatus, tdCount, tdCreated, tdAct);
      tbody.appendChild(tr);
    }
  }

  function renderAllEndpoints() {
    const tbody = $('all-endpoints-body');
    tbody.textContent = '';
    const filtered = filterEndpoints(state.allEndpoints, $('all-device-search').value, $('all-device-filter').value);
    if (filtered.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 6;
      td.className = 'empty-cell';
      td.textContent = '暂无匹配的设备端点';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    for (const item of filtered) {
      const tr = document.createElement('tr');
      const tdId = document.createElement('td');
      const code = document.createElement('code');
      code.textContent = shortId(item.id);
      code.title = item.id;
      tdId.appendChild(code);

      const tdOwner = document.createElement('td');
      tdOwner.textContent = item.ownerUsername || '(系统/未绑定)';

      const tdLabel = document.createElement('td');
      const roleTag = item.deviceRole === 'host' ? '主机' : (item.deviceRole === 'client' ? '客户端' : '');
      const labelWrap = document.createElement('div');
      labelWrap.style.display = 'flex';
      labelWrap.style.alignItems = 'center';
      labelWrap.style.gap = '6px';
      labelWrap.style.flexWrap = 'wrap';
      if (roleTag) {
        const pill = document.createElement('span');
        pill.className = 'badge ' + (item.deviceRole === 'host' ? 'online' : 'offline');
        pill.textContent = roleTag;
        labelWrap.appendChild(pill);
      }
      const labelText = document.createElement('span');
      labelText.textContent = item.label || '未命名设备';
      labelWrap.appendChild(labelText);
      if (item.deviceId) {
        const devCode = document.createElement('code');
        devCode.textContent = shortId(item.deviceId);
        devCode.title = '设备 ID: ' + item.deviceId;
        labelWrap.appendChild(devCode);
      }
      tdLabel.appendChild(labelWrap);

      const tdStatus = document.createElement('td');
      tdStatus.appendChild(statusBadge(item));

      const tdSeen = document.createElement('td');
      tdSeen.textContent = fmtTime(item.lastSeenAt || item.createdAt);

      const tdAct = document.createElement('td');
      tdAct.className = 'col-actions';
      if (!item.revoked) {
        const btn = document.createElement('button');
        btn.className = 'chip-btn danger';
        btn.textContent = '吊销';
        btn.addEventListener('click', async () => {
          if (!confirm('确认吊销设备 ' + (item.label || shortId(item.id)) + '？')) return;
          try {
            await api('/api/v1/admin/endpoints/' + item.id + '/revoke', { method: 'POST', body: '{}' });
            showToast('设备已吊销');
            await refresh();
          } catch (err) {
            showToast(err.message);
          }
        });
        tdAct.appendChild(btn);
      } else {
        tdAct.textContent = '-';
      }

      tr.append(tdId, tdOwner, tdLabel, tdStatus, tdSeen, tdAct);
      tbody.appendChild(tr);
    }
  }

  function openResetModal(acc) {
    state.resetTargetId = acc.id;
    $('reset-modal-title').textContent = '重置密码：' + acc.username;
    $('reset-password-input').value = genPassword(14);
    $('reset-modal').classList.remove('hidden');
  }

  function closeResetModal() {
    state.resetTargetId = null;
    $('reset-modal').classList.add('hidden');
  }

  $('reset-modal-close').addEventListener('click', closeResetModal);
  $('reset-cancel-btn').addEventListener('click', closeResetModal);
  $('reset-gen-btn').addEventListener('click', () => {
    $('reset-password-input').value = genPassword(14);
  });

  $('reset-password-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!state.resetTargetId) return;
    const password = $('reset-password-input').value;
    try {
      await api('/api/v1/admin/accounts/' + state.resetTargetId, {
        method: 'PATCH',
        body: JSON.stringify({ password }),
      });
      closeResetModal();
      showToast('密码已重置');
      await refresh();
    } catch (err) {
      showToast(err.message);
    }
  });

  async function refresh() {
    const me = await api('/api/v1/auth/me');
    state.account = me.account;
    state.relayId = me.relayId;

    const origin = window.location.origin;
    $('relay-url-text').textContent = origin;
    $('relay-id-text').textContent = me.relayId;
    $('cli-connect-cmd').textContent = 'tokenfly relay login ' + origin + ' --username ' + me.account.username + " --password 'YOUR_PASSWORD'";
    $('user-badge').textContent = me.account.username + (me.account.role === 'admin' ? ' · 管理员' : ' · 成员');
    $('user-bar').classList.remove('hidden');
    $('login-view').classList.add('hidden');
    $('console-view').classList.remove('hidden');

    const isAdmin = me.account.role === 'admin';
    document.querySelectorAll('.admin-only').forEach((el) => el.classList.toggle('hidden', !isAdmin));

    const myRes = await api('/api/v1/account/endpoints');
    state.myEndpoints = myRes.items || [];

    if (isAdmin) {
      const [accRes, epRes, iceRes] = await Promise.all([
        api('/api/v1/admin/accounts'),
        api('/api/v1/admin/endpoints'),
        api('/api/v1/admin/ice-config').catch(() => null),
      ]);
      state.accounts = accRes.items || [];
      state.allEndpoints = epRes.items || [];
      state.activeRooms = typeof epRes.activeRooms === 'number' ? epRes.activeRooms : 0;
      renderAccounts();
      renderAllEndpoints();
      if (iceRes && iceRes.config) renderIceConfig(iceRes.config);
    }

    renderKpis();
    renderMyEndpoints();
  }

  $('login-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    $('login-error').textContent = '';
    try {
      await api('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: $('login-username').value.trim(),
          password: $('login-password').value,
        }),
      });
      $('login-password').value = '';
      await refresh();
    } catch (err) {
      $('login-error').textContent = err.message;
    }
  });

  $('logout-btn').addEventListener('click', async () => {
    await api('/api/v1/auth/logout', { method: 'POST', body: '{}' }).catch(() => {});
    state.account = null;
    $('user-bar').classList.add('hidden');
    $('console-view').classList.add('hidden');
    $('login-view').classList.remove('hidden');
    setTab('overview');
  });

  $('refresh-btn').addEventListener('click', () => refresh().then(() => showToast('已刷新')).catch((e) => showToast(e.message)));
  $('copy-url-btn').addEventListener('click', () => copyText(window.location.origin, '中继地址'));
  $('copy-id-btn').addEventListener('click', () => copyText(state.relayId, 'Relay ID'));
  $('copy-cli-btn').addEventListener('click', () => copyText($('cli-connect-cmd').textContent, 'CLI 命令'));

  $('gen-password-btn').addEventListener('click', () => {
    $('new-password').value = genPassword(14);
  });

  $('create-account-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const username = $('new-username').value.trim().toLowerCase();
    const displayName = $('new-display').value.trim();
    const role = $('new-role').value;
    const password = $('new-password').value;
    try {
      await api('/api/v1/admin/accounts', {
        method: 'POST',
        body: JSON.stringify({ username, displayName: displayName || undefined, role, password }),
      });
      const box = $('created-account-banner');
      box.textContent = '';
      const info = document.createElement('div');
      info.textContent = '已创建账号 ' + username + '（初始密码：' + password + '）';
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'chip-btn';
      copyBtn.style.alignSelf = 'flex-start';
      copyBtn.textContent = '复制连接信息';
      copyBtn.addEventListener('click', () => {
        copyText('Relay URL: ' + window.location.origin + '\\nEmail: ' + username + '\\nPassword: ' + password, '连接信息');
      });
      box.append(info, copyBtn);
      box.classList.remove('hidden');
      $('new-username').value = '';
      $('new-display').value = '';
      $('new-password').value = '';
      showToast('账号创建成功');
      await refresh();
    } catch (err) {
      showToast(err.message);
    }
  });

  $('enrollment-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const maxUses = Number($('enroll-uses').value) || 1;
    const ttlMinutes = Number($('enroll-ttl').value) || 10;
    try {
      const issued = await api('/api/v1/account/enrollment-tokens', {
        method: 'POST',
        body: JSON.stringify({ maxUses, ttlMs: ttlMinutes * 60 * 1000 }),
      });
      const box = $('enroll-output');
      box.textContent = '';
      const row = document.createElement('div');
      row.className = 'copy-row';
      const code = document.createElement('code');
      code.textContent = issued.token;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip-btn';
      btn.textContent = '复制令牌';
      btn.addEventListener('click', () => copyText(issued.token, '注册令牌'));
      row.append(code, btn);
      const note = document.createElement('div');
      note.className = 'muted small';
      note.textContent = '可用 ' + issued.maxUses + ' 次 · 过期时间 ' + fmtTime(issued.expiresAt);
      box.append(row, note);
      box.classList.remove('hidden');
      showToast('已生成一次性注册令牌');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('change-password-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const currentPassword = $('cur-password').value;
    const newPassword = $('next-password').value;
    const confirmPassword = $('confirm-password').value;
    if (newPassword !== confirmPassword) {
      showToast('两次输入的新密码不一致');
      return;
    }
    try {
      await api('/api/v1/auth/password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      $('cur-password').value = '';
      $('next-password').value = '';
      $('confirm-password').value = '';
      showToast('密码已更新，请重新登录');
      $('user-bar').classList.add('hidden');
      $('console-view').classList.add('hidden');
      $('login-view').classList.remove('hidden');
    } catch (err) {
      showToast(err.message);
    }
  });

  function toggleIceTurnFields() {
    const mode = $('ice-turn-mode').value;
    $('ice-coturn-fields').classList.toggle('hidden', mode !== 'coturn_hmac');
    $('ice-static-fields').classList.toggle('hidden', mode !== 'static');
  }

  function renderIceConfig(cfg) {
    $('ice-stun-urls').value = (cfg.stunUrls || []).join('\\n');
    $('ice-default-stun').checked = cfg.enableDefaultStun !== false;
    const turn = cfg.turn || { mode: 'none', urls: [], ttlSeconds: 3600 };
    $('ice-turn-mode').value = turn.mode || 'none';
    $('ice-turn-urls').value = (turn.urls || []).join('\\n');
    $('ice-turn-ttl').value = String(turn.ttlSeconds || 3600);
    $('ice-turn-username').value = turn.username || '';
    $('ice-turn-secret').value = '';
    $('ice-turn-credential').value = '';
    const hints = [];
    if (turn.hasSharedSecret) hints.push('已保存 coturn 共享密钥');
    if (turn.hasCredential) hints.push('已保存静态 TURN 凭据');
    $('ice-config-hint').textContent = hints.join(' · ');
    toggleIceTurnFields();
  }

  $('ice-turn-mode').addEventListener('change', toggleIceTurnFields);
  $('ice-config-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const parseLines = (v) => v.split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean);
    const mode = $('ice-turn-mode').value;
    const payload = {
      stunUrls: parseLines($('ice-stun-urls').value),
      enableDefaultStun: $('ice-default-stun').checked,
      turn: {
        mode,
        urls: parseLines($('ice-turn-urls').value),
        ttlSeconds: Number($('ice-turn-ttl').value) || 3600,
        username: $('ice-turn-username').value.trim(),
        ...($('ice-turn-secret').value.trim() ? { sharedSecret: $('ice-turn-secret').value.trim() } : {}),
        ...($('ice-turn-credential').value.trim() ? { credential: $('ice-turn-credential').value.trim() } : {}),
      },
    };
    try {
      const saved = await api('/api/v1/admin/ice-config', { method: 'PUT', body: JSON.stringify(payload) });
      if (saved && saved.config) renderIceConfig(saved.config);
      showToast('ICE / TURN 配置已保存');
    } catch (err) {
      showToast(err.message);
    }
  });

  ['my-device-search', 'my-device-filter'].forEach((id) => $(id).addEventListener('input', renderMyEndpoints));
  ['account-search', 'account-filter'].forEach((id) => $(id).addEventListener('input', renderAccounts));
  ['all-device-search', 'all-device-filter'].forEach((id) => $(id).addEventListener('input', renderAllEndpoints));

  refresh().catch(() => {
    $('login-view').classList.remove('hidden');
    $('console-view').classList.add('hidden');
  });
})();`;
