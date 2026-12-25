/* ==========================================================================
   每日认知拓展 · ZPD 精读本（极简双视图版）
   ========================================================================== */

const IS_STATIC =
  document.querySelector('meta[name="app-mode"]')?.getAttribute('content') === 'static';
const LOCAL_STORAGE_KEY = 'zpd_online_reader_state_v1';
const CLOUD_CONFIG_KEY = 'zpd_github_cloud_sync_v1';
const isMobileViewport = () => window.innerWidth <= 920;

const KAOGONG_MODULES = [
  { key: '法律常识', keywords: ['法律', '行政法', '宪法', '民法', '刑法', '诉讼', '处罚', '强制', '合同', '侵权', '法治', '立法', '司法', '执法', '物权', '婚姻', '继承', '劳动法', '公务员法'] },
  { key: '政治理论与时政', keywords: ['政治', '时政', '二十大', '三中全会', '全会', '思想', '马克思', '哲学', '辩证', '唯物', '治理', '政策', '两会', '政府工作报告', '党建', '新质生产力', '理论'] },
  { key: '经济与申论素材', keywords: ['经济', '宏观', '货币', '财政', '通胀', 'GDP', 'CPI', 'PPI', '利率', '汇率', '供给', '需求', '申论', '规范词', '公文', '产业', '消费', '税收', '金融'] },
  { key: '言语与逻辑', keywords: ['言语', '逻辑', '推理', '削弱', '加强', '前提', '假设', '类比', '实词', '成语辨析', '语病', '主旨', '意图'] },
  { key: '文史科技与地理', keywords: ['文史', '历史', '文化', '古诗', '古文', '文学', '朝代', '科技', '物理', '化学', '生物', '航天', '地理', '气候', '地形', '非遗', '节气', '天文', '医学'] },
];

function classifyKaogongModule(item = {}) {
  if (item.module && KAOGONG_MODULES.some((m) => m.key === item.module)) return item.module;
  const primary = `${item.tag || ''} ${item.articleTitle || ''}`;
  for (const m of KAOGONG_MODULES) {
    if (m.keywords.some((kw) => primary.includes(kw))) return m.key;
  }
  const fallback = `${item.prompt || ''} ${item.explanation || ''}`;
  for (const m of KAOGONG_MODULES) {
    if (m.keywords.some((kw) => fallback.includes(kw))) return m.key;
  }
  return '综合常识';
}

const DOMAIN_PALETTE = ['#B55033', '#396A57', '#3B587D', '#7D537E', '#AE7927', '#2F7A78'];
const THEMES = [
  { id: 'paper', label: '宣纸', icon: '☀' },
  { id: 'sepia', label: '羊皮', icon: '📜' },
  { id: 'dark', label: '暗夜', icon: '☾' },
];
const FONT_STEPS = [15, 16.5, 18, 19.5];

const state = {
  overview: null,
  currentArticle: null,
  gitStatus: null,
  activeView: 'reader', // 'reader' | 'mistakes' | 'archive'
  themeIndex: 0,
  fontIndex: 1,
  hideSidebar: false,
  hideQuiz: false,
  expandActiveSubToc: true,
  tocGroupBy: 'topic', // 'topic' | 'date'
  tocQuickFilter: 'all', // 'all' | 'today' | 'pending'
  collapsedVolumes: new Set(),
  saveTimer: null,
  logFilters: { search: '', domain: '' },
  mistakes: { today: '', intervals: [1, 3, 7, 15], stats: { total: 0, active: 0, dueToday: 0, mastered: 0, totalWrongCount: 0, masteryRate: 0 }, moduleStats: [], items: [] },
  mistakeFilter: 'due', // 'due' | 'active' | 'mastered'
  mistakeModuleFilter: '', // '' | module name
  mistakeSession: {}, // { [id]: { revealed, chosen, outcome, message } }
  cloudDirty: false,
  cloudSyncing: false,
  cloudPushTimer: null,
  cloudPushQueued: false,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function readLocalStaticState() {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEY) || '{}');
    return {
      articles: parsed.articles || {},
      preferences: parsed.preferences || {},
      mistakes: Array.isArray(parsed.mistakes) ? parsed.mistakes : null,
    };
  } catch {
    return { articles: {}, preferences: {}, mistakes: null };
  }
}

function getLocalDateStr(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const REVIEW_INTERVALS = [1, 3, 7, 15];

function summarizeMistakeItems(rawItems = []) {
  const today = getLocalDateStr(0);
  const items = rawItems.map((it) => ({ ...it, module: classifyKaogongModule(it) }));
  const activeItems = items.filter((it) => it.status !== 'mastered');
  const dueToday = activeItems.filter((it) => !it.nextReviewDate || it.nextReviewDate <= today).length;
  const mastered = items.length - activeItems.length;

  const modMap = new Map();
  for (const m of KAOGONG_MODULES) {
    modMap.set(m.key, { module: m.key, total: 0, active: 0, mastered: 0, wrongCount: 0, reviewCount: 0, masteryRate: 0 });
  }
  for (const it of items) {
    const key = it.module || '综合常识';
    if (!modMap.has(key)) {
      modMap.set(key, { module: key, total: 0, active: 0, mastered: 0, wrongCount: 0, reviewCount: 0, masteryRate: 0 });
    }
    const row = modMap.get(key);
    row.total++;
    if (it.status === 'mastered') row.mastered++;
    else row.active++;
    row.wrongCount += it.wrongCount || 0;
    row.reviewCount += it.reviewCount || 0;
  }
  const moduleStats = Array.from(modMap.values()).map((r) => ({
    ...r,
    masteryRate: r.total > 0 ? Math.round((r.mastered / r.total) * 100) : 0,
  }));

  return {
    today,
    intervals: REVIEW_INTERVALS,
    stats: {
      total: items.length,
      active: activeItems.length,
      dueToday,
      mastered,
      totalWrongCount: items.reduce((s, it) => s + (it.wrongCount || 0), 0),
      masteryRate: items.length > 0 ? Math.round((mastered / items.length) * 100) : 0,
    },
    moduleStats,
    items,
  };
}

function mergeStaticMistakes(serverItems = [], localItems = null) {
  if (!Array.isArray(localItems)) return serverItems;
  const map = new Map();
  for (const it of serverItems) map.set(it.id, it);
  for (const it of localItems) {
    if (it._deleted) {
      const prev = map.get(it.id);
      if (!prev || (it.updatedAt || '') >= (prev.updatedAt || '')) map.delete(it.id);
      continue;
    }
    const prev = map.get(it.id);
    if (!prev || (it.updatedAt || '') >= (prev.updatedAt || '')) {
      map.set(it.id, it);
    }
  }
  return Array.from(map.values());
}

function saveStaticMistakesList(items, markDirty = true) {
  const st = readLocalStaticState();
  st.mistakes = items;
  writeLocalStaticState(st);
  state.mistakes = summarizeMistakeItems(items.filter((it) => !it._deleted));
  if (markDirty && IS_STATIC) {
    state.cloudDirty = true;
    scheduleAutoCloudPush();
  }
  updateMistakeNavBadge();
  updateCloudSyncIndicator();
}

// ---------------- Mobile Direct GitHub Cloud Sync ----------------

function readCloudConfig() {
  const defaultRepo = state.overview?.githubRepo
    ? `${state.overview.githubRepo.owner}/${state.overview.githubRepo.repo}`
    : 'Sindy-Linxinru/-Learning-notes.';
  const defaultBranch = state.overview?.githubRepo?.branch || 'main';
  try {
    const parsed = JSON.parse(localStorage.getItem(CLOUD_CONFIG_KEY) || '{}');
    return {
      repoFull: (parsed.repoFull || defaultRepo).trim(),
      branch: (parsed.branch || defaultBranch).trim(),
      token: (parsed.token || '').trim(),
      autoSync: parsed.autoSync !== false,
      lastSyncedAt: parsed.lastSyncedAt || '',
    };
  } catch {
    return { repoFull: defaultRepo, branch: defaultBranch, token: '', autoSync: true, lastSyncedAt: '' };
  }
}

function writeCloudConfig(next) {
  try {
    localStorage.setItem(CLOUD_CONFIG_KEY, JSON.stringify(next));
  } catch {}
  updateCloudSyncIndicator();
}

function updateCloudSyncIndicator() {
  if (!IS_STATIC) return;
  const cfg = readCloudConfig();
  const dot = $('#cloudSyncDot');
  const lbl = $('#cloudSyncLabel');
  if (dot && lbl) {
    dot.className = 'git-dot';
    if (!cfg.token) {
      lbl.textContent = '云同步';
    } else if (state.cloudSyncing) {
      dot.classList.add('syncing');
      lbl.textContent = '同步中…';
    } else if (state.cloudDirty) {
      dot.classList.add('dirty');
      lbl.textContent = '待云同步';
    } else {
      dot.classList.add('clean');
      lbl.textContent = '已云同步';
    }
  }
  const summary = $('#cloudSyncSummary');
  if (summary) {
    if (!cfg.token) {
      summary.innerHTML = `<div>状态：<strong>未绑定密钥</strong>（当前刷题仅保存在本机浏览器，朋友互不干扰）</div>`;
    } else {
      const modeText = cfg.autoSync ? '无感自动同步已开启' : '手动同步模式';
      summary.innerHTML = `<div>目标仓库：<code>${escapeHtml(cfg.repoFull)}</code>（<code>${escapeHtml(cfg.branch)}</code>）· ${modeText}</div>
        <div style="margin-top:3px;">状态：${
          state.cloudSyncing
            ? '正在与云端同步…'
            : state.cloudDirty
            ? '<strong>有未推送的错题更新</strong>'
            : '已与云端保持一致'
        }${cfg.lastSyncedAt ? ` · 上次同步 ${escapeHtml(cfg.lastSyncedAt)}` : ''}</div>`;
    }
  }
}

function scheduleAutoCloudPush() {
  if (!IS_STATIC) return;
  const cfg = readCloudConfig();
  if (!cfg.token || !cfg.autoSync) return;
  clearTimeout(state.cloudPushTimer);
  state.cloudPushTimer = setTimeout(() => {
    runSilentCloudPush();
  }, 1800);
}

async function runSilentCloudPush() {
  if (!IS_STATIC) return;
  const cfg = readCloudConfig();
  if (!cfg.token || !cfg.autoSync) return;
  if (state.cloudSyncing) {
    state.cloudPushQueued = true;
    return;
  }
  state.cloudSyncing = true;
  updateCloudSyncIndicator();
  try {
    await cloudPushMistakes();
    showToast('☁ 错题已自动同步到 GitHub');
  } catch {
    // Keep dirty indicator quietly if network is temporarily unavailable
    state.cloudDirty = true;
  } finally {
    state.cloudSyncing = false;
    updateCloudSyncIndicator();
    if (state.cloudPushQueued) {
      state.cloudPushQueued = false;
      scheduleAutoCloudPush();
    }
  }
}

async function runSilentCloudPullOnStartup() {
  if (!IS_STATIC || state._cloudInitialPulled) return;
  const cfg = readCloudConfig();
  if (!cfg.token || !cfg.autoSync) return;
  state._cloudInitialPulled = true;
  state.cloudSyncing = true;
  updateCloudSyncIndicator();
  try {
    await cloudPullMistakes();
  } catch {
    // Offline or blocked network: silently continue using cached data
  } finally {
    state.cloudSyncing = false;
    updateCloudSyncIndicator();
  }
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToUtf8(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

function parseRepoFull(repoFull) {
  const parts = String(repoFull || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').split('/').filter(Boolean);
  if (parts.length < 2) throw new Error('仓库格式应为 owner/repo，例如 Sindy-Linxinru/-Learning-notes.');
  return { owner: parts[0], repo: parts[1] };
}

function encodeGitHubPath(filePath) {
  return filePath.split('/').map((seg) => encodeURIComponent(seg)).join('/');
}

async function ghGetFile(cfg, filePath) {
  const { owner, repo } = parseRepoFull(cfg.repoFull);
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeGitHubPath(filePath)}?ref=${encodeURIComponent(cfg.branch)}&t=${Date.now()}`;
  const res = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}),
    },
  });
  if (res.status === 404) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `读取 GitHub 失败 (${res.status})`);
  return { sha: data.sha, text: base64ToUtf8(data.content || '') };
}

async function ghPutFile(cfg, filePath, textContent, message, sha = null) {
  const { owner, repo } = parseRepoFull(cfg.repoFull);
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeGitHubPath(filePath)}`;
  const body = {
    message,
    content: utf8ToBase64(textContent),
    branch: cfg.branch,
    ...(sha ? { sha } : {}),
  };
  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.token}`,
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new Error('GitHub Token 鉴权失败：请确认已勾选目标仓库且 Contents 权限为 Read and write');
    }
    throw new Error(data.message || `写入 GitHub 失败 (${res.status})`);
  }
  return data;
}

function renderMistakesObsidianMdClient(rawItems = []) {
  const bank = summarizeMistakeItems(rawItems);
  const items = bank.items;
  const today = bank.today;
  const active = items
    .filter((it) => it.status !== 'mastered')
    .sort((a, b) => (a.nextReviewDate || '').localeCompare(b.nextReviewDate || ''));
  const mastered = items
    .filter((it) => it.status === 'mastered')
    .sort((a, b) => (b.lastReviewedAt || b.addedAt || '').localeCompare(a.lastReviewedAt || a.addedAt || ''));

  const lines = [
    '---',
    'tags:',
    '  - 考公常识',
    '  - 错题本',
    `updated: ${today}`,
    '---',
    '',
    '# 考公常识 · 错题本',
    '',
    `> 本文件由「每日精读」工作台自动同步生成，支持按 **1 / 3 / 7 / 15 天** 艾宾浩斯遗忘曲线多次复习。`,
    `> 当前进度：待复习 **${bank.stats.dueToday}** 题 · 未掌握 **${active.length}** 题 · 已掌握 **${mastered.length}** 题（累计收录 ${items.length} 题，整体掌握率 ${bank.stats.masteryRate}%）`,
    '',
    '## 📊 模块薄弱点与掌握统计',
    '',
    '| 考公模块 | 收录错题 | 未掌握 | 已掌握 | 累计答错次数 | 掌握率 |',
    '| :--- | :---: | :---: | :---: | :---: | :---: |',
    ...bank.moduleStats
      .filter((m) => m.total > 0 || KAOGONG_MODULES.some((k) => k.key === m.module))
      .map((m) => `| ${m.module} | ${m.total} | ${m.active} | ${m.mastered} | ${m.wrongCount} | ${m.total ? `${m.masteryRate}%` : '—'} |`),
    '',
  ];

  const formatEntry = (it, idx) => {
    const stageLabel =
      it.status === 'mastered'
        ? '已掌握'
        : `第 ${Math.min((it.stage || 0) + 1, REVIEW_INTERVALS.length)}/${REVIEW_INTERVALS.length} 轮 · 下次复习 ${it.nextReviewDate || today}`;
    const out = [
      `### ${idx + 1}. [${it.module || '综合常识'}] ${it.tag || `第 ${it.qIndex} 题`}（${stageLabel}）`,
      `- **来源**：[[${it.slug}|${it.articleDate || ''} ${it.articleTitle || it.slug}]]`,
      `- **错题记录**：答错 ${it.wrongCount || 1} 次${it.lastWrongChoice ? `（上次误选 **${it.lastWrongChoice}**）` : ''} · 已复习 ${it.reviewCount || 0} 次`,
      '',
      it.prompt,
      '',
    ];
    for (const opt of it.options || []) out.push(`- **${opt.key}.** ${opt.text}`);
    out.push('');
    if (it.note) {
      out.push(`- **我的易错提醒**：${it.note}`);
      out.push('');
    }
    out.push('> [!tip]- 点击展开答案与解析（先回忆再点开）');
    out.push(`> **正确答案**：**${it.correctOption || '见解析'}**`);
    for (const expLine of String(it.explanation || '').split(/\r?\n/)) out.push(`> ${expLine}`);
    out.push('');
    return out.join('\n');
  };

  lines.push('## 🔁 待复习与巩固', '');
  if (!active.length) {
    lines.push('*目前暂无未掌握的考公错题。在网页工作台做完「考公常识」检验题后，答错的题目会自动收录到这里。*', '');
  } else {
    active.forEach((it, i) => lines.push(formatEntry(it, i)));
  }

  lines.push('## ✅ 已掌握归档', '');
  if (!mastered.length) {
    lines.push('*暂无已掌握归档题目。*', '');
  } else {
    mastered.forEach((it, i) => lines.push(formatEntry(it, i)));
  }
  return lines.join('\n');
}

