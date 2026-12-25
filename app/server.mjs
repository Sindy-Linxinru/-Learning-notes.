import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT_DIR = path.resolve(__dirname, '..');
const ARTICLES_DIR = path.join(ROOT_DIR, 'articles');
const PROFILE_PATH = path.join(ROOT_DIR, 'profile.md');
const LOG_PATH = path.join(ROOT_DIR, 'learning-log.md');
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const STATE_PATH = path.join(DATA_DIR, 'state.json');
const MISTAKES_JSON_PATH = path.join(__dirname, 'kaogong-mistakes.json');
const MISTAKES_MD_PATH = path.join(ROOT_DIR, 'notes', '考公常识', '错题本.md');
const REVIEW_INTERVALS = [1, 3, 7, 15];
const KAOGONG_MODULES = [
  { key: '法律常识', keywords: ['法律', '行政法', '宪法', '民法', '刑法', '诉讼', '处罚', '强制', '合同', '侵权', '法治', '立法', '司法', '执法', '物权', '婚姻', '继承', '劳动法', '公务员法'] },
  { key: '政治理论与时政', keywords: ['政治', '时政', '二十大', '三中全会', '全会', '思想', '马克思', '哲学', '辩证', '唯物', '治理', '政策', '两会', '政府工作报告', '党建', '新质生产力', '理论'] },
  { key: '经济与申论素材', keywords: ['经济', '宏观', '货币', '财政', '通胀', 'GDP', 'CPI', 'PPI', '利率', '汇率', '供给', '需求', '申论', '规范词', '公文', '产业', '消费', '税收', '金融'] },
  { key: '言语与逻辑', keywords: ['言语', '逻辑', '推理', '削弱', '加强', '前提', '假设', '类比', '实词', '成语辨析', '语病', '主旨', '意图'] },
  { key: '文史科技与地理', keywords: ['文史', '历史', '文化', '古诗', '古文', '文学', '朝代', '科技', '物理', '化学', '生物', '航天', '地理', '气候', '地形', '非遗', '节气', '天文', '医学'] },
];

function classifyKaogongModule(item = {}) {
  if (item.module && KAOGONG_MODULES.some((m) => m.key === item.module)) {
    return item.module;
  }
  const primaryText = `${item.tag || ''} ${item.articleTitle || ''}`;
  for (const m of KAOGONG_MODULES) {
    if (m.keywords.some((kw) => primaryText.includes(kw))) return m.key;
  }
  const fallbackText = `${item.prompt || ''} ${item.explanation || ''}`;
  for (const m of KAOGONG_MODULES) {
    if (m.keywords.some((kw) => fallbackText.includes(kw))) return m.key;
  }
  return '综合常识';
}

const PORT = Number(process.env.PORT || 3456);
const HOST = '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
};

// ---------------- State Persistence ----------------

async function ensureDataDir() {
  await fs.mkdir(DATA_DIR, { recursive: true });
}

