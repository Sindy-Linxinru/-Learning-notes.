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
const NOTES_DIR = path.join(ROOT_DIR, 'notes');
const ASSETS_DIR = path.join(ROOT_DIR, 'assets');
const PROFILE_PATH = path.join(ROOT_DIR, 'profile.md');
const LOG_PATH = path.join(ROOT_DIR, 'learning-log.md');
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const STATE_PATH = path.join(DATA_DIR, 'state.json');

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
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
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
        autoGitSync: true,
        ...(parsed.preferences || {}),
      },
    };
  } catch {
    return { articles: {}, preferences: { autoGitSync: true } };
  }
}

async function writeState(state) {
  await ensureDataDir();
  await fs.writeFile(STATE_PATH, JSON.stringify(state, null, 2), 'utf-8');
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

  // Parse Quiz questions
  let quizTitle = '核心原理检验';
  let quizIntro = '';
  const quizQuestions = [];
  if (quizHeadingIdx !== -1) {
    quizTitle = lines[quizHeadingIdx].replace(/^##\s+/, '').trim();
    const quizLines = lines.slice(quizHeadingIdx + 1);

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
        currentQ = {
          index: Number(qMatch[1]),
          tag,
          prompt: promptRest,
          options: [],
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
      (date && dateCell === date);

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

// ---------------- Personal Notes Knowledge Base ----------------

function sanitizePathSegment(name = '') {
  return String(name)
    .trim()
    .replace(/[<>:"\\|?*\x00-\x1f]/g, '')
    .replace(/\.+$/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 80);
}

function normalizeRelPosix(relPath = '') {
  return String(relPath).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function resolveSafeNotePath(relPath) {
  const clean = normalizeRelPosix(relPath);
  if (!clean || clean.includes('..')) throw new Error('非法的笔记路径');
  const full = path.resolve(NOTES_DIR, clean);
  if (!full.startsWith(NOTES_DIR + path.sep) && full !== NOTES_DIR) {
    throw new Error('非法的笔记路径');
  }
  return { clean, full };
}

function parseInlineArray(raw = '') {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const inner = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
  return inner
    .split(/[,，]/)
    .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);
}

function parseNoteMarkdown(relPath, raw, mtimeIso = '') {
  const cleanId = normalizeRelPosix(relPath);
  const parts = cleanId.split('/');
  const filename = parts[parts.length - 1];
  const folder = parts.length > 1 ? parts.slice(0, -1).join('/') : '未分类';

  let meta = {
    title: '',
    tags: [],
    linkedArticles: [],
    createdAt: '',
    updatedAt: '',
  };
  let body = raw;

  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (fmMatch) {
    const fmBlock = fmMatch[1];
    body = fmMatch[2];
    for (const line of fmBlock.split(/\r?\n/)) {
      const m = line.match(/^([A-Za-z0-9_]+)\s*:\s*(.*)$/);
      if (!m) continue;
      const key = m[1].trim();
      const val = m[2].trim();
      if (key === 'title') meta.title = val.replace(/^['"]|['"]$/g, '');
      else if (key === 'tags') meta.tags = parseInlineArray(val);
      else if (key === 'linkedArticles') meta.linkedArticles = parseInlineArray(val);
      else if (key === 'createdAt') meta.createdAt = val.replace(/^['"]|['"]$/g, '');
      else if (key === 'updatedAt') meta.updatedAt = val.replace(/^['"]|['"]$/g, '');
    }
  }

  if (!meta.title) {
    const h1 = body.match(/^#\s+(.+)$/m);
    meta.title = h1 ? h1[1].trim() : filename.replace(/\.md$/i, '');
  }

  const fallbackDate = (mtimeIso || new Date().toISOString()).slice(0, 10);
  if (!meta.createdAt) meta.createdAt = fallbackDate;
  if (!meta.updatedAt) meta.updatedAt = fallbackDate;

  const plainBody = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
    .replace(/[#>*`~\[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const excerpt = plainBody.length > 110 ? plainBody.slice(0, 110) + '…' : plainBody;
  const cnChars = (body.match(/[\u4e00-\u9fff]/g) || []).length;
  const enWords = (body.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;

  return {
    id: cleanId,
    folder,
    filename,
    title: meta.title,
    tags: meta.tags,
    linkedArticles: meta.linkedArticles,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    excerpt,
    wordCount: cnChars + enWords,
    searchText: `${meta.title} ${folder} ${meta.tags.join(' ')} ${plainBody.slice(0, 600)}`.toLowerCase(),
    body: body.replace(/^\r?\n/, ''),
  };
}

function serializeNoteMarkdown({ title, tags = [], linkedArticles = [], createdAt, updatedAt }, body = '') {
  const today = new Date().toISOString().slice(0, 10);
  const safeTitle = String(title || '未命名笔记').replace(/\r?\n/g, ' ').trim();
  const cleanTags = [...new Set((tags || []).map((t) => String(t).trim()).filter(Boolean))];
  const cleanLinks = [...new Set((linkedArticles || []).map((l) => String(l).trim()).filter(Boolean))];
  const lines = [
    '---',
    `title: ${safeTitle}`,
    `tags: [${cleanTags.join(', ')}]`,
    `linkedArticles: [${cleanLinks.join(', ')}]`,
    `createdAt: ${createdAt || today}`,
    `updatedAt: ${updatedAt || today}`,
    '---',
    '',
    String(body || '').replace(/^\r?\n/, ''),
  ];
  return lines.join('\n').replace(/\n*$/, '\n');
}

async function scanNotesLibrary() {
  await fs.mkdir(NOTES_DIR, { recursive: true });
  const folders = [];
  const notes = [];

  async function walk(currentDir, relPrefix = '') {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(currentDir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        folders.push(rel);
        await walk(full, rel);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        const [raw, stat] = await Promise.all([fs.readFile(full, 'utf-8'), fs.stat(full)]);
        const parsed = parseNoteMarkdown(rel, raw, stat.mtime.toISOString());
        notes.push({
          id: parsed.id,
          folder: parsed.folder,
          filename: parsed.filename,
          title: parsed.title,
          tags: parsed.tags,
          linkedArticles: parsed.linkedArticles,
          createdAt: parsed.createdAt,
          updatedAt: parsed.updatedAt,
          excerpt: parsed.excerpt,
          wordCount: parsed.wordCount,
          searchText: parsed.searchText,
          mtimeMs: stat.mtimeMs,
        });
      }
    }
  }

  await walk(NOTES_DIR);
  notes.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '') || b.mtimeMs - a.mtimeMs);

  const tagMap = new Map();
  const backlinksByArticle = {};
  for (const n of notes) {
    for (const t of n.tags) {
      tagMap.set(t, (tagMap.get(t) || 0) + 1);
    }
    for (const slug of n.linkedArticles) {
      if (!backlinksByArticle[slug]) backlinksByArticle[slug] = [];
      backlinksByArticle[slug].push({
        id: n.id,
        title: n.title,
        folder: n.folder,
        updatedAt: n.updatedAt,
      });
    }
  }

  const allTags = [...tagMap.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN'));

  return { folders, notes, allTags, backlinksByArticle };
}

async function createNoteFile({ folder = '灵感速记', title = '未命名笔记', tags = [], linkedArticles = [], body = '' }) {
  const cleanFolderParts = normalizeRelPosix(folder)
    .split('/')
    .map(sanitizePathSegment)
    .filter(Boolean);
  const safeFolder = cleanFolderParts.length ? cleanFolderParts.join('/') : '灵感速记';
  const targetDir = resolveSafeNotePath(safeFolder).full;
  await fs.mkdir(targetDir, { recursive: true });

  const baseName = sanitizePathSegment(title) || `笔记-${new Date().toISOString().slice(0, 10)}`;
  let filename = `${baseName}.md`;
  let counter = 2;
  while (true) {
    try {
      await fs.access(path.join(targetDir, filename));
      filename = `${baseName}-${counter}.md`;
      counter++;
    } catch {
      break;
    }
  }

  const relId = `${safeFolder}/${filename}`;
  const today = new Date().toISOString().slice(0, 10);
  const content = serializeNoteMarkdown(
    { title: title.trim() || baseName, tags, linkedArticles, createdAt: today, updatedAt: today },
    body || `# ${title.trim() || baseName}\n\n`
  );
  await fs.writeFile(path.join(targetDir, filename), content, 'utf-8');
  return parseNoteMarkdown(relId, content, new Date().toISOString());
}

async function saveNoteFile({ id, newFolder, title, tags = [], linkedArticles = [], body = '' }) {
  const { clean: oldId, full: oldFull } = resolveSafeNotePath(id);
  const oldRaw = await fs.readFile(oldFull, 'utf-8');
  const oldParsed = parseNoteMarkdown(oldId, oldRaw);

  const today = new Date().toISOString().slice(0, 10);
  const finalTitle = (title || oldParsed.title || '未命名笔记').trim();
  const content = serializeNoteMarkdown(
    {
      title: finalTitle,
      tags,
      linkedArticles,
      createdAt: oldParsed.createdAt || today,
      updatedAt: today,
    },
    body
  );

  let targetId = oldId;
  let targetFull = oldFull;

  const cleanNewFolder = newFolder
    ? normalizeRelPosix(newFolder)
        .split('/')
        .map(sanitizePathSegment)
        .filter(Boolean)
        .join('/')
    : oldParsed.folder;

  if (cleanNewFolder && cleanNewFolder !== oldParsed.folder) {
    const destDir = resolveSafeNotePath(cleanNewFolder).full;
    await fs.mkdir(destDir, { recursive: true });
    let destName = oldParsed.filename;
    let counter = 2;
    while (true) {
      const candidate = path.join(destDir, destName);
      if (candidate === oldFull) break;
      try {
        await fs.access(candidate);
        destName = `${oldParsed.filename.replace(/\.md$/i, '')}-${counter}.md`;
        counter++;
      } catch {
        break;
      }
    }
    targetId = `${cleanNewFolder}/${destName}`;
    targetFull = path.join(destDir, destName);
    await fs.writeFile(targetFull, content, 'utf-8');
    if (targetFull !== oldFull) {
      await fs.unlink(oldFull);
    }
  } else {
    await fs.writeFile(targetFull, content, 'utf-8');
  }

  return parseNoteMarkdown(targetId, content, new Date().toISOString());
}

async function saveUploadedImage({ filename = 'image.png', mimeType = '', dataBase64 = '', noteFolder = '' }) {
  await fs.mkdir(ASSETS_DIR, { recursive: true });
  const cleaned = String(dataBase64).replace(/^data:[^;]+;base64,/, '');
  const buffer = Buffer.from(cleaned, 'base64');
  if (!buffer.length) throw new Error('图片数据为空');
  if (buffer.length > 10 * 1024 * 1024) throw new Error('单张图片不能超过 10MB');

  const mimeExtMap = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/gif': '.gif',
    'image/webp': '.webp',
    'image/svg+xml': '.svg',
  };
  let ext = mimeExtMap[mimeType.toLowerCase()] || path.extname(filename).toLowerCase() || '.png';
  if (!['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'].includes(ext)) ext = '.png';

  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const rand = Math.random().toString(36).slice(2, 6);
  const outName = `img-${stamp}-${rand}${ext}`;
  await fs.writeFile(path.join(ASSETS_DIR, outName), buffer);

  // Relative path for GitHub & standard Markdown editors (notes/<folder>/file.md -> ../../assets/...)
  const depth = noteFolder ? normalizeRelPosix(noteFolder).split('/').filter(Boolean).length + 1 : 2;
  const relPrefix = '../'.repeat(depth);
  return {
    filename: outName,
    url: `/assets/${outName}`,
    markdownPath: `${relPrefix}assets/${outName}`,
  };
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
  const [profileRaw, logRaw, state, notesLibrary] = await Promise.all([
    fs.readFile(PROFILE_PATH, 'utf-8').catch(() => ''),
    fs.readFile(LOG_PATH, 'utf-8').catch(() => ''),
    readState(),
    scanNotesLibrary(),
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
    const logEntry = logBySlug.get(parsed.slug) || logs.find((l) => l.date === parsed.date) || null;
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
      backlinksCount: (notesLibrary.backlinksByArticle[parsed.slug] || []).length,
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
    notesLibrary,
    preferences: state.preferences || {},
    stats: {
      totalArticles: articles.length,
      totalNotes: notesLibrary.notes.length,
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

  const [raw, profileRaw, logRaw, state, notesLibrary] = await Promise.all([
    fs.readFile(fullPath, 'utf-8'),
    fs.readFile(PROFILE_PATH, 'utf-8').catch(() => ''),
    fs.readFile(LOG_PATH, 'utf-8').catch(() => ''),
    readState(),
    scanNotesLibrary(),
  ]);

  const parsed = parseArticleMarkdown(filename, raw);
  const profile = parseProfileMarkdown(profileRaw);
  const logs = parseLearningLogMarkdown(logRaw);
  const logEntry = logs.find((l) => l.slug === safeSlug || l.date === parsed.date) || null;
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
    backlinks: notesLibrary.backlinksByArticle[safeSlug] || [],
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
  const autoSync = state.preferences?.autoGitSync !== false;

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
  let pushed = false;
  let pushError = '';

  if (!afterCommit.remoteUrl) {
    return {
      ok: true,
      committed,
      pushed: false,
      needRemote: true,
      commitMessage,
      pushError: '',
      status: afterCommit,
    };
  }

  if (committed || afterCommit.ahead > 0) {
    try {
      await runGit(['push', '-u', 'origin', afterCommit.branch || 'main'], 30000);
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
  } else {
    pushed = true; // Already up-to-date
  }

  const finalStatus = await getGitStatus();
  return {
    ok: !pushError,
    committed,
    pushed,
    needRemote: false,
    commitMessage,
    pushError,
    status: finalStatus,
  };
}

async function maybeAutoSyncGit(reason) {
  const state = await readState();
  if (state.preferences?.autoGitSync === false) {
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

  // Serve uploaded/pasted note images from ROOT_DIR/assets
  if (cleanPath.startsWith('/assets/')) {
    const assetName = cleanPath.slice('/assets/'.length);
    const assetTarget = path.resolve(ASSETS_DIR, assetName);
    if (!assetTarget.startsWith(ASSETS_DIR + path.sep)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    try {
      const content = await fs.readFile(assetTarget);
      const ext = path.extname(assetTarget).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'public, max-age=3600',
      });
      res.end(content);
      return;
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Asset Not Found');
      return;
    }
  }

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

    // Personal Knowledge Base Notes & Folders & Image Uploads
    if (method === 'GET' && pathname === '/api/notes/item') {
      const id = urlObj.searchParams.get('id') || '';
      try {
        const { clean, full } = resolveSafeNotePath(id);
        const [raw, stat] = await Promise.all([fs.readFile(full, 'utf-8'), fs.stat(full)]);
        return sendJson(res, 200, parseNoteMarkdown(clean, raw, stat.mtime.toISOString()));
      } catch {
        return sendJson(res, 404, { error: '未找到对应笔记文件' });
      }
    }

    if (method === 'POST' && pathname === '/api/notes/create') {
      const body = await parseJsonBody(req);
      const created = await createNoteFile(body);
      const gitSync = body.syncGit ? await maybeAutoSyncGit(`notes: 新建笔记《${created.title}》`) : null;
      return sendJson(res, 200, { ok: true, note: created, gitSync });
    }

    if (method === 'POST' && pathname === '/api/notes/save') {
      const body = await parseJsonBody(req);
      if (!body.id) return sendJson(res, 400, { error: '缺少笔记路径 id' });
      const saved = await saveNoteFile(body);
      const gitSync = body.syncGit ? await maybeAutoSyncGit(`notes: 更新笔记《${saved.title}》`) : null;
      return sendJson(res, 200, { ok: true, note: saved, gitSync });
    }

    if (method === 'DELETE' && pathname === '/api/notes/item') {
      const id = urlObj.searchParams.get('id') || '';
      const { full } = resolveSafeNotePath(id);
      await fs.unlink(full);
      const gitSync = await maybeAutoSyncGit('notes: 删除笔记');
      return sendJson(res, 200, { ok: true, gitSync });
    }

    if (method === 'POST' && pathname === '/api/notes/folders') {
      const body = await parseJsonBody(req);
      const parts = normalizeRelPosix(body.name || '')
        .split('/')
        .map(sanitizePathSegment)
        .filter(Boolean);
      if (!parts.length) return sendJson(res, 400, { error: '请输入有效的目录名称' });
      const folderRel = parts.join('/');
      const { full } = resolveSafeNotePath(folderRel);
      await fs.mkdir(full, { recursive: true });
      const keepFile = path.join(full, '.gitkeep');
      try {
        await fs.access(keepFile);
      } catch {
        await fs.writeFile(keepFile, '', 'utf-8');
      }
      return sendJson(res, 200, { ok: true, folder: folderRel });
    }

    if (method === 'DELETE' && pathname === '/api/notes/folders') {
      const body = await parseJsonBody(req);
      const { clean, full } = resolveSafeNotePath(body.name || '');
      const entries = await fs.readdir(full);
      const realFiles = entries.filter((e) => !e.startsWith('.'));
      if (realFiles.length > 0) {
        return sendJson(res, 400, { error: `目录「${clean}」内还有 ${realFiles.length} 个文件或子目录，请先移走或删除后再删目录` });
      }
      await fs.rm(full, { recursive: true, force: true });
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/assets/upload') {
      const body = await parseJsonBody(req);
      const uploaded = await saveUploadedImage(body);
      return sendJson(res, 200, { ok: true, ...uploaded });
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

server.listen(PORT, HOST, () => {
  console.log(`\n  每日认知拓展 · ZPD 精读工作台已启动`);
  console.log(`  访问地址: http://${HOST}:${PORT}`);
  console.log(`  数据目录: ${ROOT_DIR}\n`);
});
