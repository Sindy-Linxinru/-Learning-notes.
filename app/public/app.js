/* ==========================================================================
   每日认知拓展 · ZPD 精读本（极简双视图版）
   ========================================================================== */

const IS_STATIC =
  document.querySelector('meta[name="app-mode"]')?.getAttribute('content') === 'static';
const LOCAL_STORAGE_KEY = 'zpd_online_reader_state_v1';
const isMobileViewport = () => window.innerWidth <= 920;

const DOMAIN_PALETTE = ['#B55033', '#396A57', '#3B587D', '#7D537E', '#AE7927'];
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
  activeView: 'reader', // 'reader' | 'archive'
  themeIndex: 0,
  fontIndex: 1,
  hideSidebar: false,
  hideQuiz: false,
  expandActiveSubToc: true,
  tocGroupBy: 'topic', // 'topic' | 'date'
  collapsedVolumes: new Set(),
  saveTimer: null,
  logFilters: { search: '', domain: '' },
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

  if (data.preferences?.theme && !state._prefsLoaded) applyTheme(data.preferences.theme);
  if (typeof data.preferences?.fontIndex === 'number' && !state._prefsLoaded) applyFontIndex(data.preferences.fontIndex);
  state._prefsLoaded = true;

  renderArticleSidebar();
  renderArchiveView();
  loadGitStatus();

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

