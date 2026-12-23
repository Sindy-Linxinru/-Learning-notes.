/* ==========================================================================
   每日认知拓展 · ZPD 精读与答题工作台 Client App
   ========================================================================== */

const IS_STATIC =
  document.querySelector('meta[name="app-mode"]')?.getAttribute('content') === 'static';
const LOCAL_STORAGE_KEY = 'zpd_online_reader_state_v1';

const isMobileViewport = () => window.innerWidth <= 920;

function readLocalStaticState() {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return { articles: {}, preferences: {} };
    const parsed = JSON.parse(raw);
    return { articles: parsed.articles || {}, preferences: parsed.preferences || {} };
  } catch {
    return { articles: {}, preferences: {} };
  }
}

function writeLocalStaticState(next) {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(next));
  } catch {}
}

const DOMAIN_PALETTE = [
  '#B55033', // terracotta
  '#396A57', // sage
  '#3B587D', // slate indigo
  '#7D537E', // scholarly plum
  '#AE7927', // warm ochre
];

const THEMES = [
  { id: 'paper', label: '宣纸', icon: '☀' },
  { id: 'sepia', label: '羊皮', icon: '📜' },
  { id: 'dark', label: '暗夜', icon: '☾' },
];

const FONT_STEPS = [
  { size: 15, label: '紧凑' },
  { size: 16.5, label: '标准' },
  { size: 18, label: '舒适' },
  { size: 19.5, label: '大号' },
];

const state = {
  overview: null,
  currentArticle: null,
  gitStatus: null,
  activeView: 'reader',
  themeIndex: 0,
  fontIndex: 1,
  hideSidebar: false,
  hideQuiz: false,
  expandActiveSubToc: true,
  selectedQuote: '',
  saveTimer: null,
  logFilters: {
    search: '',
    domain: '',
    status: 'all',
  },
  graphFilters: {
    domain: '',
    showConcepts: true,
    showFrontiers: true,
  },
};

// ---------------- Utility Helpers ----------------

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

function renderStatusBadge(status = '待作答') {
  const cat = getStatusCategory(status);
  return `<span class="status-badge ${cat}">${escapeHtml(status || '待作答')}</span>`;
}

function showToast(msg, type = 'success') {
  const wrap = $('#toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    el.style.transition = 'all 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, 2800);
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
    } catch {
      // Fallback below
    }
  }
  // Graceful readable fallback if KaTeX CDN is offline
  const readable = escapeHtml(cleanTex)
    .replace(/\\text\{([^}]*)\}/g, '$1')
    .replace(/\\times/g, '×')
    .replace(/\\cdot/g, '·')
    .replace(/\\ge|\\geq/g, '≥')
    .replace(/\\le|\\leq/g, '≤')
    .replace(/\\to|\\rightarrow/g, '→')
    .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '($1)/($2)');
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

function simpleMarkdownFallback(md) {
  const lines = md.split(/\r?\n/);
  const out = [];
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) {
      out.push('</ul>');
      inUl = false;
    }
    if (inOl) {
      out.push('</ol>');
      inOl = false;
    }
  };

  const inline = (txt) =>
    txt
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>')
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeLists();
      continue;
    }
    if (line === '---') {
      closeLists();
      out.push('<hr />');
      continue;
    }
    const hMatch = line.match(/^(#{2,4})\s+(.+)$/);
    if (hMatch) {
      closeLists();
      const level = hMatch[1].length;
      out.push(`<h${level}>${inline(hMatch[2])}</h${level}>`);
      continue;
    }
    if (line.startsWith('> ')) {
      closeLists();
      out.push(`<blockquote><p>${inline(line.slice(2))}</p></blockquote>`);
      continue;
    }
    const ulMatch = line.match(/^[-*]\s+(.+)$/);
    if (ulMatch) {
      if (inOl) {
        out.push('</ol>');
        inOl = false;
      }
      if (!inUl) {
        out.push('<ul>');
        inUl = true;
      }
      out.push(`<li>${inline(ulMatch[1])}</li>`);
      continue;
    }
    const olMatch = line.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      if (inUl) {
        out.push('</ul>');
        inUl = false;
      }
      if (!inOl) {
        out.push('<ol>');
        inOl = true;
      }
      out.push(`<li>${inline(olMatch[1])}</li>`);
      continue;
    }
    closeLists();
    out.push(`<p>${inline(line)}</p>`);
  }
  closeLists();
  return out.join('\n');
}

function renderInlineMarkdown(str = '') {
  return escapeHtml(str)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+?)\*/g, '<em>$1</em>');
}

