// tools/launcher_test.js — .bat 启动器验证工具（带超时 + 心跳，卡住可鉴别）
// 用法: node tools/launcher_test.js <bat> [args...] [--timeout 秒]
//   - 自动设置 VBS_RUN=1（让 bat 跳过 pause，避免等待按键卡住）
//   - 超过 --timeout 秒无退出 → 打印 TIMEOUT 并杀进程, exit 2
//   - 透传 bat 的所有输出（心跳可见）+ 最终退出码
const { spawn } = require('child_process');
const path = require('path');

const argv = process.argv.slice(2);
let timeoutSec = 30;
const ti = argv.indexOf('--timeout');
if (ti !== -1) {
    timeoutSec = parseInt(argv[ti + 1], 10) || 30;
    argv.splice(ti, 2);
}
const bat = argv.shift();
if (!bat) { console.error('usage: node tools/launcher_test.js <bat> [args...] [--timeout secs]'); process.exit(2); }

const root = path.resolve(__dirname, '..');
console.log(`[T] ${new Date().toISOString()} run: ${bat} ${argv.join(' ')}  (timeout ${timeoutSec}s, cwd=${root})`);
const cp = spawn('cmd', ['/c', bat, ...argv], {
    cwd: root,
    env: { ...process.env, VBS_RUN: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
});

let heartbeat = setTimeout(() => {
    // 每 10s 输出一次心跳，确认进程还活着（未卡死也未退出）
    console.log(`[T] heartbeat: still running after ${timeoutSec}s check (pid ${cp.pid})`);
}, Math.min(timeoutSec * 1000, 10000));
const timer = setTimeout(() => {
    console.log(`[T] ❌ TIMEOUT after ${timeoutSec}s — script hung (killing pid ${cp.pid})`);
    cp.kill('SIGKILL');
    process.exit(2);
}, timeoutSec * 1000);
const stdoutChunks = [], stderrChunks = [];
cp.stdout.on('data', d => { stdoutChunks.push(d); process.stdout.write('[bat] ' + String(d)); });
cp.stderr.on('data', d => { stderrChunks.push(d); process.stderr.write('[bat!] ' + String(d)); });
cp.on('exit', (code, sig) => {
    clearTimeout(timer); clearTimeout(heartbeat);
    const out = Buffer.concat(stdoutChunks).toString('utf8');
    const err = Buffer.concat(stderrChunks).toString('utf8');
    console.log(`[T] exit code=${code} signal=${sig}`);
    if (/\[OK\]|Server ready/.test(out)) console.log('[T] ✅ 服务器就绪标记已出现');
    if (/\[ERROR\]/.test(out + err)) console.log('[T] ⚠ bat 内出现 [ERROR] 标记（可能是预期错误路径）');
    process.exit(code === null ? 1 : code);
});
