const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const dependencies = join(__dirname, 'node_modules');
const entry = join(dependencies, 'NeteaseCloudMusicApi', 'app.js');
const stamp = join(dependencies, '.musicparty-lock-sha256');
const lockHash = createHash('sha256')
  .update(readFileSync(join(__dirname, 'package.json')))
  .update(readFileSync(join(__dirname, 'package-lock.json')))
  .digest('hex');

if (!existsSync(entry) || !existsSync(stamp) || readFileSync(stamp, 'utf8') !== lockHash) {
  const environment = { ...process.env };
  for (const key of Object.keys(environment)) {
    if (/^(MusicApi__NeteaseCloudMusic__Cookie|MUSICPARTY_NETEASE_COOKIE|NETEASE_COOKIE)$/i.test(key)) delete environment[key];
  }
  const npmArgs = ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'];
  const onWindows = process.platform === 'win32';
  const installer = spawnSync(onWindows ? process.env.ComSpec || 'cmd.exe' : 'npm',
    onWindows ? ['/d', '/c', 'npm.cmd', ...npmArgs] : npmArgs,
    { cwd: __dirname, env: environment, stdio: 'inherit', windowsHide: true });
  if (installer.error) throw installer.error;
  if (installer.status !== 0) process.exit(installer.status ?? 1);
  writeFileSync(stamp, lockHash);
}

process.env.HOST ??= '127.0.0.1';
require(entry);