async function cloudPullMistakes() {
  const cfg = readCloudConfig();
  if (!cfg.token) throw new Error('请先填写并保存 GitHub Personal Access Token');
  const remoteJson = await ghGetFile(cfg, 'app/kaogong-mistakes.json');
  const remoteItems = remoteJson ? JSON.parse(remoteJson.text || '{}').items || [] : [];
  const localSt = readLocalStaticState();
  const merged = mergeStaticMistakes(remoteItems, localSt.mistakes);
  saveStaticMistakesList(merged, false);
  state.cloudDirty = false;
  cfg.lastSyncedAt = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  writeCloudConfig(cfg);
  renderMistakesView();
  if (state.currentArticle) renderQuizWorkbench(state.currentArticle);
  return merged.length;
}

async function cloudPushMistakes() {
  const cfg = readCloudConfig();
  if (!cfg.token) throw new Error('请先填写并保存 GitHub Personal Access Token');

  // 1. Fetch latest remote JSON & MD SHAs to merge cleanly without overwriting PC edits
  const [remoteJson, remoteMd] = await Promise.all([
    ghGetFile(cfg, 'app/kaogong-mistakes.json'),
    ghGetFile(cfg, 'notes/考公常识/错题本.md'),
  ]);
  const remoteItems = remoteJson ? JSON.parse(remoteJson.text || '{}').items || [] : [];
  const localSt = readLocalStaticState();
  const merged = mergeStaticMistakes(remoteItems, localSt.mistakes).map((it) => ({
    ...it,
    module: classifyKaogongModule(it),
  }));

  const jsonPayload = JSON.stringify(
    { updatedAt: new Date().toISOString(), intervals: REVIEW_INTERVALS, items: merged },
    null,
    2
  );
  const mdPayload = renderMistakesObsidianMdClient(merged);
  const stamp = `${getLocalDateStr(0)} ${new Date().toLocaleTimeString('zh-CN', { hour12: false }).slice(0, 5)}`;

  await ghPutFile(cfg, 'app/kaogong-mistakes.json', jsonPayload, `sync(mobile): 更新考公错题数据 (${stamp})`, remoteJson?.sha || null);
  await ghPutFile(cfg, 'notes/考公常识/错题本.md', mdPayload, `sync(mobile): 更新 Obsidian 考公错题本 (${stamp})`, remoteMd?.sha || null);

  saveStaticMistakesList(merged, false);
  state.cloudDirty = false;
  cfg.lastSyncedAt = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  writeCloudConfig(cfg);
  renderMistakesView();
  if (state.currentArticle) renderQuizWorkbench(state.currentArticle);
  return merged.length;
}

function patchLearningLogMarkdown(raw, { slug, statusText }) {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/);
  let updated = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('|') || !trimmed.endsWith('|') || trimmed.includes('---')) continue;
    const cells = trimmed.slice(1, -1).split('|');
    if (cells.length < 7) continue;
    if (slug && cells[6].includes(slug)) {
      cells[5] = ` ${statusText.replace(/\|/g, '｜').trim()} `;
      lines[i] = '|' + cells.join('|') + '|';
      updated = true;
      break;
    }
  }
  return { updated, content: lines.join(eol) };
}

function patchProfileMarkdown(raw, { domainName, newDomainLevel, appendBullet }) {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  let nextRaw = raw;
  let changed = false;

  if (domainName && newDomainLevel && /^L[1-4]$/i.test(newDomainLevel)) {
    const lines = nextRaw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed.startsWith('|') || !trimmed.endsWith('|') || trimmed.includes('---')) continue;
      const cells = trimmed.slice(1, -1).split('|');
      if (cells.length >= 4 && cells[0].trim() === domainName.trim()) {
        cells[1] = ` ${newDomainLevel.trim().toUpperCase()} `;
        lines[i] = '|' + cells.join('|') + '|';
        changed = true;
        break;
      }
    }
    nextRaw = lines.join(eol);
  }

  if (appendBullet) {
    const headingRegex = /^##\s*5\.\s*[^\r\n]+$/m;
    const match = nextRaw.match(headingRegex);
    if (match) {
      const headingEnd = match.index + match[0].length;
      const before = nextRaw.slice(0, headingEnd);
      const after = nextRaw.slice(headingEnd);
      const existing = after
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.startsWith('- '))
        .map((l) => l.slice(2).trim())
        .filter((b) => !/^\*（尚无答题记录/.test(b) && !/^\*\(尚无/.test(b));
      existing.push(appendBullet);
      nextRaw = `${before}${eol}${existing.map((b) => `- ${b}`).join(eol)}${eol}`;
      changed = true;
    }
  }

  return { changed, content: nextRaw };
}

async function cloudSyncMastery(article, { statusText, summaryNote, difficultyFeedback, newDomainLevel }) {
  const cfg = readCloudConfig();
  if (!cfg.token) throw new Error('请先点右上角 ☁ 配置 GitHub Token');
  const shortTitle = (article.title || '').split('——')[0].trim();
  const stamp = `${getLocalDateStr(0)} ${new Date().toLocaleTimeString('zh-CN', { hour12: false }).slice(0, 5)}`;

  const remoteLog = await ghGetFile(cfg, 'learning-log.md');
  if (remoteLog) {
    const patched = patchLearningLogMarkdown(remoteLog.text, { slug: article.slug, statusText });
    if (patched.updated) {
      await ghPutFile(cfg, 'learning-log.md', patched.content, `sync(mobile): 更新《${shortTitle}》掌握度 (${stamp})`, remoteLog.sha);
    }
  }

  let bullet = '';
  if (summaryNote || difficultyFeedback) {
    const parts = [];
    if (difficultyFeedback) parts.push(`体感难度：${difficultyFeedback}`);
    if (summaryNote) parts.push(summaryNote.trim());
    bullet = `【答题反馈】${article.date || getLocalDateStr(0)} | [${article.domain}]《${shortTitle}》掌握度：${statusText}；${parts.join('；')}`;
  }

  if (newDomainLevel || bullet) {
    const remoteProfile = await ghGetFile(cfg, 'profile.md');
    if (remoteProfile) {
      const patched = patchProfileMarkdown(remoteProfile.text, {
        domainName: article.domain,
        newDomainLevel,
        appendBullet: bullet,
      });
      if (patched.changed) {
        await ghPutFile(cfg, 'profile.md', patched.content, `sync(mobile): 更新《${shortTitle}》学习反馈 (${stamp})`, remoteProfile.sha);
      }
    }
  }

  // Reflect immediately in local UI & cache
  article.status = statusText;
  article.userState.masteryStatus = statusText;
  article.userState.reflection = summaryNote || article.userState.reflection || '';
  article.userState.difficultyFeedback = difficultyFeedback || article.userState.difficultyFeedback || '';
  const ovArt = (state.overview?.articles || []).find((a) => a.slug === article.slug);
  if (ovArt) ovArt.status = statusText;
  const ovLog = (state.overview?.logs || []).find((l) => l.slug === article.slug);
  if (ovLog) ovLog.status = statusText;
  if (newDomainLevel) {
    const dom = (state.overview?.profile?.domains || []).find((d) => d.name === article.domain);
    if (dom) dom.level = newDomainLevel;
  }
  if (bullet && state.overview?.profile?.clues) {
    state.overview.profile.clues.push({
      raw: bullet,
      type: '答题反馈',
      date: article.date || getLocalDateStr(0),
      domain: article.domain,
      text: `《${shortTitle}》掌握度：${statusText}`,
    });
  }
  const st = readLocalStaticState();
  st.articles[article.slug] = { ...(st.articles[article.slug] || {}), masteryStatus: statusText, graded: true };
  writeLocalStaticState(st);

  cfg.lastSyncedAt = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  writeCloudConfig(cfg);
  renderArticleContent(article);
  renderArticleSidebar();
  renderQuizWorkbench(article);
  renderArchiveView();
}

async function cloudAddProfileClue({ domain, text }) {
  const cfg = readCloudConfig();
  if (!cfg.token) throw new Error('请先点右上角 ☁ 配置 GitHub Token');
  const today = getLocalDateStr(0);
  const domainPart = domain ? `[${domain}] ` : '';
  const bullet = `【待探索线索】${today} | ${domainPart}${text.trim()}`;
  const remoteProfile = await ghGetFile(cfg, 'profile.md');
  if (!remoteProfile) throw new Error('未找到远程 profile.md');
  const patched = patchProfileMarkdown(remoteProfile.text, { appendBullet: bullet });
  if (patched.changed) {
    await ghPutFile(cfg, 'profile.md', patched.content, `sync(mobile): 新增待探索线索 (${today})`, remoteProfile.sha);
  }
  if (state.overview?.profile?.clues) {
    state.overview.profile.clues.push({ raw: bullet, type: '待探索线索', date: today, domain, text: text.trim() });
  }
  cfg.lastSyncedAt = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  writeCloudConfig(cfg);
  renderArchiveView();
}

function updateMistakeNavBadge() {
  const badge = $('#navMistakeBadge');
  if (!badge) return;
  const due = state.mistakes?.stats?.dueToday || 0;
  const active = state.mistakes?.stats?.active || 0;
  if (due > 0) {
    badge.textContent = due;
    badge.className = 'nav-badge is-due';
    badge.hidden = false;
  } else if (active > 0) {
    badge.textContent = active;
    badge.className = 'nav-badge';
    badge.hidden = false;
  } else {
    badge.hidden = true;
  }
}

function writeLocalStaticState(next) {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(next));
  } catch {}
}

function getDomainColor(domainName) {
  const domains = state.overview?.profile?.domains || [];
  const idx = domains.findIndex((d) => d.name === domainName || domainName?.includes(d.name));
  return DOMAIN_PALETTE[(idx >= 0 ? idx : 0) % DOMAIN_PALETTE.length];
}

function getStatusCategory(status = '') {
  if (/3\/3|已掌握|精通/.test(status)) return 'mastered';
  if (/待作答|未作答|^$/.test(status)) return 'pending';
  return 'review';
}