function renderMarkdownWithMath(md = '', assignHeadingIds = false) {
  const mathTokens = [];
  const stashMath = (tex, display) => {
    const id = `@@MATH_TOKEN_${mathTokens.length}@@`;
    mathTokens.push({ id, html: renderMathFormula(tex, display) });
    return id;
  };

  // Protect block math $$...$$ first, then inline $...$
  let safeMd = md.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => stashMath(tex, true));
  safeMd = safeMd.replace(/(?<!\$)\$(?!\$)([^\n$]+?)(?<!\$)\$(?!\$)/g, (_, tex) => stashMath(tex, false));

  // Protect inline code spans before fixing CommonMark CJK punctuation-adjacent **bold**
  const codeTokens = [];
  safeMd = safeMd.replace(/`([^`\n]+)`/g, (m) => {
    const id = `@@CODE_TOKEN_${codeTokens.length}@@`;
    codeTokens.push({ id, raw: m });
    return id;
  });
  // Convert **bold** safely so CJK punctuation like ） followed by CJK chars renders properly
  safeMd = safeMd.replace(/\*\*([^\n*]+?(?:\*[^\n*]+?\*[^\n*]*?)*)\*\*/g, (_, inner) => {
    const formattedInner = inner.replace(/\*([^\n*]+?)\*/g, '<em>$1</em>');
    return `<strong>${formattedInner}</strong>`;
  });
  for (const tok of codeTokens) {
    safeMd = safeMd.replaceAll(tok.id, tok.raw);
  }

  let html = '';
  if (window.marked && typeof window.marked.parse === 'function') {
    html = window.marked.parse(safeMd, { breaks: true, gfm: true });
  } else {
    html = simpleMarkdownFallback(safeMd);
  }

  for (const tok of mathTokens) {
    html = html.replaceAll(tok.id, tok.html);
  }

  // Open external links in new tab + assign TOC heading IDs
  const temp = document.createElement('div');
  temp.innerHTML = html;

  temp.querySelectorAll('a').forEach((a) => {
    const href = a.getAttribute('href') || '';
    if (/^https?:\/\//i.test(href)) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    }
  });

  if (assignHeadingIds) {
    const usedIds = new Map();
    temp.querySelectorAll('h2, h3').forEach((h) => {
      const base = slugifyHeading(h.textContent || '');
      const count = usedIds.get(base) || 0;
      usedIds.set(base, count + 1);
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
  const step = FONT_STEPS[state.fontIndex];
  document.documentElement.style.setProperty('--reader-font-size', `${step.size}px`);
  $('#fontSizeLabel').textContent = step.label;
}

function savePreferences() {
  if (IS_STATIC) {
    const st = readLocalStaticState();
    st.preferences = {
      ...(st.preferences || {}),
      theme: THEMES[state.themeIndex].id,
      fontIndex: state.fontIndex,
    };
    writeLocalStaticState(st);
    return;
  }
  apiFetch('/api/preferences', {
    method: 'POST',
    body: JSON.stringify({
      theme: THEMES[state.themeIndex].id,
      fontIndex: state.fontIndex,
    }),
  }).catch(() => {});
}

// ---------------- Data Loading & Routing ----------------

async function loadGitStatus() {
  if (IS_STATIC) return;
  try {
    const gs = await apiFetch('/api/git/status');
    state.gitStatus = gs;
    renderGitHeaderBadge(gs);
    if (!$('#gitModal').hidden) {
      renderGitModalContent(gs);
    }
  } catch {
    // ignore silently on initial load
  }
}

function renderGitHeaderBadge(gs) {
  const dot = $('#gitStatusDot');
  const label = $('#gitStatusLabel');
  if (!dot || !label || !gs) return;

  dot.className = 'git-dot';
  if (!gs.remoteUrl) {
    dot.classList.add('unconfigured');
    label.textContent = gs.hasChanges ? `Git 待绑(${gs.changedFiles.length})` : 'Git 未绑远程';
  } else if (gs.hasChanges || gs.ahead > 0) {
    dot.classList.add('dirty');
    const count = gs.changedFiles.length || gs.ahead;
    label.textContent = `Git 待同步 (${count})`;
  } else {
    dot.classList.add('clean');
    label.textContent = 'Git 已同步';
  }
}

function renderGitModalContent(gs) {
  if (!gs) return;
  const summaryEl = $('#gitStatusSummary');
  const remoteInput = $('#gitRemoteInput');
  const autoToggle = $('#gitAutoSyncToggle');
  const filesEl = $('#gitChangedFilesList');

  if (document.activeElement !== remoteInput) {
    remoteInput.value = gs.remoteUrl || '';
  }
  autoToggle.checked = gs.autoSync === true;

  const lastCommitHtml = gs.lastCommit
    ? `最近提交：<code>${escapeHtml(gs.lastCommit.hash)}</code> ${escapeHtml(gs.lastCommit.message)}（${escapeHtml(gs.lastCommit.date)}）`
    : '本地尚未创建首次提交';

  const remoteStateHtml = gs.remoteUrl
    ? `远程仓库：<code>${escapeHtml(gs.remoteUrl)}</code>（分支 <code>${escapeHtml(gs.branch)}</code>${gs.ahead > 0 ? `，有 ${gs.ahead} 个提交待推送` : '，已与远程对齐'}）`
    : '远程仓库：<strong>尚未绑定</strong>（在下方粘贴你的 GitHub / Gitee 空仓库地址并点击「绑定地址」）';

  summaryEl.innerHTML = `<div>${remoteStateHtml}</div><div style="margin-top:4px;">${lastCommitHtml}</div>`;

  if (gs.changedFiles?.length) {
    filesEl.innerHTML = gs.changedFiles
      .map(
        (f) =>
          `<div class="git-file-row"><span class="git-file-code">${escapeHtml(f.code)}</span><span>${escapeHtml(f.file)}</span></div>`
      )
      .join('');
  } else {
    filesEl.innerHTML = `<div style="color:var(--ink-muted);font-family:var(--font-sans);">工作区干净，暂无未提交改动。</div>`;
  }
}

function formatGitSyncToast(baseMsg, gitSync) {
  if (!gitSync || gitSync.skipped) return baseMsg;
  if (gitSync.pushed) return `${baseMsg}，并已同步推送到 Git！`;
  if (gitSync.needRemote) return `${baseMsg}（已本地 Git 提交，绑定远程仓库后可自动推送）`;
  if (gitSync.pushError) return `${baseMsg}（Git 推送提示：${gitSync.pushError}）`;
  return baseMsg;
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

  if (data.preferences?.theme && !state._prefsLoaded) {
    applyTheme(data.preferences.theme);
  }
  if (typeof data.preferences?.fontIndex === 'number' && !state._prefsLoaded) {
    applyFontIndex(data.preferences.fontIndex);
  }
  state._prefsLoaded = true;

  renderArticleSidebar();
  renderDashboard();
  renderKnowledgeGraph();
  renderProfileEditor();
  loadGitStatus();

  const targetSlug =
    (keepArticle && state.currentArticle?.slug) ||
    data.stats.latestSlug;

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
    if (localSt.articles?.[slug]) {
      detail.userState = { ...detail.userState, ...localSt.articles[slug] };
    }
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
  if (viewId !== 'reader') {
    $('#readingProgressBar').style.width = '0%';
  } else {
    updateScrollProgress();
  }
  if (viewId === 'graph') {
    renderKnowledgeGraph();
  }
}

// ---------------- VIEW 1: Reader & Sidebar ----------------

function extractChapterTheme(article) {
  const raw = (article.title || '').trim();
  if (raw.includes('——')) {
    const after = raw.split('——').slice(1).join('——').trim();
    if (after) return after;
  }
  if (article.concepts?.length) {
    return article.concepts[0].replace(/[（(][^）)]+[）)]/g, '').trim();
  }
  return raw;
}

function formatVolumeMonth(dateStr = '') {
  const m = String(dateStr).match(/^(\d{4})-(\d{2})/);
  return m ? `${m[1]} 年 ${Number(m[2])} 月` : '归档章节';
}

function renderArticleSidebar() {
  const articles = state.overview?.articles || [];
  $('#articleCountBadge').textContent = articles.length;
  const query = ($('#sidebarSearch')?.value || '').trim().toLowerCase();

  const filtered = articles.filter((a) => {
    if (!query) return true;
    const theme = extractChapterTheme(a).toLowerCase();
    return (
      (a.date || '').toLowerCase().includes(query) ||
      theme.includes(query) ||
      a.title.toLowerCase().includes(query) ||
      a.domain.toLowerCase().includes(query) ||
      (a.concepts || []).some((c) => c.toLowerCase().includes(query))
    );
  });

  const treeEl = $('#bookTocTree');
  if (!treeEl) return;
  if (filtered.length === 0) {
    treeEl.innerHTML = `<div class="empty-state">无匹配章节</div>`;
    return;
  }

  // Group chapters by Year-Month volume like a book
  const volumes = new Map();
  for (const a of filtered) {
    const vol = formatVolumeMonth(a.date);
    if (!volumes.has(vol)) volumes.set(vol, []);
    volumes.get(vol).push(a);
  }

  // Collect headings of currently active article for nested sub-TOC
  const activeHeadings = $$('#articleProse h2, #articleProse h3');

  const htmlParts = [];
  for (const [volLabel, items] of volumes.entries()) {
    htmlParts.push(`<div class="book-volume-label"><span>${escapeHtml(volLabel)}</span><span>${items.length} 篇</span></div>`);
    for (const a of items) {
      const isActive = state.currentArticle?.slug === a.slug;
      const showSub = isActive && state.expandActiveSubToc && activeHeadings.length > 0;
      const color = getDomainColor(a.domain);
      const theme = extractChapterTheme(a);
      const dateText = a.date || '未定日期';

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

      htmlParts.push(`
        <div class="book-chapter">
          <button class="book-chapter-btn ${isActive ? 'active' : ''}" data-slug="${escapeHtml(a.slug)}" title="${escapeHtml(a.title)}">
            <div class="book-chapter-main">
              <span class="book-chapter-caret">${showSub ? '▾' : '▸'}</span>
              <span class="book-chapter-name">
                <span class="book-chapter-date">${escapeHtml(dateText)}</span>
                <span class="book-chapter-sep">|</span>
                <span>${escapeHtml(theme)}</span>
              </span>
            </div>
            <div class="book-chapter-meta">
              <span class="domain-dot-label">
                <i class="domain-dot" style="background:${color}"></i>
                <span>${escapeHtml(a.domain.split('、')[0])} · ${escapeHtml(a.level)}</span>
              </span>
              ${renderStatusBadge(a.status)}
            </div>
          </button>
          ${subTocHtml}
        </div>
      `);
    }
  }

  treeEl.innerHTML = htmlParts.join('');

  treeEl.querySelectorAll('.book-chapter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const slug = btn.dataset.slug;
      if (state.currentArticle?.slug === slug) {
        state.expandActiveSubToc = !state.expandActiveSubToc;
        updateSubTocToggleLabel();
        renderArticleSidebar();
        updateScrollProgress();
      } else {
        state.expandActiveSubToc = true;
        updateSubTocToggleLabel();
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
      const target = document.getElementById(link.dataset.target);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (isMobileViewport()) {
        state.hideSidebar = true;
        updateReaderLayoutClasses();
      }
    });
  });

  updateScrollProgress();
}

function updateSubTocToggleLabel() {
  const btn = $('#btnToggleSubToc');
  if (btn) btn.textContent = state.expandActiveSubToc ? '收起小节' : '展开小节';
}

function renderArticleContent(article) {
  const color = getDomainColor(article.domain);
  const bodyHtml = renderMarkdownWithMath(article.bodyMarkdown, true);
  const notes = article.userState?.notes || [];
  $('#quizCountPill').textContent = article.quiz?.questions?.length || 0;

  const container = $('#articleContainer');
  container.innerHTML = `
    <div class="article-masthead">
      <div class="masthead-pills">
        <span class="tag-soft" style="color:${color}; background:${color}18;">
          <i class="domain-dot" style="background:${color}"></i>
          ${escapeHtml(article.domainDisplay || article.domain)}
        </span>
        <span class="level-badge">${escapeHtml(article.level)}</span>
        ${renderStatusBadge(article.status)}
      </div>
      <h1 class="article-title">${escapeHtml(article.title)}</h1>
      <div class="masthead-meta-row">
        <span>📅 ${escapeHtml(article.date)}</span>
        <span>⏱ ${escapeHtml(article.readTime)}</span>
        <span>📝 约 ${article.wordCount} 字</span>
        ${article.connection ? `<span>🔗 ${escapeHtml(article.connection)}</span>` : ''}
      </div>
      ${
        article.concepts?.length
          ? `<div class="concept-strip">${article.concepts
              .map((c) => `<span class="concept-chip"># ${escapeHtml(c)}</span>`)
              .join('')}</div>`
          : ''
      }
    </div>

    <div class="prose" id="articleProse">${bodyHtml}</div>

    <div class="reader-quiz-cta">
      <div>
        <h4>读完啦？来挑战 ${article.quiz?.questions?.length || 3} 道核心原理检验题</h4>
        <p>右侧分栏支持边对照正文公式与案例边作答，一键复制发给 AI 批改并同步难度画像。</p>
      </div>
      <button class="primary-btn" id="btnOpenQuizFromBottom">打开分栏答题工作台 →</button>
    </div>

    <div class="reader-notes-box" id="readerNotesBox">
      <div class="notes-header">
        <h3>阅读随笔与划线摘录（${notes.length}）</h3>
        <span class="form-hint">选中正文任意句子即可一键摘录</span>
      </div>
      <div class="note-list" id="articleNotesList">
        ${
          notes.length
            ? notes
                .map(
                  (n, idx) => `
                <div class="note-item">
                  ${n.quote ? `<div class="note-quote">“${escapeHtml(n.quote)}”</div>` : ''}
                  <div class="note-text">${escapeHtml(n.text)}</div>
                  <div class="note-meta">
                    <span>${escapeHtml(n.createdAt || '')}</span>
                    <button class="note-del-btn" data-note-idx="${idx}">删除</button>
                  </div>
                </div>
              `
                )
                .join('')
            : `<div class="form-hint">还没有随笔。读到有启发的观点时，可以直接在下方记一句，或选中正文文字摘录。</div>`
        }
      </div>
      <div class="note-composer">
        <div id="activeQuotePreview" class="note-quote" hidden></div>
        <textarea id="noteInput" class="textarea-soft" rows="2" placeholder="记下你的灵感、反问或业务场景映射…"></textarea>
        <div class="form-actions">
          <button type="button" class="text-btn" id="btnClearQuote" hidden>清除摘录</button>
          <button type="button" class="secondary-btn" id="btnSaveNote">保存随笔</button>
        </div>
      </div>
    </div>
  `;

  // Bind bottom CTA & note events
  $('#btnOpenQuizFromBottom')?.addEventListener('click', () => {
    state.hideQuiz = false;
    updateReaderLayoutClasses();
  });

  $('#btnSaveNote')?.addEventListener('click', saveNewReadingNote);
  $('#btnClearQuote')?.addEventListener('click', () => {
    state.selectedQuote = '';
    $('#activeQuotePreview').hidden = true;
    $('#btnClearQuote').hidden = true;
  });

  $$('.note-del-btn').forEach((btn) => {
    btn.addEventListener('click', () => deleteReadingNote(Number(btn.dataset.noteIdx)));
  });

  // Reset scroll to top of new article
  $('#readerScroll').scrollTop = 0;
  updateScrollProgress();
}

