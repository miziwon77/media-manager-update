# PC판 화면(index.html)으로 안드로이드용 www/index.html 을 만듦 (작업 공간에서 실행)
# 사용: python3 tools/build_www.py [PC판 renderer/index.html]
#   경로를 안 주면 업데이트 서버에 배포된 PC판 최신 화면(../latest-v2.json 의 version → ../releases/<버전>/ui/index.html)을 씀 (CI 자동)
import sys, re, json, os
PCVER = json.load(open('../latest-v2.json', encoding='utf-8'))['version']
srcp = sys.argv[1] if len(sys.argv) > 1 else f'../releases/{PCVER}/ui/index.html'
src = open(srcp, encoding='utf-8').read()
# 1) 원본 파일 주소: PC는 media:// , 안드로이드는 api.fileUrl(content:// → 앱 안 주소)
o = "get url(){ return 'media://app/f/'+"
assert src.count(o) == 1
src = src.replace(o, "get url(){ if(window.api&&window.api.fileUrl) return window.api.fileUrl(this.path); return 'media://app/f/'+")
# 2) 안드로이드 연결 스크립트·스타일: 화면 스크립트보다 먼저
m = re.search(r'<script(?![^>]*src=)', src)
assert m
src = src[:m.start()] + '<link rel="stylesheet" href="android.css">\n<script src="android.js"></script>\n' + src[m.start():]
# 3) 휴대폰 화면 비율
if 'name="viewport"' not in src:
    src = src.replace('<head>', '<head>\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no">', 1)
# 4) 버전 표시: 안드로이드도 PC판과 같은 버전 번호 (VERSION 파일에 숫자가 있으면 그걸 우선)
ver = open('VERSION').read().strip() if os.path.exists('VERSION') else 'auto'
if not re.fullmatch(r'\d+(\.\d+){3}', ver): ver = PCVER
open('.version', 'w').write(ver)
src, n = re.subn(r"APP_VER='[0-9.]+'", "APP_VER='" + ver + "'", src, count=1)
assert n == 1
open('www/index.html', 'w', encoding='utf-8').write(src)
print('www/index.html', len(src))