function shortStatusLabel(status = '待作答') {
  const s = String(status || '待作答').trim();
  const m = s.match(/^(\d+\/\d+\s*[^\s（(]+)/);
  return m ? m[1] : s.length > 10 ? s.slice(0, 10) + '…' : s;
}

function renderStatusBadge(status = '待作答', compact = false) {
  const cat = getStatusCategory(status);
  const label = compact ? shortStatusLabel(status) : status || '待作答';
  return `<span class="status-badge ${cat}" title="${escapeHtml(status)}">${escapeHtml(label)}</span>`;
}

function showToast(msg, type = 'success') {
  const wrap = $('#toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s ease';
    setTimeout(() => el.remove(), 200);
  }, 2600);
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

// ---------------- Markdown + LaTeX Renderer ----------------

function renderMathFormula(tex, displayMode = false) {
  const cleanTex = tex.trim();
  if (window.katex && typeof window.katex.renderToString === 'function') {
    try {
      const rendered = window.katex.renderToString(cleanTex, {
        displayMode,
        throwOnError: false,
        strict: false,
      });
      return displayMode
        ? `<div class="math-display">${rendered}</div>`
        : `<span class="math-inline">${rendered}</span>`;
    } catch {}
  }
  const readable = escapeHtml(cleanTex)
    .replace(/\\text\{([^}]*)\}/g, '$1')
    .replace(/\\ge|\\geq/g, '≥')
    .replace(/\\le|\\leq/g, '≤')
    .replace(/\\to|\\rightarrow/g, '→');
  return displayMode
    ? `<div class="math-display"><span class="math-fallback">${readable}</span></div>`
    : `<span class="math-inline math-fallback">${readable}</span>`;
}

function slugifyHeading(text) {
  return (
    text
      .toLowerCase()
      .replace(/[`*_~[\]()]/g, '')
      .replace(/[^\p{L}\p{N}\u4e00-\u9fff]+/gu, '-')
      .replace(/^-+|-+$/g, '') || 'section'
  );
}

function renderMarkdownWithMath(md = '', assignHeadingIds = false) {
  const mathTokens = [];
  const stashMath = (tex, display) => {
    const id = `@@MATH_TOKEN_${mathTokens.length}@@`;
    mathTokens.push({ id, html: renderMathFormula(tex, display) });
    return id;
  };

  let safeMd = md.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => stashMath(tex, true));
  safeMd = safeMd.replace(/(?<!\$)\$(?!\$)([^\n$]+?)(?<!\$)\$(?!\$)/g, (_, tex) => stashMath(tex, false));

  // Protect code spans before converting CJK-adjacent **bold**
  const codeTokens = [];
  safeMd = safeMd.replace(/`([^`\n]+)`/g, (m) => {
    const id = `@@CODE_TOKEN_${codeTokens.length}@@`;
    codeTokens.push({ id, raw: m });
    return id;
  });
  safeMd = safeMd.replace(/\*\*([^\n*]+?(?:\*[^\n*]+?\*[^\n*]*?)*)\*\*/g, (_, inner) => {
    const formattedInner = inner.replace(/\*([^\n*]+?)\*/g, '<em>$1</em>');
    return `<strong>${formattedInner}</strong>`;
  });
  for (const tok of codeTokens) {
    safeMd = safeMd.replaceAll(tok.id, tok.raw);
  }

  let html =
    window.marked && typeof window.marked.parse === 'function'
      ? window.marked.parse(safeMd, { breaks: true, gfm: true })
      : `<p>${escapeHtml(safeMd).replace(/\n\n/g, '</p><p>')}</p>`;

  for (const tok of mathTokens) {
    html = html.replaceAll(tok.id, tok.html);
  }

  const temp = document.createElement('div');
  temp.innerHTML = html;
  temp.querySelectorAll('a').forEach((a) => {
    if (/^https?:\/\//i.test(a.getAttribute('href') || '')) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    }
  });

  if (assignHeadingIds) {
    const used = new Map();
    temp.querySelectorAll('h2, h3').forEach((h) => {
      const base = slugifyHeading(h.textContent || '');
      const count = used.get(base) || 0;
      used.set(base, count + 1);
      h.id = count === 0 ? base : `${base}-${count}`;
    });
  }
  return temp.innerHTML;
}

// ---------------- Theme & Preferences ----------------

function applyTheme(themeId) {
  const idx = THEMES.findIndex((t) => t.id === themeId);
  state.themeIndex = idx >= 0 ? idx : 0;
  const theme = THEMES[state.themeIndex];
  document.documentElement.setAttribute('data-theme', theme.id);
  $('#themeIcon').textContent = theme.icon;
  $('#themeLabel').textContent = theme.label;
}

function applyFontIndex(idx) {
  state.fontIndex = Math.max(0, Math.min(FONT_STEPS.length - 1, idx));
  document.documentElement.style.setProperty('--reader-font-size', `${FONT_STEPS[state.fontIndex]}px`);
}

function savePreferences() {
  if (IS_STATIC) {
    const st = readLocalStaticState();
    st.preferences = { ...(st.preferences || {}), theme: THEMES[state.themeIndex].id, fontIndex: state.fontIndex };
    writeLocalStaticState(st);
    return;
  }
  apiFetch('/api/preferences', {
    method: 'POST',
    body: JSON.stringify({ theme: THEMES[state.themeIndex].id, fontIndex: state.fontIndex }),
  }).catch(() => {});
}

// ---------------- Data Loading & Git Status ----------------

async function loadGitStatus() {
  if (IS_STATIC) return;
  try {
    const gs = await apiFetch('/api/git/status');
    state.gitStatus = gs;
    const dot = $('#gitStatusDot');
    const label = $('#gitStatusLabel');
    if (dot && label) {
      dot.className = 'git-dot';
      if (!gs.remoteUrl) {
        label.textContent = 'Git 未绑';
      } else if (gs.hasChanges || gs.ahead > 0) {
        dot.classList.add('dirty');
        label.textContent = `Git 待同步 (${gs.changedFiles.length || gs.ahead})`;
      } else {
        dot.classList.add('clean');
        label.textContent = 'Git 已同步';
      }
    }
    if (!$('#gitModal').hidden) renderGitModalContent(gs);
  } catch {}
}

function renderGitModalContent(gs) {
  if (!gs) return;
  if (document.activeElement !== $('#gitRemoteInput')) {
    $('#gitRemoteInput').value = gs.remoteUrl || '';
  }
  $('#gitAutoSyncToggle').checked = gs.autoSync === true;

  const lastCommitHtml = gs.lastCommit
    ? `最近提交：<code>${escapeHtml(gs.lastCommit.hash)}</code> ${escapeHtml(gs.lastCommit.message)}（${escapeHtml(gs.lastCommit.date)}）`
    : '本地尚未创建提交';
  const remoteHtml = gs.remoteUrl
    ? `远程：<code>${escapeHtml(gs.remoteUrl)}</code>（<code>${escapeHtml(gs.branch)}</code>）`
    : '远程：<strong>未绑定</strong>';
  $('#gitStatusSummary').innerHTML = `<div>${remoteHtml}</div><div style="margin-top:3px;">${lastCommitHtml}</div>`;

  $('#gitChangedFilesList').innerHTML = gs.changedFiles?.length
    ? gs.changedFiles
        .map((f) => `<div class="git-file-row"><span class="git-file-code">${escapeHtml(f.code)}</span><span>${escapeHtml(f.file)}</span></div>`)
        .join('')
    : `<div style="color:var(--ink-muted);font-family:var(--font-sans);">工作区干净，暂无未提交改动。</div>`;
}

async function loadOverview(keepArticle = true) {
  let data;
  if (IS_STATIC) {
    const res = await fetch(`./static-data/overview.json?t=${Date.now()}`);
    if (!res.ok) throw new Error(`读取在线精读索引失败 (${res.status})`);
    data = await res.json();
    const localSt = readLocalStaticState();
    data.preferences = { ...(data.preferences || {}), ...(localSt.preferences || {}) };
  } else {
    data = await apiFetch('/api/overview');
  }
  state.overview = data;

  if (IS_STATIC) {
    const localSt = readLocalStaticState();
    const merged = mergeStaticMistakes(data.mistakes?.items || [], localSt.mistakes);
    state.mistakes = summarizeMistakeItems(merged);
  } else {
    state.mistakes = data.mistakes || summarizeMistakeItems([]);
  }
  updateMistakeNavBadge();

  if (data.preferences?.theme && !state._prefsLoaded) applyTheme(data.preferences.theme);
  if (typeof data.preferences?.fontIndex === 'number' && !state._prefsLoaded) applyFontIndex(data.preferences.fontIndex);
  state._prefsLoaded = true;

  renderArticleSidebar();
  renderMistakesView();
  renderArchiveView();
  loadGitStatus();
  if (IS_STATIC) runSilentCloudPullOnStartup();

  const targetSlug = (keepArticle && state.currentArticle?.slug) || data.stats.latestSlug;
  if (targetSlug) {
    await loadArticle(targetSlug);
  } else {
    $('#articleContainer').innerHTML = `<div class="empty-state">目前 <code>articles/</code> 目录下还没有精读文章。</div>`;
  }
}

async function loadArticle(slug) {
  let detail;
  if (IS_STATIC) {
    const res = await fetch(`./static-data/articles/${encodeURIComponent(slug)}.json?t=${Date.now()}`);
    if (!res.ok) throw new Error(`读取文章失败 (${res.status})`);
    detail = await res.json();
    const localSt = readLocalStaticState();
    if (localSt.articles?.[slug]) detail.userState = { ...detail.userState, ...localSt.articles[slug] };
  } else {
    detail = await apiFetch(`/api/articles/${encodeURIComponent(slug)}`);
  }
  state.currentArticle = detail;
  renderArticleContent(detail);
  renderArticleSidebar();
  renderQuizWorkbench(detail);
}

function switchView(viewId) {
  state.activeView = viewId;
  $$('.nav-tab').forEach((btn) => {
    const active = btn.dataset.view === viewId;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  $$('.view-section').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `view-${viewId}`);
  });
  if (viewId === 'mistakes') {
    if (state.mistakeFilter === 'due' && (state.mistakes?.stats?.dueToday || 0) === 0 && (state.mistakes?.stats?.active || 0) > 0) {
      state.mistakeFilter = 'active';
    }
    renderMistakesView();
  }
  if (viewId !== 'reader') $('#readingProgressBar').style.width = '0%';
  else updateScrollProgress();
}

// ---------------- VIEW 1: Book TOC Sidebar ----------------

function extractChapterTheme(article) {
  const raw = (article.title || '').trim();
  if (raw.includes('——')) {
    const after = raw.split('——').slice(1).join('——').trim();
    if (after) return after;
  }
  return raw;
}

function formatVolumeMonth(dateStr = '') {
  const m = String(dateStr).match(/^(\d{4})-(\d{2})/);
  return m ? `${m[1]} 年 ${Number(m[2])} 月` : '归档章节';
}

function renderBookChapterHtml(a, activeHeadings, showDomain = false) {
  const isActive = state.currentArticle?.slug === a.slug;
  const showSub = isActive && state.expandActiveSubToc && activeHeadings.length > 0;
  const theme = extractChapterTheme(a);

  const subTocHtml = showSub
    ? `<div class="book-subtoc">
        ${activeHeadings
          .map((h) => {
            const depth = h.tagName === 'H3' ? 'depth-3' : 'depth-2';
            return `<a class="toc-link ${depth}" href="#${escapeHtml(h.id)}" data-target="${escapeHtml(h.id)}">${escapeHtml(h.textContent)}</a>`;
          })
          .join('')}
      </div>`
    : '';

  return `
    <div class="book-chapter">
      <button class="book-chapter-btn ${isActive ? 'active' : ''}" data-slug="${escapeHtml(a.slug)}" title="${escapeHtml(a.title)}">
        <div class="book-chapter-main">
          <span class="book-chapter-caret">${showSub ? '▾' : '▸'}</span>
          <span class="book-chapter-name">
            <span>${escapeHtml(a.date || '')}</span><span class="book-chapter-sep">|</span><span>${escapeHtml(theme)}</span>
          </span>
        </div>
        <div class="book-chapter-submeta">
          <span>${showDomain ? `${escapeHtml(a.domain)} · ` : ''}${escapeHtml(a.level)}</span>
          ${renderStatusBadge(a.status, true)}
        </div>
      </button>
      ${subTocHtml}
    </div>
  `;
}

function isArticlePendingForUser(a, localArticlesMap = null) {
  if (IS_STATIC && localArticlesMap?.[a.slug]?.graded) return false;
  return getStatusCategory(a.status) === 'pending';
}

function renderArticleSidebar() {
  const articles = state.overview?.articles || [];
  const domains = state.overview?.profile?.domains || [];
  const todayStr = getLocalDateStr(0);
  const localArticlesMap = IS_STATIC ? readLocalStaticState().articles || {} : null;

  $('#articleCountBadge').textContent = articles.length;
  const todayCount = articles.filter((a) => a.date === todayStr).length;
  const pendingCount = articles.filter((a) => isArticlePendingForUser(a, localArticlesMap)).length;
  if ($('#qfTodayCount')) $('#qfTodayCount').textContent = todayCount;
  if ($('#qfPendingCount')) $('#qfPendingCount').textContent = pendingCount;
  $$('#bookQuickFilter .book-qfilter-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.qfilter === state.tocQuickFilter);
  });

  const query = ($('#sidebarSearch')?.value || '').trim().toLowerCase();

  const filtered = articles.filter((a) => {
    if (state.tocQuickFilter === 'today' && a.date !== todayStr) return false;
    if (state.tocQuickFilter === 'pending' && !isArticlePendingForUser(a, localArticlesMap)) return false;
    if (!query) return true;
    return (
      (a.date || '').toLowerCase().includes(query) ||
      a.title.toLowerCase().includes(query) ||
      a.domain.toLowerCase().includes(query) ||
      (a.concepts || []).some((c) => c.toLowerCase().includes(query))
    );
  });

  const treeEl = $('#bookTocTree');
  if (!treeEl) return;

  const activeHeadings = $$('#articleProse h2, #articleProse h3');
  const htmlParts = [];
  const hideEmptyVolumes = Boolean(query) || state.tocQuickFilter !== 'all';

  if (state.tocGroupBy === 'topic') {
    const volumeNames = domains.map((d) => d.name);
    for (const a of filtered) {
      if (a.domain && !volumeNames.includes(a.domain)) volumeNames.push(a.domain);
    }

    for (const volName of volumeNames) {
      const items = filtered.filter((a) => a.domain === volName);
      if (hideEmptyVolumes && items.length === 0) continue;

      const volKey = `topic:${volName}`;
      const isEmpty = items.length === 0;
      const isCollapsed = isEmpty
        ? !state.collapsedVolumes.has(`open:${volKey}`)
        : state.collapsedVolumes.has(volKey);
      const color = getDomainColor(volName);

      htmlParts.push(`
        <div class="book-volume-group ${isCollapsed ? 'collapsed' : ''}">
          <button type="button" class="book-volume-head ${isEmpty ? 'empty' : ''}" data-vol-key="${escapeHtml(volKey)}" data-vol-empty="${isEmpty ? '1' : '0'}">
            <span class="book-volume-title">
              <span class="book-volume-caret">${isCollapsed ? '▸' : '▾'}</span>
              <i class="domain-dot" style="background:${color}"></i>
              <span>${escapeHtml(volName)}</span>
            </span>
            <span class="book-volume-count">${items.length ? `${items.length} 篇` : '待开启'}</span>
          </button>
          <div class="book-volume-body">
            ${
              items.length
                ? items.map((a) => renderBookChapterHtml(a, activeHeadings, false)).join('')
                : `<div class="book-volume-empty-tip">后续每日选题将自动归入此卷</div>`
            }
          </div>
        </div>
      `);
    }
  } else {
    const volumes = new Map();
    for (const a of filtered) {
      const vol = formatVolumeMonth(a.date);
      if (!volumes.has(vol)) volumes.set(vol, []);
      volumes.get(vol).push(a);
    }
    for (const [volLabel, items] of volumes.entries()) {
      const volKey = `date:${volLabel}`;
      const isCollapsed = state.collapsedVolumes.has(volKey);
      htmlParts.push(`
        <div class="book-volume-group ${isCollapsed ? 'collapsed' : ''}">
          <button type="button" class="book-volume-head" data-vol-key="${escapeHtml(volKey)}" data-vol-empty="0">
            <span class="book-volume-title">
              <span class="book-volume-caret">${isCollapsed ? '▸' : '▾'}</span>
              <span>${escapeHtml(volLabel)}</span>
            </span>
            <span class="book-volume-count">${items.length} 篇</span>
          </button>
          <div class="book-volume-body">
            ${items.map((a) => renderBookChapterHtml(a, activeHeadings, true)).join('')}
          </div>
        </div>
      `);
    }
  }

  treeEl.innerHTML =
    htmlParts.join('') ||
    `<div class="empty-state">${
      state.tocQuickFilter === 'today'
        ? '今日文章尚未推送，或稍后刷新查看'
        : state.tocQuickFilter === 'pending'
        ? '所有文章检验题均已作答！'
        : '无匹配章节'
    }</div>`;

  treeEl.querySelectorAll('.book-volume-head').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.volKey;
      const targetKey = btn.dataset.volEmpty === '1' ? `open:${key}` : key;
      if (state.collapsedVolumes.has(targetKey)) state.collapsedVolumes.delete(targetKey);
      else state.collapsedVolumes.add(targetKey);
      renderArticleSidebar();
    });
  });

  treeEl.querySelectorAll('.book-chapter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const slug = btn.dataset.slug;
      if (state.currentArticle?.slug === slug) {
        state.expandActiveSubToc = !state.expandActiveSubToc;
        $('#btnToggleSubToc').textContent = state.expandActiveSubToc ? '收起小节' : '展开小节';
        renderArticleSidebar();
      } else {
        state.expandActiveSubToc = true;
        $('#btnToggleSubToc').textContent = '收起小节';
        loadArticle(slug);
        if (isMobileViewport()) {
          state.hideSidebar = true;
          updateReaderLayoutClasses();
        }
      }
    });
  });

  treeEl.querySelectorAll('.toc-link').forEach((link) => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      document.getElementById(link.dataset.target)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (isMobileViewport()) {
        state.hideSidebar = true;
        updateReaderLayoutClasses();
      }
    });
  });

  updateScrollProgress();
}

