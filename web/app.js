import { EXPRESSION_PRESETS, FigurineTheater } from './theater.js';

const state = {
  actors: [],
  pools: {},
  presets: { tts: [], encoder: [] },
  currentActor: null,
  previewJobId: null,
  heartbeatTimer: null,
  theater: null,
  uploadVrmFile: null,
  chatHistory: [], // { role: 'user' | 'actor', text: string }
  chatExpanded: false,
  pendingAvatarDataUrl: null,
};

function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { el.hidden = true; }, 2600);
}

function figurineThumbSVG(seed = 0, health = 'valid') {
  const accent = health === 'valid' ? '#38bdf8' : (health === 'degraded' ? '#fbbf24' : '#f87171');
  const hue = (seed * 47 + 200) % 360;
  return `
  <svg viewBox="0 0 120 148" fill="none" xmlns="http://www.w3.org/2000/svg">
    <ellipse cx="60" cy="130" rx="44" ry="10" fill="rgba(15,23,42,0.9)" stroke="${accent}" stroke-opacity="0.55" stroke-width="1.5"/>
    <ellipse cx="60" cy="124" rx="34" ry="7" fill="rgba(56,189,248,0.16)" stroke="${accent}" stroke-opacity="0.45"/>
    <circle cx="60" cy="34" r="17" fill="hsl(${hue},38%,84%)" stroke="rgba(255,255,255,0.22)"/>
    <path d="M43 32C43 20 51 15 60 15C69 15 77 20 77 32C73 26 47 26 43 32Z" fill="#1e293b"/>
    <circle cx="54" cy="34" r="2.2" fill="#0f172a"/>
    <circle cx="66" cy="34" r="2.2" fill="#0f172a"/>
    <path d="M55 41Q60 44 65 41" stroke="#f43f5e" stroke-width="1.6" stroke-linecap="round"/>
    <rect x="46" y="53" width="28" height="36" rx="11" fill="hsl(${hue},30%,78%)"/>
    <rect x="33" y="55" width="10" height="32" rx="5" transform="rotate(8 33 55)" fill="hsl(${hue},26%,72%)"/>
    <rect x="77" y="55" width="10" height="32" rx="5" transform="rotate(-8 77 55)" fill="hsl(${hue},26%,72%)"/>
    <rect x="49" y="88" width="9" height="34" rx="4.5" fill="#334155"/>
    <rect x="62" y="88" width="9" height="34" rx="4.5" fill="#334155"/>
  </svg>`;
}

async function apiJson(url, opts = {}) {
  const resp = await fetch(url, opts);
  const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
  if (!resp.ok && data.ok !== false) data.ok = false;
  return data;
}

async function checkHealth() {
  const dot = document.getElementById('gateway-dot');
  const txt = document.getElementById('gateway-status-text');
  try {
    const data = await apiJson('/api/health');
    if (data.ok) {
      dot.className = 'status-dot online';
      const tts = data.tts?.ready ? 'Edge TTS 就绪' : 'TTS 虚拟兜底';
      txt.textContent = `网关在线 · ${tts}`;
    } else {
      throw new Error();
    }
  } catch {
    dot.className = 'status-dot offline';
    txt.textContent = '网关离线';
  }
}

async function loadActors() {
  try {
    const [aData, pData] = await Promise.all([apiJson('/api/actors'), apiJson('/api/pools')]);
    state.actors = Array.isArray(aData.actors) ? aData.actors : [];
    state.pools = pData.pools || {};
    renderActors();
  } catch {
    showToast('加载演员花名册失败');
  }
}

function buildResourceOptions(poolName, selectedId) {
  const items = Array.isArray(state.pools[poolName]) ? state.pools[poolName] : [];
  const opts = ['<option value="">默认路由</option>'];
  for (const it of items) {
    const sel = selectedId === it.id ? 'selected' : '';
    const dis = it.enabled ? '' : ' (已禁用)';
    opts.push(`<option value="${escapeHtml(it.id)}" ${sel}>${escapeHtml(it.id)}${dis}</option>`);
  }
  return opts.join('');
}

