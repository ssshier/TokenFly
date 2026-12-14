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
            <div id="enrollment-list-wrap" class="enroll-list-wrap hidden">
              <div class="enroll-list-title">有效注册令牌</div>
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>令牌 ID</th>
                      <th>剩余次数</th>
                      <th>过期时间</th>
                      <th class="col-actions">操作</th>
                    </tr>
                  </thead>
                  <tbody id="enrollment-tokens-body"></tbody>
                </table>
              </div>
            </div>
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
              <button id="clear-my-revoked-btn" class="chip-btn danger hidden" type="button">清理已吊销</button>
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
              <p class="muted">查看所有账号已注册的设备连接状态，可随时强制吊销、删除或清理已吊销记录。</p>
            </div>
            <div class="toolbar">
              <input id="all-device-search" class="search-input" type="search" placeholder="搜索邮箱、设备名或端点 ID..." />
              <select id="all-device-filter" class="select-input">
                <option value="all">全部状态</option>
                <option value="online">仅在线</option>
                <option value="active">未吊销</option>
                <option value="revoked">已吊销</option>
              </select>
              <button id="clear-all-revoked-btn" class="chip-btn danger hidden" type="button">清理已吊销</button>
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

        <div class="card">
          <div class="card-head">
            <div>
              <h2>系统数据维护</h2>
              <p class="muted">清理已过期的登录会话、注册令牌与防重放 Nonce，保持中继存储整洁。</p>
            </div>
            <button id="cleanup-expired-btn" class="pill-btn ghost" type="button">清理过期数据</button>
          </div>
          <div id="maintenance-result" class="muted small"></div>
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
            <div class="btn-row">
              <button type="submit" class="pill-btn primary">保存 ICE / TURN 配置</button>
              <button id="ice-reset-btn" type="button" class="pill-btn ghost">清空并恢复默认</button>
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
