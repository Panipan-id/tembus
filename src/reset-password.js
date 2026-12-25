import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Auth } from './auth.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
if (existsSync(join(ROOT, '.env'))) process.loadEnvFile(join(ROOT, '.env'));
new Auth(process.env.DATA_DIR || join(ROOT, 'data')).reset();
console.log(`Password dihapus dan semua perangkat dikeluarkan. Bot dan riwayat tidak berubah.
Buka http://localhost:${process.env.PORT || 8787} di komputer ini untuk membuat password baru.`);