function renderActors() {
  const summary = document.getElementById('actors-summary');
  const grid = document.getElementById('actor-grid');
  const total = state.actors.length;
  const validCount = state.actors.filter((a) => a.health === 'valid').length;
  const degradedCount = state.actors.filter((a) => a.health === 'degraded').length;
  const workingCount = state.actors.filter((a) => a.work_state === 'working').length;

  summary.innerHTML = `
    <div class="stat-card"><div class="stat-label">已登记演员</div><div class="stat-value">${total}</div></div>
    <div class="stat-card"><div class="stat-label">健康 (valid)</div><div class="stat-value" style="color:var(--ok)">${validCount}</div></div>
    <div class="stat-card"><div class="stat-label">降级 (degraded)</div><div class="stat-value" style="color:var(--warn)">${degradedCount}</div></div>
    <div class="stat-card"><div class="stat-label">在岗工作态</div><div class="stat-value" style="color:var(--primary)">${workingCount}</div></div>
  `;

  if (total === 0) {
    grid.innerHTML = '<div class="card muted">暂无演员，点击右上角「+ 上传新角色」添加第一个角色。</div>';
    return;
  }

  grid.innerHTML = state.actors.map((a, idx) => {
    const healthCls = a.health === 'valid' ? 'valid' : (a.health === 'degraded' ? 'degraded' : 'invalid');
    const workCls = a.work_state === 'working' ? 'working' : '';
    const vrmLabel = a.vrm_available ? '已挂载 .vrm' : '程序化人偶预览';
    return `
      <article class="actor-card" data-key="${escapeHtml(a.key)}">
        <div class="actor-thumb">
          <div class="thumb-badges">
            <span class="badge ${healthCls}">${escapeHtml(a.health)}</span>
            <span class="badge ${workCls}">${escapeHtml(a.work_state)}</span>
          </div>
          ${figurineThumbSVG(idx, a.health)}
        </div>
        <div class="actor-card-body">
          <h3 class="actor-card-title">${escapeHtml(a.display_name || a.actor_id)}</h3>
          <div class="actor-card-meta">
            <span class="mono">${escapeHtml(a.key)}</span>
            <span>${a.sample_rate_hz ?? 20}Hz</span>
          </div>
          <div class="actor-res-bind" data-stop-nav>
            <label>
              <span>绑定快思考</span>
              <select class="actor-res-select" data-bind-pool="fast" data-actor-id="${escapeHtml(a.actor_id)}" data-actor-ver="${escapeHtml(a.version)}">${buildResourceOptions('fast', a.bindings?.fast)}</select>
            </label>
            <label>
              <span>绑定慢思考</span>
              <select class="actor-res-select" data-bind-pool="slow" data-actor-id="${escapeHtml(a.actor_id)}" data-actor-ver="${escapeHtml(a.version)}">${buildResourceOptions('slow', a.bindings?.slow)}</select>
            </label>
            <label>
              <span>绑定语音</span>
              <select class="actor-res-select" data-bind-pool="tts" data-actor-id="${escapeHtml(a.actor_id)}" data-actor-ver="${escapeHtml(a.version)}">${buildResourceOptions('tts', a.bindings?.tts)}</select>
            </label>
          </div>
          <div class="actor-card-foot">
            <span class="muted">${vrmLabel}</span>
            <span style="color:var(--primary);font-weight:600;">进入手办台 →</span>
          </div>
        </div>
      </article>`;
  }).join('');

  grid.querySelectorAll('[data-stop-nav]').forEach((el) => {
    el.addEventListener('click', (e) => e.stopPropagation());
  });
  grid.querySelectorAll('.actor-res-select').forEach((sel) => {
    sel.addEventListener('change', async (e) => {
      e.stopPropagation();
      const poolName = sel.getAttribute('data-bind-pool');
      const actorId = sel.getAttribute('data-actor-id');
      const ver = sel.getAttribute('data-actor-ver');
      const val = sel.value || null;
      const resp = await apiJson(`/api/actors/${encodeURIComponent(actorId)}/${encodeURIComponent(ver)}/bindings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [poolName]: val }),
      });
      if (resp.ok) {
        showToast(`已为 ${actorId}@${ver} 绑定 ${poolName}: ${val || '默认路由'}`);
      } else {
        showToast(resp.error || '绑定资源失败');
      }
    });
  });

  grid.querySelectorAll('.actor-card').forEach((card) => {
    card.addEventListener('click', () => {
      const key = card.getAttribute('data-key');
      const [id, ver] = key.split('@');
      location.hash = `#actor/${encodeURIComponent(id)}/${encodeURIComponent(ver)}`;
    });
  });
}

async function loadPools() {
  try {
    const [pData, presetData, healthData] = await Promise.all([
      apiJson('/api/pools'),
      apiJson('/api/pools/presets'),
      apiJson('/api/pools/health').catch(() => ({ sglang: null })),
    ]);
    state.pools = pData.pools || {};
    state.presets = presetData.presets || { tts: [], encoder: [] };
    state.sglangHealth = healthData?.sglang || null;
    renderPools();
  } catch {
    showToast('加载公共资源池失败');
  }
}

function renderEditResourceList(poolName) {
  const listEl = document.getElementById('edit-res-list');
  const items = Array.isArray(state.pools[poolName]) ? state.pools[poolName] : [];
  if (items.length === 0) {
    listEl.innerHTML = '<li class="muted">当前池暂无资源</li>';
    return;
  }
  listEl.innerHTML = items.map((it) => {
    const busy = it.active > 0 || it.queueDepth > 0;
    const occText = `占用 ${it.active}/${it.maxConcurrency}${it.queueDepth > 0 ? ` (排队 ${it.queueDepth})` : ''}`;
    return `
      <li style="align-items:center;">
        <div style="display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap;">
          <strong class="mono">${escapeHtml(it.id)}</strong>
          <span class="badge">${escapeHtml(it.type)}</span>
          <span class="badge ${busy ? 'working' : 'valid'}">${escapeHtml(occText)}</span>
        </div>
        <button class="btn ${busy ? '' : 'danger'}" type="button" data-del-id="${escapeHtml(it.id)}" ${busy ? 'disabled title="占用不为 0，无法删除"' : ''} style="padding:4px 10px;font-size:12px;">
          ${busy ? '占用中' : '删除'}
        </button>
      </li>`;
  }).join('');

  listEl.querySelectorAll('[data-del-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-del-id');
      const resp = await apiJson(`/api/pools/${encodeURIComponent(poolName)}/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (resp.ok) {
        showToast(`已删除资源 ${poolName}/${id}`);
        await loadPools();
        renderEditResourceList(poolName);
      } else {
        const errEl = document.getElementById('add-res-error');
        errEl.hidden = false;
        errEl.textContent = resp.error || '删除失败';
      }
    });
  });
}

function openAddResourceModal(poolName) {
  const modal = document.getElementById('add-resource-modal');
  const isPresetPool = poolName === 'tts' || poolName === 'encoder';
  document.getElementById('add-res-title').textContent = `编辑资源 · ${POOL_TITLES[poolName] || poolName}`;
  document.getElementById('add-res-pool').value = poolName;
  document.getElementById('add-res-id').value = '';
  document.getElementById('add-res-url').value = '';
  document.getElementById('add-res-apikey').value = '';
  const errEl = document.getElementById('add-res-error');
  errEl.hidden = true;
  errEl.textContent = '';

  renderEditResourceList(poolName);

  const llmFields = document.getElementById('add-res-llm-fields');
  const presetFields = document.getElementById('add-res-preset-fields');
  llmFields.hidden = isPresetPool;
  presetFields.hidden = !isPresetPool;
  document.getElementById('add-res-url').required = !isPresetPool;

  if (isPresetPool) {
    const list = state.presets[poolName] || [];
    const sel = document.getElementById('add-res-preset');
    sel.innerHTML = list.map((p) => `<option value="${escapeHtml(p.preset_id)}">${escapeHtml(p.label)}</option>`).join('');
  }
  modal.hidden = false;
}

function closeAddResourceModal() {
  document.getElementById('add-resource-modal').hidden = true;
}

const POOL_TITLES = {
  fast: '快思考池 (Fast)',
  slow: '慢思考池 (Slow)',
  tts: '语音池 (TTS)',
  encoder: '意图解析池 (Encoder)',
};

function renderPools() {
  const container = document.getElementById('pools-container');
  const poolNames = ['fast', 'slow', 'tts', 'encoder'];
  container.innerHTML = poolNames.map((poolName) => {
    const items = Array.isArray(state.pools[poolName]) ? state.pools[poolName] : [];
    const inner = items.length === 0
      ? '<div class="muted small">无已配置实例</div>'
      : items.map((it) => {
        const pct = it.maxConcurrency > 0 ? Math.min(100, (it.active / it.maxConcurrency) * 100) : 0;
        const isLiveSglang = poolName === 'slow' && state.sglangHealth?.id === it.id && state.sglangHealth?.ok;
        const healthBadge = isLiveSglang
          ? '<span class="badge valid">在线</span>'
          : (it.url && poolName === 'slow' && state.sglangHealth?.id === it.id ? '<span class="badge invalid">离线</span>' : '');
        const extraMeta = [
          it.model ? `<span>模型：<strong class="mono">${escapeHtml(it.model)}</strong></span>` : '',
          it.url ? `<span class="mono">${escapeHtml(it.url)}</span>` : '',
          it.voice ? `<span class="mono">${escapeHtml(it.voice)}</span>` : '',
        ].filter(Boolean).join('');
        return `
          <div class="pool-item" data-pool="${escapeHtml(poolName)}" data-id="${escapeHtml(it.id)}">
            <div class="pool-item-top">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong class="mono">${escapeHtml(it.id)}</strong>
                <span class="badge">${escapeHtml(it.type)}</span>
                ${healthBadge}
              </div>
              <button class="btn ${it.enabled ? '' : 'danger'}" type="button" data-toggle-enabled="${it.enabled ? '0' : '1'}">
                ${it.enabled ? '启用中' : '已禁用'}
              </button>
            </div>
            <div class="pool-bar"><div class="pool-bar-fill" style="width:${pct}%"></div></div>
            <div class="pool-meta">
              <span>并发：<strong>${it.active}/${it.maxConcurrency}</strong>（排队 ${it.queueDepth}）</span>
              <span>超时：${it.timeoutMs}ms</span>
              <span>标签：${escapeHtml((it.tags || []).join(', ') || '无')}</span>
            </div>
            ${extraMeta ? `<div class="pool-meta" style="margin-top:4px;">${extraMeta}</div>` : ''}
            <div class="pool-controls">
              <span class="muted small">并发上限</span>
              <input type="number" min="1" max="64" value="${it.maxConcurrency}" data-input-max />
              <button class="btn" type="button" data-save-max>保存</button>
            </div>
          </div>`;
      }).join('');
    return `<div class="card"><div class="card-head"><h2>${POOL_TITLES[poolName] || poolName}</h2><div style="display:flex;align-items:center;gap:8px;"><span class="badge info">${items.length} 实例</span><button class="btn" type="button" data-add-pool="${escapeHtml(poolName)}">编辑资源</button></div></div>${inner}</div>`;
  }).join('');

  container.querySelectorAll('[data-add-pool]').forEach((btn) => {
    btn.addEventListener('click', () => openAddResourceModal(btn.getAttribute('data-add-pool')));
  });

  container.querySelectorAll('.pool-item').forEach((row) => {
    const pool = row.getAttribute('data-pool');
    const id = row.getAttribute('data-id');
    row.querySelector('[data-toggle-enabled]')?.addEventListener('click', async (e) => {
      const enabled = e.currentTarget.getAttribute('data-toggle-enabled') === '1';
      await apiJson(`/api/pools/${encodeURIComponent(pool)}/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      await loadPools();
    });
    row.querySelector('[data-save-max]')?.addEventListener('click', async () => {
      const maxConcurrency = Number(row.querySelector('[data-input-max]').value);
      await apiJson(`/api/pools/${encodeURIComponent(pool)}/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxConcurrency, allowConcurrent: maxConcurrency > 1 }),
      });
      showToast(`已更新 ${pool}/${id} 并发上限为 ${maxConcurrency}`);
      await loadPools();
    });
  });
}

// Upload page wiring
function initUploadForm() {
  const drop = document.getElementById('vrm-drop');
  const fileInput = document.getElementById('vrm-file-input');
  const fileLabel = document.getElementById('vrm-file-label');
  const form = document.getElementById('upload-form');
  const resultEl = document.getElementById('upload-result');

  const setFile = (file) => {
    state.uploadVrmFile = file || null;
    fileLabel.textContent = file ? `已选择：${file.name} (${(file.size / 1024 / 1024).toFixed(2)} MB)` : '点击或拖拽上传 .vrm 模型文件（可选）';
  };

  fileInput.addEventListener('change', () => setFile(fileInput.files?.[0]));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('dragover'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('dragover');
    setFile(e.dataTransfer?.files?.[0]);
  });

  form.addEventListener('reset', () => {
    setFile(null);
    resultEl.innerHTML = '尚未提交角色。';
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const payload = {
      actor_id: String(fd.get('actor_id') || '').trim(),
      version: String(fd.get('version') || '1.0.0').trim(),
      display_name: String(fd.get('display_name') || '').trim(),
      tts_voice: String(fd.get('tts_voice') || 'zh-CN-XiaoxiaoNeural').trim(),
      skeleton_hash: String(fd.get('skeleton_hash') || '86a08bdbb765ec49').trim(),
      sample_rate_hz: Number(fd.get('sample_rate_hz') || 20),
    };

    const ikText = String(fd.get('ik_profile_json') || '').trim();
    if (ikText) {
      try {
        payload.ik_profile = JSON.parse(ikText);
      } catch (err) {
        resultEl.innerHTML = `<span class="badge invalid">ik/profile.json 格式错误</span> ${escapeHtml(err.message)}`;
        return;
      }
    }

    if (state.uploadVrmFile) {
      const b64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(state.uploadVrmFile);
      });
      payload.vrm_base64 = b64;
    }

    const resp = await apiJson('/api/actors/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!resp.ok) {
      resultEl.innerHTML = `<span class="badge invalid">上传失败</span> ${escapeHtml(resp.error)}`;
      return;
    }

    const a = resp.actor;
    const hCls = a.health === 'valid' ? 'valid' : (a.health === 'degraded' ? 'degraded' : 'invalid');
    const checksHtml = (a.checks || []).map((c) => `<li><span>${escapeHtml(c.name)}</span><span class="badge ${c.ok ? 'valid' : (c.severity === 'warn' ? 'degraded' : 'invalid')}">${c.ok ? 'OK' : escapeHtml(c.severity)}</span></li>`).join('');
    resultEl.innerHTML = `
      <div style="margin-bottom:10px;">
        <span class="badge ${hCls}">${escapeHtml(a.health)}</span>
        <strong class="mono" style="margin-left:8px;">${escapeHtml(a.key)}</strong>
      </div>
      <ul class="check-list" style="margin-bottom:12px;">${checksHtml}</ul>
      <a class="btn primary" href="#actor/${encodeURIComponent(a.actor_id)}/${encodeURIComponent(a.version)}">立即在手办台打开 →</a>
    `;
    showToast(`角色 ${a.key} 已上传并完成校验`);
    await loadActors();
  });
}

// Preview job lifecycle (bound strictly to detail view)
async function acquirePreviewJob(actorKey) {
  await releasePreviewJob();
  const data = await apiJson('/api/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ actor_key: actorKey, owner_type: 'internal_preview', pool: 'encoder' }),
  });
  if (data.ok && data.job) {
    state.previewJobId = data.job.job_id;
    state.heartbeatTimer = setInterval(() => {
      if (!state.previewJobId) return;
      fetch(`/api/jobs/${state.previewJobId}/heartbeat`, { method: 'POST' }).catch(() => {});
    }, 10000);
    updatePreviewLabel();
  } else {
    updatePreviewLabel(data.error || '预览槽位未占用');
  }
}

async function releasePreviewJob() {
  if (state.heartbeatTimer) {
    clearInterval(state.heartbeatTimer);
    state.heartbeatTimer = null;
  }
  const jobId = state.previewJobId;
  state.previewJobId = null;
  if (jobId) {
    try { await fetch(`/api/jobs/${jobId}`, { method: 'DELETE' }); } catch {}
  }
  updatePreviewLabel();
}

function updatePreviewLabel(note = null) {
  const label = document.getElementById('detail-job-label');
  const btn = document.getElementById('btn-detail-preview-toggle');
  if (state.previewJobId) {
    label.textContent = `预览已占 1 名额 (${state.previewJobId})`;
    btn.textContent = '释放预览名额';
  } else {
    label.textContent = note || '未占用预览槽';
    btn.textContent = '占用预览名额';
  }
}

function ensureTheater() {
  if (!state.theater) {
    state.theater = new FigurineTheater({
      canvas: document.getElementById('theater-canvas'),
      container: document.getElementById('theater-container'),
      modelChip: document.getElementById('theater-model-chip'),
      fpsChip: document.getElementById('theater-fps-chip'),
      subtitleEl: document.getElementById('detail-subtitle'),
    });
  }
  return state.theater;
}

async function openDetail(actorId, version) {
  if (state.actors.length === 0) await loadActors();
  const key = `${actorId}@${version}`;
  const actor = state.actors.find((a) => a.key === key);
  if (!actor) {
    showToast(`未找到角色 ${key}`);
    location.hash = '#actors';
    return;
  }
  state.currentActor = actor;

  document.getElementById('detail-name').textContent = actor.display_name || actor.actor_id;
  document.getElementById('detail-key').textContent = actor.key;
  const hb = document.getElementById('detail-health-badge');
  hb.textContent = actor.health;
  hb.className = `badge ${actor.health}`;
  const wb = document.getElementById('detail-work-badge');
  wb.textContent = actor.work_state;
  wb.className = `badge ${actor.work_state === 'working' ? 'working' : ''}`;

  // 详细信息：头像框 + 性别/性格/简介 + 底部小字技术元数据
  state.pendingAvatarDataUrl = null;
  document.getElementById('profile-gender').value = actor.profile?.gender || '';
  document.getElementById('profile-personality').value = actor.profile?.personality || '';
  document.getElementById('profile-bio').value = actor.profile?.bio || '';
  renderActorAvatar(actor.avatar_url, actor.display_name || actor.actor_id);

  document.getElementById('detail-meta-foot').textContent =
    `ID: ${actor.actor_id} · 版本: ${actor.version} · 骨架: ${actor.skeleton_hash || '-'} · ${actor.sample_rate_hz ?? 20}Hz · ${actor.vrm_available ? '已挂载 .vrm' : '程序化人偶'} · 音色: ${actor.defaults?.tts_voice || 'zh-CN-XiaoxiaoNeural'}`;

  // 重置默认聊天状态（一问一答）并从演员文件夹加载历史记录
  state.chatExpanded = false;
  document.getElementById('detail-chat-card').classList.remove('expanded');
  document.getElementById('btn-chat-expand').textContent = '展开';
  const chatResp = await apiJson(`/api/actors/${encodeURIComponent(actor.actor_id)}/${encodeURIComponent(actor.version)}/chat`).catch(() => ({ messages: [] }));
  state.chatHistory = Array.isArray(chatResp.messages) && chatResp.messages.length > 0
    ? chatResp.messages
    : [
      { role: 'user', text: '你好呀！' },
      { role: 'actor', text: '你好！点击我的头像可以编辑我的灵魂与记忆哦。' },
    ];
  renderChatMessages();

  document.getElementById('detail-checks').innerHTML = (actor.checks || []).map((c) => `
    <li>
      <span>${escapeHtml(c.name)}</span>
      <span class="badge ${c.ok ? 'valid' : (c.severity === 'warn' ? 'degraded' : 'invalid')}">${c.ok ? 'OK' : escapeHtml(c.severity)}</span>
    </li>
  `).join('');

  const exprWrap = document.getElementById('detail-expr-pills');
  exprWrap.innerHTML = Object.keys(EXPRESSION_PRESETS).map((name) =>
    `<button class="pill ${name === 'neutral' ? 'active' : ''}" type="button" data-expr="${name}">${name}</button>`,
  ).join('');
  exprWrap.querySelectorAll('.pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      exprWrap.querySelectorAll('.pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      ensureTheater().setExpression(btn.getAttribute('data-expr'));
    });
  });

  const theater = ensureTheater();
  theater.start();
  theater.resize();
  if (actor.vrm_available && actor.vrm_url) {
    await theater.loadVRM(actor.vrm_url, `${actor.display_name}.vrm`);
  }
  await acquirePreviewJob(actor.key);
}

// Router
async function handleRoute() {
  const hash = location.hash || '#actors';
  const isDetail = hash.startsWith('#actor/');
  const route = isDetail ? 'detail' : (hash === '#resources' ? 'resources' : (hash === '#upload' ? 'upload' : 'actors'));

  if (!isDetail) {
    state.theater?.stop();
    if (state.previewJobId) await releasePreviewJob();
  }

  for (const name of ['actors', 'resources', 'upload', 'detail']) {
    document.getElementById(`view-${name}`).hidden = name !== route;
  }
  document.querySelectorAll('.nav-link').forEach((a) => {
    a.classList.toggle('active', a.getAttribute('data-route') === route);
  });

  if (route === 'actors') await loadActors();
  else if (route === 'resources') await loadPools();
  else if (route === 'detail') {
    const [, rawId, rawVer] = hash.slice(1).split('/');
    await openDetail(decodeURIComponent(rawId || ''), decodeURIComponent(rawVer || '1.0.0'));
  }
}

// Global events
document.getElementById('brand-home').addEventListener('click', () => { location.hash = '#actors'; });
document.getElementById('btn-refresh-actors').addEventListener('click', loadActors);
document.getElementById('btn-refresh-pools').addEventListener('click', loadPools);

document.getElementById('explain-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.currentTarget);
  const req = { operation: fd.get('operation') };
  const complexity = String(fd.get('complexity') || '').trim();
  if (complexity) req.complexity = complexity;
  const tags = String(fd.get('required_tags') || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (tags.length) req.required_tags = tags;

  const data = await apiJson('/api/route/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  const out = document.getElementById('explain-output');
  out.hidden = false;
  out.textContent = JSON.stringify(data, null, 2);
});

document.querySelectorAll('[data-action]').forEach((btn) => {
  btn.addEventListener('click', () => {
    ensureTheater().setAction(btn.getAttribute('data-action'));
  });
});

document.getElementById('btn-detail-balloon').addEventListener('click', () => {
  ensureTheater().triggerBalloonDrop();
});

document.getElementById('detail-tts-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = document.getElementById('detail-tts-input').value.trim();
  if (!text) return;
  ensureTheater().speak(text, { voice: state.currentActor?.defaults?.tts_voice || null });
});

document.getElementById('btn-detail-preview-toggle').addEventListener('click', async () => {
  if (state.previewJobId) {
    await releasePreviewJob();
    showToast('已释放预览并发名额');
  } else if (state.currentActor) {
    await acquirePreviewJob(state.currentActor.key);
  }
});

window.addEventListener('beforeunload', () => {
  if (state.previewJobId) {
    fetch(`/api/jobs/${state.previewJobId}`, { method: 'DELETE', keepalive: true }).catch(() => {});
  }
});

document.getElementById('btn-modal-close').addEventListener('click', closeAddResourceModal);
document.getElementById('btn-modal-cancel').addEventListener('click', closeAddResourceModal);
document.getElementById('add-resource-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.currentTarget);
  const poolName = String(fd.get('pool') || '');
  const isPresetPool = poolName === 'tts' || poolName === 'encoder';
  const payload = {
    id: String(fd.get('id') || '').trim(),
    maxConcurrency: Number(fd.get('maxConcurrency') || 2),
    timeoutMs: Number(fd.get('timeoutMs') || 8000),
  };
  if (isPresetPool) {
    payload.preset_id = String(fd.get('preset_id') || '');
  } else {
    payload.type = String(fd.get('type') || 'openai-compat');
    payload.url = String(fd.get('url') || '').trim();
    payload.apiKey = String(fd.get('apiKey') || '').trim();
    payload.tags = String(fd.get('tags') || '').trim();
  }

  const resp = await apiJson(`/api/pools/${encodeURIComponent(poolName)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const errEl = document.getElementById('add-res-error');
  if (!resp.ok) {
    errEl.hidden = false;
    errEl.textContent = resp.error || '添加资源失败';
    return;
  }
  document.getElementById('add-res-id').value = '';
  document.getElementById('add-res-url').value = '';
  document.getElementById('add-res-apikey').value = '';
  errEl.hidden = true;
  showToast(`已添加资源 ${poolName}/${payload.id}`);
  await loadPools();
  renderEditResourceList(poolName);
});

function renderActorAvatar(url, name) {
  const img = document.getElementById('profile-avatar-img');
  const fallback = document.getElementById('profile-avatar-fallback');
  const initial = String(name || 'A').trim().slice(0, 1).toUpperCase();
  fallback.textContent = initial;
  if (url) {
    img.src = url;
    img.hidden = false;
    fallback.hidden = true;
  } else {
    img.hidden = true;
    fallback.hidden = false;
  }
}

function renderChatMessages() {
  const wrap = document.getElementById('chat-messages');
  const actor = state.currentActor;
  const actorInitial = escapeHtml(String(actor?.display_name || actor?.actor_id || 'A').slice(0, 1).toUpperCase());
  const actorAvatarHtml = actor?.avatar_url
    ? `<img src="${escapeHtml(actor.avatar_url)}" alt="演员头像" />`
    : actorInitial;

  const list = state.chatExpanded ? state.chatHistory : state.chatHistory.slice(-2);
  wrap.innerHTML = list.map((m) => {
    if (m.role === 'user') {
      return `
        <div class="chat-row user">
          <div class="chat-avatar" title="用户">我</div>
          <div class="chat-bubble">${escapeHtml(m.text)}</div>
        </div>`;
    }
    return `
      <div class="chat-row actor">
        <div class="chat-avatar actor" data-open-mind title="点击编辑演员灵魂与记忆">${actorAvatarHtml}</div>
        <div class="chat-bubble">${escapeHtml(m.text)}</div>
      </div>`;
  }).join('');

  wrap.querySelectorAll('[data-open-mind]').forEach((el) => {
    el.addEventListener('click', openMindModal);
  });
  wrap.scrollTop = wrap.scrollHeight;
}

async function openMindModal() {
  const actor = state.currentActor;
  if (!actor) return;
  const data = await apiJson(`/api/actors/${encodeURIComponent(actor.actor_id)}/${encodeURIComponent(actor.version)}/mind`);
  document.getElementById('mind-modal-title').textContent = `编辑灵魂与记忆 · ${actor.key}`;
  document.getElementById('mind-soul').value = data.soul || '';
  document.getElementById('mind-memory').value = data.memory || '';
  document.getElementById('mind-allow-control').checked = Boolean(data.allow_control);
  document.getElementById('mind-modal').hidden = false;
}

function closeMindModal() {
  document.getElementById('mind-modal').hidden = true;
}

document.getElementById('profile-avatar-input').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    state.pendingAvatarDataUrl = String(reader.result);
    renderActorAvatar(state.pendingAvatarDataUrl, state.currentActor?.display_name);
  };
  reader.readAsDataURL(file);
});

