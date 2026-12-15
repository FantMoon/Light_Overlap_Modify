// 지금 한 번 백업 (P6 fly:backup이 Fly 머신 안에서 실행): BACKUP_DIR에 바뀐 파일만 복사한 폴더를 만든다.
// 실행: DATA_DIR=/data BACKUP_DIR=/data/backups node scripts/backup-now.mjs  → 마지막 줄에 폴더 이름
import { config } from '../server/config.js';
import { createBackup } from '../server/backup.js';

if (!config.backup.dir) { console.error('BACKUP_DIR가 없습니다'); process.exit(1); }
const b = createBackup(config);
const r = await b.run('manual');
if (r.lastError) { console.error(`백업 실패: ${r.lastError}`); process.exit(1); }
console.log(r.lastFolder);
