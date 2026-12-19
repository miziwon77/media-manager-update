const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, nativeImage, Menu, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { Readable } = require('stream');
const vm = require('vm');
const crypto = require('crypto');

// media:// 주소로 앱 화면과 로컬 사진/영상을 같은 출처(origin)에서 제공 → 보안 제약 없이 재생·썸네일 가능
protocol.registerSchemesAsPrivileged([{ scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true } }]);

app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');

if (!app.requestSingleInstanceLock()) app.quit();

const EXT = /\.(jpe?g|png|gif|webp|bmp|avif|svg|ico|mp4|webm|mov|m4v|ogv|mkv|avi)$/i;
const ROOT = app.getAppPath();                      // 프로그램 내장 파일 위치 (업데이트된 파일이 다른 곳에 있어도 동일하게 동작)
const APP_DIR = path.join(ROOT, 'renderer');
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', ogv: 'video/ogg', mkv: 'video/x-matroska', avi: 'video/x-msvideo' };

// 파일을 필요한 구간만 스트리밍 (영상의 건너뛰기·즉시 재생에 필요한 HTTP Range 지원)
async function serveFile(p, req) {
  const st = await fs.promises.stat(p);
  const size = st.size;
  const type = MIME[path.extname(p).slice(1).toLowerCase()] || 'application/octet-stream';
  const base = { 'Content-Type': type, 'Accept-Ranges': 'bytes' };
  const range = req.headers.get('range');
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m && (m[1] !== '' || m[2] !== '')) {
      let start, end;
      if (m[1] === '') { start = Math.max(0, size - parseInt(m[2], 10)); end = size - 1; }        // 마지막 N바이트
      else { start = parseInt(m[1], 10); end = m[2] === '' ? size - 1 : Math.min(parseInt(m[2], 10), size - 1); }
      if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...base, 'Content-Range': `bytes */${size}` } });
      return new Response(Readable.toWeb(fs.createReadStream(p, { start, end })), { status: 206, headers: { ...base, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) } });
    }
  }
  if (size === 0) return new Response(null, { status: 200, headers: { ...base, 'Content-Length': '0' } });
  return new Response(Readable.toWeb(fs.createReadStream(p)), { status: 200, headers: { ...base, 'Content-Length': String(size) } });
}

let picking = false;
let win, bigMode = false, fsState = null, enterFs = () => {}, leaveFs = () => {};
const CODE_DIR = () => path.join(app.getPath('userData'), 'code');   // 업데이트한 기능 파일(app-main.js, preload.js)
const preloadPath = () => { const o = path.join(CODE_DIR(), 'preload.js'); return fs.existsSync(o) ? o : path.join(ROOT, 'preload.js'); };
const relaunchApp = () => { app.relaunch({ execPath: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath }); app.exit(0); };
const UI_DIR = () => path.join(app.getPath('userData'), 'ui');
/* ---------- 자동 업데이트: GitHub 공개 저장소의 latest.json 확인 → 내려받기 → 확인값(sha256) 검사 → 백업 후 교체 → 재시작 ---------- */
const UPD_BASE = 'https://raw.githubusercontent.com/miziwon77/media-manager-update/main/';
const UPD_TARGET = { 'ui/index.html': () => path.join(UI_DIR(), 'index.html'), 'code/app-main.js': () => path.join(CODE_DIR(), 'app-main.js'), 'code/preload.js': () => path.join(CODE_DIR(), 'preload.js') };
const verNum = (v) => String(v || '').split('.').map((x) => parseInt(x, 10) || 0);
const verCmp = (a, b) => { const x = verNum(a), y = verNum(b); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0 ? 1 : -1; } return 0; };
async function updFetch(url, ms) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms || 15000);
  try { const r = await net.fetch(url, { signal: ac.signal, cache: 'no-store' }); if (!r.ok) throw new Error('HTTP ' + r.status); return r; } finally { clearTimeout(t); }
}
/* ---------- 원격 기능 스위치: 서버(latest.json)의 "flags"로 위험할 수 있는 기능을 업데이트 없이 끌 수 있음 ----------
   quickShare: Quick Share 바로 보내기 · hideTaskbar: 전체화면에서 작업표시줄 숨기기 · rotateSave: 회전을 JPG 원본에 저장
   서버에 연결되지 않으면 마지막으로 받은 값(userData\flags.json)을 쓰고, 그것도 없으면 모두 켜짐 */
const FLAG_DEFAULT = { quickShare: true, hideTaskbar: true, rotateSave: true, watch: true, renameShortcut: true };      // 2.0.5.8 renameShortcut      // 2.0.4.0 watch(폴더 지켜보기)가 목록에 없어 서버 값이 전달되지 않던 문제 수정
const FLAG_FILE = () => path.join(app.getPath('userData'), 'flags.json');
let flags = { ...FLAG_DEFAULT };
try { const f = JSON.parse(fs.readFileSync(FLAG_FILE(), 'utf8')); for (const k in FLAG_DEFAULT) if (typeof f[k] === 'boolean') flags[k] = f[k]; } catch {}
function applyFlags(m) {
  if (!m || !m.flags || typeof m.flags !== 'object') return;
  const n = { ...FLAG_DEFAULT }; for (const k in FLAG_DEFAULT) if (typeof m.flags[k] === 'boolean') n[k] = m.flags[k];
  flags = n; try { fs.writeFileSync(FLAG_FILE(), JSON.stringify(flags)); } catch {}
  if (!flags.hideTaskbar) { try { restoreTaskbar(false); } catch {} }
}
async function updManifest() {
  const m = await (await updFetch(UPD_BASE + 'latest-v2.json?t=' + Date.now(), 10000)).json();
  if (!m || !m.version || !Array.isArray(m.files) || !m.files.length) throw new Error('버전 정보가 올바르지 않습니다');
  applyFlags(m);
  return m;
}   // 화면 업데이트 파일 보관 위치 (설치 파일을 다시 만들 필요 없음)


/* ---------- 윈도우 기능 도우미 (Quick Share 보내기 · 작업표시줄 숨김/복구 · 탐색기 열기) ----------
   C# 코드를 처음 한 번만 %APPDATA%\MediaManager\mmnative-3.dll 로 만들어 두고 이후에는 바로 불러 씀 (빠름) */
