# CI: 서명된 APK를 올린 뒤 latest-android.json(자동 업데이트 정보)을 씀
# 사용: python3 tools/write_manifest.py <버전> <빌드번호> <apk 경로>
import sys, json, hashlib, os, datetime
ver, code, apk = sys.argv[1], int(sys.argv[2]), sys.argv[3]
b = open(apk, 'rb').read()
notes = [l.strip() for l in open('NOTES', encoding='utf-8').read().splitlines() if l.strip()] if os.path.exists('NOTES') else []
if not notes:      # 안드로이드 전용 바뀐 점이 없으면 PC판 배포 노트를 그대로
    try: notes = json.load(open('../latest-v2.json', encoding='utf-8')).get('notes') or []
    except Exception: notes = []
out = '../latest-android.json'
hist = []
try:
    old = json.load(open(out, encoding='utf-8'))
    hist = old.get('history') or []
except Exception:
    pass
# 지난번 안드로이드 노트를 그대로 둔 채 PC판 배포로 다시 빌드된 경우 → 옛 노트 대신 PC판 노트
if hist and notes and hist[0].get('notes') == notes and hist[0].get('version') != ver:
    try: notes = json.load(open('../latest-v2.json', encoding='utf-8')).get('notes') or []
    except Exception: pass
date = datetime.date.today().isoformat()
hist = [{'version': ver, 'date': date, 'notes': notes}] + [h for h in hist if h.get('version') != ver]
m = {
    'version': ver, 'versionCode': code, 'date': date, 'notes': notes,
    'url': 'https://raw.githubusercontent.com/miziwon77/media-manager-update/main/download/android/' + os.path.basename(apk),
    'size': len(b), 'sha256': hashlib.sha256(b).hexdigest(), 'history': hist[:40],
}
json.dump(m, open(out, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
open(out, 'a').write('\n')
print('latest-android.json', ver, code)