async function saveNewReadingNote() {
  const input = $('#noteInput');
  const text = (input?.value || '').trim();
  if (!text && !state.selectedQuote) {
    showToast('请先输入随笔内容或摘录正文', 'error');
    return;
  }
  const article = state.currentArticle;
  const notes = [...(article.userState?.notes || [])];
  notes.unshift({
    quote: state.selectedQuote || '',
    text: text || '（重点摘录）',
    createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
  });

  if (IS_STATIC) {
    const st = readLocalStaticState();
    st.articles[article.slug] = { ...(st.articles[article.slug] || {}), notes };
    writeLocalStaticState(st);
  } else {
    await apiFetch(`/api/articles/${encodeURIComponent(article.slug)}/state`, {
      method: 'POST',
      body: JSON.stringify({ notes }),
    });
  }
  article.userState.notes = notes;
  state.selectedQuote = '';
  renderArticleContent(article);
  showToast(IS_STATIC ? '随笔已保存在本机浏览器' : '随笔已保存到本地');
}

async function deleteReadingNote(idx) {
  const article = state.currentArticle;
  const notes = (article.userState?.notes || []).filter((_, i) => i !== idx);
  if (IS_STATIC) {
    const st = readLocalStaticState();
    st.articles[article.slug] = { ...(st.articles[article.slug] || {}), notes };
    writeLocalStaticState(st);
  } else {
    await apiFetch(`/api/articles/${encodeURIComponent(article.slug)}/state`, {
      method: 'POST',
      body: JSON.stringify({ notes }),
    });
  }
  article.userState.notes = notes;
  renderArticleContent(article);
  showToast('已删除该条随笔');
}

function updateScrollProgress() {
  const scroller = $('#readerScroll');
  if (!scroller || state.activeView !== 'reader') return;
  const max = scroller.scrollHeight - scroller.clientHeight;
  const pct = max > 0 ? Math.min(100, Math.max(0, (scroller.scrollTop / max) * 100)) : 0;
  $('#readingProgressBar').style.width = `${pct.toFixed(1)}%`;

  // Highlight active TOC item
  const headings = $$('#articleProse h2, #articleProse h3');
  let activeId = headings[0]?.id || '';
  const scrollerTop = scroller.getBoundingClientRect().top;
  for (const h of headings) {
    if (h.getBoundingClientRect().top - scrollerTop <= 90) {
      activeId = h.id;
    }
  }
  $$('.toc-link').forEach((a) => {
    a.classList.toggle('active', a.dataset.target === activeId);
  });
}

function updateReaderLayoutClasses() {
  const layout = $('#readerLayout');
  layout.classList.toggle('hide-sidebar', state.hideSidebar);
  layout.classList.toggle('hide-quiz', state.hideQuiz);
  $('#btnToggleQuiz').classList.toggle('active', !state.hideQuiz);
  $('#btnFocusMode').classList.toggle('active', state.hideSidebar && state.hideQuiz);

  const backdrop = $('#drawerBackdrop');
  if (backdrop) {
    const showBackdrop = isMobileViewport() && (!state.hideSidebar || !state.hideQuiz);
    backdrop.hidden = !showBackdrop;
  }
}

// ---------------- VIEW 1 (Right Pane): Quiz Workbench ----------------

