export const CONSOLE_JS_ACTIONS = `  function openResetModal(acc) {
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

    const [myRes, tokRes] = await Promise.all([
      api('/api/v1/account/endpoints'),
      api('/api/v1/account/enrollment-tokens').catch(() => ({ items: [] })),
    ]);
    state.myEndpoints = myRes.items || [];
    state.enrollmentTokens = tokRes.items || [];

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
    renderEnrollmentTokens();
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
          cookieOnly: true,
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
      note.textContent = '可用 ' + (issued.remainingUses || maxUses) + ' 次 · 过期时间 ' + fmtTime(issued.expiresAt);
      box.append(row, note);
      box.classList.remove('hidden');
      showToast('已生成一次性注册令牌');
      await refresh();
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

  $('ice-reset-btn').addEventListener('click', async () => {
    if (!confirm('确认清空自定义 ICE / TURN 配置并恢复默认公共 STUN？')) return;
    try {
      const res = await api('/api/v1/admin/ice-config', { method: 'DELETE' });
      if (res && res.config) renderIceConfig(res.config);
      showToast('已重置为默认 ICE 配置');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('clear-my-revoked-btn').addEventListener('click', async () => {
    if (!confirm('确认永久删除当前账号下所有已吊销设备记录？')) return;
    try {
      const res = await api('/api/v1/account/endpoints/clear-revoked', { method: 'POST', body: '{}' });
      showToast('已清理 ' + (res.deletedCount || 0) + ' 条已吊销设备记录');
      await refresh();
    } catch (err) {
      showToast(err.message);
    }
  });

  $('clear-all-revoked-btn').addEventListener('click', async () => {
    if (!confirm('确认永久删除全站所有已吊销设备记录？')) return;
    try {
      const res = await api('/api/v1/admin/endpoints/clear-revoked', { method: 'POST', body: '{}' });
      showToast('已清理 ' + (res.deletedCount || 0) + ' 条已吊销设备记录');
      await refresh();
    } catch (err) {
      showToast(err.message);
    }
  });

  $('cleanup-expired-btn').addEventListener('click', async () => {
    try {
      const res = await api('/api/v1/admin/maintenance/cleanup', { method: 'POST', body: '{}' });
      const c = (res && res.cleaned) || {};
      const summary = '已清理：过期会话 ' + (c.sessionsRemoved || 0)
        + ' 条，过期/耗尽令牌 ' + (c.enrollmentTokensRemoved || 0)
        + ' 条，过期 Nonce ' + (c.replayNoncesRemoved || 0) + ' 条';
      $('maintenance-result').textContent = summary;
      showToast('过期数据清理完成');
      await refresh();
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
`;
