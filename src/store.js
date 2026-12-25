import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Penyimpanan file. State ditulis ke file sementara dulu supaya tidak rusak kalau proses mati di tengah jalan. */
export class Store {
  constructor(dir) {
    mkdirSync(dir, { recursive: true });
    this.stateFile = join(dir, 'state.json');
    this.tradeFile = join(dir, 'trades.jsonl');
  }
  load() {
    return existsSync(this.stateFile) ? JSON.parse(readFileSync(this.stateFile, 'utf8')) : null;
  }
  save(state) {
    writeFileSync(`${this.stateFile}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
    renameSync(`${this.stateFile}.tmp`, this.stateFile);
  }
  addTrade(trade) {
    appendFileSync(this.tradeFile, `${JSON.stringify(trade)}\n`, { mode: 0o600 });
  }
  trades() {
    if (!existsSync(this.tradeFile)) return [];
    return readFileSync(this.tradeFile, 'utf8').split('\n').filter(Boolean).flatMap((l) => {
      try { return [JSON.parse(l)]; } catch { return []; }
    });
  }
}