document.getElementById('btn-save-profile').addEventListener('click', async () => {
  const actor = state.currentActor;
  if (!actor) return;
  const payload = {
    gender: document.getElementById('profile-gender').value.trim(),
    personality: document.getElementById('profile-personality').value.trim(),
    bio: document.getElementById('profile-bio').value.trim(),
  };
  if (state.pendingAvatarDataUrl) payload.avatar_base64 = state.pendingAvatarDataUrl;
  const resp = await apiJson(`/api/actors/${encodeURIComponent(actor.actor_id)}/${encodeURIComponent(actor.version)}/profile`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (resp.ok) {
    actor.profile = resp.profile;
    if (resp.avatar_url) actor.avatar_url = resp.avatar_url;
    state.pendingAvatarDataUrl = null;
    renderActorAvatar(actor.avatar_url, actor.display_name || actor.actor_id);
    renderChatMessages();
    showToast('已保存演员详细信息');
  } else {
    showToast(resp.error || '保存失败');
  }
});

document.getElementById('btn-clone-actor').addEventListener('click', async () => {
  const actor = state.currentActor;
  if (!actor) return;
  const resp = await apiJson(`/api/actors/${encodeURIComponent(actor.actor_id)}/${encodeURIComponent(actor.version)}/clone`, {
    method: 'POST',
  });
  if (resp.ok && resp.actor) {
    showToast(`已复制为新版本 ${resp.actor.key}`);
    await loadActors();
    location.hash = `#actor/${encodeURIComponent(resp.actor.actor_id)}/${encodeURIComponent(resp.actor.version)}`;
  } else {
    showToast(resp.error || '复制版本失败');
  }
});

document.getElementById('btn-chat-expand').addEventListener('click', () => {
  state.chatExpanded = !state.chatExpanded;
  document.getElementById('detail-chat-card').classList.toggle('expanded', state.chatExpanded);
  document.getElementById('btn-chat-expand').textContent = state.chatExpanded ? '收起' : '展开';
  renderChatMessages();
});

document.getElementById('detail-chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('detail-chat-input');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  state.chatHistory.push({ role: 'user', text });
  renderChatMessages();

  const resp = await apiJson('/api/message', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      interrupt: true,
      planner: 'sglang',
      actor_key: state.currentActor?.key || 'default@1.0.0',
    }),
  });
  const reply = resp.reply || (resp.ok ? '好的，我记下来啦。' : (resp.error || '暂时没有回应。'));
  state.chatHistory.push({ role: 'actor', text: reply });
  renderChatMessages();
  if (resp.expression) ensureTheater().setExpression(resp.expression);
  if (resp.action === 'balloon_catch') {
    ensureTheater().triggerBalloonDrop();
  } else {
    if (resp.action) ensureTheater().setAction(resp.action);
    if (resp.motion && ensureTheater().vrm) {
      ensureTheater().playSparseFrames(resp.motion);
    }
    ensureTheater().speak(reply, { voice: state.currentActor?.defaults?.tts_voice || null });
  }
});