const NATIVE_CS = String.raw`using System; using System.Runtime.InteropServices; using System.Text; using System.Collections.Generic;
[ComImport, Guid("a08ce4d0-fa25-44ab-b57c-c7b1c323e0b9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IExplorerCommand {
  [PreserveSig] int GetTitle(IntPtr a, out IntPtr n); [PreserveSig] int GetIcon(IntPtr a, out IntPtr n); [PreserveSig] int GetToolTip(IntPtr a, out IntPtr n);
  [PreserveSig] int GetCanonicalName(out Guid g); [PreserveSig] int GetState(IntPtr a, int slow, out int st);
  [PreserveSig] int Invoke(IntPtr a, IntPtr bc); [PreserveSig] int GetFlags(out int f); [PreserveSig] int EnumSubCommands(out IntPtr e);
}
public static class MMQS {
  [DllImport("shell32.dll", CharSet=CharSet.Unicode, PreserveSig=false)] static extern void SHParseDisplayName(string name, IntPtr pbc, out IntPtr pidl, uint sfgaoIn, out uint sfgaoOut);
  [DllImport("shell32.dll", PreserveSig=false)] static extern void SHCreateShellItemArrayFromIDLists(uint cidl, IntPtr[] rgpidl, out IntPtr ppsiItemArray);
  [DllImport("shell32.dll")] static extern void ILFree(IntPtr pidl);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte sc, uint f, UIntPtr e);
  public static int Send(string[] paths) {
    IntPtr[] ids = new IntPtr[paths.Length];
    for (int i = 0; i < paths.Length; i++) { uint o; SHParseDisplayName(paths[i], IntPtr.Zero, out ids[i], 0, out o); }
    IntPtr arr; SHCreateShellItemArrayFromIDLists((uint)ids.Length, ids, out arr);
    foreach (IntPtr x in ids) ILFree(x);
    Type t = Type.GetTypeFromCLSID(new Guid("AD54D7CA-052D-4730-B0F2-2BA34D3438DC"), true);
    IExplorerCommand c = (IExplorerCommand)Activator.CreateInstance(t);
    return c.Invoke(arr, IntPtr.Zero);
  }
  public static int Front(int[] pids) {
    var set = new HashSet<uint>(); foreach (int x in pids) set.Add((uint)x);
    var found = new List<IntPtr>();
    EnumWindows((h, l) => { uint pid; GetWindowThreadProcessId(h, out pid); if (set.Contains(pid) && IsWindowVisible(h)) found.Add(h); return true; }, IntPtr.Zero);
    foreach (IntPtr h in found) {
      if (IsIconic(h)) ShowWindow(h, 9);
      SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x43);           // 맨 위(최상위)로
      keybd_event(0x12, 0, 0, UIntPtr.Zero); SetForegroundWindow(h); keybd_event(0x12, 0, 2, UIntPtr.Zero);
    }
    return found.Count;
  }
  public static int Count(int[] pids) {
    var set = new HashSet<uint>(); foreach (int x in pids) set.Add((uint)x);
    int n = 0;
    EnumWindows((h, l) => { uint pid; GetWindowThreadProcessId(h, out pid); if (set.Contains(pid) && IsWindowVisible(h)) n++; return true; }, IntPtr.Zero);
    return n;
  }
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string name);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
  // 작업표시줄 숨기기/다시 보이기 (보조 모니터 작업표시줄 포함)
  public static void Taskbar(bool show) {
    var list = new List<IntPtr>(); IntPtr m = FindWindow("Shell_TrayWnd", null); if (m != IntPtr.Zero) list.Add(m);
    EnumWindows((h, l) => { var sb = new StringBuilder(64); GetClassName(h, sb, 64); if (sb.ToString() == "Shell_SecondaryTrayWnd") list.Add(h); return true; }, IntPtr.Zero);
    foreach (IntPtr h in list) ShowWindow(h, show ? 8 : 0);
  }
  public static void FrontH(long hv) {
    IntPtr h = new IntPtr(hv); if (IsIconic(h)) ShowWindow(h, 9);
    keybd_event(0x12, 0, 0, UIntPtr.Zero); SetForegroundWindow(h); keybd_event(0x12, 0, 2, UIntPtr.Zero);
  }
}`;
const NATIVE_PS = String.raw`
$ErrorActionPreference='Stop'
$dll=Join-Path $env:MM_DATA 'mmnative-3.dll'
if(-not (Test-Path -LiteralPath $dll)){
  $tmp=Join-Path $env:MM_DATA ('mmnative-3.'+$PID+'.tmp.dll')
  Add-Type -TypeDefinition $env:MM_CS -OutputAssembly $tmp -OutputType Library
  try { Move-Item -LiteralPath $tmp -Destination $dll -Force } catch { if(-not (Test-Path -LiteralPath $dll)){ $dll=$tmp } }
}
Add-Type -Path $dll
$mode=$env:MM_MODE
if($mode -eq 'tbshow'){ [MMQS]::Taskbar($true); 'ok'; exit }
$paths=@($env:MM_P -split '\|' | Where-Object { $_ })
if($env:MM_TB -eq '1'){ [MMQS]::Taskbar($false) }
if($mode -eq 'reveal'){ Start-Process -FilePath 'explorer.exe' -ArgumentList ('/select,"'+$paths[0]+'"'); 'ok'; exit }
$how='com'
try { $hr=[MMQS]::Send([string[]]$paths); if($hr -ne 0){ throw ('Invoke 0x{0:X8}' -f $hr) } } catch {
  $how='exe'
  $l=Join-Path $env:ProgramFiles 'Google\NearbyShare\nearby_share_launcher.exe'
  if(-not (Test-Path -LiteralPath $l)){ if($env:MM_TB -eq '1'){ [MMQS]::Taskbar($true) }; 'none'; exit }
  Start-Process -FilePath $l -ArgumentList (($paths | ForEach-Object { '"'+$_+'"' }) -join ' ')
}
for($i=0;$i -lt 40;$i++){
  Start-Sleep -Milliseconds 250
  $ids=@(Get-Process -Name 'nearby_share','nearby_share_launcher' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
  if($ids.Count -and [MMQS]::Front([int[]]$ids) -gt 0){ Start-Sleep -Milliseconds 600; [void][MMQS]::Front([int[]]$ids); $how+='+front'; break }
}
[Console]::Out.WriteLine($how); [Console]::Out.Flush()
# Quick Share 창이 닫히면(또는 숨겨지면) 작업표시줄을 되돌리고 우리 프로그램 창을 다시 앞으로 (최대 15분 동안 지켜봄)
if($how -like '*front' -and $env:MM_HWND){
  for($k=0;$k -lt 1800;$k++){
    Start-Sleep -Milliseconds 500
    $ids=@(Get-Process -Name 'nearby_share','nearby_share_launcher' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    if(-not $ids.Count -or [MMQS]::Count([int[]]$ids) -eq 0){ Start-Sleep -Milliseconds 200; [MMQS]::FrontH([long]$env:MM_HWND); break }
  }
}`;
const TB_FLAG = () => path.join(app.getPath('userData'), 'taskbar-hidden.flag');
let tbHidden = false;
function runNative(mode, extra, sync) {
  const env = { ...process.env, MM_MODE: mode, MM_DATA: app.getPath('userData'), MM_CS: NATIVE_CS, ...(extra || {}) };
  const args = ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', NATIVE_PS];
  const cp = require('child_process');
  if (sync) { try { cp.spawnSync('powershell.exe', args, { env, windowsHide: true, timeout: 15000 }); } catch {} return null; }
  return cp.spawn('powershell.exe', args, { env, windowsHide: true });
}
// 우리 프로그램이 전체화면일 때만, 다른 창(Quick Share·탐색기)을 띄우는 동안 작업표시줄을 숨김
const wantHideTb = () => flags.hideTaskbar && process.platform === 'win32' && !!win && !win.isDestroyed() && win.isFullScreen();
function markTbHidden() { tbHidden = true; try { fs.writeFileSync(TB_FLAG(), '1'); } catch {} }
function restoreTaskbar(sync) {
  if (process.platform !== 'win32') return;
  if (!tbHidden && !fs.existsSync(TB_FLAG())) return;
  tbHidden = false; try { fs.unlinkSync(TB_FLAG()); } catch {}
  const c = runNative('tbshow', null, sync); if (c) c.on('error', () => {});
}
app.on('will-quit', () => restoreTaskbar(true));          // 종료할 때 항상 복구
/* ---------- 썸네일 디스크 캐시 + 폴더 전체 미리 만들기 ---------- */
const THUMB_DIR = () => path.join(app.getPath('userData'), 'thumbs');
const THUMB_LIMIT = 10 * 1024 * 1024 * 1024;         // 2.0.6.9 캐시 최대 10GB (넘으면 오래된 것부터 정리 · 미리 잡아 두는 용량 아님). 2GB였을 때는 파일 4~5만 개면 다 만들기 전에 지우고 다시 만들기를 반복
let thumbDirReady = false;
const cacheFile = (p, size, mtime, fsize) => path.join(THUMB_DIR(), crypto.createHash('sha1').update(p + '|' + mtime + '|' + fsize + '|' + size).digest('hex') + '.jpg');
/* 2.0.6.2 아주 작은 미리보기(긴 쪽 96px): 스크롤바를 빠르게 끌 때 칸이 비지 않게 화면이 폴더 전체 분을 메모리에 들고 있음.
   큰 썸네일을 만들거나 캐시에서 읽을 때 함께 만들어 userData\minis 에 저장하고, 만들어지는 대로 화면에 묶어서 보냄 */
