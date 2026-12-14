# CI에서 `npx cap add android` 다음에 실행: 권한·아이콘·플러그인·버전 넣기
import os, re, shutil, glob, sys
A = 'android'
# 1) 권한
mf = f'{A}/app/src/main/AndroidManifest.xml'
s = open(mf, encoding='utf-8').read()
perms = ['<uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />',
         '<uses-permission android:name="android.permission.READ_MEDIA_VIDEO" />',
         '<uses-permission android:name="android.permission.READ_MEDIA_VISUAL_USER_SELECTED" />',
         '<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />',
         '<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />']
add = '\n    '.join(p for p in perms if p.split('"')[1] not in s)
if add: s = s.replace('</manifest>', '    ' + add + '\n</manifest>')
open(mf, 'w', encoding='utf-8').write(s)
# 2) 화면이 상태 표시줄 아래로 들어가지 않게 targetSdk 34 (직접 나눠 주는 APK라 충분)
vg = f'{A}/variables.gradle'
v = open(vg, encoding='utf-8').read()
v = re.sub(r'targetSdkVersion\s*=\s*\d+', 'targetSdkVersion = 34', v)
open(vg, 'w', encoding='utf-8').write(v)
# 3) 플러그인·MainActivity
jd = f'{A}/app/src/main/java/com/teamhannun/hannun'
os.makedirs(jd, exist_ok=True)
for f in glob.glob('native/*.java'): shutil.copy(f, jd)
# 4) 아이콘 (적응형 아이콘 설정을 지우고 우리 PNG 사용)
for d in ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']:
    for n in ['ic_launcher.png', 'ic_launcher_round.png', 'ic_launcher_foreground.png']:
        t = f'{A}/app/src/main/res/mipmap-{d}/{n}'
        if os.path.exists(t) or n != 'ic_launcher_foreground.png': shutil.copy(f'icons/{d}.png', t)
shutil.rmtree(f'{A}/app/src/main/res/mipmap-anydpi-v26', ignore_errors=True)
# 5) 버전
bg = f'{A}/app/build.gradle'
b = open(bg, encoding='utf-8').read()
run = os.environ.get('GITHUB_RUN_NUMBER', '1')
b = re.sub(r'versionCode\s+\d+', 'versionCode ' + run, b)
b = re.sub(r'versionName\s+"[^"]*"', 'versionName "' + open('.version').read().strip() + '"', b)
open(bg, 'w', encoding='utf-8').write(b)
print('patched', run)
# 6) 업데이트 APK를 설치 화면에 넘길 때 cache/upd 폴더를 FileProvider로 열어 둠
fp = f'{A}/app/src/main/res/xml/file_paths.xml'
x = open(fp, encoding='utf-8').read() if os.path.exists(fp) else '<?xml version="1.0" encoding="utf-8"?>\n<paths xmlns:android="http://schemas.android.com/apk/res/android">\n</paths>\n'
if 'hannun_upd' not in x:
    x = x.replace('</paths>', '    <cache-path name="hannun_upd" path="upd/" />\n</paths>')
    os.makedirs(os.path.dirname(fp), exist_ok=True); open(fp, 'w', encoding='utf-8').write(x)
mf2 = open(mf, encoding='utf-8').read()
if 'androidx.core.content.FileProvider' not in mf2:
    mf2 = mf2.replace('</application>', '''    <provider android:name="androidx.core.content.FileProvider" android:authorities="${applicationId}.fileprovider" android:exported="false" android:grantUriPermissions="true">
            <meta-data android:name="android.support.FILE_PROVIDER_PATHS" android:resource="@xml/file_paths" />
        </provider>
    </application>''')
    open(mf, 'w', encoding='utf-8').write(mf2)