async function readState() {
  await ensureDataDir();
  try {
    const raw = await fs.readFile(STATE_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    return {
      articles: parsed.articles || {},
      preferences: {
        autoGitSync: false,
        ...(parsed.preferences || {}),
      },
    };
  } catch {
    return { articles: {}, preferences: { autoGitSync: false } };
  }
}

async function writeState(state) {
  await ensureDataDir();
  await fs.writeFile(STATE_PATH, JSON.stringify(state, null, 2), 'utf-8');
}

// ---------------- Kaogong Mistake Bank & Obsidian Sync ----------------

function getLocalDateStr(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function summarizeMistakeBank(rawItems = []) {
  const today = getLocalDateStr(0);
  const items = rawItems.map((it) => ({
    ...it,
    module: classifyKaogongModule(it),
  }));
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

async function readMistakeItems() {
  try {
    const raw = await fs.readFile(MISTAKES_JSON_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.items) ? parsed.items : [];
  } catch {
    return [];
  }
}

async function renderMistakesObsidianMd(rawItems = []) {
  const bank = summarizeMistakeBank(rawItems);
  const items = bank.items;
  const today = bank.today;
  const active = items
    .filter((it) => it.status !== 'mastered')
    .sort((a, b) => (a.nextReviewDate || '').localeCompare(b.nextReviewDate || ''));
  const mastered = items
    .filter((it) => it.status === 'mastered')
    .sort((a, b) => (b.lastReviewedAt || b.addedAt || '').localeCompare(a.lastReviewedAt || a.addedAt || ''));
  const dueCount = bank.stats.dueToday;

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
    `> 当前进度：待复习 **${dueCount}** 题 · 未掌握 **${active.length}** 题 · 已掌握 **${mastered.length}** 题（累计收录 ${items.length} 题，整体掌握率 ${bank.stats.masteryRate}%）`,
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
    for (const opt of it.options || []) {
      out.push(`- **${opt.key}.** ${opt.text}`);
    }
    out.push('');
    if (it.note) {
      out.push(`- **我的易错提醒**：${it.note}`);
      out.push('');
    }
    out.push('> [!tip]- 点击展开答案与解析（先回忆再点开）');
    out.push(`> **正确答案**：**${it.correctOption || '见解析'}**`);
    for (const expLine of String(it.explanation || '').split(/\r?\n/)) {
      out.push(`> ${expLine}`);
    }
    out.push('');
    return out.join('\n');
  };

  lines.push('## 🔁 待复习与巩固');
  lines.push('');
  if (active.length === 0) {
    lines.push('*目前暂无未掌握的考公错题。在网页工作台做完「考公常识」检验题后，答错的题目会自动收录到这里。*');
    lines.push('');
  } else {
    active.forEach((it, i) => lines.push(formatEntry(it, i)));
  }

  lines.push('## ✅ 已掌握归档');
  lines.push('');
  if (mastered.length === 0) {
    lines.push('*暂无已掌握归档题目。*');
    lines.push('');
  } else {
    mastered.forEach((it, i) => lines.push(formatEntry(it, i)));
  }

  await fs.mkdir(path.dirname(MISTAKES_MD_PATH), { recursive: true });
  await fs.writeFile(MISTAKES_MD_PATH, lines.join('\n'), 'utf-8');
}

async function saveMistakeItems(items) {
  const payload = {
    updatedAt: new Date().toISOString(),
    intervals: REVIEW_INTERVALS,
    items,
  };
  await fs.writeFile(MISTAKES_JSON_PATH, JSON.stringify(payload, null, 2), 'utf-8');
  await renderMistakesObsidianMd(items);
  return summarizeMistakeBank(items);
}

async function recordKaogongMistakes(records = []) {
  const items = await readMistakeItems();
  const byId = new Map(items.map((it) => [it.id, it]));
  const today = getLocalDateStr(0);
  const tomorrow = getLocalDateStr(REVIEW_INTERVALS[0]);
  const detailCache = new Map();
  let added = 0;
  let updated = 0;

  for (const rec of records) {
    const slug = path.basename(String(rec.slug || '')).replace(/\.md$/i, '');
    const qIndex = Number(rec.qIndex);
    if (!slug || !qIndex) continue;

    let detail = detailCache.get(slug);
    if (!detail) {
      try {
        detail = await getArticleDetail(slug);
        detailCache.set(slug, detail);
      } catch {
        continue;
      }
    }
    if (detail.domain !== '考公常识') continue;

    const q = (detail.quiz?.questions || []).find((item) => item.index === qIndex);
    if (!q) continue;

    const id = `${slug}#q${qIndex}`;
    const existing = byId.get(id);
    const userChoice = String(rec.userChoice || '').trim().toUpperCase();

    if (existing) {
      existing.prompt = q.prompt;
      existing.options = q.options || [];
      existing.correctOption = q.correctOption || existing.correctOption;
      existing.explanation = q.explanation || existing.explanation;
      existing.tag = q.tag || existing.tag;
      if (rec.isWrong !== false) {
        existing.wrongCount = (existing.wrongCount || 0) + 1;
        if (userChoice) existing.lastWrongChoice = userChoice;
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
      updated++;
    } else {
      const nextItem = {
        id,
        slug,
        articleTitle: detail.title,
        articleDate: detail.date,
        domain: detail.domain,
        module: classifyKaogongModule({ tag: q.tag, articleTitle: detail.title, prompt: q.prompt, explanation: q.explanation }),
        qIndex,
        tag: q.tag || '',
        prompt: q.prompt,
        options: q.options || [],
        correctOption: q.correctOption || '',
        explanation: q.explanation || '',
        lastWrongChoice: userChoice,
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
      items.unshift(nextItem);
      byId.set(id, nextItem);
      added++;
    }
  }

  const bank = await saveMistakeItems(items);
  return { added, updated, bank };
}

async function reviewKaogongMistake(id, { result, chosenOption = '', note } = {}) {
  const items = await readMistakeItems();
  const item = items.find((it) => it.id === id);
  if (!item) return null;

  const today = getLocalDateStr(0);
  if (note !== undefined) item.note = String(note).trim();

  if (result === 'correct') {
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
  } else if (result === 'wrong') {
    item.reviewCount = (item.reviewCount || 0) + 1;
    item.wrongCount = (item.wrongCount || 0) + 1;
    item.streak = 0;
    item.stage = 0;
    item.status = 'active';
    item.lastReviewedAt = today;
    if (chosenOption) item.lastWrongChoice = String(chosenOption).toUpperCase();
    item.nextReviewDate = getLocalDateStr(REVIEW_INTERVALS[0]);
  } else if (result === 'mastered') {
    item.status = 'mastered';
    item.stage = REVIEW_INTERVALS.length;
    item.lastReviewedAt = today;
    item.nextReviewDate = null;
  } else if (result === 'reset') {
    item.status = 'active';
    item.stage = 0;
    item.streak = 0;
    item.nextReviewDate = today;
  }

  item.updatedAt = new Date().toISOString();
  const bank = await saveMistakeItems(items);
  return { item, bank };
}

async function deleteKaogongMistake(id) {
  const items = await readMistakeItems();
  const next = items.filter((it) => it.id !== id);
  if (next.length === items.length) return null;
  return await saveMistakeItems(next);
}

// ---------------- Markdown Parsers ----------------

function cleanCell(str = '') {
  return str.trim().replace(/\s+/g, ' ');
}

function parseProfileMarkdown(raw) {
  const lines = raw.split(/\r?\n/);

  // Parse section 1: 基础背景与学习风格
  const background = [];
  const sec1Match = raw.match(/##\s*1\.\s*[^\r\n]+([\s\S]*?)(?=\r?\n##\s*2\.|\s*$)/);
  if (sec1Match) {
    const bullets = sec1Match[1].match(/^-\s+.+$/gm) || [];
    for (const b of bullets) {
      const m = b.match(/^-\s+\*\*(.+?)\*\*[：:]\s*(.+)$/);
      if (m) {
        background.push({ label: m[1].trim(), value: m[2].trim() });
      } else {
        background.push({ label: '说明', value: b.replace(/^-\s+/, '').trim() });
      }
    }
  }

  // Parse section 2: 难度分级标准
  const levels = [];
  const sec2Match = raw.match(/##\s*2\.\s*[^\r\n]+([\s\S]*?)(?=\r?\n##\s*3\.|\s*$)/);
  if (sec2Match) {
    const bullets = sec2Match[1].match(/^-\s+.+$/gm) || [];
    for (const b of bullets) {
      const m = b.match(/^-\s+\*\*(L\d)（([^）]+)）\*\*[：:]\s*(.+)$/);
      if (m) {
        levels.push({ code: m[1], title: m[2], description: m[3].trim() });
      }
    }
  }

  // Parse section 3: 五大探索领域表格
  const domains = [];
  const sec3Match = raw.match(/##\s*3\.\s*[^\r\n]+([\s\S]*?)(?=\r?\n##\s*4\.|\s*$)/);
  if (sec3Match) {
    const tableLines = sec3Match[1]
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith('|') && l.endsWith('|'));
    // Skip header and separator rows
    for (let i = 2; i < tableLines.length; i++) {
      const cells = tableLines[i]
        .slice(1, -1)
        .split('|')
        .map((c) => cleanCell(c));
      if (cells.length >= 4) {
        const levelNum = Number((cells[1].match(/L(\d)/i) || [])[1] || 2);
        domains.push({
          name: cells[0],
          level: cells[1],
          levelNum,
          foundation: cells[2],
          suggestion: cells[3],
        });
      }
    }
  }

  // Parse section 5: 近期掌握反馈与待探索线索
  const clues = [];
  const sec5Match = raw.match(/##\s*5\.\s*[^\r\n]+([\s\S]*)$/);
  if (sec5Match) {
    const secLines = sec5Match[1].split(/\r?\n/);
    for (const line of secLines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('- ')) continue;
      const body = trimmed.slice(2).trim();
      // Ignore initial empty placeholder
      if (/^\*（尚无答题记录/.test(body) || /^\*\(尚无/.test(body)) continue;
      // Optional structured tags: [类型] [日期] [领域] 内容
      let type = '待探索线索';
      let date = '';
      let domain = '';
      let text = body;
      const tagMatch = body.match(/^【([^】]+)】\s*(.*)$/);
      if (tagMatch) {
        type = tagMatch[1].trim();
        text = tagMatch[2].trim();
      }
      const dateMatch = text.match(/^(\d{4}-\d{2}-\d{2})\s*[|｜]\s*(.*)$/);
      if (dateMatch) {
        date = dateMatch[1];
        text = dateMatch[2].trim();
      }
      const domainMatch = text.match(/^\[([^\]]+)\]\s*(.*)$/);
      if (domainMatch) {
        domain = domainMatch[1].trim();
        text = domainMatch[2].trim();
      }
      clues.push({ raw: body, type, date, domain, text });
    }
  }

  return {
    background,
    levels,
    domains,
    clues,
    lineCount: lines.length,
    raw,
  };
}

function parseLearningLogMarkdown(raw) {
  const entries = [];
  const lines = raw.split(/\r?\n/);
  const tableLines = lines
    .map((l, idx) => ({ text: l.trim(), lineIndex: idx }))
    .filter((l) => l.text.startsWith('|') && l.text.endsWith('|'));

  for (let i = 2; i < tableLines.length; i++) {
    const cells = tableLines[i].text
      .slice(1, -1)
      .split('|')
      .map((c) => cleanCell(c));
    if (cells.length < 7) continue;

    const linkMatch = cells[6].match(/\[([^\]]+)\]\(([^)]+)\)/);
    const filename = linkMatch ? path.basename(linkMatch[2]) : cells[6];
    const slug = filename.replace(/\.md$/i, '');
    const concepts = cells[2]
      .split(/[、,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const levelMatch = cells[3].match(/L(\d)/i);

    entries.push({
      date: cells[0],
      domain: cells[1],
      topic: cells[2],
      concepts,
      level: cells[3],
      levelNum: levelMatch ? Number(levelMatch[1]) : 2,
      relation: cells[4],
      status: cells[5],
      linkText: linkMatch ? linkMatch[1] : cells[6],
      linkHref: linkMatch ? linkMatch[2] : '',
      filename,
      slug,
      lineIndex: tableLines[i].lineIndex,
    });
  }
  return entries;
}

function slugifyHeading(text) {
  return text
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, '')
    .replace(/[^\p{L}\p{N}\u4e00-\u9fff]+/gu, '-')
    .replace(/^-+|-+$/g, '') || 'section';
}

function parseCorrectOptions(expText = '') {
  const lineMatch = expText.match(
    /(?:\*\*参考答案\*\*|参考答案|\*\*正确答案\*\*|正确答案|\*\*参考结论\*\*)[：:]\s*([^\r\n]+)/i
  );
  if (!lineMatch) return [];
  const head = lineMatch[1]
    .replace(/\*\*/g, '')
    .replace(/^(?:选|选择|应选|答案为?)\s*/, '')
    .split(/[（(。；;—–-]/)[0]
    .trim();
  if (!/^[A-F](?:[\s、,，/+&和与]*[A-F])*$/i.test(head)) return [];
  return [...new Set(head.toUpperCase().match(/[A-F]/g) || [])].sort();
}

function parseArticleMarkdown(filename, raw) {
  const slug = filename.replace(/\.md$/i, '');
  const lines = raw.split(/\r?\n/);

  // Title from first H1
  let title = slug;
  let titleLineIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^#\s+(.+)$/);
    if (m) {
      title = m[1].trim();
      titleLineIdx = i;
      break;
    }
  }

  // Metadata bullets at top before first ---
  const meta = {
    date: (slug.match(/^(\d{4}-\d{2}-\d{2})/) || [])[1] || '',
    domain: '',
    level: 'L2',
    readTime: '',
    connection: '',
  };

  let bodyStartIdx = titleLineIdx + 1;
  for (let i = titleLineIdx + 1; i < Math.min(lines.length, 25); i++) {
    const line = lines[i].trim();
    if (line === '---') {
      bodyStartIdx = i + 1;
      break;
    }
    const m = line.match(/^-\s+\*\*(.+?)\*\*[：:]\s*(.+)$/);
    if (m) {
      const key = m[1].trim();
      const val = m[2].trim();
      if (key.includes('日期')) meta.date = val;
      else if (key.includes('领域')) meta.domain = val;
      else if (key.includes('难度')) meta.level = val;
      else if (key.includes('阅读') || key.includes('时长')) meta.readTime = val;
      else if (key.includes('连接') || key.includes('关联')) meta.connection = val;
    }
  }

  // Locate Quiz section (## 六、核心原理检验 or similar)
  let quizHeadingIdx = -1;
  for (let i = bodyStartIdx; i < lines.length; i++) {
    if (/^##\s+.*(核心原理检验|原理检验|检验题|自测|检验)/.test(lines[i].trim())) {
      quizHeadingIdx = i;
      break;
    }
  }

  // Content before quiz (trimming trailing ---)
  let bodyEndIdx = quizHeadingIdx !== -1 ? quizHeadingIdx : lines.length;
  while (bodyEndIdx > bodyStartIdx && (lines[bodyEndIdx - 1].trim() === '' || lines[bodyEndIdx - 1].trim() === '---')) {
    bodyEndIdx--;
  }
  const bodyMarkdown = lines.slice(bodyStartIdx, bodyEndIdx).join('\n').trim();

  // Extract TOC headings from bodyMarkdown
  const toc = [];
  const usedIds = new Map();
  for (const line of bodyMarkdown.split(/\r?\n/)) {
    const m = line.match(/^(##|###)\s+(.+)$/);
    if (m) {
      const depth = m[1].length;
      const text = m[2].trim().replace(/\*\*/g, '');
      const baseId = slugifyHeading(text);
      const count = usedIds.get(baseId) || 0;
      usedIds.set(baseId, count + 1);
      const id = count === 0 ? baseId : `${baseId}-${count}`;
      toc.push({ depth, text, id });
    }
  }

  // Extract excerpt (first substantial prose paragraph)
  let excerpt = '';
  for (const block of bodyMarkdown.split(/\r?\n\r?\n/)) {
    const t = block.trim();
    if (!t || t.startsWith('#') || t.startsWith('>') || t.startsWith('-') || t.startsWith('---')) continue;
    excerpt = t.replace(/\*\*/g, '').replace(/`([^`]+)`/g, '$1').replace(/\s+/g, ' ');
    if (excerpt.length > 140) excerpt = excerpt.slice(0, 140) + '…';
    break;
  }

  // Parse Quiz questions & optional hidden <details class="quiz-answer-key"> answer explanations
  let quizTitle = '核心原理检验';
  let quizIntro = '';
  const quizQuestions = [];
  if (quizHeadingIdx !== -1) {
    quizTitle = lines[quizHeadingIdx].replace(/^##\s+/, '').trim();
    const quizRawBlock = lines.slice(quizHeadingIdx + 1).join('\n');

    // Extract hidden answer key block if present
    const answerMap = new Map();
    let cleanQuizBlock = quizRawBlock;
    const detailsMatch = quizRawBlock.match(/<details[^>]*>[\s\S]*?<\/details>/i);
    if (detailsMatch) {
      cleanQuizBlock = quizRawBlock.replace(detailsMatch[0], '').trim();
      const innerAnswerText = detailsMatch[0]
        .replace(/<details[^>]*>/i, '')
        .replace(/<\/details>/i, '')
        .replace(/<summary[^>]*>[\s\S]*?<\/summary>/i, '')
        .trim();

      let curAnsIdx = null;
      let curAnsLines = [];
      const flushAns = () => {
        if (curAnsIdx === null) return;
        const expText = curAnsLines.join('\n').trim();
        const correctOptions = parseCorrectOptions(expText);
        answerMap.set(curAnsIdx, {
          correctOption: correctOptions.length ? correctOptions.join('') : null,
          correctOptions,
          explanation: expText,
        });
      };

      for (const aLine of innerAnswerText.split(/\r?\n/)) {
        const m = aLine.match(/^(\d+)\.\s+(.+)$/);
        if (m) {
          flushAns();
          curAnsIdx = Number(m[1]);
          curAnsLines = [m[2].trim()];
        } else if (curAnsIdx !== null) {
          curAnsLines.push(aLine);
        }
      }
      flushAns();
    }

    const quizLines = cleanQuizBlock.split(/\r?\n/);

    // Strip trailing interactive tip blockquote if present
    const filteredQuizLines = [];
    for (const l of quizLines) {
      if (/^>\s*💬/.test(l.trim()) || /^>\s*\*\*互动提示\*\*/.test(l.trim())) break;
      filteredQuizLines.push(l);
    }

    let currentQ = null;
    const introLines = [];
    for (const line of filteredQuizLines) {
      const qMatch = line.match(/^(\d+)\.\s+(.+)$/);
      if (qMatch) {
        if (currentQ) quizQuestions.push(currentQ);
        let promptRest = qMatch[2].trim();
        let tag = '';
        const tagMatch = promptRest.match(/^\*\*【([^】]+)】\*\*\s*(.*)$/);
        if (tagMatch) {
          tag = tagMatch[1].trim();
          promptRest = tagMatch[2].trim();
        }
        const idx = Number(qMatch[1]);
        const ansInfo = answerMap.get(idx) || { correctOption: null, correctOptions: [], explanation: '' };
        const isMultiHint = /多选|不定项|多项/.test(`${tag} ${promptRest}`);
        currentQ = {
          index: idx,
          tag,
          prompt: promptRest,
          options: [],
          correctOption: ansInfo.correctOption,
          correctOptions: ansInfo.correctOptions || (ansInfo.correctOption ? [ansInfo.correctOption] : []),
          isMultiple: (ansInfo.correctOptions?.length || 0) > 1 || isMultiHint,
          explanation: ansInfo.explanation,
          raw: line,
        };
        continue;
      }

      if (currentQ) {
        const optMatch = line.match(/^\s*[-*]\s+\*\*([A-Z])[.、:：]?\*\*\s*(.+)$/) ||
          line.match(/^\s*[-*]\s+([A-Z])[.、:：]\s*(.+)$/);
        if (optMatch) {
          currentQ.options.push({
            key: optMatch[1].toUpperCase(),
            text: optMatch[2].trim(),
          });
          currentQ.raw += '\n' + line;
        } else if (line.trim()) {
          currentQ.prompt += '\n' + line.trim();
          currentQ.raw += '\n' + line;
        }
      } else if (line.trim()) {
        introLines.push(line.trim());
      }
    }
    if (currentQ) quizQuestions.push(currentQ);
    quizIntro = introLines.join('\n');
  }

  // Word count (Chinese chars + English words)
  const cnChars = (bodyMarkdown.match(/[\u4e00-\u9fff]/g) || []).length;
  const enWords = (bodyMarkdown.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
  const wordCount = cnChars + enWords;

  return {
    slug,
    filename,
    title,
    date: meta.date,
    domain: meta.domain,
    level: meta.level,
    levelCode: (meta.level.match(/L\d/i) || ['L2'])[0].toUpperCase(),
    readTime: meta.readTime || `约 ${Math.max(3, Math.round(wordCount / 320))} 分钟`,
    connection: meta.connection,
    excerpt,
    wordCount,
    toc,
    bodyMarkdown,
    quiz: {
      title: quizTitle,
      intro: quizIntro,
      questions: quizQuestions,
    },
    rawMarkdown: raw,
  };
}

// ---------------- Safe Markdown Writers ----------------

async function updateLearningLogStatus({ slug, filename, date, statusText }) {
  const raw = await fs.readFile(LOG_PATH, 'utf-8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/);
  let updated = false;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) continue;
    if (trimmed.includes('---')) continue;
    const cells = trimmed.slice(1, -1).split('|');
    if (cells.length < 7) continue;

    const linkCell = cells[6];
    const dateCell = cells[0].trim();
    const matchesSlug =
      (slug && linkCell.includes(slug)) ||
      (filename && linkCell.includes(filename)) ||
      (!slug && !filename && date && dateCell === date);

    if (matchesSlug) {
      cells[5] = ` ${statusText.replace(/\|/g, '｜').trim()} `;
      lines[i] = '|' + cells.join('|') + '|';
      updated = true;
      break;
    }
  }

  if (updated) {
    await fs.writeFile(LOG_PATH, lines.join(eol), 'utf-8');
  }
  return updated;
}

async function updateProfileDomain({ domainName, level, suggestion }) {
  const raw = await fs.readFile(PROFILE_PATH, 'utf-8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/);
  let updated = false;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) continue;
    if (trimmed.includes('---')) continue;
    const cells = trimmed.slice(1, -1).split('|');
    if (cells.length < 4) continue;

    if (cells[0].trim() === domainName.trim()) {
      if (level && /^L[1-4]$/i.test(level.trim())) {
        cells[1] = ` ${level.trim().toUpperCase()} `;
      }
      if (typeof suggestion === 'string' && suggestion.trim()) {
        cells[3] = ` ${suggestion.replace(/\|/g, '｜').trim()} `;
      }
      lines[i] = '|' + cells.join('|') + '|';
      updated = true;
      break;
    }
  }

  if (updated) {
    await fs.writeFile(PROFILE_PATH, lines.join(eol), 'utf-8');
  }
  return updated;
}

async function updateProfileCluesList(transformFn) {
  const raw = await fs.readFile(PROFILE_PATH, 'utf-8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const headingRegex = /^##\s*5\.\s*[^\r\n]+$/m;
  const match = raw.match(headingRegex);
  if (!match) {
    throw new Error('profile.md 中未找到「## 5. 近期掌握反馈与待探索线索」章节');
  }

  const headingEnd = match.index + match[0].length;
  const before = raw.slice(0, headingEnd);
  const after = raw.slice(headingEnd);

  const existingBullets = after
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('- '))
    .map((l) => l.slice(2).trim())
    .filter((b) => !/^\*（尚无答题记录/.test(b) && !/^\*\(尚无/.test(b));

  const nextBullets = transformFn(existingBullets);
  const sectionBody =
    nextBullets.length > 0
      ? nextBullets.map((b) => `- ${b}`).join(eol)
      : '- *（尚无答题记录，等待首篇文章完成后持续积累）*';

  const nextRaw = `${before}${eol}${sectionBody}${eol}`;
  await fs.writeFile(PROFILE_PATH, nextRaw, 'utf-8');
  return nextBullets;
}

// ---------------- Data Aggregation ----------------

function computeStreakDays(dates) {
  const uniqueDates = [...new Set(dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort().reverse();
  if (uniqueDates.length === 0) return 0;
  let streak = 1;
  for (let i = 1; i < uniqueDates.length; i++) {
    const prev = new Date(uniqueDates[i - 1] + 'T00:00:00Z');
    const curr = new Date(uniqueDates[i] + 'T00:00:00Z');
    const diffDays = Math.round((prev - curr) / (1000 * 60 * 60 * 24));
    if (diffDays === 1) streak++;
    else break;
  }
  return streak;
}

function matchDomainCanonical(rawDomain, canonicalDomains) {
  if (!rawDomain) return canonicalDomains[0]?.name || '';
  const exact = canonicalDomains.find((d) => d.name === rawDomain);
  if (exact) return exact.name;
  const partial = canonicalDomains.find(
    (d) => rawDomain.includes(d.name) || d.name.includes(rawDomain.split(/[（(]/)[0].trim())
  );
  return partial ? partial.name : rawDomain;
}

async function buildOverview() {
  const [profileRaw, logRaw, state, mistakeItems] = await Promise.all([
    fs.readFile(PROFILE_PATH, 'utf-8').catch(() => ''),
    fs.readFile(LOG_PATH, 'utf-8').catch(() => ''),
    readState(),
    readMistakeItems(),
  ]);

  const profile = parseProfileMarkdown(profileRaw);
  const logs = parseLearningLogMarkdown(logRaw);
  const logBySlug = new Map(logs.map((l) => [l.slug, l]));

  let filenames = [];
  try {
    filenames = (await fs.readdir(ARTICLES_DIR)).filter((f) => f.endsWith('.md')).sort().reverse();
  } catch {
    filenames = [];
  }

  const articles = [];
  for (const filename of filenames) {
    const fullPath = path.join(ARTICLES_DIR, filename);
    const raw = await fs.readFile(fullPath, 'utf-8');
    const parsed = parseArticleMarkdown(filename, raw);
    const logEntry = logBySlug.get(parsed.slug) || null;
    const userState = state.articles[parsed.slug] || null;
    const canonicalDomain = matchDomainCanonical(logEntry?.domain || parsed.domain, profile.domains);

    const statusText = logEntry?.status || userState?.masteryStatus || '待作答';
    const answeredCount = userState?.answers
      ? Object.values(userState.answers).filter((v) => typeof v === 'string' && v.trim().length > 0).length
      : 0;

    articles.push({
      slug: parsed.slug,
      filename: parsed.filename,
      title: parsed.title,
      date: parsed.date || logEntry?.date || '',
      domain: canonicalDomain,
      domainDisplay: parsed.domain || canonicalDomain,
      level: parsed.levelCode,
      levelFull: parsed.level,
      readTime: parsed.readTime,
      connection: logEntry?.relation || parsed.connection,
      concepts: logEntry?.concepts || [],
      topic: logEntry?.topic || parsed.title,
      status: statusText,
      excerpt: parsed.excerpt,
      wordCount: parsed.wordCount,
      quizCount: parsed.quiz.questions.length,
      answeredCount,
      notesCount: userState?.notes?.length || 0,
      readingProgress: userState?.readingProgress || 0,
    });
  }

  const completedQuizzes = articles.filter(
    (a) => a.status && !a.status.includes('待作答') && !a.status.includes('未作答')
  ).length;
  const masteredCount = articles.filter((a) => /3\/3|已掌握|精通/.test(a.status)).length;
  const avgZpdLevel =
    profile.domains.length > 0
      ? Number(
          (profile.domains.reduce((sum, d) => sum + d.levelNum, 0) / profile.domains.length).toFixed(1)
        )
      : 2.0;

  const domainCounts = {};
  for (const d of profile.domains) domainCounts[d.name] = 0;
  for (const a of articles) {
    domainCounts[a.domain] = (domainCounts[a.domain] || 0) + 1;
  }

  return {
    workspaceName: path.basename(ROOT_DIR),
    generatedAt: new Date().toISOString(),
    profile,
    logs,
    articles,
    mistakes: summarizeMistakeBank(mistakeItems),
    preferences: state.preferences || {},
    stats: {
      totalArticles: articles.length,
      completedQuizzes,
      masteredCount,
      streakDays: computeStreakDays(articles.map((a) => a.date)),
      avgZpdLevel,
      domainCounts,
      latestSlug: articles[0]?.slug || null,
    },
  };
}

async function getArticleDetail(slug) {
  const safeSlug = path.basename(slug).replace(/\.md$/i, '');
  const filename = `${safeSlug}.md`;
  const fullPath = path.join(ARTICLES_DIR, filename);

  const [raw, profileRaw, logRaw, state] = await Promise.all([
    fs.readFile(fullPath, 'utf-8'),
    fs.readFile(PROFILE_PATH, 'utf-8').catch(() => ''),
    fs.readFile(LOG_PATH, 'utf-8').catch(() => ''),
    readState(),
  ]);

  const parsed = parseArticleMarkdown(filename, raw);
  const profile = parseProfileMarkdown(profileRaw);
  const logs = parseLearningLogMarkdown(logRaw);
  const logEntry = logs.find((l) => l.slug === safeSlug) || null;
  const canonicalDomain = matchDomainCanonical(logEntry?.domain || parsed.domain, profile.domains);
  const userState = state.articles[safeSlug] || {
    answers: {},
    choices: {},
    notes: [],
    reflection: '',
    masteryStatus: logEntry?.status || '待作答',
    readingProgress: 0,
    updatedAt: null,
  };

  return {
    ...parsed,
    domain: canonicalDomain,
    domainDisplay: parsed.domain || canonicalDomain,
    concepts: logEntry?.concepts || [],
    status: logEntry?.status || userState.masteryStatus || '待作答',
    logEntry,
    userState,
  };
}

// ---------------- Git Sync Service ----------------

async function runGit(args, timeoutMs = 25000) {
  const { stdout, stderr } = await execFileAsync(
    'git',
    ['-c', 'core.quotepath=false', ...args],
    {
      cwd: ROOT_DIR,
      timeout: timeoutMs,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C.UTF-8' },
    }
  );
  return { stdout: (stdout || '').trim(), stderr: (stderr || '').trim() };
}

function formatLocalTimestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function getGitStatus() {
  const state = await readState();
  const autoSync = state.preferences?.autoGitSync === true;

  try {
    await fs.access(path.join(ROOT_DIR, '.git'));
  } catch {
    return {
      initialized: false,
      branch: 'main',
      remoteUrl: '',
      hasChanges: false,
      changedFiles: [],
      ahead: 0,
      behind: 0,
      lastCommit: null,
      autoSync,
    };
  }

  let branch = 'main';
  try {
    const b = await runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
    if (b.stdout && b.stdout !== 'HEAD') branch = b.stdout;
  } catch {
    // Unborn HEAD (no commits yet)
    try {
      const sym = await runGit(['symbolic-ref', '--short', 'HEAD']);
      if (sym.stdout) branch = sym.stdout;
    } catch {}
  }

  let remoteUrl = '';
  try {
    const r = await runGit(['remote', 'get-url', 'origin']);
    remoteUrl = r.stdout;
  } catch {}

  const changedFiles = [];
  try {
    const st = await runGit(['status', '--porcelain=v1']);
    if (st.stdout) {
      for (const line of st.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const code = line.slice(0, 2).trim() || 'M';
        const file = line.slice(3).trim().replace(/^"|"$/g, '');
        changedFiles.push({ code, file });
      }
    }
  } catch {}

  let lastCommit = null;
  try {
    const log = await runGit(['log', '-1', '--format=%h%x1f%s%x1f%ci']);
    if (log.stdout) {
      const [hash, message, date] = log.stdout.split('\x1f');
      lastCommit = { hash, message, date: (date || '').slice(0, 19) };
    }
  } catch {}

  let ahead = 0;
  let behind = 0;
  if (lastCommit) {
    try {
      const rev = await runGit(['rev-list', '--left-right', '--count', '@{u}...HEAD']);
      const parts = rev.stdout.split(/\s+/).map(Number);
      if (parts.length === 2 && !Number.isNaN(parts[0]) && !Number.isNaN(parts[1])) {
        behind = parts[0];
        ahead = parts[1];
      }
    } catch {
      // Upstream not pushed yet
      if (remoteUrl) ahead = 1;
    }
  }

  return {
    initialized: true,
    branch,
    remoteUrl,
    hasChanges: changedFiles.length > 0,
    changedFiles,
    ahead,
    behind,
    lastCommit,
    autoSync,
  };
}

async function setGitRemote(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url) throw new Error('远程仓库地址不能为空');
  if (!/^(https?:\/\/\S+|git@[\w.-]+:\S+|ssh:\/\/\S+)$/i.test(url)) {
    throw new Error('请输入有效的 HTTPS 或 SSH Git 仓库地址（例如 https://github.com/user/repo.git）');
  }

  // Ensure repo exists
  try {
    await fs.access(path.join(ROOT_DIR, '.git'));
  } catch {
    await runGit(['init', '-b', 'main']);
  }

  let hasOrigin = false;
  try {
    await runGit(['remote', 'get-url', 'origin']);
    hasOrigin = true;
  } catch {}

  if (hasOrigin) {
    await runGit(['remote', 'set-url', 'origin', url]);
  } else {
    await runGit(['remote', 'add', 'origin', url]);
  }
  return await getGitStatus();
}

async function syncGit({ reason = '', customMessage = '' } = {}) {
  const before = await getGitStatus();
  if (!before.initialized) {
    await runGit(['init', '-b', 'main']);
  }

  await runGit(['add', '-A']);

  let committed = false;
  let commitMessage = '';
  const staged = await runGit(['status', '--porcelain=v1']);

  if (staged.stdout) {
    commitMessage =
      (customMessage || '').trim() ||
      (reason ? `${reason} (${formatLocalTimestamp()})` : `sync: 每日认知拓展同步 (${formatLocalTimestamp()})`);
    await runGit(['commit', '-m', commitMessage]);
    committed = true;
  }

  const afterCommit = await getGitStatus();
  let pulled = false;
  let pushed = false;
  let pushError = '';

  if (!afterCommit.remoteUrl) {
    return {
      ok: true,
      committed,
      pulled: false,
      pushed: false,
      needRemote: true,
      commitMessage,
      pushError: '',
      status: afterCommit,
    };
  }

  const branchName = afterCommit.branch || 'main';
  try {
    await runGit(['pull', '--rebase', 'origin', branchName], 30000);
    pulled = true;
  } catch (err) {
    try {
      await runGit(['rebase', '--abort']);
    } catch {}
    const detail = (err.stderr || err.message || '').trim();
    pushError = `拉取云端更新失败：${detail || '请检查网络或是否存在文件冲突'}`;
  }

  const afterPull = await getGitStatus();
  if (!pushError && (committed || afterPull.ahead > 0)) {
    try {
      await runGit(['push', '-u', 'origin', branchName], 30000);
      pushed = true;
    } catch (err) {
      const detail = (err.stderr || err.message || '').trim();
      if (/Authentication|Permission denied|could not read Username|403|401/i.test(detail)) {
        pushError = '远程推送鉴权失败：请确认本机已配置 Git 凭据 / SSH Key 或 Personal Access Token';
      } else if (/non-fast-forward|fetch first|rejected/i.test(detail)) {
        pushError = '远程仓库已有新提交，请先在终端执行 git pull --rebase origin main 后再同步';
      } else {
        pushError = detail || '推送失败，请检查网络连接与仓库权限';
      }
    }
  } else if (!pushError) {
    pushed = true; // Already up-to-date
  }

  const finalStatus = await getGitStatus();
  return {
    ok: !pushError,
    committed,
    pulled,
    pushed,
    needRemote: false,
    commitMessage,
    pushError,
    status: finalStatus,
  };
}

async function maybeAutoSyncGit(reason) {
  const state = await readState();
  if (state.preferences?.autoGitSync !== true) {
    return { skipped: true };
  }
  try {
    return await syncGit({ reason });
  } catch (err) {
    return { ok: false, pushError: err.message || '自动 Git 同步失败' };
  }
}

// ---------------- HTTP Helpers ----------------

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function parseJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf-8');
  if (!raw.trim()) return {};
  return JSON.parse(raw);
}

async function serveStatic(res, reqPath) {
  let cleanPath = decodeURIComponent(reqPath.split('?')[0]);
  if (cleanPath === '/' || cleanPath === '') cleanPath = '/index.html';
  const target = path.resolve(PUBLIC_DIR, '.' + cleanPath);
  if (!target.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  try {
    const content = await fs.readFile(target);
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  }
}

// ---------------- Server Router ----------------

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${HOST}:${PORT}`);
    const pathname = urlObj.pathname;
    const method = req.method || 'GET';

    // Health check
    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, workspace: ROOT_DIR, port: PORT });
    }

    // Overview
    if (method === 'GET' && pathname === '/api/overview') {
      const overview = await buildOverview();
      return sendJson(res, 200, overview);
    }

    // Article detail
    const articleMatch = pathname.match(/^\/api\/articles\/([^/]+)$/);
    if (method === 'GET' && articleMatch) {
      try {
        const detail = await getArticleDetail(decodeURIComponent(articleMatch[1]));
        return sendJson(res, 200, detail);
      } catch {
        return sendJson(res, 404, { error: '未找到对应文章' });
      }
    }

    // Git status & sync endpoints
    if (method === 'GET' && pathname === '/api/git/status') {
      const gitStatus = await getGitStatus();
      return sendJson(res, 200, gitStatus);
    }

    if (method === 'POST' && pathname === '/api/git/remote') {
      const body = await parseJsonBody(req);
      const gitStatus = await setGitRemote(body.url);
      return sendJson(res, 200, { ok: true, status: gitStatus });
    }

    if (method === 'POST' && pathname === '/api/git/sync') {
      const body = await parseJsonBody(req);
      const result = await syncGit({ customMessage: body.message || '' });
      return sendJson(res, result.ok ? 200 : 207, result);
    }

    // Save article answers / notes / progress
    const stateMatch = pathname.match(/^\/api\/articles\/([^/]+)\/state$/);
    if (method === 'POST' && stateMatch) {
      const slug = path.basename(decodeURIComponent(stateMatch[1])).replace(/\.md$/i, '');
      const body = await parseJsonBody(req);
      const state = await readState();
      const prev = state.articles[slug] || { answers: {}, choices: {}, notes: [], reflection: '' };
      state.articles[slug] = {
        ...prev,
        ...(body.answers !== undefined ? { answers: body.answers } : {}),
        ...(body.choices !== undefined ? { choices: body.choices } : {}),
        ...(body.graded !== undefined ? { graded: body.graded } : {}),
        ...(body.selfChecks !== undefined ? { selfChecks: body.selfChecks } : {}),
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
        ...(body.reflection !== undefined ? { reflection: body.reflection } : {}),
        ...(body.readingProgress !== undefined ? { readingProgress: body.readingProgress } : {}),
        updatedAt: new Date().toISOString(),
      };
      await writeState(state);
      return sendJson(res, 200, { ok: true, userState: state.articles[slug] });
    }

    // Sync mastery score & feedback back to learning-log.md & profile.md
    const masteryMatch = pathname.match(/^\/api\/articles\/([^/]+)\/mastery$/);
    if (method === 'POST' && masteryMatch) {
      const slug = path.basename(decodeURIComponent(masteryMatch[1])).replace(/\.md$/i, '');
      const body = await parseJsonBody(req);
      const detail = await getArticleDetail(slug);
      const statusText = (body.statusText || '').trim();
      if (!statusText) {
        return sendJson(res, 400, { error: '请填写掌握度状态' });
      }

      const logUpdated = await updateLearningLogStatus({
        slug,
        filename: `${slug}.md`,
        date: detail.date,
        statusText,
      });

      let profileUpdated = false;
      if (body.newDomainLevel && /^L[1-4]$/i.test(body.newDomainLevel)) {
        profileUpdated = await updateProfileDomain({
          domainName: detail.domain,
          level: body.newDomainLevel,
        });
      }

      const todayStr = new Date().toISOString().slice(0, 10);
      if (body.syncToProfile !== false && (body.summaryNote || body.difficultyFeedback)) {
        const parts = [];
        if (body.difficultyFeedback) parts.push(`体感难度：${body.difficultyFeedback}`);
        if (body.summaryNote) parts.push(body.summaryNote.trim());
        const bullet = `【答题反馈】${detail.date || todayStr} | [${detail.domain}]《${detail.title.split('——')[0].trim()}》掌握度：${statusText}；${parts.join('；')}`;
        await updateProfileCluesList((list) => [...list, bullet]);
        profileUpdated = true;
      }

      const state = await readState();
      const prev = state.articles[slug] || { answers: {}, choices: {}, notes: [] };
      state.articles[slug] = {
        ...prev,
        masteryStatus: statusText,
        reflection: body.summaryNote ?? prev.reflection ?? '',
        difficultyFeedback: body.difficultyFeedback ?? prev.difficultyFeedback ?? '',
        updatedAt: new Date().toISOString(),
      };
      await writeState(state);
      const gitSync = await maybeAutoSyncGit(`sync: 更新《${detail.title.split('——')[0].trim()}》掌握度与台账`);

      return sendJson(res, 200, {
        ok: true,
        logUpdated,
        profileUpdated,
        statusText,
        gitSync,
      });
    }

    // Update domain level / next exploration suggestion in profile.md
    if (method === 'POST' && pathname === '/api/profile/domain') {
      const body = await parseJsonBody(req);
      if (!body.domainName) return sendJson(res, 400, { error: '缺少领域名称' });
      const updated = await updateProfileDomain({
        domainName: body.domainName,
        level: body.level,
        suggestion: body.suggestion,
      });
      if (!updated) return sendJson(res, 404, { error: '未在 profile.md 中匹配到该领域' });
      const gitSync = await maybeAutoSyncGit(`sync: 校准领域「${body.domainName}」ZPD 难度与方向`);
      return sendJson(res, 200, { ok: true, gitSync });
    }

    // Add clue / feedback to profile.md section 5
    if (method === 'POST' && pathname === '/api/profile/clues') {
      const body = await parseJsonBody(req);
      const text = (body.text || '').trim();
      if (!text) return sendJson(res, 400, { error: '内容不能为空' });
      const type = (body.type || '待探索线索').trim();
      const domain = (body.domain || '').trim();
      const dateStr = new Date().toISOString().slice(0, 10);
      const domainPart = domain ? `[${domain}] ` : '';
      const bullet = `【${type}】${dateStr} | ${domainPart}${text}`;
      const list = await updateProfileCluesList((existing) => [...existing, bullet]);
      const gitSync = await maybeAutoSyncGit(`sync: 新增${type}`);
      return sendJson(res, 200, { ok: true, count: list.length, gitSync });
    }

    // Delete clue by index from profile.md section 5
    const clueDelMatch = pathname.match(/^\/api\/profile\/clues\/(\d+)$/);
    if (method === 'DELETE' && clueDelMatch) {
      const idx = Number(clueDelMatch[1]);
      await updateProfileCluesList((existing) => existing.filter((_, i) => i !== idx));
      const gitSync = await maybeAutoSyncGit('sync: 整理待探索线索列表');
      return sendJson(res, 200, { ok: true, gitSync });
    }

    // Kaogong Mistake Bank endpoints
    if (method === 'GET' && pathname === '/api/mistakes') {
      const items = await readMistakeItems();
      return sendJson(res, 200, summarizeMistakeBank(items));
    }

    if (method === 'POST' && pathname === '/api/mistakes/record') {
      const body = await parseJsonBody(req);
      const list = Array.isArray(body.items) ? body.items : [body];
      const resData = await recordKaogongMistakes(list);
      return sendJson(res, 200, { ok: true, ...resData });
    }

    const mistakeReviewMatch = pathname.match(/^\/api\/mistakes\/([^/]+)\/review$/);
    if (method === 'POST' && mistakeReviewMatch) {
      const id = decodeURIComponent(mistakeReviewMatch[1]);
      const body = await parseJsonBody(req);
      const updated = await reviewKaogongMistake(id, body);
      if (!updated) return sendJson(res, 404, { error: '未找到该错题记录' });
      return sendJson(res, 200, { ok: true, ...updated });
    }

    const mistakeDelMatch = pathname.match(/^\/api\/mistakes\/([^/]+)$/);
    if (method === 'DELETE' && mistakeDelMatch) {
      const id = decodeURIComponent(mistakeDelMatch[1]);
      const bank = await deleteKaogongMistake(id);
      if (!bank) return sendJson(res, 404, { error: '未找到该错题记录' });
      return sendJson(res, 200, { ok: true, bank });
    }

    // Save UI preferences (theme, font size, etc.)
    if (method === 'POST' && pathname === '/api/preferences') {
      const body = await parseJsonBody(req);
      const state = await readState();
      state.preferences = { ...(state.preferences || {}), ...body };
      await writeState(state);
      return sendJson(res, 200, { ok: true, preferences: state.preferences });
    }

    // Static assets
    if (method === 'GET') {
      return await serveStatic(res, pathname);
    }

    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
  } catch (err) {
    console.error('[Server Error]', err);
    sendJson(res, 500, { error: err.message || '服务器内部错误' });
  }
});

export { buildOverview, getArticleDetail };

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  server.listen(PORT, HOST, () => {
    console.log(`\n  每日认知拓展 · ZPD 精读工作台已启动`);
    console.log(`  访问地址: http://${HOST}:${PORT}`);
    console.log(`  数据目录: ${ROOT_DIR}\n`);
  });
}
