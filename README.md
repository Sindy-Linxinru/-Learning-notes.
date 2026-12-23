# 每日最近发展区（ZPD）认知拓展与个人知识库

> 基于维果茨基「最近发展区（Zone of Proximal Development）」理论构建的每日精读与个人知识库。由定时任务 **「每日最近发展区认知拓展」** 每天早上 **08:30（Asia/Shanghai）** 自动更新维护，同时兼容 **本地精读工作台** 与 **Obsidian** 双端协作。

## 项目目录结构（Obsidian 友好）

```text
每日认知拓展/                  # 可直接在 Obsidian 中「打开本地仓库」
├── README.md                 # 本文件：项目说明与使用指南
├── profile.md                # 认知画像、五大领域当前 ZPD 难度（L1–L4）与动态调难规则
├── learning-log.md           # 学习记录与防重总台账（日期、领域、核心概念、掌握度、文章链接）
├── 启动认知工作台.bat          # Windows 一键启动纯净版「每日精读与答题工作台」
├── app/                      # 轻量零依赖本地 Web 工作台（专注每日精读、答题与 Git 同步）
├── articles/                 # 每日精读文章归档（YYYY-MM-DD-<slug>.md）
│   └── 2026-12-23-braess-paradox.md
├── notes/                    # 极简三盒个人笔记区（推荐在 Obsidian 中整理写作）
│   ├── 00-收集箱/            # 临时灵感、碎片想法、会议速记
│   ├── 01-读书与输入/         # 读书笔记、长文拆解、课程笔记
│   └── 02-复盘与沉淀/         # 产品复盘、核心概念卡片、可复用方法论
├── templates/                # Obsidian 轻量模板库（三段式读书笔记 / 概念卡片 / 复盘）
└── assets/                   # 图片附件目录（Obsidian 附件默认存放路径）
```

## 每次定时更新会自动做什么

1. **读取画像与防重**：读取 [profile.md](profile.md) 与 [learning-log.md](learning-log.md)，确认当前各领域难度与已学主题，严格避免重复推荐。
2. **联网核实来源**：检索并核验核心理论、案例与权威文献（优先保留 DOI 或官方直链）。
3. **归档每日文章**：将 1500–2500 字精读文章（含案例、反问、跨学科联想、参考链接与 3 道非开放性检验题）自动写入 `articles/YYYY-MM-DD-<slug>.md`。
4. **更新学习台账**：在 [learning-log.md](learning-log.md) 末尾追加当日记录。

## 推荐日常协作方式

- **手机 / 任意电脑随时看 · 在线精读版（GitHub Pages）**：直接打开公网网址 [https://sindy-linxinru.github.io/-Learning-notes./](https://sindy-linxinru.github.io/-Learning-notes./) （免费无额度限制，每次推送 `main` 分支后由 GitHub Actions 自动更新；已适配手机端抽屉目录与答题草稿本地缓存，同样支持一键复制发给 AI 批改）。
- **早晨 5–8 分钟 · 本地网页精读与答题**：在本地双击 [启动认知工作台.bat](启动认知工作台.bat)（或运行 `node app/server.mjs`），浏览器会自动打开本地地址 [http://127.0.0.1:3456](http://127.0.0.1:3456) （仅限本机服务启动后访问），沉浸式阅读当日精读并在右侧分栏作答 3 道检验题；支持**一键复制「发给 AI 批改」提示词**，以及将掌握度、难度校准与「待探索线索」直接写回本地 Markdown。
- **平时整理读书笔记与复盘 · Obsidian**：用 Obsidian 直接打开本文件夹作为仓库（Vault）：
  - 在 Obsidian 设置中将「模板文件夹」设为 `templates`，将「附件存放路径」设为 `assets`；
  - 写读书笔记时，可以直接用 `[[2026-12-23-braess-paradox]]` 双向链接到每日精读文章；
- **GitHub 同步节奏**：每天 08:30 定时任务发完新文章会自动提交并推送到 GitHub；平时你在网页或 Obsidian 里更新笔记、掌握度后，点一下工作台右上角「Git 同步」（或运行 `node app/sync-git.mjs`）即可手动推送备份。
