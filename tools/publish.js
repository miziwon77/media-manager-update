// 사용법: node tools/publish.js <버전> "바뀐 점1" "바뀐 점2" ...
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
fs.writeFileSync(path.join(root, 'latest.json'), JSON.stringify({ version: ver, date, notes, files }, null, 2) + '\n');
console.log('latest.json →', ver, files.map((x) => x.path).join(', '));