const MINI_DIR = () => path.join(app.getPath('userData'), 'minis');
let miniDirReady = false; const miniKnown = new Set(); let miniOut = [], miniT = 0;
const miniKey = (p, mtime, fsize) => crypto.createHash('sha1').update(p + '|' + mtime + '|' + fsize + '|mini96').digest('hex');
function miniSend(p, b) { miniOut.push([p, b]); if (!miniT) miniT = setTimeout(() => { miniT = 0; const out = miniOut.splice(0, miniOut.length); try { if (win && !win.isDestroyed() && out.length) win.webContents.send('minis', out); } catch {} }, 400); }
const MINI_ON = false;      // 2.0.7.1 시험: 작은 미리보기 만들지 않음 (true로 바꾸면 2.0.7.0과 같음)
async function makeMini(p, mtime, fsize, big) {
  if (!MINI_ON) return;
  try {
    if (mtime == null || fsize == null || !big || !big.length) return;
    const k = miniKey(p, mtime, fsize); if (miniKnown.has(k)) return;
    const mf = path.join(MINI_DIR(), k + '.jpg');
    try { await fs.promises.access(mf); miniKnown.add(k); return; } catch {}
    const img = nativeImage.createFromBuffer(big); if (img.isEmpty()) return;
    const s = img.getSize(); const L = 96;
    const r = s.width >= s.height ? img.resize({ width: Math.min(L, s.width), quality: 'good' }) : img.resize({ height: Math.min(L, s.height), quality: 'good' });
    const b = r.toJPEG(70);
    if (!miniDirReady) { fs.mkdirSync(MINI_DIR(), { recursive: true }); miniDirReady = true; }
    const tmp = mf + '.' + process.pid + '.tmp'; await fs.promises.writeFile(tmp, b); await fs.promises.rename(tmp, mf);
    miniKnown.add(k); miniSend(p, b);      // 2.0.7.0 새로 만든 작은 미리보기는 다시 화면으로 보냄 (화면이 메모리에 들고 있음)
  } catch {}
}
async function getThumb(p, size, mtime, fsize, fresh) {
  const useCache = mtime != null && fsize != null;
  let cf = null;
  try {
    if (useCache) {
      cf = cacheFile(p, size, mtime, fsize);
      if (fresh) { try { await fs.promises.unlink(cf); } catch {} }          // 2.0.0.1 다시 만들기: 잘못 저장된 캐시는 지우고 새로
      else { try { const b = await fs.promises.readFile(cf); if (b.length) { makeMini(p, mtime, fsize, b); return b; } } catch {} }
    }
    const img = await nativeImage.createThumbnailFromPath(p, { width: size, height: size });
    if (img.isEmpty()) return null;
    const buf = img.toJPEG(85);
    if (useCache) makeMini(p, mtime, fsize, buf);
    if (cf) {
      try {
        if (!thumbDirReady) { fs.mkdirSync(THUMB_DIR(), { recursive: true }); thumbDirReady = true; }
        const tmp = cf + '.' + process.pid + '.tmp';
        await fs.promises.writeFile(tmp, buf); await fs.promises.rename(tmp, cf);
      } catch {}
    }
    return buf;
  } catch { return null; }
}
// 화면에서 가까운 순서로 정렬된 목록을 받아 폴더 전체를 조용히 계속 만들어 둠 (창을 보고 있지 않거나 사진을 열어 둔 때도 진행)
let warmList = [], warmDone = null, warmSize = 700, warmActive = 0, warmCenter = 0, warmFwd = true, warmLo = -1, warmHi = 0;
function warmSet(list, size, center, dir) {
  warmList = Array.isArray(list) ? list : []; warmDone = new Uint8Array(warmList.length); warmSize = size || 700;
  warmFocus(center, dir);
}
function warmFocus(center, dir) {               // 화면 위치가 바뀌면 그 위치에서 가까운 순서로 다시 시작 (이미 만든 것은 건너뜀)
  warmCenter = Math.max(0, Math.min(warmList.length, center | 0)); warmFwd = (dir | 0) >= 0;
  warmLo = warmCenter - 1; warmHi = warmCenter;
  warmRun();
}
function warmNext() {
  const n = warmList.length;
  while (warmHi < n && warmDone[warmHi]) warmHi++;
  while (warmLo >= 0 && warmDone[warmLo]) warmLo--;
  const dHi = warmHi < n ? (warmHi - warmCenter) * (warmFwd ? 1 : 1.6) : Infinity;
  const dLo = warmLo >= 0 ? (warmCenter - warmLo) * (warmFwd ? 1.6 : 1) : Infinity;
  if (dHi === Infinity && dLo === Infinity) return -1;
  const i = dHi <= dLo ? warmHi : warmLo; warmDone[i] = 1; return i;
}
// 2.0.8.1 OneDrive 안전 모드: OneDrive 폴더 안 파일은 폴더 전체 미리 만들기에서 뺌 (온라인 전용 파일을 통째로 내려받지 않게)
const CLOUD_ROOTS = [process.env.OneDriveConsumer, process.env.OneDrive, process.env.OneDriveCommercial].filter(Boolean).map((r) => r.replace(/[\\/]+$/, '').toLowerCase());
const cloudSeen = new Set();      // 2.0.8.2 OneDrive뿐 아니라 Dropbox·iCloud 등 모든 클라우드 파일(목록을 읽을 때 리파스 포인트로 나온 파일)
const isCloud = (p) => { const l = String(p || '').toLowerCase(); return cloudSeen.has(l) || CLOUD_ROOTS.some((r) => l === r || l.startsWith(r + '\\')); };
function warmRun() {
  while (warmActive < 2) {
    const i = warmNext(); if (i < 0) return;
    const [p, mtime, fsize] = warmList[i] || [];
    if (!p || isCloud(p)) continue;
    warmActive++;
    (async () => {
      try {
        const cf = cacheFile(p, warmSize, mtime, fsize);
        try { await fs.promises.access(cf); if (MINI_ON && !miniKnown.has(miniKey(p, mtime, fsize))) { try { await makeMini(p, mtime, fsize, await fs.promises.readFile(cf)); } catch {} } return; } catch {}              // 이미 만들어 둔 것은 건너뜀 (2.0.6.2 작은 미리보기가 없으면 그것만 만듦)
        await getThumb(p, warmSize, mtime, fsize);
      } catch {} finally { warmActive--; warmRun(); }
    })();
  }
}
async function pruneThumbCache() {
  try {
    const dir = THUMB_DIR(); const names = (await fs.promises.readdir(dir)).filter((n) => n.endsWith('.jpg'));
    const infos = [];
    let total = 0;
    for (const n of names) { try { const st = await fs.promises.stat(path.join(dir, n)); infos.push({ n, size: st.size, t: st.mtimeMs }); total += st.size; } catch {} }
    if (total <= THUMB_LIMIT) return;
    infos.sort((a, b) => a.t - b.t);
    for (const f of infos) { if (total <= THUMB_LIMIT * 0.75) break; try { await fs.promises.unlink(path.join(dir, f.n)); total -= f.size; } catch {} }
  } catch {}
}

/* ---------- 2.0.4.4 창 크기 — 원점으로 (HTML 버전처럼 윈도우 기본 동작 그대로) ----------
   · 최대화 / 이전 크기 = 윈도우 기본 최대화 (작업표시줄 보임 · 윈도우의 부드러운 전환 · 더블클릭·화면 위로 끌어 붙이기·Win+↑ 모두 기본 그대로)
   · 재생화면(사진·영상 크게 보기)을 열 때 창이 최대화 상태면 작업표시줄까지 덮음(전체화면) → 닫으면 다시 최대화 ('보는 동안만 덮기')
     최대화 상태에서 전체화면에 들어갔다 나오면 윈도우가 최대화로 되돌려 줌 → 원하는 결과와 같아서 윈도우와 부딪히지 않음
   · 덮은 상태에서 '이전 크기'(버튼·엔터·위쪽 막대 더블클릭) = 덮기 풀기 → 보통 창
   · 2.0.1.7~2.0.4.3에 덧붙였던 큰 화면 전환 장치(덮개 창·투명 처리·위치 보정·더블클릭 가로채기 등)는 모두 뺌 */
const flogG = (m) => { try { fs.appendFileSync(path.join(app.getPath('userData'), 'fullscreen.log'), new Date().toISOString() + ' ' + m + '\n'); } catch {} };
let restoringMaxUntil = 0;                 // (영상 전체화면에서 돌아올 때 쓰는 값 — leaveFs)
let lbOpen = false;                        // 재생화면이 열려 있는지 (화면에서 알려 줌: viewCover)
let uncoverToNormal = false;               // 덮은 상태에서 '이전 크기' → 덮기를 풀고 보통 창으로 가는 중
function coverOn() {                       // 최대화 + 재생화면 → 작업표시줄까지 덮기
  if (!win || win.isDestroyed() || fsState || bigMode || !lbOpen || !win.isMaximized() || win.isFullScreen()) return;
  bigMode = true; win.setFullScreen(true); flogG('덮기 켬');
}
function coverOff(toNormal) {              // 덮기 풀기 → 최대화로 돌아감 (toNormal: 이어서 보통 창으로)
  if (!win || win.isDestroyed() || !bigMode) return;
  bigMode = false; uncoverToNormal = !!toNormal;
  win.setFullScreen(false); flogG('덮기 끔' + (toNormal ? ' → 보통 창' : ''));
  if (toNormal) {
    const t0 = Date.now();
    const tick = () => {
      if (!win || win.isDestroyed() || !uncoverToNormal) return;
      if (win.isMaximized() && !win.isFullScreen()) { uncoverToNormal = false; win.unmaximize(); flogG('→ 보통 창'); }
      else if (Date.now() - t0 < 700) setTimeout(tick, 15);
      else uncoverToNormal = false;
    };
    tick();
  }
}
function winMaxToggle() {                  // 최대화 버튼 · 엔터
  if (!win || win.isDestroyed()) return;
  if (bigMode) { coverOff(true); return; }                         // 덮은 상태 → 보통 창
  if (win.isFullScreen()) { win.setFullScreen(false); return; }    // (예외) 다른 이유로 전체화면이면 풀기만
  if (win.isMaximized()) win.unmaximize(); else win.maximize();    // 윈도우 기본 (재생화면이면 'maximize' 이벤트에서 덮기)
}

