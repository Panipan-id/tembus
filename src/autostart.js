import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LABEL = 'local.bot-trading';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Alamat Node di PATH (misalnya /opt/homebrew/opt/...) tetap sama setelah pembaruan, tidak seperti execPath. */
function stableNode() {
  for (const dir of (process.env.PATH ?? '').split(':')) {
    const file = join(dir, 'node');
    try { if (dir.startsWith('/') && realpathSync(file) === process.execPath) return file; } catch { /* tidak ada di sini */ }
  }
  return process.execPath;
}
const xml = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Menyala saat login, hidup lagi kalau berhenti, dan mencegah Mac tidur sendiri selama berjalan. */
export function plist(node, root) {
  const args = ['/usr/bin/caffeinate', '-i', node, join(root, 'src/server.js')];
  const log = xml(join(root, 'data/app.log'));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array>${args.map((a) => `<string>${xml(a)}</string>`).join('')}</array>
  <key>WorkingDirectory</key><string>${xml(root)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict></plist>
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'darwin') {
    console.error('Perintah ini hanya untuk macOS.');
    process.exit(1);
  }
  const file = join(homedir(), 'Library/LaunchAgents', `${LABEL}.plist`);
  const domain = `gui/${userInfo().uid}`;
  const launchctl = (...args) => execFileSync('/bin/launchctl', args, { stdio: 'pipe' });
  const loaded = () => { try { launchctl('print', `${domain}/${LABEL}`); return true; } catch { return false; } };
  if (loaded()) {
    launchctl('bootout', `${domain}/${LABEL}`);
    for (let i = 0; i < 50 && loaded(); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  if (process.argv[2] === 'off') {
    rmSync(file, { force: true });
    console.log('Nyala otomatis dimatikan dan aplikasi dihentikan. Jalankan manual dengan npm start.');
  } else {
    mkdirSync(join(ROOT, 'data'), { recursive: true });
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, plist(stableNode(), ROOT));
    launchctl('bootstrap', domain, file);
    console.log('Nyala otomatis aktif. Aplikasi sudah berjalan di latar belakang dan menyala setiap Anda login.');
  }
}