// ---------------- VIEW 1: Clean Editorial Article ----------------

function renderArticleContent(article) {
  const color = getDomainColor(article.domain);
  const bodyHtml = renderMarkdownWithMath(article.bodyMarkdown, true);
  $('#quizCountPill').textContent = article.quiz?.questions?.length || 0;

  $('#articleContainer').innerHTML = `
    <div class="article-masthead">
      <h1 class="article-title">${escapeHtml(article.title)}</h1>
      <div class="article-meta-line">
        <span>${escapeHtml(article.date)}</span>
        <span class="meta-sep">·</span>
        <span style="display:inline-flex;align-items:center;gap:5px;color:var(--ink-secondary);">
          <i class="domain-dot" style="background:${color}"></i>${escapeHtml(article.domain)}
        </span>
        <span class="meta-sep">·</span>
        <span>${escapeHtml(article.levelCode || article.level)}</span>
        <span class="meta-sep">·</span>
        <span>${escapeHtml(article.readTime)}</span>
        ${renderStatusBadge(article.status, true)}
      </div>
    </div>
    <div class="prose" id="articleProse">${bodyHtml}</div>
  `;

  $('#readerScroll').scrollTop = 0;
  updateScrollProgress();
}

function updateScrollProgress() {
  const scroller = $('#readerScroll');
  if (!scroller || state.activeView !== 'reader') return;
  const max = scroller.scrollHeight - scroller.clientHeight;
  const pct = max > 0 ? Math.min(100, Math.max(0, (scroller.scrollTop / max) * 100)) : 0;
  $('#readingProgressBar').style.width = `${pct.toFixed(1)}%`;

  const headings = $$('#articleProse h2, #articleProse h3');
  let activeId = headings[0]?.id || '';
  const scrollerTop = scroller.getBoundingClientRect().top;
  for (const h of headings) {
    if (h.getBoundingClientRect().top - scrollerTop <= 90) activeId = h.id;
  }
  $$('.toc-link').forEach((a) => a.classList.toggle('active', a.dataset.target === activeId));
}

function updateReaderLayoutClasses() {
  const layout = $('#readerLayout');
  layout.classList.toggle('hide-sidebar', state.hideSidebar);
  layout.classList.toggle('hide-quiz', state.hideQuiz);
  $('#btnToggleQuiz').classList.toggle('active', !state.hideQuiz);
  const backdrop = $('#drawerBackdrop');
  if (backdrop) backdrop.hidden = !(isMobileViewport() && (!state.hideSidebar || !state.hideQuiz));
}

// ---------------- VIEW 1: Focused Split Quiz Workbench ----------------

function normalizeChoiceKeys(val) {
  if (Array.isArray(val)) {
    return [...new Set(val.map((v) => String(v || '').trim().toUpperCase()).filter((v) => /^[A-F]$/.test(v)))].sort();
  }
  const letters = String(val || '').toUpperCase().match(/[A-F]/g) || [];
  return [...new Set(letters)].sort();
}

function getQuestionCorrectKeys(q) {
  if (Array.isArray(q?.correctOptions) && q.correctOptions.length) {
    return normalizeChoiceKeys(q.correctOptions);
  }
  return normalizeChoiceKeys(q?.correctOption || '');
}

function isQuestionMultiple(q) {
  const keys = getQuestionCorrectKeys(q);
  if (keys.length > 1) return true;
  if (q?.isMultiple) return true;
  return /多选|不定项|多项/.test(`${q?.tag || ''} ${q?.prompt || ''}`);
}

function computeQuizScoreSummary(article) {
  const questions = article.quiz?.questions || [];
  const choices = article.userState?.choices || {};
  const selfChecks = article.userState?.selfChecks || {};
  let passed = 0;
  let evaluated = 0;
  const total = questions.length;

  for (const q of questions) {
    const qKey = String(q.index);
    const correctKeys = getQuestionCorrectKeys(q);
    if (correctKeys.length > 0) {
      evaluated++;
      const selectedKeys = normalizeChoiceKeys(choices[qKey]);
      if (selectedKeys.join('') === correctKeys.join('')) passed++;
    } else if (selfChecks[qKey] === 'pass' || selfChecks[qKey] === 'miss') {
      evaluated++;
      if (selfChecks[qKey] === 'pass') passed++;
    }
  }

  let suggestedStatus = '';
  if (total > 0 && evaluated > 0) {
    if (passed === total) suggestedStatus = `${passed}/${total} 已掌握`;
    else if (passed >= Math.ceil(total * 0.6)) suggestedStatus = `${passed}/${total} 基本掌握（需巩固边界）`;
    else suggestedStatus = `${passed}/${total} 需复盘巩固`;
  }
  return { passed, evaluated, total, suggestedStatus };
}

