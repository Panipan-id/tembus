import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const NAME_MAX = 40;
const PHOTO_MAX = 40_000; // karakter; dashboard mengecilkan foto ke 160 x 160 sebelum dikirim
const PHOTO = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

/** Nama dan foto pemilik dashboard. Hanya untuk tampilan, terpisah dari data bot. */
export class Profile {
  constructor(dir) { this.file = join(dir, 'profile.json'); }
  read() {
    try { if (existsSync(this.file)) return JSON.parse(readFileSync(this.file, 'utf8')); } catch { /* file rusak dianggap belum diisi */ }
    return { name: '', photo: '' };
  }
  save({ name, photo } = {}) {
    if (typeof name !== 'string' || typeof photo !== 'string') throw new Error('Data profil tidak lengkap');
    const clean = name.replace(/[\p{Cc}\s]+/gu, ' ').trim();
    if ([...clean].length > NAME_MAX) throw new Error(`Nama paling panjang ${NAME_MAX} huruf`);
    if (photo && (photo.length > PHOTO_MAX || !PHOTO.test(photo))) throw new Error('Foto tidak bisa dipakai. Coba foto lain.');
    const data = { name: clean, photo };
    writeFileSync(`${this.file}.tmp`, JSON.stringify(data), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
    return data;
  }
}