// 2.0.4.5 창 바탕색: 화면이 알려 준 바탕색을 바로 쓰고(창 크기를 끌 때 드러나는 부분), 다음 실행 때 첫 화면 색으로도 씀
const WINBG_FILE = () => path.join(app.getPath('userData'), 'winbg.txt');
const okColor = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
function savedWinBg() { try { const c = fs.readFileSync(WINBG_FILE(), 'utf8').trim(); if (okColor(c)) return c; } catch {} return '#09090a'; }      // 처음엔 기본 테마(블랙) 바탕
function createWindow() {
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    show: false, width: 1400, height: 900, minWidth: 900, minHeight: 600,
    backgroundColor: savedWinBg(), title: '한눈', autoHideMenuBar: true, frame: false,      // 2.0.4.5 마지막 화면 바탕색으로 (흰 번쩍임·흰 줄 없게)
    icon: path.join(ROOT, 'build', 'icon.png'),
    webPreferences: { preload: preloadPath(), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  // 2.0.4.4 처음에는 윈도우 기본 최대화 상태로 표시 (작업표시줄 보임 · 예전엔 전체화면으로 켜졌음)
  // 2.0.4.6 첫 화면이 그려지기 '전에' 최대화 → 첫 화면부터 최대화 크기로 그려짐 (예전엔 작은 크기로 그린 뒤 최대화해서, 새로 드러난 부분이 하얗게 번쩍였음)
  //         그동안은 창 바탕색(마지막 화면 바탕색)으로 보임. 보통 창 크기·위치는 처음 크기(1400×900 가운데)로 기억됨
  // 2.0.4.7 녹화 확인: 창을 보이게 한 순간 화면이 아직 없어서 하얀 창이 0.2초 보였음 →
  //         창을 완전히 투명하게 한 채 최대화(이때 윈도우의 창 열림 효과도 안 보임) → 화면이 첫 장면을 다 그렸다고 알리면(shown) 한 번에 보이게
  let shownDone = false;
  const reveal = (why) => { if (shownDone || !win || win.isDestroyed()) return; shownDone = true; try { win.setOpacity(1); } catch {} if (!win.isVisible()) win.show(); flogG('창 보이기: ' + why); };
  try { win.setOpacity(0); } catch {}
  win.maximize();
  ipcMain.removeHandler('shown'); ipcMain.handle('shown', () => { setTimeout(() => reveal('첫 화면 준비'), 30); return true; });
  setTimeout(() => reveal('3초 안전 시간'), 3000);
  // 전체화면(영상 전체화면, F 키 등): 윈도우 작업표시줄까지 덮어서 화면을 꽉 채움
  // (동작 기록: %APPDATA%\MediaManager\fullscreen.log — 문제가 있을 때 이 파일을 보내 주세요)
  const flog = (m) => { try { fs.appendFileSync(path.join(app.getPath('userData'), 'fullscreen.log'), new Date().toISOString() + ' ' + m + '\n'); } catch {} };
  const alive = () => win && !win.isDestroyed();
  const step = (name, fn) => { try { fn(); } catch (e) { flog(name + ' 오류: ' + e.message); } };
  const coverScreen = () => {
    if (!alive() || !fsState) return;
    step('cover', () => {
      const d = screen.getDisplayMatching(win.getBounds());
      win.setAlwaysOnTop(true, 'screen-saver');
      win.setBounds(d.bounds);
      flog('cover → ' + JSON.stringify(d.bounds) + ' max=' + win.isMaximized() + ' fs=' + win.isFullScreen());
    });
  };
  enterFs = () => {
    if (fsState || !alive()) return;
    fsState = { max: win.isMaximized(), bounds: win.getNormalBounds(), big: bigMode };
    flog('enter max=' + fsState.max + ' big=' + bigMode);
    if (bigMode) return;                                  // 이미 작업표시줄까지 덮은 큰 화면이면 그대로 둠
    setTimeout(() => step('unmax', () => { if (alive() && fsState && win.isMaximized()) win.unmaximize(); }), 60);
    setTimeout(() => step('fs', () => { if (alive() && fsState && !win.isFullScreen()) win.setFullScreen(true); }), 200);
    setTimeout(coverScreen, 350);
    setTimeout(coverScreen, 800);
    setTimeout(() => step('kiosk', () => { if (alive() && fsState) { win.setKiosk(true); flog('kiosk on'); } }), 1000);
  };
  leaveFs = () => {
    const st = fsState; fsState = null;
    if (!alive()) return;
    flog('leave');
    step('leave', () => { if (!(st && st.big)) { win.setKiosk(false); win.setAlwaysOnTop(false); } });
    setTimeout(() => step('restore', () => {
      if (!alive()) return;
      if (st && st.big) { if (!lbOpen) { coverOff(false); return; } if (!win.isFullScreen()) win.setFullScreen(true); return; }   // 덮은 상태였으면 그대로 (재생화면을 이미 닫았으면 덮기 풀기)
      if (win.isFullScreen()) win.setFullScreen(false);
      if (st && st.max) { restoringMaxUntil = Date.now() + 1500; win.maximize(); } else if (st) win.setBounds(st.bounds);
    }), 80);
  };
  win.webContents.on('enter-html-full-screen', () => enterFs());
  win.webContents.on('leave-html-full-screen', () => leaveFs());
  // 2.0.4.4 최대화되면(버튼·더블클릭·끌어 붙이기·Win+↑) 재생화면이 열려 있을 때만 작업표시줄까지 덮기
  win.on('maximize', () => {
    flogG('ev maximize');
    if (uncoverToNormal || Date.now() < restoringMaxUntil || fsState) return;
    if (lbOpen) setImmediate(() => step('cover', coverOn));
  });
  win.on('unmaximize', () => flogG('ev unmaximize'));
  win.on('enter-full-screen', () => flogG('ev enter-full-screen'));
  win.on('leave-full-screen', () => flogG('ev leave-full-screen'));
  // 덮은 상태(전체화면)에서는 윈도우가 위쪽 막대 더블클릭을 무시함 → 이때만 '이전 크기'로 (그 밖의 더블클릭은 윈도우 기본 그대로)
  if (process.platform === 'win32' && typeof win.hookWindowMessage === 'function') {
    try {
      win.hookWindowMessage(0x00A3, (wParam) => {                 // WM_NCLBUTTONDBLCLK
        try {
          const ht = Buffer.isBuffer(wParam) && wParam.length >= 4 ? wParam.readUInt32LE(0) : -1;
          if (ht === 2 && bigMode && !fsState) setImmediate(() => { if (alive() && bigMode) winMaxToggle(); });
        } catch {}
      });
    } catch {}
  }
  win.on('blur', () => { if (fsState && !picking) win.setAlwaysOnTop(false); });      // 다른 프로그램으로 전환하면 위에 고정하지 않음
  win.on('focus', () => { if (fsState) coverScreen(); if (tbHidden) restoreTaskbar(false); });
  setTimeout(() => restoreTaskbar(false), 1500);            // 지난번에 숨긴 채로 꺼졌다면 시작할 때 복구
  win.loadURL('media://app/index.html');
  // Ctrl+Shift+R : 업데이트한 화면을 취소하고 프로그램에 내장된 처음 화면으로 되돌리기
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'r') { e.preventDefault(); resetAll(); }
  });
}