document.getElementById('btn-mind-close').addEventListener('click', closeMindModal);
document.getElementById('btn-mind-cancel').addEventListener('click', closeMindModal);
document.getElementById('mind-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const actor = state.currentActor;
  if (!actor) return;
  const resp = await apiJson(`/api/actors/${encodeURIComponent(actor.actor_id)}/${encodeURIComponent(actor.version)}/mind`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      soul: document.getElementById('mind-soul').value,
      memory: document.getElementById('mind-memory').value,
      allow_control: document.getElementById('mind-allow-control').checked,
    }),
  });
  if (resp.ok) {
    if (!actor.profile) actor.profile = {};
    actor.profile.allow_control = Boolean(resp.allow_control);
    closeMindModal();
    showToast(`已保存 ${actor.key} 的灵魂、记忆与动作权限`);
  } else {
    showToast(resp.error || '保存失败');
  }
});

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

async function openExportModal() {
  const actor = state.currentActor;
  if (!actor) return;
  const errEl = document.getElementById('export-error');
  errEl.hidden = true;
  errEl.textContent = '';
  document.getElementById('export-modal-title').textContent = `导出演员 · ${actor.key}`;
  const resp = await apiJson(`/api/actors/${encodeURIComponent(actor.actor_id)}/${encodeURIComponent(actor.version)}/export-manifest`);
  const listEl = document.getElementById('export-checklist');
  if (!resp.ok || !Array.isArray(resp.groups)) {
    listEl.innerHTML = `<li class="muted">加载导出清单失败</li>`;
  } else {
    listEl.innerHTML = resp.groups.map((g) => `
      <li style="align-items:center;">
        <label style="display:flex;flex-direction:row;align-items:center;gap:8px;cursor:pointer;color:${g.available ? 'var(--text)' : 'var(--muted)'};">
          <input type="checkbox" name="include" value="${escapeHtml(g.id)}" ${g.available && g.defaultChecked ? 'checked' : ''} ${g.available ? '' : 'disabled'} />
          <span>${escapeHtml(g.label)}</span>
        </label>
        <span class="badge ${g.available ? 'info' : ''}">${g.available ? formatBytes(g.bytes) : '缺失'}</span>
      </li>
    `).join('');
  }
  document.getElementById('export-modal').hidden = false;
}

