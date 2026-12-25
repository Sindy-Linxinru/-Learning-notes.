import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

async function runGit(args) {
  const { stdout, stderr } = await execFileAsync(
    'git',
    ['-c', 'core.quotepath=false', ...args],
    {
      cwd: ROOT_DIR,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C.UTF-8' },
    }
  );
  return { stdout: (stdout || '').trim(), stderr: (stderr || '').trim() };
}

async function main() {
  const args = process.argv.slice(2);
  const pullOnly = args.includes('--pull-only');
  const customMsg = args.filter((a) => a !== '--pull-only').join(' ').trim();

  let remote = '';
  try {
    remote = (await runGit(['remote', 'get-url', 'origin'])).stdout;
  } catch {}

  if (pullOnly) {
    if (!remote) {
      console.log('[Git] 尚未绑定 origin 远程仓库，已跳过拉取。');
      return;
    }
    const branch = (await runGit(['rev-parse', '--abbrev-ref', 'HEAD'])).stdout || 'main';
    try {
      await runGit(['pull', '--rebase', '--autostash', 'origin', branch]);
      console.log(`[Git] 已拉取 origin/${branch} 最新学习记录与错题本。`);
    } catch (pullErr) {
      try {
        await runGit(['rebase', '--abort']);
      } catch {}
      console.warn(`[Git 警告] 拉取远程更新失败，将继续使用本地文件：${pullErr.stderr || pullErr.message}`);
    }
    return;
  }

  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;

  await runGit(['add', '-A']);
  const st = await runGit(['status', '--porcelain=v1']);
  if (st.stdout) {
    const msg = customMsg || `sync: 每日认知拓展更新 (${stamp})`;
    await runGit(['commit', '-m', msg]);
    console.log(`[Git] 已提交：${msg}`);
  } else {
    console.log('[Git] 工作区干净，无需新增提交。');
  }

  if (!remote) {
    console.log('[Git] 尚未绑定 origin 远程仓库，已跳过 push。');
    return;
  }

  const branch = (await runGit(['rev-parse', '--abbrev-ref', 'HEAD'])).stdout || 'main';
  try {
    await runGit(['pull', '--rebase', 'origin', branch]);
  } catch (pullErr) {
    try {
      await runGit(['rebase', '--abort']);
    } catch {}
    throw new Error(`拉取远程更新失败（可能存在冲突）：${pullErr.stderr || pullErr.message}`);
  }
  await runGit(['push', '-u', 'origin', branch]);
  console.log(`[Git] 已同步并推送至 origin/${branch} (${remote})`);
}

main().catch((err) => {
  console.error('[Git 同步失败]', err.stderr || err.message);
  process.exit(1);
});