function renderQuizWorkbench(article) {
  const wrap = $('#quizBody');
  const quiz = article.quiz || { questions: [] };
  const answers = article.userState?.answers || {};
  const choices = article.userState?.choices || {};
  const selfChecks = article.userState?.selfChecks || {};
  const isGraded = Boolean(article.userState?.graded);
  const hasAnswerKey = (quiz.questions || []).some((q) => q.explanation || q.correctOption);
  const currentStatus = article.status || '待作答';
  const currentDomainLevel =
    (state.overview?.profile?.domains || []).find((d) => d.name === article.domain)?.level || 'L2';

  if (!quiz.questions?.length) {
    wrap.innerHTML = `<div class="empty-state">本文暂无检验题。</div>`;
    return;
  }

  const scoreInfo = isGraded ? computeQuizScoreSummary(article) : null;
  const effectiveStatus = (isGraded && scoreInfo?.suggestedStatus) || currentStatus;

  const questionsHtml = quiz.questions
    .map((q) => {
      const qKey = String(q.index);
      const selectedKeys = normalizeChoiceKeys(choices[qKey]);
      const correctKeys = getQuestionCorrectKeys(q);
      const isMulti = isQuestionMultiple(q);
      const savedAns = answers[qKey] || '';
      const selfMark = selfChecks[qKey] || '';
      const hasObjectiveAns = correctKeys.length > 0;
      const correctDisplay = correctKeys.join('、');

      let gradeBadgeHtml = '';
      let isMiss = false;
      if (isGraded) {
        if (hasObjectiveAns) {
          if (selectedKeys.join('') === correctKeys.join('')) {
            gradeBadgeHtml = `<span class="quiz-grade-pill pass">✓ 正确</span>`;
          } else {
            isMiss = true;
            const isPartial =
              isMulti &&
              selectedKeys.length > 0 &&
              selectedKeys.every((k) => correctKeys.includes(k));
            gradeBadgeHtml = `<span class="quiz-grade-pill miss">${isPartial ? '✗ 漏选' : '✗'} 答案 ${escapeHtml(correctDisplay)}</span>`;
          }
        } else if (selfMark === 'pass') {
          gradeBadgeHtml = `<span class="quiz-grade-pill pass">✓ 答中</span>`;
        } else if (selfMark === 'miss') {
          isMiss = true;
          gradeBadgeHtml = `<span class="quiz-grade-pill miss">✗ 需巩固</span>`;
        } else {
          gradeBadgeHtml = `<span class="quiz-grade-pill pending">待自检</span>`;
        }
      }

      const typeBadgeHtml = q.options?.length
        ? isMulti
          ? `<span class="quiz-type-badge multi">多选</span>`
          : `<span class="quiz-type-badge">单选</span>`
        : '';

      const optionsHtml = q.options?.length
        ? `<div class="quiz-options ${isMulti ? 'is-multi' : ''}">
            ${q.options
              .map((opt) => {
                const keyUpper = opt.key.toUpperCase();
                const isSel = selectedKeys.includes(keyUpper);
                const isCorrectOpt = correctKeys.includes(keyUpper);
                let cls = isSel ? 'selected' : '';
                let missedTag = '';
                if (isGraded && hasObjectiveAns) {
                  if (isCorrectOpt) {
                    cls += isSel ? ' correct' : ' correct missed';
                    if (isMulti && !isSel) missedTag = `<span class="opt-missed-tag">漏选</span>`;
                  } else if (isSel) {
                    cls += ' wrong';
                  }
                }
                return `<button type="button" class="quiz-option-btn ${isMulti ? 'is-multi' : ''} ${cls.trim()}" data-q="${qKey}" data-opt="${escapeHtml(keyUpper)}" data-multi="${isMulti ? '1' : '0'}">
                  <span class="opt-key">${escapeHtml(keyUpper)}</span>
                  <span class="opt-text">${renderMarkdownWithMath(opt.text, false)}</span>
                  ${missedTag}
                </button>`;
              })
              .join('')}
          </div>`
        : '';

      const explanationHtml =
        isGraded && (q.explanation || hasObjectiveAns)
          ? `<div class="quiz-explanation-box ${isMiss ? 'is-miss' : ''}">
              <div class="quiz-exp-title">参考解析${hasObjectiveAns ? `（答案：${escapeHtml(correctDisplay)}）` : ''}</div>
              <div class="quiz-exp-content">${renderMarkdownWithMath(q.explanation || `**参考答案**：${correctDisplay}`, false)}</div>
              ${
                !hasObjectiveAns
                  ? `<div class="self-check-bar">
                      <span class="self-check-label">自检：</span>
                      <div class="self-check-btns">
                        <button type="button" class="self-check-btn ${selfMark === 'pass' ? 'active-pass' : ''}" data-self-q="${qKey}" data-self-val="pass">✓ 答中</button>
                        <button type="button" class="self-check-btn ${selfMark === 'miss' ? 'active-miss' : ''}" data-self-q="${qKey}" data-self-val="miss">✗ 漏关键点</button>
                      </div>
                    </div>`
                  : ''
              }
            </div>`
          : '';

      const isKaogong = article.domain === '考公常识';
      const mistakeId = `${article.slug}#q${q.index}`;
      const existingMistake = isKaogong
        ? (state.mistakes?.items || []).find((m) => m.id === mistakeId)
        : null;
      const mistakeActionHtml = isKaogong
        ? existingMistake
          ? `<button type="button" class="quiz-mistake-pill saved" data-mistake-goto="${escapeHtml(mistakeId)}" title="查看考公错题本">📌 已在错题本</button>`
          : `<button type="button" class="quiz-mistake-pill" data-mistake-add="${q.index}" title="手动加入考公错题本反复复习">+ 错题本</button>`
        : '';

      return `
        <div class="quiz-card">
          <div class="quiz-card-head">
            <span class="quiz-num">${q.index}</span>
            ${typeBadgeHtml}
            ${q.tag ? `<span class="quiz-tag">${escapeHtml(q.tag)}</span>` : ''}
            <span class="quiz-head-right">
              ${gradeBadgeHtml}
              ${mistakeActionHtml}
            </span>
          </div>
          <div class="quiz-prompt">${renderMarkdownWithMath(q.prompt, false)}</div>
          ${optionsHtml}
          <textarea class="textarea-soft quiz-answer-input" data-q="${qKey}" rows="${q.options?.length ? 1 : 2}"
            placeholder="${q.options?.length ? '可选：记一句判断思路…' : '写下你的结论或思路…'}">${escapeHtml(savedAns)}</textarea>
          ${explanationHtml}
        </div>
      `;
    })
    .join('');

  const scoreBannerHtml =
    isGraded && scoreInfo
      ? `<div class="grade-summary-bar">
          ${
            scoreInfo.evaluated < scoreInfo.total
              ? `已判 ${scoreInfo.evaluated}/${scoreInfo.total} 题（答中 ${scoreInfo.passed} 题）<small>请点选上方简答题「答中 / 漏关键点」完成自检</small>`
              : `本次检验：${scoreInfo.passed} / ${scoreInfo.total} 掌握<small>${escapeHtml(scoreInfo.suggestedStatus)}</small>`
          }
        </div>`
      : '';

  const savedDiff = article.userState?.difficultyFeedback || '';
  const diffPills = ['偏简单', '刚好适合', '偏难'];
  const canSyncMastery = !IS_STATIC || Boolean(readCloudConfig().token);
  const quickBtnLabel = IS_STATIC
    ? `☁ 一键同步掌握度给次日 AI（${shortStatusLabel(effectiveStatus)}）`
    : `✓ 一键写入台账（${shortStatusLabel(effectiveStatus)}）`;
  const fullSyncBtnLabel = IS_STATIC ? '☁ 同步掌握度与反馈到云端' : '保存并写回台账与画像';

  const localSyncHtml = !canSyncMastery
    ? ''
    : `
      ${
        isGraded
          ? `<button type="button" class="secondary-btn" id="btnQuickWriteLog" style="width:100%;">
              ${escapeHtml(quickBtnLabel)}
            </button>`
          : ''
      }
      <details class="sync-details">
        <summary>
          <span>补充体感难度、备注或手动改状态</span>
          <span style="font-size:11px;color:var(--ink-muted);">展开 ▾</span>
        </summary>
        <div class="sync-details-body">
          <div class="sync-field">
            <label>掌握度状态</label>
            <input id="masteryStatusInput" type="text" class="input-soft" value="${escapeHtml(effectiveStatus)}" />
          </div>
          <div class="sync-field">
            <label>体感难度反馈</label>
            <div class="preset-chips" id="diffPresets">
              ${diffPills
                .map((d) => `<button type="button" class="preset-chip ${savedDiff === d ? 'active' : ''}" data-diff="${escapeHtml(d)}">${escapeHtml(d)}</button>`)
                .join('')}
            </div>
          </div>
          <div class="sync-field">
            <label>校准「${escapeHtml(article.domain)}」难度</label>
            <select id="syncDomainLevel" class="select-soft">
              <option value="">保持当前（${escapeHtml(currentDomainLevel)}）</option>
              <option value="L1">L1 基础建构</option>
              <option value="L2">L2 机制拆解</option>
              <option value="L3">L3 进阶推演</option>
              <option value="L4">L4 深度原典</option>
            </select>
          </div>
          <div class="sync-field">
            <label>复盘备注（可选）</label>
            <textarea id="masterySummaryInput" class="textarea-soft" rows="2" placeholder="记一句收获或想延伸的问题…">${escapeHtml(article.userState?.reflection || '')}</textarea>
          </div>
          <button type="button" class="primary-btn" id="btnSyncMastery" style="width:100%;">${escapeHtml(fullSyncBtnLabel)}</button>
        </div>
      </details>
    `;

  wrap.innerHTML = `
    ${questionsHtml}
    ${scoreBannerHtml}
    <div class="quiz-footer-actions">
      ${
        hasAnswerKey && !isGraded
          ? `<button type="button" class="primary-btn" id="btnToggleInstantGrade">✓ 提交并立即批改</button>`
          : ''
      }
      ${localSyncHtml}
      <div class="quiz-secondary-row">
        ${
          hasAnswerKey && isGraded
            ? `<button type="button" class="text-link-btn" id="btnToggleInstantGrade">↻ 收起解析</button>`
            : `<span></span>`
        }
        <button type="button" class="text-link-btn" id="btnCopyForAi">📋 复制找 AI 深入追问</button>
      </div>
    </div>
  `;

  // Bind options (supports both single-select and multi-select toggle)
  wrap.querySelectorAll('.quiz-option-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const qKey = btn.dataset.q;
      const optKey = btn.dataset.opt.toUpperCase();
      const isMulti = btn.dataset.multi === '1';
      if (!article.userState.choices) article.userState.choices = {};

      if (isMulti) {
        const cur = new Set(normalizeChoiceKeys(article.userState.choices[qKey]));
        if (cur.has(optKey)) cur.delete(optKey);
        else cur.add(optKey);
        const nextArr = [...cur].sort();
        article.userState.choices[qKey] = nextArr.join('');
        if (article.userState.graded) {
          renderQuizWorkbench(article);
        } else {
          wrap.querySelectorAll(`.quiz-option-btn[data-q="${qKey}"]`).forEach((b) => {
            b.classList.toggle('selected', cur.has(b.dataset.opt.toUpperCase()));
          });
        }
      } else {
        article.userState.choices[qKey] = optKey;
        if (article.userState.graded) {
          renderQuizWorkbench(article);
        } else {
          wrap.querySelectorAll(`.quiz-option-btn[data-q="${qKey}"]`).forEach((b) => {
            b.classList.toggle('selected', b.dataset.opt.toUpperCase() === optKey);
          });
        }
      }
      scheduleSaveQuizDraft();
    });
  });

  // Bind instant grade toggle
  $('#btnToggleInstantGrade')?.addEventListener('click', async () => {
    const nextGraded = !article.userState.graded;
    article.userState.graded = nextGraded;
    renderQuizWorkbench(article);
    scheduleSaveQuizDraft();
    if (nextGraded) {
      if (article.domain === '考公常识') {
        const wrongItems = (article.quiz?.questions || [])
          .filter((q) => {
            const correctKeys = getQuestionCorrectKeys(q);
            if (!correctKeys.length) return false;
            const pickedKeys = normalizeChoiceKeys(article.userState?.choices?.[String(q.index)]);
            return pickedKeys.join('') !== correctKeys.join('');
          })
          .map((q) => ({
            slug: article.slug,
            qIndex: q.index,
            userChoice: normalizeChoiceKeys(article.userState?.choices?.[String(q.index)]).join(''),
            isWrong: true,
          }));
        if (wrongItems.length > 0) {
          await collectKaogongMistakes(article, wrongItems);
          renderQuizWorkbench(article);
          showToast(`已批改 · ${wrongItems.length} 道考公错题已自动收入错题本`);
          return;
        }
      }
      showToast('已批改并展开解析');
    }
  });

  // Bind manual add/view Kaogong mistake buttons
  wrap.querySelectorAll('[data-mistake-add]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const qIndex = Number(btn.dataset.mistakeAdd);
      const picked = (article.userState?.choices?.[String(qIndex)] || '').toUpperCase();
      await collectKaogongMistakes(article, [{ slug: article.slug, qIndex, userChoice: picked, isWrong: false }]);
      renderQuizWorkbench(article);
      showToast('已加入考公错题本');
    });
  });
  wrap.querySelectorAll('[data-mistake-goto]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mistakeFilter = 'active';
      switchView('mistakes');
    });
  });

  // Bind self-check buttons
  wrap.querySelectorAll('.self-check-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const qKey = btn.dataset.selfQ;
      const val = btn.dataset.selfVal;
      if (!article.userState.selfChecks) article.userState.selfChecks = {};
      article.userState.selfChecks[qKey] = article.userState.selfChecks[qKey] === val ? '' : val;
      renderQuizWorkbench(article);
      scheduleSaveQuizDraft();
    });
  });

  // Bind textareas
  wrap.querySelectorAll('.quiz-answer-input').forEach((ta) => {
    ta.addEventListener('input', () => {
      if (!article.userState.answers) article.userState.answers = {};
      article.userState.answers[ta.dataset.q] = ta.value;
      scheduleSaveQuizDraft();
    });
  });

  $('#btnCopyForAi')?.addEventListener('click', handleCopyForAi);

  // Local mastery write-back
  let selectedDiff = savedDiff;
  $$('#diffPresets .preset-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      selectedDiff = selectedDiff === chip.dataset.diff ? '' : chip.dataset.diff;
      $$('#diffPresets .preset-chip').forEach((c) => c.classList.toggle('active', c.dataset.diff === selectedDiff));
    });
  });

  const doSyncMastery = async (statusOverride) => {
    const statusText = (statusOverride || $('#masteryStatusInput')?.value || '').trim();
    if (!statusText) return showToast('请先填写掌握度状态', 'error');
    const payload = {
      statusText,
      summaryNote: $('#masterySummaryInput')?.value.trim() || '',
      difficultyFeedback: selectedDiff,
      newDomainLevel: $('#syncDomainLevel')?.value || '',
      syncToProfile: true,
    };
    const quickBtn = $('#btnQuickWriteLog');
    const syncBtn = $('#btnSyncMastery');
    if (quickBtn) quickBtn.disabled = true;
    if (syncBtn) syncBtn.disabled = true;
    try {
      if (IS_STATIC) {
        await cloudSyncMastery(article, payload);
        showToast('☁ 已同步到云端台账，次日 AI 推送将自动参考');
      } else {
        await apiFetch(`/api/articles/${encodeURIComponent(article.slug)}/mastery`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast('已写入台账与画像');
        await loadOverview(true);
      }
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      if (quickBtn) quickBtn.disabled = false;
      if (syncBtn) syncBtn.disabled = false;
    }
  };

  $('#btnQuickWriteLog')?.addEventListener('click', () => doSyncMastery(effectiveStatus));
  $('#btnSyncMastery')?.addEventListener('click', () => doSyncMastery());
}

