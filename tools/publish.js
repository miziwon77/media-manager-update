// 사용법: node tools/publish.js <버전> "바뀐 점1" "바뀐 점2" ...
// 2.0(한눈)부터는 버전이 2.x 이면 latest-v2.json 에 씀 (1.x 프로그램은 latest.json 만 보므로 섞이지 않음)
// releases/<버전>/ 아래 파일들의 확인값(sha256)을 계산해 latest.json 을 만듭니다.
const fs = require('fs'), crypto = require('crypto'), path = require('path');
const [ver, ...notes] = process.argv.slice(2);
if (!/^\d+(\.\d+){3}$/.test(ver || '')) { console.error('버전을 1.1.1.2 형식으로 넣어 주세요'); process.exit(1); }
const root = path.join(__dirname, '..'), files = [];
for (const p of ['ui/index.html', 'code/app-main.js', 'code/preload.js']) {
  const url = `releases/${ver}/${p}`, f = path.join(root, url);
  if (!fs.existsSync(f)) continue;
  const b = fs.readFileSync(f);
  files.push({ path: p, url, size: b.length, sha256: crypto.createHash('sha256').update(b).digest('hex') });
}
if (!files.length) { console.error('releases/' + ver + ' 에 파일이 없습니다'); process.exit(1); }
const date = new Date().toISOString().slice(0, 10);
const OUT = +ver.split('.')[0] >= 2 ? 'latest-v2.json' : 'latest.json';
// 원격 기능 스위치: 기존 latest.json의 flags를 그대로 이어받음 (없으면 모두 켜짐). 문제가 생긴 기능은 false로 바꿔 커밋하면 업데이트 없이 꺼짐
let flags = { quickShare: true, hideTaskbar: true, rotateSave: true };
for (const src of [OUT, 'latest.json']) { try { const old = JSON.parse(fs.readFileSync(path.join(root, src), 'utf8')); if (old.flags) { flags = { ...flags, ...old.flags }; break; } } catch {} }
// 2.0.6.2 지난 버전들의 바뀐 점 기록(history): 오랜만에 켜서 여러 버전을 건너뛴 사람에게 업데이트 후 '바뀐 점'을 모아 보여 줌 (최근 40개)
let history = [];
try { const old = JSON.parse(fs.readFileSync(path.join(root, OUT), 'utf8')); if (Array.isArray(old.history)) history = old.history; else if (old.version && Array.isArray(old.notes)) history = [{ version: old.version, date: old.date, notes: old.notes }]; } catch {}
history = [{ version: ver, date, notes }, ...history.filter((h) => h && h.version !== ver)].slice(0, 40);
fs.writeFileSync(path.join(root, OUT), JSON.stringify({ version: ver, date, notes, flags, files, history }, null, 2) + '\n');
console.log(OUT + ' →', ver, files.map((x) => x.path).join(', '));
