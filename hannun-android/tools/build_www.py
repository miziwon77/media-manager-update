# PC판 화면(index.html)으로 안드로이드용 www/index.html 을 만듦 (작업 공간에서 실행)
# 사용: python3 tools/build_www.py <PC판 renderer/index.html>
import sys, re
src = open(sys.argv[1], encoding='utf-8').read()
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
# 4) 버전 표시는 안드로이드 버전으로
ver = open('VERSION').read().strip()
src, n = re.subn(r"APP_VER='[0-9.]+'", "APP_VER='" + ver + "'", src, count=1)
assert n == 1
open('www/index.html', 'w', encoding='utf-8').write(src)
print('www/index.html', len(src))