function scheduleSaveQuizDraft() {
  $('#quizSaveStatus').textContent = '保存中…';
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(async () => {
    const article = state.currentArticle;
    if (!article) return;
    try {
      const payload = {
        answers: article.userState.answers || {},
        choices: article.userState.choices || {},
        graded: Boolean(article.userState.graded),
        selfChecks: article.userState.selfChecks || {},
      };
      if (IS_STATIC) {
        const st = readLocalStaticState();
        st.articles[article.slug] = { ...(st.articles[article.slug] || {}), ...payload };
        writeLocalStaticState(st);
        renderArticleSidebar();
      } else {
        await apiFetch(`/api/articles/${encodeURIComponent(article.slug)}/state`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      $('#quizSaveStatus').textContent = `已自动保存 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`;
    } catch {
      $('#quizSaveStatus').textContent = '保存失败';
    }
  }, 450);
}

async function handleCopyForAi() {
  const article = state.currentArticle;
  if (!article) return;
  const answers = article.userState?.answers || {};
  const choices = article.userState?.choices || {};
  const lines = [
    `关于「每日认知拓展」文章《${article.title}》（${article.date}）的检验题，我想请你帮我深入解析：`,
    '',
  ];
  for (const q of article.quiz.questions) {
    const k = String(q.index);
    const ans = [choices[k] ? `选 ${choices[k]}` : '', (answers[k] || '').trim()].filter(Boolean).join('；') || '（暂未作答）';
    lines.push(`${q.index}. ${q.tag ? `【${q.tag}】` : ''}${q.prompt.replace(/\s+/g, ' ').slice(0, 100)}…`);
    lines.push(`   我的作答：${ans}`);
  }
  const text = lines.join('\n');
  $('#promptPreviewArea').value = text;
  $('#promptModal').hidden = false;
  try {
    await navigator.clipboard.writeText(text);
    showToast('已复制到剪贴板');
  } catch {}
}

// ---------------- VIEW 2: KAOGONG MISTAKE REVIEW ----------------

async function collectKaogongMistakes(article, records = []) {
  if (!records.length || article.domain !== '考公常识') return;
  if (IS_STATIC) {
    const today = getLocalDateStr(0);
    const tomorrow = getLocalDateStr(REVIEW_INTERVALS[0]);
    const st = readLocalStaticState();
    const current = mergeStaticMistakes(state.mistakes?.items || [], st.mistakes);
    const byId = new Map(current.map((it) => [it.id, it]));

    for (const rec of records) {
      const q = (article.quiz?.questions || []).find((item) => item.index === rec.qIndex);
      if (!q) continue;
      const id = `${article.slug}#q${rec.qIndex}`;
      const existing = byId.get(id);
      if (existing) {
        if (rec.isWrong !== false) {
          existing.wrongCount = (existing.wrongCount || 0) + 1;
          if (rec.userChoice) existing.lastWrongChoice = rec.userChoice;
          existing.stage = 0;
          existing.streak = 0;
          existing.status = 'active';
          existing.nextReviewDate = tomorrow;
        } else if (existing.status === 'mastered') {
          existing.status = 'active';
          existing.stage = 0;
          existing.nextReviewDate = today;
        }
        existing.updatedAt = new Date().toISOString();
      } else {
        const nextItem = {
          id,
          slug: article.slug,
          articleTitle: article.title,
          articleDate: article.date,
          domain: article.domain,
          module: classifyKaogongModule({ tag: q.tag, articleTitle: article.title, prompt: q.prompt, explanation: q.explanation }),
          qIndex: rec.qIndex,
          tag: q.tag || '',
          prompt: q.prompt,
          options: q.options || [],
          correctOption: q.correctOption || '',
          explanation: q.explanation || '',
          lastWrongChoice: rec.userChoice || '',
          wrongCount: rec.isWrong === false ? 0 : 1,
          reviewCount: 0,
          streak: 0,
          stage: 0,
          status: 'active',
          addedAt: today,
          lastReviewedAt: null,
          nextReviewDate: tomorrow,
          note: '',
          updatedAt: new Date().toISOString(),
        };
        current.unshift(nextItem);
        byId.set(id, nextItem);
      }
    }
    saveStaticMistakesList(current);
    renderMistakesView();
    return;
  }

  try {
    const resp = await apiFetch('/api/mistakes/record', {
      method: 'POST',
      body: JSON.stringify({ items: records }),
    });
    if (resp.bank) {
      state.mistakes = resp.bank;
      updateMistakeNavBadge();
      renderMistakesView();
      loadGitStatus();
    }
  } catch (err) {
    showToast(`错题收录失败：${err.message}`, 'error');
  }
}

async function submitMistakeReview(id, payload) {
  if (IS_STATIC) {
    const today = getLocalDateStr(0);
    const items = [...(state.mistakes?.items || [])];
    const item = items.find((it) => it.id === id);
    if (!item) return null;
    if (payload.note !== undefined) item.note = String(payload.note).trim();

    if (payload.result === 'correct') {
      item.reviewCount = (item.reviewCount || 0) + 1;
      item.streak = (item.streak || 0) + 1;
      item.stage = (item.stage || 0) + 1;
      item.lastReviewedAt = today;
      if (item.stage >= REVIEW_INTERVALS.length) {
        item.status = 'mastered';
        item.nextReviewDate = null;
      } else {
        item.status = 'active';
        item.nextReviewDate = getLocalDateStr(REVIEW_INTERVALS[item.stage]);
      }
    } else if (payload.result === 'wrong') {
      item.reviewCount = (item.reviewCount || 0) + 1;
      item.wrongCount = (item.wrongCount || 0) + 1;
      item.streak = 0;
      item.stage = 0;
      item.status = 'active';
      item.lastReviewedAt = today;
      if (payload.chosenOption) item.lastWrongChoice = payload.chosenOption;
      item.nextReviewDate = getLocalDateStr(REVIEW_INTERVALS[0]);
    } else if (payload.result === 'mastered') {
      item.status = 'mastered';
      item.stage = REVIEW_INTERVALS.length;
      item.lastReviewedAt = today;
      item.nextReviewDate = null;
    } else if (payload.result === 'reset') {
      item.status = 'active';
      item.stage = 0;
      item.streak = 0;
      item.nextReviewDate = today;
    }
    item.updatedAt = new Date().toISOString();
    saveStaticMistakesList(items);
    return item;
  }

  const resp = await apiFetch(`/api/mistakes/${encodeURIComponent(id)}/review`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (resp.bank) {
    state.mistakes = resp.bank;
    updateMistakeNavBadge();
    loadGitStatus();
  }
  return resp.item;
}

async function removeMistakeItem(id) {
  if (IS_STATIC) {
    const st = readLocalStaticState();
    const prev = Array.isArray(st.mistakes) ? st.mistakes.filter((m) => m.id !== id) : [];
    const remaining = (state.mistakes?.items || []).filter((m) => m.id !== id);
    const mergedStore = [...remaining, ...prev.filter((m) => m._deleted), { id, _deleted: true, updatedAt: new Date().toISOString() }];
    saveStaticMistakesList(mergedStore);
    return;
  }
  const resp = await apiFetch(`/api/mistakes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (resp.bank) {
    state.mistakes = resp.bank;
    updateMistakeNavBadge();
    loadGitStatus();
  }
}

function renderMistakesView() {
  const bank = state.mistakes || summarizeMistakeItems([]);
  const today = bank.today || getLocalDateStr(0);
  const items = bank.items || [];
  const { dueToday, active, mastered } = bank.stats || { dueToday: 0, active: 0, mastered: 0 };

  const statsRow = $('#mistakesStatsRow');
  if (statsRow) {
    statsRow.innerHTML = `
      <div class="m-mini-stat ${dueToday > 0 ? 'highlight' : ''}">
        <span class="m-mini-num">${dueToday}</span>
        <span class="m-mini-lbl">今日待复习</span>
      </div>
      <div class="m-mini-stat">
        <span class="m-mini-num">${active}</span>
        <span class="m-mini-lbl">未掌握</span>
      </div>
      <div class="m-mini-stat is-sage">
        <span class="m-mini-num">${mastered}</span>
        <span class="m-mini-lbl">已掌握</span>
      </div>
    `;
  }

  if ($('#mCountDue')) $('#mCountDue').textContent = dueToday;
  if ($('#mCountActive')) $('#mCountActive').textContent = active;
  if ($('#mCountMastered')) $('#mCountMastered').textContent = mastered;

  $$('#mistakesFilterTabs .m-filter-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mfilter === state.mistakeFilter);
  });

  const hintEl = $('#mistakesSyncHint');
  if (hintEl) {
    hintEl.innerHTML = IS_STATIC
      ? '点左侧「同步到 GitHub」可双向同步至电脑与 Obsidian'
      : '自动同步至 Obsidian：<code>notes/考公常识/错题本.md</code>';
  }

  renderMistakesModuleStats(bank);

  let list = [];
  if (state.mistakeFilter === 'due') {
    list = items
      .filter((it) => it.status !== 'mastered' && (!it.nextReviewDate || it.nextReviewDate <= today))
      .sort((a, b) => (a.nextReviewDate || '').localeCompare(b.nextReviewDate || ''));
  } else if (state.mistakeFilter === 'active') {
    list = items
      .filter((it) => it.status !== 'mastered')
      .sort((a, b) => (a.nextReviewDate || '').localeCompare(b.nextReviewDate || ''));
  } else {
    list = items
      .filter((it) => it.status === 'mastered')
      .sort((a, b) => (b.lastReviewedAt || b.addedAt || '').localeCompare(a.lastReviewedAt || a.addedAt || ''));
  }

  if (state.mistakeModuleFilter) {
    list = list.filter((it) => (it.module || classifyKaogongModule(it)) === state.mistakeModuleFilter);
  }

  // Keep recently-answered cards visible in current view until user refreshes/switches tab
  const sessionIds = Object.keys(state.mistakeSession);
  if (state.mistakeFilter === 'due' && sessionIds.length) {
    for (const sid of sessionIds) {
      if (!list.some((it) => it.id === sid)) {
        const found = items.find((it) => it.id === sid);
        if (found) list.push(found);
      }
    }
  }

  const container = $('#mistakesList');
  if (!container) return;

  if (!list.length) {
    const latestKaogong = (state.overview?.articles || []).find((a) => a.domain === '考公常识');
    let msg = '目前还没有考公错题。去刷一篇「考公常识」检验题，答错会自动收入这里。';
    let extraBtn = latestKaogong
      ? `<button type="button" class="primary-btn" id="btnGoLatestKaogong" style="margin-top:12px;">去刷考公常识题</button>`
      : '';
    if (state.mistakeFilter === 'due' && active > 0) {
      msg = `今天的复习任务已全部清零！还有 ${active} 道未到期错题可提前巩固。`;
      extraBtn = `<button type="button" class="secondary-btn" id="btnSwitchAllActive" style="margin-top:12px;">查看全部未掌握 (${active})</button>`;
    } else if (state.mistakeFilter === 'mastered') {
      msg = '还没有归档到「已掌握」的错题，坚持复习几轮就能把它们消灭！';
      extraBtn = '';
    }
    container.innerHTML = `<div class="card empty-state"><div>${msg}</div>${extraBtn}</div>`;
    $('#btnGoLatestKaogong')?.addEventListener('click', async () => {
      if (latestKaogong) {
        await loadArticle(latestKaogong.slug);
        state.hideQuiz = false;
        updateReaderLayoutClasses();
        switchView('reader');
      }
    });
    $('#btnSwitchAllActive')?.addEventListener('click', () => {
      state.mistakeFilter = 'active';
      renderMistakesView();
    });
    return;
  }

  container.innerHTML = list
    .map((it) => {
      const sess = state.mistakeSession[it.id] || null;
      const revealed = Boolean(sess?.revealed);
      const isDue = it.status !== 'mastered' && (!it.nextReviewDate || it.nextReviewDate <= today);
      const stageDots = REVIEW_INTERVALS.map((d, idx) => {
        const done = it.status === 'mastered' || idx < (it.stage || 0);
        return `<span class="sr-dot ${done ? 'done' : ''}" title="第 ${idx + 1} 轮（+${d}天）"></span>`;
      }).join('');

      const scheduleBadge =
        it.status === 'mastered'
          ? `<span class="status-badge mastered">✓ 已掌握</span>`
          : isDue
          ? `<span class="status-badge review">今日待复习</span>`
          : `<span class="status-badge pending">下次 ${escapeHtml(it.nextReviewDate)}</span>`;

      const optionsHtml = (it.options || [])
        .map((opt) => {
          let cls = '';
          if (revealed) {
            if (opt.key.toUpperCase() === (it.correctOption || '').toUpperCase()) cls = 'correct';
            else if (sess?.chosen === opt.key) cls = 'wrong';
          }
          return `<button type="button" class="quiz-option-btn mistake-opt-btn ${cls}" data-mid="${escapeHtml(it.id)}" data-mopt="${escapeHtml(opt.key)}" ${revealed ? 'disabled' : ''}>
            <span class="opt-key">${escapeHtml(opt.key)}</span>
            <span>${renderMarkdownWithMath(opt.text, false)}</span>
          </button>`;
        })
        .join('');

      const resultBannerHtml = revealed
        ? `<div class="mistake-outcome ${sess.outcome === 'correct' ? 'is-pass' : 'is-miss'}">
            ${escapeHtml(sess.message)}
          </div>
          <div class="quiz-explanation-box ${sess.outcome === 'correct' ? '' : 'is-miss'}">
            <div class="quiz-exp-title">正确答案：${escapeHtml(it.correctOption || '见解析')}</div>
            <div class="quiz-exp-content">${renderMarkdownWithMath(it.explanation || '', false)}</div>
          </div>
          <div class="mistake-note-row">
            <input type="text" class="input-soft mistake-note-input" data-mnote="${escapeHtml(it.id)}"
              value="${escapeHtml(it.note || '')}" placeholder="记一句自己的易错口诀（回车保存）…" />
          </div>`
        : '';

      const footerActionsHtml = revealed
        ? `<div class="mistake-card-actions">
            <button type="button" class="pill-btn" data-mretry="${escapeHtml(it.id)}">↻ 隐藏答案再刷</button>
            ${
              it.status !== 'mastered'
                ? `<button type="button" class="pill-btn accent" data-mmaster="${escapeHtml(it.id)}">✓ 直接标为已掌握</button>`
                : `<button type="button" class="pill-btn" data-mreset="${escapeHtml(it.id)}">↺ 移回待复习</button>`
            }
            <button type="button" class="text-link-btn" data-mdel="${escapeHtml(it.id)}" style="margin-left:auto;">移出错题本</button>
          </div>`
        : `<div class="mistake-card-actions">
            <button type="button" class="pill-btn" data-mreveal="${escapeHtml(it.id)}">没想起来 · 看解析</button>
            ${
              it.status === 'mastered'
                ? `<button type="button" class="pill-btn" data-mreset="${escapeHtml(it.id)}">↺ 重新加入复习</button>`
                : ''
            }
            <button type="button" class="text-link-btn" data-mdel="${escapeHtml(it.id)}" style="margin-left:auto;">移除</button>
          </div>`;

      return `
        <div class="card mistake-card">
          <div class="mistake-card-head">
            <div class="mistake-head-left">
              ${scheduleBadge}
              <span class="tag-soft">${escapeHtml(it.module || classifyKaogongModule(it))}</span>
              ${it.tag ? `<span class="quiz-tag">${escapeHtml(it.tag)}</span>` : ''}
            </div>
            <div class="mistake-head-right">
              <span class="sr-progress" title="遗忘曲线进度（1/3/7/15天）">${stageDots}</span>
              <span class="mistake-stat-txt">错 ${it.wrongCount || 0} 次 · 刷 ${it.reviewCount || 0} 次</span>
              <button type="button" class="text-link-btn" data-mopen="${escapeHtml(it.slug)}">看原文 ↗</button>
            </div>
          </div>

          <div class="mistake-source-line">${escapeHtml(it.articleDate || '')} · ${escapeHtml(it.articleTitle || '')}</div>
          <div class="quiz-prompt mistake-prompt">${renderMarkdownWithMath(it.prompt, false)}</div>
          <div class="quiz-options">${optionsHtml}</div>
          ${resultBannerHtml}
          ${footerActionsHtml}
        </div>
      `;
    })
    .join('');

  // Bind mistake review interactions
  container.querySelectorAll('.mistake-opt-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.mid;
      const chosen = btn.dataset.mopt.toUpperCase();
      const item = (state.mistakes?.items || []).find((m) => m.id === id);
      if (!item) return;
      const isRight = chosen === (item.correctOption || '').toUpperCase();
      try {
        const updated = await submitMistakeReview(id, {
          result: isRight ? 'correct' : 'wrong',
          chosenOption: chosen,
        });
        const msg = isRight
          ? updated?.status === 'mastered'
            ? '✓ 答对了！已完成 4 轮巩固，自动移入「已掌握」'
            : `✓ 答对了！复习进度推进至第 ${updated?.stage || 1}/4 轮，下次复习：${updated?.nextReviewDate}`
          : `✗ 误选 ${chosen}（正确答案 ${item.correctOption}），已重置进度，明天继续巩固`;
        state.mistakeSession[id] = {
          revealed: true,
          chosen,
          outcome: isRight ? 'correct' : 'wrong',
          message: msg,
        };
        renderMistakesView();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  container.querySelectorAll('[data-mreveal]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.mreveal;
      const item = (state.mistakes?.items || []).find((m) => m.id === id);
      if (!item) return;
      try {
        await submitMistakeReview(id, { result: 'wrong' });
        state.mistakeSession[id] = {
          revealed: true,
          chosen: '',
          outcome: 'wrong',
          message: `已查看解析（正确答案 ${item.correctOption}），明天再次提醒巩固`,
        };
        renderMistakesView();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  container.querySelectorAll('[data-mretry]').forEach((btn) => {
    btn.addEventListener('click', () => {
      delete state.mistakeSession[btn.dataset.mretry];
      renderMistakesView();
    });
  });

  container.querySelectorAll('[data-mmaster]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.mmaster;
      await submitMistakeReview(id, { result: 'mastered' });
      delete state.mistakeSession[id];
      showToast('已标记为掌握');
      renderMistakesView();
    });
  });

  container.querySelectorAll('[data-mreset]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.mreset;
      await submitMistakeReview(id, { result: 'reset' });
      delete state.mistakeSession[id];
      showToast('已重新放回今日待复习');
      renderMistakesView();
    });
  });

  container.querySelectorAll('[data-mdel]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.mdel;
      await removeMistakeItem(id);
      delete state.mistakeSession[id];
      showToast('已移出错题本');
      renderMistakesView();
    });
  });

  container.querySelectorAll('[data-mopen]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await loadArticle(btn.dataset.mopen);
      switchView('reader');
    });
  });

  container.querySelectorAll('.mistake-note-input').forEach((inp) => {
    const saveNote = async () => {
      const id = inp.dataset.mnote;
      await submitMistakeReview(id, { note: inp.value });
      showToast('易错口诀已保存');
    };
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveNote();
        inp.blur();
      }
    });
    inp.addEventListener('change', saveNote);
  });
}

function renderMistakesModuleStats(bank) {
  const card = $('#mistakesModuleStatsCard');
  if (!card) return;
  const modStats = bank.moduleStats || [];
  const totalMistakes = bank.stats?.total || 0;
  const masteryRate = bank.stats?.masteryRate || 0;

  // Find weakest module (most unmastered, tie-break by total wrongCount)
  const weakSorted = [...modStats]
    .filter((m) => m.total > 0)
    .sort((a, b) => b.active - a.active || b.wrongCount - a.wrongCount || b.total - a.total);
  const weakest = weakSorted.find((m) => m.active > 0) || weakSorted[0] || null;

  const insightHtml = totalMistakes === 0
    ? `<span class="module-insight-muted">积累错题后，自动定位薄弱模块</span>`
    : weakest && weakest.active > 0
    ? `<span class="module-insight-pill">当前最需巩固：<strong>${escapeHtml(weakest.module)}</strong>（未掌握 ${weakest.active} 题 · 错 ${weakest.wrongCount} 次）</span>`
    : `<span class="module-insight-pill is-sage">所有错题均已掌握 · 整体掌握率 ${masteryRate}%</span>`;

  const displayRows = [...modStats].sort((a, b) => {
    if (a.total === 0 && b.total === 0) return 0;
    if (a.total === 0) return 1;
    if (b.total === 0) return -1;
    return b.active - a.active || b.wrongCount - a.wrongCount || b.total - a.total;
  });

  const rowsHtml = displayRows
    .map((m) => {
      const isSelected = state.mistakeModuleFilter === m.module;
      const isWeakTop = weakest && weakest.active > 0 && weakest.module === m.module;
      const barPct = m.total > 0 ? m.masteryRate : 0;
      return `
        <button type="button" class="module-stat-row ${isSelected ? 'selected' : ''} ${m.total === 0 ? 'empty' : ''}" data-mod-filter="${escapeHtml(m.module)}">
          <div class="module-stat-name">
            <span>${escapeHtml(m.module)}</span>
            ${isWeakTop ? `<span class="weak-tag">易错</span>` : ''}
          </div>
          <div class="module-bar-track">
            <div class="module-bar-fill ${m.total > 0 && m.active === 0 ? 'is-full' : ''}" style="width:${barPct}%"></div>
          </div>
          <div class="module-stat-meta">
            ${
              m.total > 0
                ? `<span>错 <strong>${m.wrongCount}</strong> 次</span><span class="meta-sep">·</span><span>掌握 ${m.mastered}/${m.total} (${m.masteryRate}%)</span>`
                : `<span>暂无错题</span>`
            }
          </div>
        </button>
      `;
    })
    .join('');

  card.innerHTML = `
    <div class="module-stats-head">
      <div class="module-stats-title-row">
        <span class="module-stats-title">模块薄弱点与掌握统计</span>
        ${state.mistakeModuleFilter ? `<button type="button" class="text-link-btn" id="btnClearModFilter">✕ 清除筛选（${escapeHtml(state.mistakeModuleFilter)}）</button>` : ''}
      </div>
      ${insightHtml}
    </div>
    <div class="module-stats-grid">${rowsHtml}</div>
  `;

  card.querySelectorAll('[data-mod-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mod = btn.dataset.modFilter;
      state.mistakeModuleFilter = state.mistakeModuleFilter === mod ? '' : mod;
      renderMistakesView();
    });
  });
  $('#btnClearModFilter')?.addEventListener('click', () => {
    state.mistakeModuleFilter = '';
    renderMistakesView();
  });
}

// ---------------- VIEW 3: Unified Learning Archive ----------------

function renderArchiveView() {
  const ov = state.overview;
  if (!ov) return;
  const { stats, profile } = ov;

  // 1. Minimalist Stats Strip
  $('#archiveStatsStrip').innerHTML = `
    <div class="stat-cell">
      <span class="stat-cell-label">累计精读</span>
      <span class="stat-cell-val">${stats.totalArticles} 篇</span>
    </div>
    <div class="stat-cell">
      <span class="stat-cell-label">已完成检验</span>
      <span class="stat-cell-val">${stats.completedQuizzes} / ${stats.totalArticles}</span>
    </div>
    <div class="stat-cell">
      <span class="stat-cell-label">连续精读</span>
      <span class="stat-cell-val">${stats.streakDays} 天</span>
    </div>
    <div class="stat-cell">
      <span class="stat-cell-label">平均难度</span>
      <span class="stat-cell-val">L${stats.avgZpdLevel}</span>
    </div>
  `;

  // 2. Five Themes Instant Level Calibration
  const themesEl = $('#archiveThemesList');
  themesEl.innerHTML = profile.domains
    .map((d, i) => {
      const color = DOMAIN_PALETTE[i % DOMAIN_PALETTE.length];
      const count = stats.domainCounts[d.name] || 0;
      const lvlControl = IS_STATIC
        ? `<span class="level-badge">${escapeHtml(d.level)}</span>`
        : `<div class="level-selector" data-domain-name="${escapeHtml(d.name)}">
            ${['L1', 'L2', 'L3', 'L4']
              .map((lvl) => `<button type="button" class="level-opt ${d.level === lvl ? 'active' : ''}" data-lvl="${lvl}">${lvl}</button>`)
              .join('')}
          </div>`;
      return `
        <div class="theme-row">
          <div class="theme-row-top">
            <span class="theme-row-name">
              <i class="domain-dot" style="background:${color};width:8px;height:8px;"></i>
              <span>${escapeHtml(d.name)}</span>
              <span class="badge-mini">${count} 篇</span>
            </span>
            ${lvlControl}
          </div>
          <div class="theme-row-desc">${escapeHtml(d.suggestion)}</div>
        </div>
      `;
    })
    .join('');

  if (!IS_STATIC) {
    themesEl.querySelectorAll('.level-selector').forEach((sel) => {
      const domainName = sel.dataset.domainName;
      sel.querySelectorAll('.level-opt').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const level = btn.dataset.lvl;
          try {
            await apiFetch('/api/profile/domain', {
              method: 'POST',
              body: JSON.stringify({ domainName, level }),
            });
            showToast(`「${domainName}」已调整为 ${level}`);
            await loadOverview(true);
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });
    });
  }

  // 3. Clues Quick List
  const clueDomSel = $('#clueDomain');
  const prevClueDom = clueDomSel ? clueDomSel.value : '';
  if (clueDomSel) {
    clueDomSel.innerHTML =
      `<option value="">不限主题</option>` +
      profile.domains.map((d) => `<option value="${escapeHtml(d.name)}">${escapeHtml(d.name)}</option>`).join('');
    clueDomSel.value = prevClueDom;
  }

  const clueForm = $('#addClueForm');
  if (IS_STATIC && clueForm) {
    const hasCloudToken = Boolean(readCloudConfig().token);
    const inputRow = clueForm.querySelector('.clue-input-row');
    let notice = clueForm.querySelector('.static-mode-notice');
    if (hasCloudToken) {
      if (inputRow) inputRow.hidden = false;
      if (notice) notice.hidden = true;
    } else {
      if (inputRow) inputRow.hidden = true;
      if (!notice) {
        notice = document.createElement('div');
        notice.className = 'static-mode-notice';
        notice.textContent = '配置右上角 ☁ 云同步密钥后，在手机上也能直接写下待探索线索给次日 AI。';
        clueForm.appendChild(notice);
      }
      notice.hidden = false;
    }
  }

  $('#cluesCountBadge').textContent = profile.clues.length;
  const cluesEl = $('#cluesList');
  cluesEl.innerHTML = profile.clues.length
    ? profile.clues
        .map(
          (c, idx) => `
          <div class="clue-item">
            <div>
              <div class="clue-item-meta">
                <span class="tag-soft" style="color:var(--accent);background:var(--accent-soft);">${escapeHtml(c.type)}</span>
                ${c.domain ? `<span class="tag-soft">${escapeHtml(c.domain)}</span>` : ''}
                ${c.date ? `<span>${escapeHtml(c.date)}</span>` : ''}
              </div>
              <div class="clue-item-text">${escapeHtml(c.text)}</div>
            </div>
            ${IS_STATIC ? '' : `<button class="icon-close" data-del-clue="${idx}" title="移除">✕</button>`}
          </div>
        `
        )
        .join('')
    : `<div class="empty-state" style="padding:18px 8px;">暂无待探索线索，随时写一句你最近好奇的主题。</div>`;

  if (!IS_STATIC) {
    cluesEl.querySelectorAll('[data-del-clue]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiFetch(`/api/profile/clues/${btn.dataset.delClue}`, { method: 'DELETE' });
          showToast('已移除');
          await loadOverview(true);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  // 4. History Log Filter & Table
  const logDomSel = $('#logDomainFilter');
  const prevLogDom = logDomSel.value;
  logDomSel.innerHTML =
    `<option value="">全部主题</option>` +
    profile.domains.map((d) => `<option value="${escapeHtml(d.name)}">${escapeHtml(d.name)}</option>`).join('');
  logDomSel.value = prevLogDom;

  renderLearningLogTable();
}

function renderLearningLogTable() {
  const logs = state.overview?.logs || [];
  const q = state.logFilters.search.trim().toLowerCase();
  const dom = state.logFilters.domain;

  const filtered = logs.filter((l) => {
    if (dom && l.domain !== dom) return false;
    if (q && !`${l.date} ${l.domain} ${l.topic} ${l.status}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const tbody = $('#learningLogTbody');
  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-state">暂无匹配的精读记录</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map((l) => {
      const color = getDomainColor(l.domain);
      return `
        <tr>
          <td style="white-space:nowrap;color:var(--ink-secondary);">${escapeHtml(l.date)}</td>
          <td style="white-space:nowrap;">
            <span style="display:inline-flex;align-items:center;gap:6px;">
              <i class="domain-dot" style="background:${color}"></i>${escapeHtml(l.domain)}
            </span>
          </td>
          <td>${escapeHtml(l.topic)}</td>
          <td><span class="level-badge">${escapeHtml(l.level)}</span></td>
          <td>${renderStatusBadge(l.status, true)}</td>
          <td class="text-right">
            <button class="pill-btn accent" data-open-slug="${escapeHtml(l.slug)}">阅读</button>
          </td>
        </tr>
      `;
    })
    .join('');

  tbody.querySelectorAll('[data-open-slug]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await loadArticle(btn.dataset.openSlug);
      switchView('reader');
    });
  });
}