function closeExportModal() {
  document.getElementById('export-modal').hidden = true;
}

document.getElementById('btn-export-actor').addEventListener('click', openExportModal);
document.getElementById('btn-export-close').addEventListener('click', closeExportModal);
document.getElementById('btn-export-cancel').addEventListener('click', closeExportModal);
document.getElementById('btn-export-select-all').addEventListener('click', () => {
  document.querySelectorAll('#export-checklist input[type="checkbox"]:not(:disabled)').forEach((cb) => {
    cb.checked = true;
  });
});
document.getElementById('export-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const actor = state.currentActor;
  if (!actor) return;
  const include = [...document.querySelectorAll('#export-checklist input[type="checkbox"]:checked')].map((el) => el.value);
  const errEl = document.getElementById('export-error');
  if (include.length === 0) {
    errEl.hidden = false;
    errEl.textContent = '请至少勾选一项要导出的内容';
    return;
  }
  errEl.hidden = true;
  try {
    const resp = await fetch(`/api/actors/${encodeURIComponent(actor.actor_id)}/${encodeURIComponent(actor.version)}/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ include }),
    });
    if (!resp.ok) {
      const data = await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }));
      throw new Error(data.error || '导出失败');
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${actor.actor_id}-${actor.version}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    closeExportModal();
    showToast(`已导出 ${actor.actor_id}-${actor.version}.zip`);
  } catch (err) {
    errEl.hidden = false;
    errEl.textContent = err?.message || '导出失败';
  }
});

window.addEventListener('hashchange', handleRoute);

initUploadForm();
checkHealth();
handleRoute();
