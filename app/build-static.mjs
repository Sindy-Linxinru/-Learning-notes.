import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOverview, getArticleDetail } from './server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(__dirname, 'public');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const STATIC_DATA_DIR = path.join(DIST_DIR, 'static-data');
const STATIC_ARTICLES_DIR = path.join(STATIC_DATA_DIR, 'articles');

async function build() {
  // Clean and recreate dist/
  await fs.rm(DIST_DIR, { recursive: true, force: true });
  await fs.mkdir(STATIC_ARTICLES_DIR, { recursive: true });

  // Prevent GitHub Pages Jekyll processing
  await fs.writeFile(path.join(DIST_DIR, '.nojekyll'), '', 'utf-8');

  // 1. Copy public assets and rewrite root-absolute paths to relative paths for GitHub Pages subpath
  let indexHtml = await fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf-8');
  indexHtml = indexHtml
    .replace('href="/styles.css"', 'href="./styles.css"')
    .replace('src="/app.js"', 'src="./app.js"')
    .replace(
      '</head>',
      '  <meta name="app-mode" content="static" />\n</head>'
    );

  await fs.writeFile(path.join(DIST_DIR, 'index.html'), indexHtml, 'utf-8');
  await fs.copyFile(path.join(PUBLIC_DIR, 'styles.css'), path.join(DIST_DIR, 'styles.css'));
  await fs.copyFile(path.join(PUBLIC_DIR, 'app.js'), path.join(DIST_DIR, 'app.js'));

  // 2. Build static JSON snapshots from profile.md, learning-log.md & articles/*.md (excluding private local state.json!)
  const overview = await buildOverview();
  const cleanOverview = {
    ...overview,
    githubRepo: {
      owner: 'Sindy-Linxinru',
      repo: '-Learning-notes.',
      branch: 'main',
    },
    preferences: {},
    articles: overview.articles.map((a) => ({
      ...a,
      answeredCount: 0,
      notesCount: 0,
      readingProgress: 0,
    })),
  };

  await fs.writeFile(
    path.join(STATIC_DATA_DIR, 'overview.json'),
    JSON.stringify(cleanOverview, null, 2),
    'utf-8'
  );

  for (const art of overview.articles) {
    const detail = await getArticleDetail(art.slug);
    const cleanDetail = {
      ...detail,
      userState: {
        answers: {},
        choices: {},
        notes: [],
        reflection: '',
        masteryStatus: detail.status || '待作答',
        readingProgress: 0,
        updatedAt: null,
      },
    };
    await fs.writeFile(
      path.join(STATIC_ARTICLES_DIR, `${art.slug}.json`),
      JSON.stringify(cleanDetail, null, 2),
      'utf-8'
    );
  }

  console.log(
    `[Static Build] 已生成 GitHub Pages 静态站点：${overview.articles.length} 篇精读文章 -> ${DIST_DIR}`
  );
}

build().catch((err) => {
  console.error('[Static Build Error]', err);
  process.exit(1);
});