// ---------------- Event Wiring ----------------

function bindGlobalEvents() {
  $$('.nav-tab').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.view)));

  $('#btnRefresh')?.addEventListener('click', async () => {
    await loadOverview(true);
    showToast('已同步本地文件');
  });

  $('#btnTheme').addEventListener('click', () => {
    applyTheme(THEMES[(state.themeIndex + 1) % THEMES.length].id);
    savePreferences();
  });

  $('#btnToggleSubToc').addEventListener('click', () => {
    state.expandActiveSubToc = !state.expandActiveSubToc;
    $('#btnToggleSubToc').textContent = state.expandActiveSubToc ? '收起小节' : '展开小节';
    renderArticleSidebar();
  });

  $$('#bookQuickFilter .book-qfilter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tocQuickFilter = btn.dataset.qfilter;
      renderArticleSidebar();
    });
  });

  $$('#bookGroupSwitch .book-group-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tocGroupBy = btn.dataset.group;
      $$('#bookGroupSwitch .book-group-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderArticleSidebar();
    });
  });

  $('#sidebarSearch').addEventListener('input', renderArticleSidebar);

  $('#btnToggleSidebar').addEventListener('click', () => {
    state.hideSidebar = !state.hideSidebar;
    if (isMobileViewport() && !state.hideSidebar) state.hideQuiz = true;
    updateReaderLayoutClasses();
  });

  $('#btnToggleQuiz').addEventListener('click', () => {
    state.hideQuiz = !state.hideQuiz;
    if (isMobileViewport() && !state.hideQuiz) state.hideSidebar = true;
    updateReaderLayoutClasses();
  });

  $('#btnCloseQuiz').addEventListener('click', () => {
    state.hideQuiz = true;
    updateReaderLayoutClasses();
  });

  $('#drawerBackdrop')?.addEventListener('click', () => {
    state.hideSidebar = true;
    state.hideQuiz = true;
    updateReaderLayoutClasses();
  });

  $('#btnFontDown').addEventListener('click', () => {
    applyFontIndex(state.fontIndex - 1);
    savePreferences();
  });
  $('#btnFontUp').addEventListener('click', () => {
    applyFontIndex(state.fontIndex + 1);
    savePreferences();
  });

  $('#readerScroll').addEventListener('scroll', updateScrollProgress, { passive: true });

  // Mistake filter tabs
  $$('#mistakesFilterTabs .m-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mistakeFilter = btn.dataset.mfilter;
      state.mistakeSession = {};
      renderMistakesView();
    });
  });

  // Archive filters & clue form
  $('#logSearchInput').addEventListener('input', (e) => {
    state.logFilters.search = e.target.value;
    renderLearningLogTable();
  });
  $('#logDomainFilter').addEventListener('change', (e) => {
    state.logFilters.domain = e.target.value;
    renderLearningLogTable();
  });

  $('#addClueForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('#clueText')?.value.trim();
    if (!text) return showToast('请先写下想探索的内容', 'error');
    const domain = $('#clueDomain')?.value || '';
    try {
      if (IS_STATIC) {
        await cloudAddProfileClue({ domain, text });
        $('#clueText').value = '';
        showToast('☁ 已同步线索到 profile.md，次日 AI 优先参考');
      } else {
        await apiFetch('/api/profile/clues', {
          method: 'POST',
          body: JSON.stringify({ type: '待探索线索', domain, text }),
        });
        $('#clueText').value = '';
        showToast('已写入 profile.md');
        await loadOverview(true);
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Prompt Modal
  const closePrompt = () => ($('#promptModal').hidden = true);
  $('#btnCloseModal').addEventListener('click', closePrompt);
  $('#btnCloseModalFooter').addEventListener('click', closePrompt);
  $('#promptModal').addEventListener('click', (e) => {
    if (e.target === $('#promptModal')) closePrompt();
  });
  $('#btnCopyPromptAgain').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('#promptPreviewArea').value);
      showToast('已复制到剪贴板');
    } catch {}
  });

  // Cloud Direct GitHub Sync Modal (Static / Mobile mode)
  const openCloudModal = () => {
    const cfg = readCloudConfig();
    $('#cloudRepoInput').value = cfg.repoFull;
    $('#cloudTokenInput').value = cfg.token;
    if ($('#cloudAutoSyncToggle')) $('#cloudAutoSyncToggle').checked = cfg.autoSync !== false;
    $('#cloudErrorBanner').hidden = true;
    updateCloudSyncIndicator();
    $('#cloudSyncModal').hidden = false;
  };
  $('#btnCloudSync')?.addEventListener('click', openCloudModal);
  $('#btnMistakesCloudSync')?.addEventListener('click', openCloudModal);
  const closeCloudModal = () => ($('#cloudSyncModal').hidden = true);
  $('#btnCloseCloudModal')?.addEventListener('click', closeCloudModal);
  $('#cloudSyncModal')?.addEventListener('click', (e) => {
    if (e.target === $('#cloudSyncModal')) closeCloudModal();
  });

  $('#cloudAutoSyncToggle')?.addEventListener('change', (e) => {
    const prev = readCloudConfig();
    writeCloudConfig({ ...prev, autoSync: e.target.checked });
    showToast(e.target.checked ? '已开启无感自动云同步' : '已切换为手动云同步');
  });

  $('#btnSaveCloudConfig')?.addEventListener('click', async () => {
    const errBox = $('#cloudErrorBanner');
    errBox.hidden = true;
    const repoFull = $('#cloudRepoInput').value.trim();
    const token = $('#cloudTokenInput').value.trim();
    const autoSync = $('#cloudAutoSyncToggle') ? $('#cloudAutoSyncToggle').checked : true;
    try {
      parseRepoFull(repoFull);
      const prev = readCloudConfig();
      writeCloudConfig({ ...prev, repoFull, token, autoSync });
      showToast(token ? '已保存本机同步密钥' : '已更新仓库配置');
      if (state.currentArticle) renderQuizWorkbench(state.currentArticle);
      renderArchiveView();
      if (token && autoSync) {
        state._cloudInitialPulled = false;
        runSilentCloudPullOnStartup();
      }
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    }
  });

  $('#btnClearCloudToken')?.addEventListener('click', () => {
    const prev = readCloudConfig();
    writeCloudConfig({ ...prev, token: '' });
    $('#cloudTokenInput').value = '';
    if (state.currentArticle) renderQuizWorkbench(state.currentArticle);
    renderArchiveView();
    showToast('已清除本机密钥');
  });

  $('#btnCloudPull')?.addEventListener('click', async () => {
    const btn = $('#btnCloudPull');
    const errBox = $('#cloudErrorBanner');
    errBox.hidden = true;
    // Save latest input values first
    const prev = readCloudConfig();
    writeCloudConfig({
      ...prev,
      repoFull: $('#cloudRepoInput').value.trim() || prev.repoFull,
      token: $('#cloudTokenInput').value.trim(),
    });
    btn.disabled = true;
    btn.textContent = '拉取中…';
    try {
      const count = await cloudPullMistakes();
      showToast(`已拉取云端最新错题（共 ${count} 题）`);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = '⬇ 拉取云端';
    }
  });

  $('#btnCloudPush')?.addEventListener('click', async () => {
    const btn = $('#btnCloudPush');
    const errBox = $('#cloudErrorBanner');
    errBox.hidden = true;
    const prev = readCloudConfig();
    writeCloudConfig({
      ...prev,
      repoFull: $('#cloudRepoInput').value.trim() || prev.repoFull,
      token: $('#cloudTokenInput').value.trim(),
    });
    btn.disabled = true;
    btn.textContent = '正在同步…';
    try {
      const count = await cloudPushMistakes();
      showToast(`已同步 ${count} 道错题到 GitHub 与 Obsidian！`);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = '⬆ 推送到 GitHub';
    }
  });

  // Git Modal
  $('#btnGitSync')?.addEventListener('click', async () => {
    $('#gitErrorBanner').hidden = true;
    $('#gitModal').hidden = false;
    await loadGitStatus();
  });
  const closeGit = () => ($('#gitModal').hidden = true);
  $('#btnCloseGitModal').addEventListener('click', closeGit);
  $('#gitModal').addEventListener('click', (e) => {
    if (e.target === $('#gitModal')) closeGit();
  });
  $('#btnRefreshGitStatus').addEventListener('click', async () => {
    $('#gitErrorBanner').hidden = true;
    await loadGitStatus();
    showToast('已刷新 Git 状态');
  });
  $('#btnSaveGitRemote').addEventListener('click', async () => {
    const errBox = $('#gitErrorBanner');
    errBox.hidden = true;
    try {
      const resp = await apiFetch('/api/git/remote', {
        method: 'POST',
        body: JSON.stringify({ url: $('#gitRemoteInput').value.trim() }),
      });
      state.gitStatus = resp.status;
      renderGitModalContent(resp.status);
      loadGitStatus();
      showToast('已保存远程仓库地址');
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    }
  });
  $('#gitAutoSyncToggle').addEventListener('change', async (e) => {
    await apiFetch('/api/preferences', {
      method: 'POST',
      body: JSON.stringify({ autoGitSync: e.target.checked }),
    }).catch(() => {});
    showToast(e.target.checked ? '已开启自动推送' : '已切换为手动推送');
    await loadGitStatus();
  });
  $('#btnRunGitSync').addEventListener('click', async () => {
    const btn = $('#btnRunGitSync');
    const errBox = $('#gitErrorBanner');
    errBox.hidden = true;
    btn.disabled = true;
    btn.textContent = '正在提交并推送…';
    try {
      const resp = await apiFetch('/api/git/sync', {
        method: 'POST',
        body: JSON.stringify({ message: $('#gitCommitMsgInput').value.trim() }),
      });
      $('#gitCommitMsgInput').value = '';
      if (resp.status) renderGitModalContent(resp.status);
      loadGitStatus();
      if (resp.pushed) {
        showToast(resp.committed ? '已双向同步并推送到 GitHub！' : '已与 GitHub 同步为最新');
        await loadOverview(true);
      } else if (resp.pushError) {
        errBox.textContent = resp.pushError;
        errBox.hidden = false;
      }
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = '⬆ 一键提交并推送到 Git';
    }
  });
}

window.addEventListener('DOMContentLoaded', async () => {
  if (IS_STATIC) {
    document.body.classList.add('static-mode');
    $$('.static-only').forEach((el) => (el.hidden = false));
    updateCloudSyncIndicator();
  }
  if (isMobileViewport()) {
    state.hideSidebar = true;
    state.hideQuiz = true;
  }
  updateReaderLayoutClasses();
  applyTheme('paper');
  applyFontIndex(1);
  bindGlobalEvents();
  try {
    await loadOverview(false);
  } catch (err) {
    showToast(`加载失败：${err.message}`, 'error');
  }
});