// 업데이트 적용: 받은 파일(index.html / app-main.js / preload.js)을 프로그램 창에 끌어다 놓으면 적용 (다시 빌드할 필요 없음)
// 여러 파일을 한꺼번에 놓아도 확인 창 한 번, 다시 시작 한 번으로 모두 적용
async function applyFile(srcs) {
  try {
    const list = [...new Set(Array.isArray(srcs) ? srcs : [srcs])].filter(Boolean);
    if (!list.length) return false;
    const jobs = [];
    for (const src of list) {
      const st = await fs.promises.stat(src);
      if (!st.isFile() || st.size > 8 * 1024 * 1024) throw new Error(path.basename(src) + ': 파일 형식 또는 크기가 올바르지 않습니다.');
      const name = path.basename(src), low = name.toLowerCase();
      const txt = await fs.promises.readFile(src, 'utf8');
      let kind, dst, restart = false;
      if (/\.html?$/.test(low)) {
        if (!/<html/i.test(txt) || !txt.includes('window.api')) throw new Error(name + ': 올바른 화면 수정 파일이 아닙니다.');
        kind = '화면'; dst = path.join(UI_DIR(), 'index.html');
      } else if (low === 'app-main.js' || low === 'preload.js') {
        try { new vm.Script(txt, { filename: name }); } catch (e) { throw new Error(name + ': 파일에 문법 오류가 있습니다: ' + e.message); }
        if (low === 'app-main.js' && !txt.includes('ipcMain')) throw new Error(name + ': 올바른 프로그램 기능 파일이 아닙니다.');
        if (low === 'preload.js' && !txt.includes('contextBridge')) throw new Error(name + ': 올바른 프로그램 기능 파일이 아닙니다.');
        kind = '기능'; dst = path.join(CODE_DIR(), low); restart = true;
      } else throw new Error(name + ': 지원하지 않는 파일입니다. (index.html, app-main.js, preload.js 만 적용할 수 있습니다)');
      jobs.push({ name, kind, dst, txt, restart });
    }
    const restart = jobs.some((j) => j.restart);
    const r = await dialog.showMessageBox(win, { type: 'question', buttons: [restart ? '적용 후 다시 시작' : '적용', '취소'], defaultId: 0, cancelId: 1, title: '업데이트',
      message: jobs.length > 1 ? `새 파일 ${jobs.length}개를 한꺼번에 적용할까요?` : `새 ${jobs[0].kind} 파일을 적용할까요?`, detail: jobs.map((j) => j.name).join('\n') + '\n\n(되돌리려면 Ctrl+Shift+R)' });
    if (r.response !== 0) return false;
    for (const j of jobs) {
      fs.mkdirSync(path.dirname(j.dst), { recursive: true });
      if (fs.existsSync(j.dst)) fs.copyFileSync(j.dst, j.dst + '.prev');
      fs.writeFileSync(j.dst, j.txt, 'utf8');
    }
    if (restart) relaunchApp(); else win.webContents.reloadIgnoringCache();
    return true;
  } catch (e) {
    await dialog.showMessageBox(win, { type: 'error', title: '업데이트', message: '적용하지 못했습니다.', detail: String((e && e.message) || e) });
    return false;
  }
}
// 업데이트를 모두 취소하고 프로그램에 내장된 처음 상태로 되돌리기
async function resetAll() {
  const files = [path.join(UI_DIR(), 'index.html'), path.join(CODE_DIR(), 'app-main.js'), path.join(CODE_DIR(), 'preload.js')].filter((f) => fs.existsSync(f));
  if (!files.length) { await dialog.showMessageBox(win, { type: 'info', title: '업데이트', message: '적용된 업데이트가 없습니다. (처음 상태 사용 중)' }); return; }
  const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['되돌리고 다시 시작', '취소'], defaultId: 1, cancelId: 1, title: '업데이트', message: '적용한 업데이트를 모두 취소하고 처음 상태로 되돌릴까요?' });
  if (r.response !== 0) return;
  for (const f of files) fs.rmSync(f, { force: true });
  relaunchApp();
}

/* 2.0.5.8 바로가기 이름 '한눈' → 'HANNUN 2.0' (예전 설치 파일로 깔린 PC). 바탕화면·시작 메뉴에서
   이 프로그램(Hannun.exe)을 가리키는 '한눈.lnk'만 이름을 바꿈. 원격 스위치 renameShortcut=false 면 안 함 */
