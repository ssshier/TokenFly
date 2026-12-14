export const CONSOLE_JS_VIEWS = `  function renderKpis() {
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

  function buildEndpointLabelCell(item) {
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
    return tdLabel;
  }

  function buildEndpointActionCell(item, apiPrefix) {
    const tdAct = document.createElement('td');
    tdAct.className = 'col-actions';
    const group = document.createElement('div');
    group.className = 'action-group';
    const name = item.label || shortId(item.id);
    if (!item.revoked) {
      const revokeBtn = document.createElement('button');
      revokeBtn.type = 'button';
      revokeBtn.className = 'chip-btn danger';
      revokeBtn.textContent = '吊销';
      revokeBtn.addEventListener('click', async () => {
        if (!confirm('确认吊销设备 ' + name + '？')) return;
        try {
          await api(apiPrefix + '/' + item.id + '/revoke', { method: 'POST', body: '{}' });
          showToast('设备已吊销');
          await refresh();
        } catch (err) {
          showToast(err.message);
        }
      });
      group.appendChild(revokeBtn);
    }
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = item.revoked ? 'chip-btn danger' : 'chip-btn';
    delBtn.textContent = '删除';
    delBtn.addEventListener('click', async () => {
      const msg = item.revoked
        ? '确认删除已吊销设备记录 ' + name + '？'
        : '设备 ' + name + ' 当前未吊销，删除将立即断开连接并永久移除。确认删除？';
      if (!confirm(msg)) return;
      try {
        await api(apiPrefix + '/' + item.id, { method: 'DELETE' });
        showToast('设备已删除');
        await refresh();
      } catch (err) {
        showToast(err.message);
      }
    });
    group.appendChild(delBtn);
    tdAct.appendChild(group);
    return tdAct;
  }

  function updateClearRevokedBtn(btnId, list) {
    const btn = $(btnId);
    if (!btn) return;
    const revokedCount = list.filter((e) => e.revoked).length;
    btn.classList.toggle('hidden', revokedCount === 0);
    btn.textContent = '清理已吊销 (' + revokedCount + ')';
  }

  function renderEnrollmentTokens() {
    const wrap = $('enrollment-list-wrap');
    const tbody = $('enrollment-tokens-body');
    if (!wrap || !tbody) return;
    tbody.textContent = '';
    const list = state.enrollmentTokens || [];
    wrap.classList.toggle('hidden', list.length === 0);
    if (list.length === 0) return;
    for (const item of list) {
      const tr = document.createElement('tr');
      const tdId = document.createElement('td');
      const code = document.createElement('code');
      code.textContent = shortId(item.tokenId);
      code.title = item.tokenId;
      tdId.appendChild(code);

      const tdUses = document.createElement('td');
      tdUses.textContent = String(item.remainingUses) + ' 次';

      const tdExp = document.createElement('td');
      tdExp.textContent = fmtTime(item.expiresAt);

      const tdAct = document.createElement('td');
      tdAct.className = 'col-actions';
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'chip-btn danger';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', async () => {
        try {
          await api('/api/v1/account/enrollment-tokens/' + item.tokenId, { method: 'DELETE' });
          showToast('注册令牌已删除');
          await refresh();
        } catch (err) {
          showToast(err.message);
        }
      });
      tdAct.appendChild(delBtn);

      tr.append(tdId, tdUses, tdExp, tdAct);
      tbody.appendChild(tr);
    }
  }

  function renderMyEndpoints() {
    updateClearRevokedBtn('clear-my-revoked-btn', state.myEndpoints);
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

      const tdLabel = buildEndpointLabelCell(item);

      const tdStatus = document.createElement('td');
      tdStatus.appendChild(statusBadge(item));

      const tdSeen = document.createElement('td');
      tdSeen.textContent = fmtTime(item.lastSeenAt || item.createdAt);

      const tdAct = buildEndpointActionCell(item, '/api/v1/account/endpoints');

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
    updateClearRevokedBtn('clear-all-revoked-btn', state.allEndpoints);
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

      const tdLabel = buildEndpointLabelCell(item);

      const tdStatus = document.createElement('td');
      tdStatus.appendChild(statusBadge(item));

      const tdSeen = document.createElement('td');
      tdSeen.textContent = fmtTime(item.lastSeenAt || item.createdAt);

      const tdAct = buildEndpointActionCell(item, '/api/v1/admin/endpoints');

      tr.append(tdId, tdOwner, tdLabel, tdStatus, tdSeen, tdAct);
      tbody.appendChild(tr);
    }
  }

`;