function renderQuizWorkbench(article) {
  const wrap = $('#quizBody');
  const quiz = article.quiz || { questions: [] };
  const answers = article.userState?.answers || {};
  const choices = article.userState?.choices || {};
  const currentStatus = article.status || '待作答';
  const currentDomainObj = (state.overview?.profile?.domains || []).find((d) => d.name === article.domain);
  const currentDomainLevel = currentDomainObj?.level || article.levelCode || 'L2';

  if (!quiz.questions || quiz.questions.length === 0) {
    wrap.innerHTML = `<div class="empty-state">本文未检测到结构化检验题。</div>`;
    return;
  }

  const questionsHtml = quiz.questions
    .map((q) => {
      const qKey = String(q.index);
      const savedChoice = choices[qKey] || '';
      const savedAns = answers[qKey] || '';
      const promptHtml = renderMarkdownWithMath(q.prompt, false);

      const optionsHtml =
        q.options && q.options.length > 0
          ? `<div class="quiz-options">
              ${q.options
                .map(
                  (opt) => `
                <button type="button" class="quiz-option-btn ${savedChoice === opt.key ? 'selected' : ''}"
                        data-q="${qKey}" data-opt="${escapeHtml(opt.key)}">
                  <span class="opt-key">${escapeHtml(opt.key)}</span>
                  <span>${renderMarkdownWithMath(opt.text, false)}</span>
                </button>
              `
                )
                .join('')}
            </div>`
          : '';

      return `
        <div class="quiz-card">
          <div class="quiz-card-head">
            <span class="quiz-num">${q.index}</span>
            ${q.tag ? `<span class="quiz-tag">${escapeHtml(q.tag)}</span>` : ''}
          </div>
          <div class="quiz-prompt">${promptHtml}</div>
          ${optionsHtml}
          <textarea class="textarea-soft quiz-answer-input" data-q="${qKey}" rows="3"
            placeholder="${
              q.options?.length
                ? '补充你的判断理由或核心逻辑（哪怕一两句话也很好）…'
                : '写下你的算式、结论或核心推理步骤…'
            }">${escapeHtml(savedAns)}</textarea>
        </div>
      `;
    })
    .join('');

  const presets = ['3/3 已掌握', '2/3 基本掌握（需巩固边界）', '1/3 需复盘巩固', '待作答'];
  const diffPills = ['偏简单', '刚好在 ZPD 甜点区', '偏难'];
  const savedDiff = article.userState?.difficultyFeedback || '';

  wrap.innerHTML = `
    ${quiz.intro ? `<div class="quiz-intro-box">${escapeHtml(quiz.intro)}</div>` : ''}
    ${questionsHtml}

    <div class="quiz-actions-stack">
      <button type="button" class="primary-btn" id="btnCopyForAi">
        📋 一键复制答案，发给 AI 逐题批改
      </button>
    </div>

    ${
      IS_STATIC
        ? `<div class="mastery-sync-panel">
            <h4>在线精读版提示</h4>
            <p class="panel-desc" style="margin-bottom:0;">
              当前运行在 GitHub Pages 公网精读版，你的作答草稿已自动保存在本设备浏览器中。点上方按钮即可复制答案发给 AI 批改；如需将掌握度与难度写回本地 <code>learning-log.md</code>，可在电脑端本地工作台或直接让 AI 在对话里同步。
            </p>
          </div>`
        : `<div class="mastery-sync-panel">
      <h4>登记掌握度 & 同步台账</h4>
      <p class="panel-desc">核对或由 AI 批改完毕后，一键将掌握状态写回 <code>learning-log.md</code> 与 <code>profile.md</code>。</p>

      <div class="sync-field">
        <label>快捷状态（当前：${escapeHtml(currentStatus)}）</label>
        <div class="preset-chips" id="masteryPresets">
          ${presets
            .map(
              (p) =>
                `<button type="button" class="preset-chip ${currentStatus === p ? 'active' : ''}" data-preset="${escapeHtml(p)}">${escapeHtml(p)}</button>`
            )
            .join('')}
        </div>
        <input id="masteryStatusInput" type="text" class="input-soft" value="${escapeHtml(currentStatus)}" placeholder="例如：3/3 已掌握 或 2/3 需巩固外部性边界" />
      </div>

      <div class="sync-field">
        <label>体感难度反馈（可选，写入 profile.md 帮助次日调难）</label>
        <div class="preset-chips" id="diffPresets">
          ${diffPills
            .map(
              (d) =>
                `<button type="button" class="preset-chip ${savedDiff === d ? 'active' : ''}" data-diff="${escapeHtml(d)}">${escapeHtml(d)}</button>`
            )
            .join('')}
        </div>
      </div>

      <div class="sync-field">
        <label>对应领域 ZPD 难度校准（${escapeHtml(article.domain)}）</label>
        <select id="syncDomainLevel" class="select-soft">
          <option value="">保持当前等级（${escapeHtml(currentDomainLevel)}）</option>
          <option value="L1">调整为 L1（基础建构）</option>
          <option value="L2">调整为 L2（机制拆解）</option>
          <option value="L3">调整为 L3（进阶推演）</option>
          <option value="L4">调整为 L4（深度原典）</option>
        </select>
      </div>

      <div class="sync-field">
        <label>复盘要点 / AI 批改结论摘记（可选）</label>
        <textarea id="masterySummaryInput" class="textarea-soft" rows="2" placeholder="例如：算清了 c≥25 分钟边界，下次想结合 B 端工单排期深入机制设计…">${escapeHtml(article.userState?.reflection || '')}</textarea>
      </div>

      <button type="button" class="secondary-btn" id="btnSyncMastery" style="width:100%;">
        ✓ 写回 learning-log.md 与 profile.md
      </button>
    </div>`
    }
  `;

  // Bind multiple choice selection
  wrap.querySelectorAll('.quiz-option-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const qKey = btn.dataset.q;
      const opt = btn.dataset.opt;
      if (!article.userState.choices) article.userState.choices = {};
      article.userState.choices[qKey] = opt;
      wrap.querySelectorAll(`.quiz-option-btn[data-q="${qKey}"]`).forEach((b) => {
        b.classList.toggle('selected', b.dataset.opt === opt);
      });
      scheduleSaveQuizDraft();
    });
  });

  // Bind textarea auto-save
  wrap.querySelectorAll('.quiz-answer-input').forEach((ta) => {
    ta.addEventListener('input', () => {
      const qKey = ta.dataset.q;
      if (!article.userState.answers) article.userState.answers = {};
      article.userState.answers[qKey] = ta.value;
      scheduleSaveQuizDraft();
    });
  });

  // Bind copy prompt for AI
  $('#btnCopyForAi').addEventListener('click', handleCopyForAi);

  // Bind preset chips
  let selectedDiff = savedDiff;
  $$('#masteryPresets .preset-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      $('#masteryStatusInput').value = chip.dataset.preset;
      $$('#masteryPresets .preset-chip').forEach((c) => c.classList.toggle('active', c === chip));
    });
  });

  $$('#diffPresets .preset-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const val = chip.dataset.diff;
      selectedDiff = selectedDiff === val ? '' : val;
      $$('#diffPresets .preset-chip').forEach((c) => c.classList.toggle('active', c.dataset.diff === selectedDiff));
    });
  });

  // Bind sync mastery (local mode only)
  $('#btnSyncMastery')?.addEventListener('click', async () => {
    const statusText = $('#masteryStatusInput').value.trim();
    if (!statusText) {
      showToast('请先选择或填写掌握度状态', 'error');
      return;
    }
    const summaryNote = $('#masterySummaryInput').value.trim();
    const newDomainLevel = $('#syncDomainLevel').value;
    try {
      const resp = await apiFetch(`/api/articles/${encodeURIComponent(article.slug)}/mastery`, {
        method: 'POST',
        body: JSON.stringify({
          statusText,
          summaryNote,
          difficultyFeedback: selectedDiff,
          newDomainLevel,
          syncToProfile: true,
        }),
      });
      showToast(formatGitSyncToast('已同步写回 learning-log.md 与 profile.md', resp.gitSync));
      await loadOverview(true);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

function scheduleSaveQuizDraft() {
  $('#quizSaveStatus').textContent = '正在保存草稿…';
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(async () => {
    const article = state.currentArticle;
    if (!article) return;
    try {
      if (IS_STATIC) {
        const st = readLocalStaticState();
        st.articles[article.slug] = {
          ...(st.articles[article.slug] || {}),
          answers: article.userState.answers || {},
          choices: article.userState.choices || {},
          updatedAt: new Date().toISOString(),
        };
        writeLocalStaticState(st);
      } else {
        await apiFetch(`/api/articles/${encodeURIComponent(article.slug)}/state`, {
          method: 'POST',
          body: JSON.stringify({
            answers: article.userState.answers || {},
            choices: article.userState.choices || {},
          }),
        });
      }
      const timeStr = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      $('#quizSaveStatus').textContent = `已自动保存于 ${timeStr}`;
    } catch {
      $('#quizSaveStatus').textContent = '保存失败，请检查本地服务';
    }
  }, 450);
}

function buildAiGradingPrompt(article) {
  const answers = article.userState?.answers || {};
  const choices = article.userState?.choices || {};
  const lines = [
    `请帮我批改「每日认知拓展」文章《${article.title}》（${article.date}，归档文件：articles/${article.filename}）的 ${article.quiz.questions.length} 道核心原理检验题：`,
    '',
  ];

  for (const q of article.quiz.questions) {
    const qKey = String(q.index);
    const choice = choices[qKey];
    const text = (answers[qKey] || '').trim();
    lines.push(`### 第 ${q.index} 题${q.tag ? `【${q.tag}】` : ''}`);
    lines.push(`题目摘要：${q.prompt.replace(/\s+/g, ' ').slice(0, 120)}${q.prompt.length > 120 ? '…' : ''}`);
    if (choice && text) {
      lines.push(`我的回答：选择 ${choice}；理由：${text}`);
    } else if (choice) {
      lines.push(`我的回答：选择 ${choice}`);
    } else if (text) {
      lines.push(`我的回答：${text}`);
    } else {
      lines.push(`我的回答：（暂未作答，请给我思路提示后再解析）`);
    }
    lines.push('');
  }

  lines.push(
    '请按照 profile.md 的约定：1）逐题批改并指出洞察点、偏差根因与边界条件；2）将我的掌握度同步更新到 learning-log.md 和 profile.md，并评估该领域的 ZPD 难度是否需要调整。'
  );
  return lines.join('\n');
}

async function handleCopyForAi() {
  const article = state.currentArticle;
  if (!article) return;
  const promptText = buildAiGradingPrompt(article);
  $('#promptPreviewArea').value = promptText;
  $('#promptModal').hidden = false;

  try {
    await navigator.clipboard.writeText(promptText);
    showToast('已复制批改提示词，可直接发给 AI 助手批改！');
  } catch {
    showToast('已生成提示词，请在弹窗中手动复制');
  }
}

// ---------------- VIEW 2: ZPD Dashboard ----------------

function renderDashboard() {
  const ov = state.overview;
  if (!ov) return;

  const { stats, profile, articles } = ov;
  const completionPct = stats.totalArticles > 0 ? Math.round((stats.completedQuizzes / stats.totalArticles) * 100) : 0;

  $('#dashboardKpis').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">累计精读文章</div>
      <div class="kpi-value">${stats.totalArticles} <span style="font-size:15px;font-weight:500;">篇</span></div>
      <div class="kpi-sub">覆盖 ${Object.values(stats.domainCounts).filter((n) => n > 0).length} / ${profile.domains.length} 个探索领域</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">检验题闭环率</div>
      <div class="kpi-value">${completionPct}%</div>
      <div class="kpi-sub">已完成 ${stats.completedQuizzes} 篇 · 精通 ${stats.masteredCount} 篇</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">当前连续精读</div>
      <div class="kpi-value">${stats.streakDays} <span style="font-size:15px;font-weight:500;">天</span></div>
      <div class="kpi-sub">每日 08:30 自动更新推送</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">平均 ZPD 难度</div>
      <div class="kpi-value">L${stats.avgZpdLevel}</div>
      <div class="kpi-sub">已记录 ${profile.clues.length} 条待探索线索/反馈</div>
    </div>
  `;

  $('#radarAvgBadge').textContent = `均阶 L${stats.avgZpdLevel}`;
  renderRadarSvg(profile.domains, stats.domainCounts);

  // Domain Progress Cards
  $('#domainCardsList').innerHTML = profile.domains
    .map((d, i) => {
      const color = DOMAIN_PALETTE[i % DOMAIN_PALETTE.length];
      const count = stats.domainCounts[d.name] || 0;
      const bars = [1, 2, 3, 4]
        .map(
          (lvl) =>
            `<span class="level-step-bar ${lvl <= d.levelNum ? 'filled' : ''}" style="${
              lvl <= d.levelNum ? `background:${color}` : ''
            }"></span>`
        )
        .join('');
      return `
        <div class="domain-progress-item">
          <div class="dpi-head">
            <span class="dpi-name">
              <i class="domain-dot" style="background:${color}; width:9px; height:9px;"></i>
              ${escapeHtml(d.name)}
              <span class="badge-mini">${count} 篇</span>
            </span>
            <div style="display:flex;align-items:center;gap:8px;">
              <div class="level-steps" title="当前等级 ${escapeHtml(d.level)}">${bars}</div>
              <span class="level-badge">${escapeHtml(d.level)}</span>
            </div>
          </div>
          <div class="dpi-suggestion">${escapeHtml(d.suggestion)}</div>
        </div>
      `;
    })
    .join('');

  // Populate domain filter options
  const domSelect = $('#logDomainFilter');
  const prevDom = domSelect.value;
  domSelect.innerHTML =
    `<option value="">全部领域</option>` +
    profile.domains.map((d) => `<option value="${escapeHtml(d.name)}">${escapeHtml(d.name)}</option>`).join('');
  domSelect.value = prevDom;

  renderLearningLogTable();
}