function renameShortcuts() {
  if (process.platform !== 'win32' || !app.isPackaged || flags.renameShortcut === false) return;
  const exe = process.execPath.toLowerCase();
  const dirs = [];
  try { dirs.push(app.getPath('desktop')); } catch {}
  try { dirs.push(path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs')); } catch {}
  for (const d of dirs) {
    try {
      const o = path.join(d, '한눈.lnk'), n = path.join(d, 'HANNUN 2.0.lnk');
      if (!fs.existsSync(o) || fs.existsSync(n)) continue;
      let t = null; try { t = shell.readShortcutLink(o); } catch {}
      if (!t || !t.target || path.resolve(t.target).toLowerCase() !== exe) continue;
      fs.renameSync(o, n); flogG('바로가기 이름 바꿈: ' + n);
    } catch (e) { flogG('바로가기 이름 바꾸기 실패: ' + d + ' ' + (e && e.message)); }
  }
}

app.whenReady().then(() => {
  setTimeout(() => { try { renameShortcuts(); } catch {} }, 8000);      // 2.0.5.8 업데이트 확인(원격 스위치)이 끝난 뒤
  protocol.handle('media', async (req) => {
    const u = new URL(req.url);
    if (u.pathname === '/m/') {                                                                // 2.0.6.8 작은 미리보기(긴 쪽 96px) — 칸이 화면에 나올 때 그 칸 것만
      try {
        const q = u.searchParams, b = await fs.promises.readFile(path.join(MINI_DIR(), miniKey(q.get('p'), Number(q.get('t')), Number(q.get('s'))) + '.jpg'));
        return new Response(b, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'max-age=86400' } });
      } catch { return new Response('not found', { status: 404 }); }
    }
    if (u.pathname.startsWith('/f/')) {                                                          // 사용자의 파일
      try { return await serveFile(decodeURIComponent(u.pathname.slice(3)), req); }
      catch { return new Response('not found', { status: 404 }); }
    }
    let p;
    {                                                                                            // 앱 화면 파일
      p = path.join(APP_DIR, decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html');
      if (!p.startsWith(APP_DIR)) return new Response('forbidden', { status: 403 });
      if (path.relative(APP_DIR, p) === 'index.html') { const o = path.join(UI_DIR(), 'index.html'); if (fs.existsSync(o)) p = o; }   // 업데이트한 화면이 있으면 우선 사용
    }
    try { return await net.fetch(pathToFileURL(p).toString(), { headers: req.headers, bypassCustomProtocolHandlers: true }); }
    catch { return new Response('not found', { status: 404 }); }
  });

  // 폴더/디스크 선택 (여러 개 가능)
  ipcMain.handle('applyUi', (_e, p) => applyFile(p));
  // 새 버전 확인: 지금보다 새 버전이 있으면 {version, notes} / 없거나 인터넷이 안 되면 null
  ipcMain.handle('flags', () => ({ ...flags }));
  ipcMain.handle('updCheck', async (_e, cur) => {
    try { const m = await updManifest(); return verCmp(m.version, cur) > 0 ? { version: m.version, notes: Array.isArray(m.notes) ? m.notes.slice(0, 5) : [] } : null; }
    catch (e) { return { error: (e && e.name === 'AbortError') ? '응답 없음' : String((e && e.message) || e).slice(0, 120) }; }   // 연결 실패는 '최신 버전'과 구분
  });
  // 2.0.6.2 지난 버전들의 바뀐 점 (업데이트 후 '바뀐 점' 창용)
  ipcMain.handle('updHistory', async () => {
    try { const m = await updManifest(); const h = Array.isArray(m.history) ? m.history : (m.version ? [{ version: m.version, notes: m.notes }] : []);
      return h.filter((x) => x && typeof x.version === 'string').slice(0, 60).map((x) => ({ version: x.version, notes: (Array.isArray(x.notes) ? x.notes : []).slice(0, 10).map(String) })); }
    catch { return null; }
  });
  // 업데이트 실행: 모든 파일을 먼저 내려받아 확인한 뒤에만 교체 (하나라도 실패하면 아무것도 바꾸지 않음)
  ipcMain.handle('updApply', async (_e, cur) => {
    try {
      const m = await updManifest();
      if (verCmp(m.version, cur) <= 0) return { ok: false, msg: '이미 최신 버전입니다' };
      const got = [];
      for (const f of m.files) {
        if (!UPD_TARGET[f.path] || !f.url || !/^[0-9a-f]{64}$/i.test(f.sha256 || '')) throw new Error('알 수 없는 파일: ' + f.path);
        const buf = Buffer.from(await (await updFetch(UPD_BASE + f.url, 60000)).arrayBuffer());
        const h = crypto.createHash('sha256').update(buf).digest('hex');
        if (h.toLowerCase() !== f.sha256.toLowerCase()) throw new Error('파일이 손상되었습니다 (' + f.path + ')');
        got.push([UPD_TARGET[f.path](), buf]);
      }
      const tag = '.v' + String(cur || 'old').replace(/\D/g, '') + '-backup';
      for (const [dst, buf] of got) {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        if (fs.existsSync(dst)) { try { fs.copyFileSync(dst, dst + tag); } catch {} }
        const tmp = dst + '.upd.tmp'; fs.writeFileSync(tmp, buf); fs.renameSync(tmp, dst);
      }
      setTimeout(relaunchApp, 300);
      return { ok: true, version: m.version };
    } catch (e) { return { ok: false, msg: (e && e.name === 'AbortError') ? '서버 응답이 없습니다' : (e && e.message) || String(e) }; }
  });
  ipcMain.handle('pickDirs', async () => {
    const opts = { title: '폴더 또는 디스크 선택', properties: ['openDirectory', 'multiSelections'] };
    if (process.platform === 'win32') opts.defaultPath = '::{20D04FE0-3AEA-1069-A2D8-08002B30309D}';   // '내 PC'(C:, D: 디스크 목록)에서 시작
    // 전체화면에서 폴더 선택창이 뜰 때 작업표시줄이 나타나지 않도록, 선택창이 열려 있는 동안 프로그램 창을 최상단으로 유지
    const full = win.isFullScreen() || !!fsState;
    picking = true;
    if (full) { try { win.setAlwaysOnTop(true, 'screen-saver'); } catch {} }
    let r;
    try { r = await dialog.showOpenDialog(win, opts); }
    finally {
      picking = false;
      if (full && !fsState) { try { win.setAlwaysOnTop(false); } catch {} }
    }
    return r.canceled ? [] : r.filePaths;
  });
  // 폴더 내용: 하위 폴더 이름 + 사진/영상 파일(크기·수정일 포함)
  ipcMain.handle('list', async (_e, p) => {
    try {
      const ents = await fs.promises.readdir(p, { withFileTypes: true });
      const dirs = [], cand = [], links = [], cloudN = new Set();
      for (const e of ents) { if (e.isDirectory()) dirs.push(e.name); else if (e.isFile()) { if (EXT.test(e.name)) cand.push(e.name); } else if (e.isSymbolicLink()) links.push(e.name); }
      // 2.0.8.0 OneDrive 등 클라우드 자리표시자(리파스 포인트)는 Dirent가 '링크'로 나와 건너뛰었음 → lstat으로 다시 확인해 폴더/파일이면 포함. 진짜 링크·정션(lstat도 링크)은 그대로 건너뜀(무한 반복 방지)
      for (let i = 0; i < links.length; i += 200) {
        await Promise.all(links.slice(i, i + 200).map(async (n) => { try { const st = await fs.promises.lstat(path.join(p, n)); if (st.isSymbolicLink()) return; if (st.isDirectory()) dirs.push(n); else if (st.isFile() && EXT.test(n)) { cand.push(n); cloudN.add(n); } } catch {} }));      // 2.0.8.2 이렇게 찾은 파일 = 클라우드(온라인 전용일 수 있음)
      }
      const files = [];
      for (let i = 0; i < cand.length; i += 200) {
        const part = await Promise.all(cand.slice(i, i + 200).map(async (n) => {
          try { const fp = path.join(p, n), st = await fs.promises.stat(fp); if (cloudN.has(n)) { cloudSeen.add(fp.toLowerCase()); return { name: n, size: st.size, mtime: st.mtimeMs, cloud: 1 }; } return { name: n, size: st.size, mtime: st.mtimeMs }; } catch { return null; }
        }));
        for (const f of part) if (f) files.push(f);
      }
      return { dirs, files };
    } catch { return { dirs: [], files: [] }; }
  });
  // 1.2.2.7 폴더 추가 창: 디스크 이름(PC에 등록된 볼륨 이름) · 숨김 폴더 빼고 하위 폴더 목록
  let driveCache = null, driveAt = 0;
  ipcMain.handle('drives', async () => {
    if (process.platform !== 'win32') return [];
    if (driveCache && Date.now() - driveAt < 60000) return driveCache;
    const cp = require('child_process');
    const ps = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_LogicalDisk | ForEach-Object { $_.DeviceID + '|' + $_.VolumeName + '|' + $_.DriveType + '|' + $_.Size + '|' + $_.FreeSpace }";      // 2.0.8.0 크기·남은 용량 추가
    const out = await new Promise((res) => { cp.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 8000, encoding: 'utf8' }, (err, so) => res(err ? '' : String(so || ''))); });
    const list = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => { const [id, name, t, sz, fr] = l.split('|'); return { l: (id || '').replace(':', ''), name: (name || '').trim(), type: +t || 0, size: +sz || 0, free: +fr || 0 }; }).filter((d) => /^[A-Z]$/i.test(d.l));
    if (list.length) { driveCache = list; driveAt = Date.now(); }
    return list;
  });
  // 2.0.8.0 폴더 추가 창 왼쪽 목록: OneDrive · 바탕 화면 · 다운로드 · 문서 · 사진 · 동영상 · 음악 (윈도우에 실제로 설정된 위치, 있는 것만)
  ipcMain.handle('knownDirs', async () => {
    const cand = [], out = [];
    const od = process.env.OneDriveConsumer || process.env.OneDrive || process.env.OneDriveCommercial;
    if (od) cand.push([path.basename(od), od, 'cloud']);
    for (const [label, key, icon] of [['바탕 화면', 'desktop', 'monitor'], ['다운로드', 'downloads', 'download'], ['문서', 'documents', 'doc'], ['사진', 'pictures', 'image'], ['동영상', 'videos', 'video'], ['음악', 'music', 'music']]) { try { cand.push([label, app.getPath(key), icon]); } catch {} }
    for (const [label, p, icon] of cand) { try { const st = await fs.promises.stat(p); if (st.isDirectory()) out.push({ label, p, icon }); } catch {} }
    return out;
  });
  ipcMain.handle('visibleDirs', async (_e, p) => {
    if (process.platform !== 'win32') return null;
    const cp = require('child_process');
    const dir = String(p || '');
    const log = (m) => { try { fs.appendFileSync(path.join(app.getPath('userData'), 'picker.log'), new Date().toISOString() + ' ' + m + '\n'); } catch {} };
    /* 1차: cmd 의 dir /a:d-h (숨김 아닌 폴더만, 빠름) */
    const viaCmd = () => new Promise((res) => {
      const cmd = '/d /s /c "chcp 65001>nul & dir /a:d-h /b "' + dir.replace(/"/g, '') + '""';
      let so = '', se = '';
      let c; try { c = cp.spawn('cmd.exe', [cmd], { windowsHide: true, windowsVerbatimArguments: true }); } catch (e) { log('cmd spawn fail ' + e.message); return res(null); }
      c.stdout.setEncoding('utf8'); c.stdout.on('data', (d) => { so += d; }); c.stderr.on('data', (d) => { se += d; });
      const to = setTimeout(() => { try { c.kill(); } catch {} res(null); }, 6000);
      c.on('error', (e) => { clearTimeout(to); log('cmd error ' + e.message); res(null); });
      c.on('close', (code) => { clearTimeout(to); const L = so.split(/\r?\n/).map((s) => s.trim()).filter(Boolean); log('cmd code=' + code + ' n=' + L.length + ' ' + dir + (se ? ' err=' + se.trim().slice(0, 120) : '')); res(code === 0 && L.length ? L : null); });
    });
    /* 2차: PowerShell 로 숨김 속성 확인 (경로는 환경 변수로 넘겨 따옴표 문제 없음) */
    const viaPs = () => new Promise((res) => {
      const ps = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-ChildItem -LiteralPath $env:MM_DIR -Directory -Force -ErrorAction SilentlyContinue | Where-Object { -not ($_.Attributes -band [IO.FileAttributes]::Hidden) } | ForEach-Object { $_.Name }";
      cp.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 8000, encoding: 'utf8', env: { ...process.env, MM_DIR: dir } }, (err, so) => {
        const L = String(so || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean); log('ps ' + (err ? 'err ' + err.message.slice(0, 80) : 'ok') + ' n=' + L.length + ' ' + dir); res(err ? null : L);
      });
    });
    const r = await viaCmd();
    return r || await viaPs();
  });
  // 2.0.0.2 숨김 폴더 목록만 받아서 그것만 뺌 (목록 비교가 어긋나도 폴더가 사라지지 않게 — 안전한 쪽)
  ipcMain.handle('hiddenDirs', async (_e, p) => {
    if (process.platform !== 'win32') return null;
    const cp = require('child_process');
    const dir = String(p || '');
    const log = (m) => { try { fs.appendFileSync(path.join(app.getPath('userData'), 'picker.log'), new Date().toISOString() + ' ' + m + '\n'); } catch {} };
    const viaCmd = () => new Promise((res) => {
      const cmd = '/d /s /c "chcp 65001>nul & dir /a:dh /b "' + dir.replace(/"/g, '') + '""';
      let so = '';
      let c; try { c = cp.spawn('cmd.exe', [cmd], { windowsHide: true, windowsVerbatimArguments: true }); } catch (e) { return res(null); }
      c.stdout.setEncoding('utf8'); c.stdout.on('data', (d) => { so += d; });
      const to = setTimeout(() => { try { c.kill(); } catch {} res(null); }, 6000);
      c.on('error', () => { clearTimeout(to); res(null); });
      c.on('close', (code) => { clearTimeout(to); const L = so.split(/\r?\n/).map((s) => s.trim()).filter(Boolean); res(code === 0 ? L : (code === 1 ? [] : null)); });
    });
    const viaPs = () => new Promise((res) => {
      const ps = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-ChildItem -LiteralPath $env:MM_DIR -Directory -Force -ErrorAction SilentlyContinue | Where-Object { $_.Attributes -band [IO.FileAttributes]::Hidden } | ForEach-Object { $_.Name }";
      cp.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 8000, encoding: 'utf8', env: { ...process.env, MM_DIR: dir } }, (err, so) => res(err ? null : String(so || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)));
    });
    let r = await viaCmd(), how = 'cmd';
    if (r === null) { r = await viaPs(); how = 'ps'; }
    log('hidden ' + how + ' ' + (r ? 'n=' + r.length + ' [' + r.slice(0, 12).join(', ') + ']' : 'fail') + ' ' + dir);
    return r;
  });
  // 1.2.3.0 파일 복사: 고른 원본 파일들을 윈도우 클립보드에 "파일"로 넣음 → 탐색기에서 Ctrl+V 하면 원본이 복사됨
  ipcMain.handle('copyFiles', async (_e, list) => {
    const paths = (Array.isArray(list) ? list : []).map(String).filter((p) => p && fs.existsSync(p));
    if (!paths.length) return { ok: false, n: 0 };
    if (process.platform !== 'win32') return { ok: false, n: 0 };
    const cp = require('child_process');
    const ps = "$p = $env:MM_P -split '\\|' | Where-Object { $_ }; Set-Clipboard -LiteralPath $p";
    return await new Promise((res) => {
      cp.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', ps], { windowsHide: true, timeout: 15000, env: { ...process.env, MM_P: paths.join('|') } }, (err) => res({ ok: !err, n: paths.length, err: err ? String(err.message).slice(0, 200) : '' }));
    });
  });
  /* 2.0.5.9 폴더 고유 번호(이름이 바뀌어도 그대로) — 추가한 폴더의 이름이 바뀌면 같은 상위 폴더에서 찾아 다시 연결 */