function renderArticleSidebar() {
  const articles = state.overview?.articles || [];
  const domains = state.overview?.profile?.domains || [];
  $('#articleCountBadge').textContent = articles.length;
  const query = ($('#sidebarSearch')?.value || '').trim().toLowerCase();

  const filtered = articles.filter((a) => {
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

  if (state.tocGroupBy === 'topic') {
    const volumeNames = domains.map((d) => d.name);
    for (const a of filtered) {
      if (a.domain && !volumeNames.includes(a.domain)) volumeNames.push(a.domain);
    }

    for (const volName of volumeNames) {
      const items = filtered.filter((a) => a.domain === volName);
      if (query && items.length === 0) continue;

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

  treeEl.innerHTML = htmlParts.join('') || `<div class="empty-state">无匹配章节</div>`;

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
        <span class="meta-sep">·</span>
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

function computeQuizScoreSummary(article) {
  const questions = article.quiz?.questions || [];
  const choices = article.userState?.choices || {};
  const selfChecks = article.userState?.selfChecks || {};
  let passed = 0;
  let evaluated = 0;
  const total = questions.length;

  for (const q of questions) {
    const qKey = String(q.index);
    if (q.correctOption) {
      evaluated++;
      if (choices[qKey]?.toUpperCase() === q.correctOption.toUpperCase()) passed++;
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
      const savedChoice = choices[qKey] || '';
      const savedAns = answers[qKey] || '';
      const selfMark = selfChecks[qKey] || '';

      let gradeBadgeHtml = '';
      let isMiss = false;
      if (isGraded) {
        if (q.correctOption) {
          if (savedChoice.toUpperCase() === q.correctOption.toUpperCase()) {
            gradeBadgeHtml = `<span class="quiz-grade-pill pass">✓ 正确</span>`;
          } else {
            isMiss = true;
            gradeBadgeHtml = `<span class="quiz-grade-pill miss">✗ 答案 ${escapeHtml(q.correctOption)}</span>`;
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

      const optionsHtml = q.options?.length
        ? `<div class="quiz-options">
            ${q.options
              .map((opt) => {
                const isSel = savedChoice === opt.key;
                let cls = isSel ? 'selected' : '';
                if (isGraded && q.correctOption) {
                  if (opt.key.toUpperCase() === q.correctOption.toUpperCase()) cls += ' correct';
                  else if (isSel) cls += ' wrong';
                }
                return `<button type="button" class="quiz-option-btn ${cls.trim()}" data-q="${qKey}" data-opt="${escapeHtml(opt.key)}">
                  <span class="opt-key">${escapeHtml(opt.key)}</span>
                  <span>${renderMarkdownWithMath(opt.text, false)}</span>
                </button>`;
              })
              .join('')}
          </div>`
        : '';

      const explanationHtml =
        isGraded && (q.explanation || q.correctOption)
          ? `<div class="quiz-explanation-box ${isMiss ? 'is-miss' : ''}">
              <div class="quiz-exp-title">参考解析</div>
              <div class="quiz-exp-content">${renderMarkdownWithMath(q.explanation || `**参考答案**：${q.correctOption}`, false)}</div>
              ${
                !q.correctOption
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

      return `
        <div class="quiz-card">
          <div class="quiz-card-head">
            <span class="quiz-num">${q.index}</span>
            ${q.tag ? `<span class="quiz-tag">${escapeHtml(q.tag)}</span>` : ''}
            ${gradeBadgeHtml}
          </div>
          <div class="quiz-prompt">${renderMarkdownWithMath(q.prompt, false)}</div>
          ${optionsHtml}
          <textarea class="textarea-soft quiz-answer-input" data-q="${qKey}" rows="2"
            placeholder="${q.options?.length ? '可选：写一句判断理由…' : '写下你的结论或思路…'}">${escapeHtml(savedAns)}</textarea>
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
  const diffPills = ['偏简单', '刚好在 ZPD', '偏难'];

  const localSyncHtml = IS_STATIC
    ? ''
    : `
      ${
        isGraded
          ? `<button type="button" class="secondary-btn" id="btnQuickWriteLog" style="width:100%;">
              ✓ 一键写入台账（${escapeHtml(shortStatusLabel(effectiveStatus))}）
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
          <button type="button" class="primary-btn" id="btnSyncMastery" style="width:100%;">保存并写回台账与画像</button>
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

  // Bind options
  wrap.querySelectorAll('.quiz-option-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const qKey = btn.dataset.q;
      if (!article.userState.choices) article.userState.choices = {};
      article.userState.choices[qKey] = btn.dataset.opt;
      if (article.userState.graded) renderQuizWorkbench(article);
      else {
        wrap.querySelectorAll(`.quiz-option-btn[data-q="${qKey}"]`).forEach((b) => {
          b.classList.toggle('selected', b.dataset.opt === btn.dataset.opt);
        });
      }
      scheduleSaveQuizDraft();
    });
  });

  // Bind instant grade toggle
  $('#btnToggleInstantGrade')?.addEventListener('click', () => {
    article.userState.graded = !article.userState.graded;
    renderQuizWorkbench(article);
    scheduleSaveQuizDraft();
    if (article.userState.graded) showToast('已批改并展开解析');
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
    try {
      await apiFetch(`/api/articles/${encodeURIComponent(article.slug)}/mastery`, {
        method: 'POST',
        body: JSON.stringify({
          statusText,
          summaryNote: $('#masterySummaryInput')?.value.trim() || '',
          difficultyFeedback: selectedDiff,
          newDomainLevel: $('#syncDomainLevel')?.value || '',
          syncToProfile: true,
        }),
      });
      showToast('已写入台账与画像');
      await loadOverview(true);
    } catch (err) {
      showToast(err.message, 'error');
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

// ---------------- VIEW 2: Unified Learning Archive ----------------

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
      <span class="stat-cell-label">平均 ZPD 难度</span>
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
  const prevClueDom = clueDomSel.value;
  clueDomSel.innerHTML =
    `<option value="">不限主题</option>` +
    profile.domains.map((d) => `<option value="${escapeHtml(d.name)}">${escapeHtml(d.name)}</option>`).join('');
  clueDomSel.value = prevClueDom;

  if (IS_STATIC) {
    const form = $('#addClueForm');
    if (form && !form.dataset.staticDone) {
      form.dataset.staticDone = '1';
      form.innerHTML = `<div class="static-mode-notice">当前为公网只读版；如需添加待探索线索或调整难度，请在本地工作台操作。</div>`;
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
    try {
      await apiFetch('/api/profile/clues', {
        method: 'POST',
        body: JSON.stringify({
          type: '待探索线索',
          domain: $('#clueDomain').value,
          text,
        }),
      });
      $('#clueText').value = '';
      showToast('已写入 profile.md');
      await loadOverview(true);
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
      if (resp.pushed) showToast(resp.committed ? '已提交并推送到 GitHub！' : '远程已是最新');
      else if (resp.pushError) {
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
    showToast(`加载失败：${err.message}`, 'error');
  }
});