function renderRadarSvg(domains, domainCounts) {
  const wrap = $('#radarChartWrap');
  if (!domains.length) {
    wrap.innerHTML = `<div class="empty-state">暂无领域数据</div>`;
    return;
  }

  const width = 460;
  const height = 360;
  const cx = width / 2;
  const cy = height / 2 + 12;
  const maxR = 108;
  const n = domains.length;

  const pointAt = (idx, radius) => {
    const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / n;
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
  };

  // Concentric polygons L1..L4
  const rings = [1, 2, 3, 4]
    .map((lvl) => {
      const r = (lvl / 4) * maxR;
      const pts = domains.map((_, i) => pointAt(i, r).map((v) => v.toFixed(1)).join(',')).join(' ');
      const [lx, ly] = pointAt(0, r);
      return `
        <polygon points="${pts}" fill="none" stroke="var(--border-strong)" stroke-width="1" stroke-dasharray="${lvl === 4 ? '' : '3 3'}" />
        <text x="${lx + 6}" y="${ly + 4}" font-size="10" fill="var(--ink-muted)">L${lvl}</text>
      `;
    })
    .join('');

  // Axis spokes & short labels
  const axes = domains
    .map((d, i) => {
      const [x, y] = pointAt(i, maxR);
      const [lx, ly] = pointAt(i, maxR + 26);
      const shortName = d.name.split(/[、，（(]/)[0];
      const count = domainCounts[d.name] || 0;
      const anchor = Math.abs(lx - cx) < 12 ? 'middle' : lx > cx ? 'start' : 'end';
      const yOffset = Math.abs(lx - cx) < 12 ? -8 : 0;
      return `
        <line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="1" />
        <text x="${lx.toFixed(1)}" y="${(ly - 2 + yOffset).toFixed(1)}" text-anchor="${anchor}" font-size="12" font-weight="600" fill="var(--ink)">
          ${escapeHtml(shortName)}
        </text>
        <text x="${lx.toFixed(1)}" y="${(ly + 13 + yOffset).toFixed(1)}" text-anchor="${anchor}" font-size="10.5" fill="var(--ink-muted)">
          ${escapeHtml(d.level)} · ${count}篇
        </text>
      `;
    })
    .join('');

  // Data polygon
  const dataPoints = domains
    .map((d, i) => pointAt(i, (d.levelNum / 4) * maxR))
    .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
    .join(' ');

  const dots = domains
    .map((d, i) => {
      const [x, y] = pointAt(i, (d.levelNum / 4) * maxR);
      const color = DOMAIN_PALETTE[i % DOMAIN_PALETTE.length];
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5" fill="${color}" stroke="var(--surface)" stroke-width="2">
        <title>${escapeHtml(d.name)}：${escapeHtml(d.level)}</title>
      </circle>`;
    })
    .join('');

  wrap.innerHTML = `
    <svg class="radar-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="五大领域 ZPD 难度雷达图">
      ${rings}
      ${axes}
      <polygon points="${dataPoints}" fill="var(--accent-soft)" stroke="var(--accent)" stroke-width="2.2" />
      ${dots}
    </svg>
  `;
}

function renderLearningLogTable() {
  const logs = state.overview?.logs || [];
  const { search, domain, status } = state.logFilters;
  const q = search.trim().toLowerCase();

  const filtered = logs.filter((l) => {
    if (domain && l.domain !== domain) return false;
    if (status !== 'all' && getStatusCategory(l.status) !== status) return false;
    if (q) {
      const hay = `${l.date} ${l.domain} ${l.topic} ${l.relation} ${l.status}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const tbody = $('#learningLogTbody');
  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-state">没有符合筛选条件的学习记录</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map((l) => {
      const color = getDomainColor(l.domain);
      return `
        <tr>
          <td style="white-space:nowrap;color:var(--ink-secondary);">${escapeHtml(l.date)}</td>
          <td>
            <span class="domain-dot-label">
              <i class="domain-dot" style="background:${color}"></i>
              <span>${escapeHtml(l.domain)}</span>
            </span>
          </td>
          <td>
            <div class="table-concepts">
              ${l.concepts.map((c) => `<span class="mini-concept">${escapeHtml(c)}</span>`).join('')}
            </div>
          </td>
          <td><span class="level-badge">${escapeHtml(l.level)}</span></td>
          <td style="color:var(--ink-secondary);font-size:12.8px;">${escapeHtml(l.relation)}</td>
          <td>${renderStatusBadge(l.status)}</td>
          <td class="text-right">
            <button class="pill-btn accent" data-open-slug="${escapeHtml(l.slug)}">阅读 / 答题</button>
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

// ---------------- VIEW 3: Knowledge Connection Graph ----------------

function renderKnowledgeGraph() {
  const ov = state.overview;
  if (!ov) return;

  // Sync filter dropdown
  const sel = $('#graphDomainSelect');
  const curVal = sel.value;
  sel.innerHTML =
    `<option value="">聚焦：全部领域</option>` +
    ov.profile.domains.map((d) => `<option value="${escapeHtml(d.name)}">${escapeHtml(d.name)}</option>`).join('');
  sel.value = curVal;

  const svg = $('#knowledgeSvg');
  const W = 1120;
  const H = 680;
  const cx = W / 2;
  const cy = H / 2;

  const domains = ov.profile.domains;
  const articles = ov.articles;
  const focusDomain = state.graphFilters.domain;

  const nodes = [];
  const edges = [];

  // 1. Place 5 Domain Hubs in an elliptical constellation
  const hubMap = new Map();
  domains.forEach((d, idx) => {
    const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / domains.length;
    const rx = 310;
    const ry = 205;
    const x = cx + rx * Math.cos(angle);
    const y = cy + ry * Math.sin(angle);
    const color = DOMAIN_PALETTE[idx % DOMAIN_PALETTE.length];
    const hub = {
      id: `hub-${idx}`,
      kind: 'hub',
      label: d.name.split(/[、，（(]/)[0],
      fullLabel: d.name,
      level: d.level,
      suggestion: d.suggestion,
      foundation: d.foundation,
      color,
      x,
      y,
      domain: d.name,
      angle,
    };
    hubMap.set(d.name, hub);
    nodes.push(hub);
  });

  // 2. Place Articles anchored near their Domain Hub (pulled slightly inward toward center for cross-domain flow)
  const articlesPerDomain = new Map();
  const articleNodes = [];

  articles.forEach((art, idx) => {
    const hub = hubMap.get(art.domain) || nodes[0];
    const list = articlesPerDomain.get(hub.id) || [];
    const localIdx = list.length;
    list.push(art);
    articlesPerDomain.set(hub.id, list);

    // Offset inward toward center & fan out as articles grow
    const dirToCenter = Math.atan2(cy - hub.y, cx - hub.x);
    const spread = (localIdx === 0 ? 0.18 : (localIdx - 0.5) * 0.52);
    const dist = 138 + (localIdx % 2) * 34;
    const ax = hub.x + Math.cos(dirToCenter + spread) * dist;
    const ay = hub.y + Math.sin(dirToCenter + spread) * dist;

    const rawShortTitle = art.title.split('——')[1]?.trim() || art.title;
    const shortTitle = rawShortTitle.length > 11 ? rawShortTitle.slice(0, 10) + '…' : rawShortTitle;

    const artNode = {
      id: `art-${art.slug}`,
      kind: 'article',
      label: shortTitle,
      fullLabel: art.title,
      slug: art.slug,
      date: art.date,
      status: art.status,
      level: art.level,
      excerpt: art.excerpt,
      connection: art.connection,
      concepts: art.concepts || [],
      domain: art.domain,
      color: hub.color,
      x: Math.max(120, Math.min(W - 120, ax)),
      y: Math.max(95, Math.min(H - 95, ay)),
      idx,
    };
    articleNodes.push(artNode);
    nodes.push(artNode);
    edges.push({ from: hub, to: artNode, kind: 'domain-article', color: hub.color });

    // 3. Core Concept Satellites fanned cleanly AWAY from the Domain Hub & center ZPD ring
    if (state.graphFilters.showConcepts && art.concepts?.length) {
      const conceptCount = Math.min(art.concepts.length, 5);
      art.concepts.slice(0, conceptCount).forEach((c, cIdx) => {
        const cAngle = dirToCenter + ((cIdx - (conceptCount - 1) / 2) * 0.68);
        const cDist = 92 + (cIdx % 2) * 18;
        let nx = artNode.x + Math.cos(cAngle) * cDist;
        let ny = artNode.y + Math.sin(cAngle) * cDist;
        // Geometric guard: never overlap the central ZPD compass ring (r=42)
        const distToCenter = Math.hypot(nx - cx, ny - cy);
        if (distToCenter < 96) {
          const pushAngle = Math.atan2(ny - cy, nx - cx) || cAngle;
          nx = cx + Math.cos(pushAngle) * 102;
          ny = cy + Math.sin(pushAngle) * 102;
        }
        const cNode = {
          id: `con-${art.slug}-${cIdx}`,
          kind: 'concept',
          label: c.replace(/[（(][^）)]+[）)]/g, '').trim(),
          fullLabel: c,
          articleSlug: art.slug,
          articleTitle: art.title,
          domain: art.domain,
          color: hub.color,
          x: Math.max(80, Math.min(W - 80, nx)),
          y: Math.max(60, Math.min(H - 60, ny)),
        };
        nodes.push(cNode);
        edges.push({ from: artNode, to: cNode, kind: 'article-concept', color: hub.color });
      });
    }
  });

  // Cross-article prior concept connections (grows automatically from Day 2 onward!)
  for (let i = 0; i < articleNodes.length; i++) {
    for (let j = i + 1; j < articleNodes.length; j++) {
      const a = articleNodes[i];
      const b = articleNodes[j];
      const rel = `${a.connection} ${b.connection}`;
      const sharesConcept = a.concepts.some((c) => rel.includes(c.split('（')[0])) ||
        b.concepts.some((c) => rel.includes(c.split('（')[0]));
      if (sharesConcept) {
        edges.push({ from: a, to: b, kind: 'cross-link', color: 'var(--accent)' });
      }
    }
  }

  // 4. Frontier / Unexplored Next Steps from profile.md (so Day 1 is already rich & actionable!)
  if (state.graphFilters.showFrontiers) {
    domains.forEach((d) => {
      const hub = hubMap.get(d.name);
      const rawTerms = d.suggestion
        .replace(/^优先探索/, '')
        .replace(/等.*$/, '')
        .split(/[、,，]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 2);

      rawTerms.forEach((term, tIdx) => {
        const outAngle = hub.angle + (tIdx === 0 ? -0.52 : 0.52);
        const fDist = 114;
        const fx = Math.max(90, Math.min(W - 90, hub.x + Math.cos(outAngle) * fDist));
        const fy = Math.max(55, Math.min(H - 55, hub.y + Math.sin(outAngle) * fDist));
        const fNode = {
          id: `front-${hub.id}-${tIdx}`,
          kind: 'frontier',
          label: term,
          fullLabel: term,
          domain: d.name,
          color: hub.color,
          x: fx,
          y: fy,
        };
        nodes.push(fNode);
        edges.push({ from: hub, to: fNode, kind: 'frontier', color: hub.color });
      });
    });
  }

  // Center subtle ZPD compass ring
  const centerDecor = `
    <circle cx="${cx}" cy="${cy}" r="42" fill="var(--surface-tint)" stroke="var(--border)" stroke-dasharray="4 4" />
    <text x="${cx}" y="${cy - 3}" text-anchor="middle" font-family="var(--font-serif)" font-size="14" font-weight="700" fill="var(--accent)">ZPD</text>
    <text x="${cx}" y="${cy + 14}" text-anchor="middle" font-size="10.5" fill="var(--ink-muted)">认知星图</text>
  `;

  // Render edges
  const edgesSvg = edges
    .map((e) => {
      const dimmed = focusDomain && e.from.domain !== focusDomain && e.to.domain !== focusDomain;
      const op = dimmed ? 0.12 : e.kind === 'frontier' ? 0.35 : e.kind === 'cross-link' ? 0.8 : 0.55;
      const dash = e.kind === 'frontier' ? '4 4' : e.kind === 'cross-link' ? '6 3' : '';
      const sw = e.kind === 'domain-article' || e.kind === 'cross-link' ? 2 : 1.3;
      return `<line x1="${e.from.x.toFixed(1)}" y1="${e.from.y.toFixed(1)}" x2="${e.to.x.toFixed(1)}" y2="${e.to.y.toFixed(1)}"
        stroke="${e.color}" stroke-opacity="${op}" stroke-width="${sw}" ${dash ? `stroke-dasharray="${dash}"` : ''} />`;
    })
    .join('');

  // Render nodes
  const nodesSvg = nodes
    .map((n) => {
      const dimmed = focusDomain && n.domain !== focusDomain;
      const opacity = dimmed ? 0.2 : 1;

      if (n.kind === 'hub') {
        return `
          <g class="graph-node" data-node-id="${escapeHtml(n.id)}" opacity="${opacity}">
            <circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="36" fill="${n.color}20" stroke="${n.color}" stroke-width="2.2" />
            <text x="${n.x.toFixed(1)}" y="${(n.y - 2).toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="700" fill="var(--ink)">${escapeHtml(n.label.slice(0, 6))}</text>
            <text x="${n.x.toFixed(1)}" y="${(n.y + 14).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="700" fill="${n.color}">${escapeHtml(n.level)}</text>
          </g>
        `;
      }

      if (n.kind === 'article') {
        return `
          <g class="graph-node" data-node-id="${escapeHtml(n.id)}" opacity="${opacity}">
            <circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="20" fill="${n.color}" stroke="var(--surface)" stroke-width="3" />
            <text x="${n.x.toFixed(1)}" y="${(n.y + 4).toFixed(1)}" text-anchor="middle" font-size="12" fill="#FCF9F2">★</text>
            <rect x="${(n.x - 74).toFixed(1)}" y="${(n.y + 24).toFixed(1)}" width="148" height="23" rx="11.5" fill="var(--surface-elevated)" stroke="${n.color}" stroke-opacity="0.45" />
            <text x="${n.x.toFixed(1)}" y="${(n.y + 39.5).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="600" fill="var(--ink)">${escapeHtml(n.label)}</text>
          </g>
        `;
      }

      if (n.kind === 'concept') {
        return `
          <g class="graph-node" data-node-id="${escapeHtml(n.id)}" opacity="${opacity}">
            <circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="7" fill="var(--sage)" stroke="var(--surface)" stroke-width="2" />
            <text x="${n.x.toFixed(1)}" y="${(n.y - 12).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="500" fill="var(--ink-secondary)">${escapeHtml(n.label)}</text>
          </g>
        `;
      }

      // frontier node
      return `
        <g class="graph-node" data-node-id="${escapeHtml(n.id)}" opacity="${opacity}">
          <circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="6" fill="var(--surface)" stroke="${n.color}" stroke-width="1.5" stroke-dasharray="2 2" />
          <text x="${n.x.toFixed(1)}" y="${(n.y + 18).toFixed(1)}" text-anchor="middle" font-size="10.5" fill="var(--ink-muted)">${escapeHtml(n.label)}</text>
        </g>
      `;
    })
    .join('');

  svg.innerHTML = centerDecor + edgesSvg + nodesSvg;

  const nodeIndex = new Map(nodes.map((n) => [n.id, n]));
  svg.querySelectorAll('.graph-node').forEach((g) => {
    g.addEventListener('click', () => {
      const node = nodeIndex.get(g.dataset.nodeId);
      if (node) renderGraphInspector(node);
    });
  });
}

function renderGraphInspector(node) {
  const panel = $('#graphInspector');

  if (node.kind === 'article') {
    panel.innerHTML = `
      <div class="masthead-pills">
        <span class="tag-soft" style="color:${node.color};background:${node.color}18;">已归档精读</span>
        <span class="level-badge">${escapeHtml(node.level)}</span>
        ${renderStatusBadge(node.status)}
      </div>
      <h3 style="margin:6px 0 10px;font-family:var(--font-serif);font-size:17px;line-height:1.45;">${escapeHtml(node.fullLabel)}</h3>
      <p style="font-size:12.5px;color:var(--ink-muted);margin:0 0 12px;">📅 ${escapeHtml(node.date)} · ${escapeHtml(node.domain)}</p>
      <p style="font-size:13.5px;color:var(--ink-secondary);line-height:1.65;margin:0 0 14px;">${escapeHtml(node.excerpt)}</p>
      <div style="margin-bottom:16px;">
        <div style="font-size:12px;font-weight:600;color:var(--ink-muted);margin-bottom:6px;">包含核心概念</div>
        <div class="concept-strip">${node.concepts.map((c) => `<span class="concept-chip">${escapeHtml(c)}</span>`).join('')}</div>
      </div>
      <button class="primary-btn" id="btnInspectorRead" style="width:100%;">进入精读与答题 →</button>
    `;
    $('#btnInspectorRead').addEventListener('click', async () => {
      await loadArticle(node.slug);
      switchView('reader');
    });
    return;
  }

  if (node.kind === 'hub') {
    const related = (state.overview?.articles || []).filter((a) => a.domain === node.fullLabel);
    panel.innerHTML = `
      <div class="masthead-pills">
        <span class="tag-soft" style="color:${node.color};background:${node.color}18;">五大探索领域</span>
        <span class="level-badge">${escapeHtml(node.level)}</span>
      </div>
      <h3 style="margin:6px 0 10px;font-family:var(--font-serif);font-size:17px;">${escapeHtml(node.fullLabel)}</h3>
      <p style="font-size:13px;color:var(--ink-secondary);line-height:1.6;margin:0 0 10px;"><strong>已有基础：</strong>${escapeHtml(node.foundation)}</p>
      <p style="font-size:13px;color:var(--ink-secondary);line-height:1.6;margin:0 0 16px;"><strong>下一步建议：</strong>${escapeHtml(node.suggestion)}</p>
      <div style="font-size:12px;font-weight:600;color:var(--ink-muted);margin-bottom:8px;">该领域已归档文章（${related.length}）</div>
      ${
        related.length
          ? related
              .map(
                (a) => `<button class="secondary-btn" data-jump-art="${escapeHtml(a.slug)}" style="width:100%;justify-content:flex-start;margin-bottom:8px;">📖 ${escapeHtml(a.title.slice(0, 22))}…</button>`
              )
              .join('')
          : `<p class="form-hint">该领域尚未点亮首篇文章，可以在画像中置顶想探索的线索。</p>`
      }
      <button class="pill-btn" id="btnHubToProfile" style="margin-top:8px;width:100%;justify-content:center;">校准该领域 ZPD 难度 →</button>
    `;
    panel.querySelectorAll('[data-jump-art]').forEach((b) => {
      b.addEventListener('click', async () => {
        await loadArticle(b.dataset.jumpArt);
        switchView('reader');
      });
    });
    $('#btnHubToProfile').addEventListener('click', () => switchView('profile'));
    return;
  }

  if (node.kind === 'concept') {
    panel.innerHTML = `
      <div class="masthead-pills">
        <span class="tag-soft" style="color:var(--sage);background:var(--sage-soft);">核心概念节点</span>
      </div>
      <h3 style="margin:6px 0 10px;font-family:var(--font-serif);font-size:18px;">${escapeHtml(node.fullLabel)}</h3>
      <p style="font-size:13.2px;color:var(--ink-secondary);line-height:1.65;margin:0 0 16px;">
        出自精读文章《${escapeHtml(node.articleTitle)}》，隶属「${escapeHtml(node.domain)}」。
      </p>
      <button class="primary-btn" id="btnConceptOpen" style="width:100%;margin-bottom:8px;">回看原文章节 →</button>
      ${IS_STATIC ? '' : '<button class="secondary-btn" id="btnConceptExtend" style="width:100%;">+ 基于此概念添加延伸线索</button>'}
    `;
    $('#btnConceptOpen').addEventListener('click', async () => {
      await loadArticle(node.articleSlug);
      switchView('reader');
    });
    $('#btnConceptExtend')?.addEventListener('click', async () => {
      await apiFetch('/api/profile/clues', {
        method: 'POST',
        body: JSON.stringify({
          type: '待探索线索',
          domain: node.domain,
          text: `希望围绕「${node.fullLabel}」做一次跨学科深化或二阶应用延伸`,
        }),
      });
      showToast(`已将「${node.fullLabel}」延伸方向写入 profile.md`);
      await loadOverview(true);
    });
    return;
  }

  // Frontier node
  panel.innerHTML = `
    <div class="masthead-pills">
      <span class="tag-soft">待点亮 ZPD 前沿</span>
    </div>
    <h3 style="margin:6px 0 10px;font-family:var(--font-serif);font-size:18px;">${escapeHtml(node.fullLabel)}</h3>
    <p style="font-size:13.2px;color:var(--ink-secondary);line-height:1.65;margin:0 0 16px;">
      这是你在 <code>profile.md</code> 中为「${escapeHtml(node.domain)}」预设的下一步探索方向，尚未生成专题精读。
    </p>
    ${
      IS_STATIC
        ? `<div class="static-mode-notice">在电脑端本地工作台打开时，可一键将该前沿方向加入 <code>profile.md</code> 优先排期。</div>`
        : `<button class="primary-btn" id="btnPrioritizeFrontier" style="width:100%;">✦ 加入「待探索线索」优先排期</button>`
    }
  `;
  $('#btnPrioritizeFrontier')?.addEventListener('click', async () => {
    await apiFetch('/api/profile/clues', {
      method: 'POST',
      body: JSON.stringify({
        type: '待探索线索',
        domain: node.domain,
        text: `优先想攻克「${node.fullLabel}」的底层机制与真实案例拆解`,
      }),
    });
    showToast(`已加入待探索线索，下次定时任务将优先响应！`);
    await loadOverview(true);
  });
}

// ---------------- VIEW 4: Profile & Clues Editor ----------------

function renderProfileEditor() {
  const profile = state.overview?.profile;
  if (!profile) return;

  // Populate domain select for clue form
  const clueDomSel = $('#clueDomain');
  const prev = clueDomSel.value;
  clueDomSel.innerHTML =
    `<option value="">不限领域 / 跨学科</option>` +
    profile.domains.map((d) => `<option value="${escapeHtml(d.name)}">${escapeHtml(d.name)}</option>`).join('');
  clueDomSel.value = prev;

  if (IS_STATIC) {
    const form = $('#addClueForm');
    if (form && !form.dataset.staticReplaced) {
      form.dataset.staticReplaced = '1';
      form.innerHTML = `<div class="static-mode-notice">当前为 GitHub Pages <strong>公网只读精读版</strong>。你可以在这里随时查看自己的认知画像、五大领域 ZPD 等级与待探索线索；如需修改并写回本地 <code>profile.md</code>，请在电脑端打开本地工作台操作。</div>`;
    }
  }

  // Render clues list
  $('#cluesCountBadge').textContent = profile.clues.length;
  const cluesEl = $('#cluesList');
  if (profile.clues.length === 0) {
    cluesEl.innerHTML = `<div class="empty-state" style="padding:20px 10px;">目前暂无记录。写下你最近好奇的主题，明天 08:30 就能读到为你定制的精读文章。</div>`;
  } else {
    cluesEl.innerHTML = profile.clues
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
          ${IS_STATIC ? '' : `<button class="icon-close" data-del-clue="${idx}" title="从 profile.md 移除">✕</button>`}
        </div>
      `
      )
      .join('');

    cluesEl.querySelectorAll('[data-del-clue]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const resp = await apiFetch(`/api/profile/clues/${btn.dataset.delClue}`, { method: 'DELETE' });
          showToast(formatGitSyncToast('已从 profile.md 移除该条目', resp.gitSync));
          await loadOverview(true);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  // Render 5 Domain Editors (or clean read-only cards in static mode)
  const editorsEl = $('#profileDomainEditors');
  editorsEl.innerHTML = profile.domains
    .map((d, i) => {
      const color = DOMAIN_PALETTE[i % DOMAIN_PALETTE.length];
      if (IS_STATIC) {
        return `
          <div class="domain-editor-card">
            <div class="dec-top">
              <span class="dpi-name">
                <i class="domain-dot" style="background:${color}; width:9px; height:9px;"></i>
                ${escapeHtml(d.name)}
              </span>
              <span class="level-badge">${escapeHtml(d.level)}</span>
            </div>
            <div class="dpi-suggestion">${escapeHtml(d.suggestion)}</div>
          </div>
        `;
      }
      return `
        <div class="domain-editor-card" data-domain-name="${escapeHtml(d.name)}">
          <div class="dec-top">
            <span class="dpi-name">
              <i class="domain-dot" style="background:${color}; width:9px; height:9px;"></i>
              ${escapeHtml(d.name)}
            </span>
            <div class="level-selector">
              ${['L1', 'L2', 'L3', 'L4']
                .map(
                  (lvl) =>
                    `<button type="button" class="level-opt ${d.level === lvl ? 'active' : ''}" data-lvl="${lvl}">${lvl}</button>`
                )
                .join('')}
            </div>
          </div>
          <div class="dec-edit-row">
            <input type="text" class="input-soft dec-suggestion-input" value="${escapeHtml(d.suggestion)}" />
            <button type="button" class="secondary-btn dec-save-btn" style="white-space:nowrap;">保存</button>
          </div>
        </div>
      `;
    })
    .join('');

  if (!IS_STATIC) editorsEl.querySelectorAll('.domain-editor-card').forEach((card) => {
    const domainName = card.dataset.domainName;
    let chosenLevel = card.querySelector('.level-opt.active')?.dataset.lvl || 'L2';

    card.querySelectorAll('.level-opt').forEach((opt) => {
      opt.addEventListener('click', () => {
        chosenLevel = opt.dataset.lvl;
        card.querySelectorAll('.level-opt').forEach((b) => b.classList.toggle('active', b === opt));
      });
    });

    card.querySelector('.dec-save-btn').addEventListener('click', async () => {
      const suggestion = card.querySelector('.dec-suggestion-input').value.trim();
      try {
        const resp = await apiFetch('/api/profile/domain', {
          method: 'POST',
          body: JSON.stringify({ domainName, level: chosenLevel, suggestion }),
        });
        showToast(formatGitSyncToast(`已更新「${domainName.split('、')[0]}」为 ${chosenLevel}`, resp.gitSync));
        await loadOverview(true);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  // Background & Level Standards Reference
  $('#profileBackgroundList').innerHTML = profile.background
    .map((b) => `<div class="kv-item"><strong>${escapeHtml(b.label)}：</strong>${renderInlineMarkdown(b.value)}</div>`)
    .join('');

  $('#profileLevelsList').innerHTML = profile.levels
    .map(
      (l) =>
        `<div class="level-scale-item"><strong>${escapeHtml(l.code)}（${escapeHtml(l.title)}）：</strong>${renderInlineMarkdown(l.description)}</div>`
    )
    .join('');
}

// ---------------- Event Wiring ----------------

function bindGlobalEvents() {
  // Main view tabs
  $$('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  // Git sync modal & actions
  $('#btnGitSync').addEventListener('click', async () => {
    $('#gitErrorBanner').hidden = true;
    $('#gitModal').hidden = false;
    await loadGitStatus();
  });

  const closeGitModal = () => {
    $('#gitModal').hidden = true;
  };
  $('#btnCloseGitModal').addEventListener('click', closeGitModal);
  $('#gitModal').addEventListener('click', (e) => {
    if (e.target === $('#gitModal')) closeGitModal();
  });

  $('#btnRefreshGitStatus').addEventListener('click', async () => {
    $('#gitErrorBanner').hidden = true;
    await loadGitStatus();
    showToast('已刷新 Git 状态');
  });

  $('#btnSaveGitRemote').addEventListener('click', async () => {
    const url = $('#gitRemoteInput').value.trim();
    const errBox = $('#gitErrorBanner');
    errBox.hidden = true;
    try {
      const resp = await apiFetch('/api/git/remote', {
        method: 'POST',
        body: JSON.stringify({ url }),
      });
      state.gitStatus = resp.status;
      renderGitHeaderBadge(resp.status);
      renderGitModalContent(resp.status);
      showToast('已绑定远程仓库地址！点击下方按钮即可推送');
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    }
  });

  $('#gitAutoSyncToggle').addEventListener('change', async (e) => {
    const enabled = e.target.checked;
    try {
      await apiFetch('/api/preferences', {
        method: 'POST',
        body: JSON.stringify({ autoGitSync: enabled }),
      });
      showToast(enabled ? '已开启写回后自动 Git 同步' : '已切换为手动触发 Git 同步');
      await loadGitStatus();
    } catch (err) {
      showToast(err.message, 'error');
    }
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
      if (resp.status) {
        state.gitStatus = resp.status;
        renderGitHeaderBadge(resp.status);
        renderGitModalContent(resp.status);
      }
      if (resp.pushed) {
        showToast(resp.committed ? '已提交改动并成功推送到远程仓库！' : '远程仓库已是最新，无需重复推送');
      } else if (resp.needRemote) {
        showToast(resp.committed ? '已在本地创建提交！请绑定远程仓库地址后再推送' : '请先在上方绑定远程仓库地址');
      } else if (resp.pushError) {
        errBox.textContent = resp.pushError;
        errBox.hidden = false;
        showToast('本地已提交，但远程推送未成功，请查看弹窗提示', 'error');
      }
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = '⬆ 一键提交并推送到 Git';
    }
  });

  // Sync refresh button
  $('#btnRefresh').addEventListener('click', async () => {
    try {
      await loadOverview(true);
      showToast('已重新同步本地 Markdown 知识库');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Theme switcher
  $('#btnTheme').addEventListener('click', () => {
    applyTheme(THEMES[(state.themeIndex + 1) % THEMES.length].id);
    savePreferences();
  });

  // Book TOC sub-outline toggle
  $('#btnToggleSubToc')?.addEventListener('click', () => {
    state.expandActiveSubToc = !state.expandActiveSubToc;
    updateSubTocToggleLabel();
    renderArticleSidebar();
  });

  $('#sidebarSearch').addEventListener('input', renderArticleSidebar);

  // Reader layout toggles (mobile closes opposite drawer automatically)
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

  $('#drawerBackdrop')?.addEventListener('click', () => {
    state.hideSidebar = true;
    state.hideQuiz = true;
    updateReaderLayoutClasses();
  });

  $('#btnCloseQuiz').addEventListener('click', () => {
    state.hideQuiz = true;
    updateReaderLayoutClasses();
  });

  $('#btnFocusMode').addEventListener('click', () => {
    const enteringFocus = !(state.hideSidebar && state.hideQuiz);
    state.hideSidebar = enteringFocus;
    state.hideQuiz = enteringFocus;
    updateReaderLayoutClasses();
  });

  // Font size controls
  $('#btnFontDown').addEventListener('click', () => {
    applyFontIndex(state.fontIndex - 1);
    savePreferences();
  });
  $('#btnFontUp').addEventListener('click', () => {
    applyFontIndex(state.fontIndex + 1);
    savePreferences();
  });

  $('#btnAddNoteQuick').addEventListener('click', () => {
    const box = $('#readerNotesBox');
    if (box) {
      box.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => $('#noteInput')?.focus(), 250);
    }
  });

  // Scroll progress
  $('#readerScroll').addEventListener('scroll', updateScrollProgress, { passive: true });

  // Text selection -> floating quote button
  document.addEventListener('mouseup', () => {
    const btn = $('#selectionQuoteBtn');
    const sel = window.getSelection();
    const prose = $('#articleProse');
    if (!sel || sel.isCollapsed || !prose || !prose.contains(sel.anchorNode)) {
      btn.hidden = true;
      return;
    }
    const text = sel.toString().trim();
    if (text.length < 4 || text.length > 260) {
      btn.hidden = true;
      return;
    }
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    btn.style.left = `${Math.max(12, Math.min(window.innerWidth - 130, rect.left + rect.width / 2 - 55))}px`;
    btn.style.top = `${Math.max(66, rect.top - 40)}px`;
    btn.dataset.quote = text;
    btn.hidden = false;
  });

  $('#selectionQuoteBtn').addEventListener('click', () => {
    const btn = $('#selectionQuoteBtn');
    state.selectedQuote = btn.dataset.quote || '';
    btn.hidden = true;
    window.getSelection()?.removeAllRanges();
    const preview = $('#activeQuotePreview');
    if (preview) {
      preview.textContent = `“${state.selectedQuote}”`;
      preview.hidden = false;
      $('#btnClearQuote').hidden = false;
      $('#readerNotesBox').scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => $('#noteInput')?.focus(), 250);
    }
  });

  // Dashboard filters
  $('#btnGoLatest').addEventListener('click', () => switchView('reader'));
  $('#btnJumpProfile').addEventListener('click', () => switchView('profile'));
  $('#logSearchInput').addEventListener('input', (e) => {
    state.logFilters.search = e.target.value;
    renderLearningLogTable();
  });
  $('#logDomainFilter').addEventListener('change', (e) => {
    state.logFilters.domain = e.target.value;
    renderLearningLogTable();
  });
  $$('#logStatusFilter .filter-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.logFilters.status = chip.dataset.status;
      $$('#logStatusFilter .filter-chip').forEach((c) => c.classList.toggle('active', c === chip));
      renderLearningLogTable();
    });
  });

  // Knowledge Graph controls
  $('#graphDomainSelect').addEventListener('change', (e) => {
    state.graphFilters.domain = e.target.value;
    renderKnowledgeGraph();
  });
  $('#toggleConcepts').addEventListener('change', (e) => {
    state.graphFilters.showConcepts = e.target.checked;
    renderKnowledgeGraph();
  });
  $('#toggleFrontiers').addEventListener('change', (e) => {
    state.graphFilters.showFrontiers = e.target.checked;
    renderKnowledgeGraph();
  });

  // Add Clue Form
  $('#addClueForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('#clueText').value.trim();
    if (!text) {
      showToast('请先写下线索或反馈内容', 'error');
      return;
    }
    try {
      const resp = await apiFetch('/api/profile/clues', {
        method: 'POST',
        body: JSON.stringify({
          type: $('#clueType').value,
          domain: $('#clueDomain').value,
          text,
        }),
      });
      $('#clueText').value = '';
      showToast(formatGitSyncToast('已写入 profile.md，次日定时任务将自动读取', resp.gitSync));
      await loadOverview(true);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Modal controls
  const closeModal = () => {
    $('#promptModal').hidden = true;
  };
  $('#btnCloseModal').addEventListener('click', closeModal);
  $('#btnCloseModalFooter').addEventListener('click', closeModal);
  $('#promptModal').addEventListener('click', (e) => {
    if (e.target === $('#promptModal')) closeModal();
  });
  $('#btnCopyPromptAgain').addEventListener('click', async () => {
    const val = $('#promptPreviewArea').value;
    try {
      await navigator.clipboard.writeText(val);
      showToast('已重新复制到剪贴板！');
    } catch {
      $('#promptPreviewArea').select();
      document.execCommand('copy');
      showToast('已复制到剪贴板！');
    }
  });
}

// ---------------- Boot ----------------

window.addEventListener('DOMContentLoaded', async () => {
  if (IS_STATIC) {
    document.body.classList.add('static-mode');
    const badge = $('#staticModeBadge');
    if (badge) badge.hidden = false;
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
    console.error(err);
    showToast(`初始化失败：${err.message}`, 'error');
  }
});