ipcMain.handle('dirId', async (_e, p) => { try { const st = await fs.promises.stat(String(p), { bigint: true }); const id = st.isDirectory() ? String(st.ino) : ''; return id && id !== '0' ? id : null; } catch { return null; } });
ipcMain.handle('findDirById', async (_e, oldPath, id) => {
  try {
    if (!id || id === '0') return null;
    const op = String(oldPath).replace(/[\\/]+$/, ''), par = path.dirname(op);
    if (!par || par === op) return null;
    const ents = await fs.promises.readdir(par, { withFileTypes: true }); let n = 0;
    for (const d of ents) {
      if (!d.isDirectory()) continue; if (++n > 5000) break;
      const q = path.join(par, d.name);
      try { const st = await fs.promises.stat(q, { bigint: true }); if (String(st.ino) === String(id)) return q; } catch {}
    }
  } catch {}
  return null;
});
ipcMain.handle('stat', async (_e, p) => { try { const st = await fs.promises.stat(p); return { isDir: st.isDirectory(), size: st.size, mtime: st.mtimeMs }; } catch { return null; } });
  ipcMain.handle('read', async (_e, p, a, b) => {
    const fh = await fs.promises.open(p, 'r');
    try { const n = Math.max(0, b - a), buf = Buffer.alloc(n); const { bytesRead } = await fh.read(buf, 0, n, a); return buf.subarray(0, bytesRead); }
    finally { await fh.close(); }
  });
  ipcMain.handle('write', async (_e, p, data) => { await fs.promises.writeFile(p, data, 'utf8'); return true; });
  // 영상 장면 캡처 저장용: 새 파일만 만들고, 같은 이름의 파일이 있으면 덮어쓰지 않음 (flag 'wx')
  ipcMain.handle('writeBin', async (_e, p, data) => { await fs.promises.writeFile(p, Buffer.from(data), { flag: 'wx' }); return true; });
  ipcMain.handle('trash', async (_e, p) => {
    let err;
    for (let i = 0; i < 4; i++) {                                    // 파일이 잠깐 사용 중이면 잠시 후 다시 시도
      try { await shell.trashItem(path.normalize(p)); return true; } catch (e) { err = e; await new Promise((r) => setTimeout(r, 250)); }
    }
    throw new Error((err && err.message) || '휴지통으로 이동하지 못했습니다. (다른 프로그램에서 사용 중일 수 있습니다)');
  });
  ipcMain.handle('fsMode', (_e, on) => { on ? enterFs() : leaveFs(); return true; });
  ipcMain.handle('winMin', () => { if (win) win.minimize(); return true; });
  ipcMain.handle('winMax', () => { winMaxToggle(); return true; });      // 2.0.4.4 최대화 ↔ 이전 크기 (윈도우 기본 · 재생화면에서는 덮기)
  ipcMain.handle('viewCover', (_e, on) => {                          // 2.0.4.4 재생화면 열림/닫힘
    lbOpen = !!on; flogG('재생화면 ' + (lbOpen ? '열림' : '닫힘'));
    if (lbOpen) coverOn(); else if (bigMode && !fsState) coverOff(false);
    return true;
  });
  ipcMain.handle('winClose', () => { if (win) win.close(); return true; });
  ipcMain.handle('setBg', (_e, c, keep) => {                         // 2.0.4.5 창 바탕색 (keep: 다음 실행 첫 화면 색으로 기억 — 목록 바탕색일 때만)
    if (!okColor(c) || !win || win.isDestroyed()) return false;
    try { win.setBackgroundColor(c); } catch {}
    try { if (keep !== false && savedWinBg() !== c) { fs.writeFileSync(WINBG_FILE(), c); flogG('바탕색 기억 ' + c); } } catch {}
    return true;
  });
  ipcMain.handle('winState', () => !!(win && (bigMode || win.isMaximized())));          // 휴지통으로 이동
  ipcMain.handle('rename', async (_e, a, b) => { await fs.promises.rename(a, b); return true; });
  ipcMain.handle('reveal', (_e, p) => {
    if (wantHideTb() && typeof p === 'string' && !p.includes('|')) { markTbHidden(); const c = runNative('reveal', { MM_P: path.normalize(p), MM_TB: '1' }); c.on('error', () => { shell.showItemInFolder(p); }); return true; }
    shell.showItemInFolder(p); return true;
  });
  // 사진 회전 저장(JPG): EXIF 방향 값만 고쳐 씀. 화질 손실 없음. 날짜별 정리가 흐트러지지 않도록 수정 시각은 1초만 바꿈(썸네일 새로 만들기용)
  ipcMain.handle('setOrient', async (_e, p, add) => {
    if (!flags.rotateSave) return 'skip';             // 원격 스위치로 꺼졌으면 원본은 건드리지 않음(프로그램 안에서만 기억)
    add = ((Math.round(add / 90) * 90) % 360 + 360) % 360; if (!add || !/\.jpe?g$/i.test(p)) return 'skip';
    const ROT = { 1: [0, 0], 6: [0, 90], 3: [0, 180], 8: [0, 270], 2: [1, 0], 7: [1, 90], 4: [1, 180], 5: [1, 270] };
    const comp = (cur) => { const [f, r] = ROT[cur] || [0, 0], nr = (r + add) % 360; for (const k in ROT) if (ROT[k][0] === f && ROT[k][1] === nr) return +k; return 1; };
    const st = await fs.promises.stat(p);
    const keepTime = async () => {
      const old = st.mtimeMs, d = new Date(old), plus = new Date(old + 1000), nt = plus.getDate() === d.getDate() ? old + 1000 : old - 1000;
      try { await fs.promises.utimes(p, st.atime, new Date(nt)); } catch {}
      try { await fs.promises.unlink(cacheFile(p, 700, st.mtimeMs, st.size)); } catch {}
    };
    const fh = await fs.promises.open(p, 'r+');
    let res = 'skip';
    try {
      const head = Buffer.alloc(Math.min(256 * 1024, st.size)); await fh.read(head, 0, head.length, 0);
      if (head[0] !== 0xFF || head[1] !== 0xD8) return 'skip';
      let o = 2, sawExif = false;
      while (o + 4 <= head.length) {
        if (head[o] !== 0xFF) break;
        const m = head[o + 1];
        if (m === 0xFF) { o++; continue; }
        if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { o += 2; continue; }
        if (m === 0xDA || m === 0xD9) break;
        const len = head.readUInt16BE(o + 2);
        if (m === 0xE1 && head.toString('latin1', o + 4, o + 10) === 'Exif\0\0') {
          sawExif = true;
          const t = o + 10, le = head.toString('latin1', t, t + 2) === 'II';
          const r16 = (i) => (le ? head.readUInt16LE(i) : head.readUInt16BE(i)), r32 = (i) => (le ? head.readUInt32LE(i) : head.readUInt32BE(i));
          const ifd = t + r32(t + 4);
          if (ifd + 2 > head.length) break;
          const n = r16(ifd);
          for (let k = 0; k < n && ifd + 2 + k * 12 + 12 <= head.length; k++) {
            const e = ifd + 2 + k * 12;
            if (r16(e) === 0x0112) {
              const nv = comp(r16(e + 8)), b = Buffer.alloc(2); le ? b.writeUInt16LE(nv) : b.writeUInt16BE(nv);
              await fh.write(b, 0, 2, e + 8); res = 'ok'; break;
            }
          }
          break;
        }
        o += 2 + len;
      }
      if (res !== 'ok' && !sawExif) res = 'insert';
    } finally { await fh.close(); }
    if (res === 'insert') {                          // EXIF가 없는 JPG: 방향 정보만 담은 작은 EXIF 블록을 맨 앞에 넣어 새로 저장 (임시 파일 → 바꿔치기)
      const all = await fs.promises.readFile(p);
      const ov = comp(1), app1 = Buffer.from([0xFF, 0xE1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4D, 0x4D, 0x00, 0x2A, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, ov, 0, 0, 0, 0, 0, 0]);
      const tmp = p + '.mmrot.tmp';
      await fs.promises.writeFile(tmp, Buffer.concat([all.subarray(0, 2), app1, all.subarray(2)]));
      await fs.promises.rename(tmp, p); res = 'ok';
    }
    if (res === 'ok') await keepTime();
    return res;
  });              // 탐색기에서 파일 선택
  // Quick Share로 바로 보내기: ① 탐색기 우클릭 메뉴에 등록된 Quick Share 명령을 그 파일로 실행 ② 셸 메뉴 항목 실행 ③ Quick Share 앱만 열기
  // 파일 경로는 명령 문자열에 끼워 넣지 않고 환경 변수(MM_P)로만 넘김

  // Quick Share로 보내기 (구글 Quick Share): 탐색기 우클릭 "Quick Share로 전송"과 같은 명령(COM AD54D7CA-…)을 그 파일들로 실행 → 창을 맨 앞으로
  ipcMain.handle('quickShare', (_e, p) => new Promise((resolve) => {
    const list = (Array.isArray(p) ? p : [p]).filter((x) => typeof x === 'string' && x && !x.includes('|')).map((x) => path.normalize(x)).slice(0, 200);
    if (!flags.quickShare) return resolve({ r: 'off' });
    if (process.platform !== 'win32' || !list.length) return resolve({ r: 'none' });
    const google = fs.existsSync(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'NearbyShare', 'nearby_share.exe'));
    if (!google) {
      try {
        if (app.getApplicationNameForProtocol('quickshare://')) {
          const { spawn } = require('child_process'); const c = spawn('explorer.exe', ['quickshare://pc/send?fileList=' + list.join('<')], { detached: true, stdio: 'ignore' }); c.on('error', () => {}); c.unref();
          return resolve({ r: 'uri' });
        }
      } catch {}
      return resolve({ r: 'none' });
    }
    if (win && fsState) { try { win.setAlwaysOnTop(false); } catch {} }
    let hwnd = '';
    try { const b = win.getNativeWindowHandle(); hwnd = (b.length >= 8 ? b.readBigUInt64LE(0) : BigInt(b.readUInt32LE(0))).toString(); } catch {}
    const hide = wantHideTb(); if (hide) markTbHidden();
    let done = false, out = '', errOut = '';
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const c = runNative('share', { MM_P: list.join('|'), MM_HWND: hwnd, MM_TB: hide ? '1' : '' });
    c.on('error', (e) => finish({ r: 'fail', msg: String(e.message || e).slice(0, 200) }));
    c.stdout.on('data', (d) => { out += d; const m = out.match(/^(com|exe)\S*/m); if (m) finish({ r: m[0], front: m[0].includes('front') }); });
    c.stderr.on('data', (d) => { errOut += d; });
    c.on('exit', () => { if (/(^|\n)none\s*$/.test(out)) finish({ r: 'none' }); else finish({ r: 'fail', msg: (errOut || out).trim().split(/\r?\n/).slice(0, 2).join(' ').slice(0, 200) }); if (tbHidden && win && !win.isDestroyed() && win.isFocused()) restoreTaskbar(false); });
    setTimeout(() => finish({ r: 'fail', msg: '응답 없음' }), 40000);
    setTimeout(() => { try { c.kill(); } catch {} }, 16 * 60 * 1000);
  }));
  // 1.2.3.2 정보 창의 링크(의견 설문지·라이선스)를 기본 브라우저로 열기 — https 주소만 허용
  ipcMain.handle('openUrl', async (_e, u) => { try { const x = new URL(String(u)); if (x.protocol !== 'https:') return false; await shell.openExternal(x.href); return true; } catch { return false; } });
  ipcMain.handle('open', async (_e, p) => (await shell.openPath(p)) === '');                     // 기본 프로그램으로 열기
  // Windows 탐색기와 같은 방식의 썸네일 (사진·동영상)
  ipcMain.handle('thumb', (_e, p, size, mtime, fsize, fresh) => getThumb(p, size, mtime, fsize, fresh));
  // 2.0.0.2 추가한 폴더 지켜보기: 탐색기에서 파일이 생기거나 지워지거나 이름이 바뀌면 바뀐 폴더만 알려 줌 (1.5초 모아서). 스위치 flags.watch=false 면 끔
  const watchers = new Map(); let fsPend = new Map(), fsT = 0;
  const fsFlush = () => { fsT = 0; const out = [...fsPend].map(([root, dirs]) => ({ root, dirs: [...dirs] })); fsPend = new Map(); if (out.length && win && !win.isDestroyed()) win.webContents.send('fsChange', out); };
  ipcMain.handle('watchRoots', (_e, list) => {
    const want = new Set((Array.isArray(list) ? list : []).map(String));
    for (const [p, w] of watchers) if (!want.has(p) || flags.watch === false) { try { w.close(); } catch {} watchers.delete(p); }
    if (flags.watch === false) return false;
    for (const p of want) {
      if (watchers.has(p)) continue;
      try {
        const w = fs.watch(p, { recursive: true }, (_ev, fn) => {
          if (!fn) return; const f = String(fn);
          if (/(^|[\\/])\.media-notes\.json$/i.test(f) || /(^|[\\/])(\$RECYCLE\.BIN|System Volume Information)([\\/]|$)/i.test(f) || /\.tmp$/i.test(f)) return;
          const d = path.dirname(f) === '.' ? '' : path.dirname(f).replace(/\\/g, '/');
          if (!fsPend.has(p)) fsPend.set(p, new Set()); fsPend.get(p).add(d);
          clearTimeout(fsT); fsT = setTimeout(fsFlush, 1500);
        });
        w.on('error', () => { try { w.close(); } catch {} watchers.delete(p); });
        watchers.set(p, w);
      } catch {}
    }
    return true;
  });
  ipcMain.handle('thumbWarm', (_e, list, size, center, dir) => { warmSet(list, size, center, dir); return true; });
  ipcMain.handle('thumbFocus', (_e, center, dir) => { warmFocus(center, dir); return true; });
  // 2.0.6.2 작은 미리보기 한꺼번에 읽기: [[경로, 수정시각, 크기]...] → 같은 순서의 [jpeg 또는 null]
  ipcMain.handle('miniGet', async (_e, list) => {
    const L = Array.isArray(list) ? list.slice(0, 20000) : []; const out = new Array(L.length).fill(null); let i = 0;
    const worker = async () => { while (i < L.length) { const j = i++; const e = L[j]; if (!e) continue;
      const k = miniKey(e[0], e[1], e[2]); try { const b = await fs.promises.readFile(path.join(MINI_DIR(), k + '.jpg')); if (b.length) { out[j] = b; miniKnown.add(k); } } catch {} } };
    await Promise.all(Array.from({ length: 24 }, worker));
    return out;
  });
  setTimeout(pruneThumbCache, 30000);

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
