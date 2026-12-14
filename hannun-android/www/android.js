/* 한눈 안드로이드 연결: PC판의 window.api(파일·썸네일)를 휴대폰 사진 목록(MediaStore)으로 바꿔 줌.
   휴대폰의 사진·영상을 '휴대폰' 폴더 하나 아래에 실제 폴더 구조(DCIM/Camera 등)대로 보여 줌.
   PC 전용 기능(Quick Share·복사·이름 변경·삭제·회전 저장·창 버튼·폴더 추가 창·자동 업데이트)은 끔 */
(() => {
  const C = window.Capacitor;
  if (!C) return;
  const P = C.registerPlugin ? C.registerPlugin('HannunMedia') : (C.Plugins && C.Plugins.HannunMedia);
  const App = C.Plugins && C.Plugins.App;
  const ROOT = '휴대폰', SEP = '\\';
  try { localStorage.setItem('mm-story', '1'); } catch {}          // 처음 설치 이야기 화면은 PC용이라 건너뜀
  let dirs = new Map(), byPath = new Map(), dropCb = null, permOk = false;

  async function load() {
    let g = null;
    try { g = await P.ensurePermission(); } catch {}
    permOk = !!(g && g.granted);
    if (!permOk) throw new Error('perm');
    const r = await P.list();
    const D = new Map([[ROOT, { dirs: new Set(), files: [] }]]), B = new Map();
    for (const m of (r && r.items) || []) {
      const segs = String(m.rel || '').split('/').filter(Boolean);
      let cur = ROOT;
      for (const s of segs) { const nx = cur + SEP + s; if (!D.has(nx)) D.set(nx, { dirs: new Set(), files: [] }); D.get(cur).dirs.add(s); cur = nx; }
      const p = cur + SEP + m.name;
      if (B.has(p)) continue;
      B.set(p, m);
      D.get(cur).files.push({ name: m.name, size: m.size || 0, mtime: m.date || 0 });
    }
    dirs = D; byPath = B;
  }
  let ready = load();
  const wait = async () => { try { await ready; } catch {} };
  const url = (p) => { const m = byPath.get(p); return m ? C.convertFileSrc(m.uri) : ''; };
  const no = async () => false;

  window.api = {
    list: async (p) => { await wait(); const d = dirs.get(p); return d ? { dirs: [...d.dirs], files: d.files } : { dirs: [], files: [] }; },
    stat: async (p) => { await wait(); if (dirs.has(p)) return { isDir: true, size: 0, mtime: 0 }; const m = byPath.get(p); return m ? { isDir: false, size: m.size || 0, mtime: m.date || 0 } : null; },
    read: async (p, a, b) => {
      const u = url(p); if (!u) throw new Error('nf');
      const r = await fetch(u, { headers: { Range: 'bytes=' + a + '-' + (b - 1) } });
      const buf = new Uint8Array(await r.arrayBuffer());
      return r.status === 206 ? buf : buf.slice(a, b);
    },
    fileUrl: url,
    thumb: async (p, size) => {
      const m = byPath.get(p); if (!m) return null;
      let r = null; try { r = await P.thumb({ id: m.id, video: m.k === 'video', size: Math.min(size || 384, 512) }); } catch {}
      if (!r || !r.path) return null;
      try { const res = await fetch(C.convertFileSrc(r.path)); return new Uint8Array(await res.arrayBuffer()); } catch { return null; }
    },
    thumbWarm: async () => true, thumbFocus: async () => true,
    miniGet: async (l) => (l || []).map(() => null), onMinis() {},
    flags: async () => ({ quickShare: false, hideTaskbar: false, rotateSave: false, watch: false, renameShortcut: false }),
    updCheck: async () => null, updHistory: async () => null, updApply: async () => ({ ok: false }),
    winState: async () => false, winMin() {}, winMax() {}, winClose() {}, fsMode: async () => true, viewCover: async () => true,
    setBg: async () => true, shown: async () => true,
    watchRoots: no, onFsChange() {},
    onDrop: (cb) => { dropCb = cb; },
    dirId: async (p) => (p === ROOT ? 'android-root' : null), findDirById: async () => null,
    drives: async () => [], visibleDirs: async () => null, hiddenDirs: async () => [], pickDirs: async () => [],
    open: (p) => { const m = byPath.get(p); if (m) { try { P.openWith({ uri: m.uri, mime: m.mime || '' }); } catch {} } }, reveal() {}, openUrl: async (u) => { try { window.open(u, '_system'); } catch {} return true; },
    trash: no, rename: no, copyFiles: no, write: no, writeBin: no, setOrient: async () => 'skip', quickShare: async () => ({ r: 'off' }),
  };

  const $ = (s) => document.querySelector(s);
  document.addEventListener('DOMContentLoaded', () => {
    document.documentElement.classList.add('android');
    { const sb = $('#sub'); if (sb && !sb.checked) { sb.checked = true; } }      // 휴대폰은 하위 폴더 포함이 기본 (사진이 DCIM/Camera 등 아래에 있음)
    { const q = $('#q'); if (q) q.addEventListener('input', () => q.classList.toggle('has', !!q.value)); }
    /* 왼쪽 목록을 여닫는 버튼 (좁은 화면) */
    const h1 = $('header h1');
    if (h1) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ib'; b.id = 'drawerBtn'; b.setAttribute('aria-label', '폴더 목록');
      b.innerHTML = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
      b.onclick = () => document.documentElement.classList.toggle('drawer');
      h1.parentNode.insertBefore(b, h1);
      const sc = document.createElement('div'); sc.id = 'scrim'; sc.onclick = () => document.documentElement.classList.remove('drawer');
      document.body.appendChild(sc);
      const aside = $('aside');
      if (aside) aside.addEventListener('click', (e) => { if (e.target.closest('#tree .row, #tree .item, #dates > *, .list > *') && !e.target.closest('.tg')) setTimeout(() => document.documentElement.classList.remove('drawer'), 120); });
    }
  });

  /* 처음 실행: '휴대폰' 폴더를 자동으로 추가. 권한이 없으면 안내 */
  function permMsg() {
    const g = $('#grid'); if (!g) return;
    g.innerHTML = '<div class="aPerm"><b>사진과 동영상 접근 허용이 필요해요</b><p>휴대폰의 사진·동영상을 보여 주려면 접근을 허용해 주세요.</p><div><button type="button" id="aPermTry">다시 요청</button><button type="button" id="aPermSet">설정 열기</button></div></div>';
    $('#aPermTry').onclick = async () => { ready = load(); try { await ready; location.reload(); } catch { permMsg(); } };
    $('#aPermSet').onclick = () => { try { P.openSettings(); } catch {} };
  }
  window.addEventListener('load', () => {
    setTimeout(async () => {
      try { await ready; } catch { permMsg(); return; }
      if (typeof roots !== 'undefined' && !roots.some((r) => r.handle && r.handle.path === ROOT) && dropCb) dropCb([ROOT]);
    }, 400);
    gestures();
    setTimeout(() => checkUpdate(false), 5000);
    { const v = $('#ver'); if (v) v.addEventListener('click', (e) => { e.stopImmediatePropagation(); checkUpdate(true); }, true); }
  });
  document.addEventListener('resume', () => { /* 다른 앱에서 사진을 찍고 돌아오면 목록 새로 읽기 */
    ready = load(); ready.then(() => { try { const r = roots.find((x) => x.handle && x.handle.path === ROOT); if (r) scanRoot(r); } catch {} }).catch(() => {});
  });

  /* 뒤로 가기 버튼: 재생화면 → 닫기, 목록 열림 → 닫기, 아니면 앱 뒤로 */
  if (App && App.addListener) App.addListener('backButton', () => {
    const lb = $('#lb');
    if (lb && lb.classList.contains('open')) { try { close(); } catch {} return; }
    if (document.documentElement.classList.contains('drawer')) { document.documentElement.classList.remove('drawer'); return; }
    if (typeof sel !== 'undefined' && sel.size) { try { sel.clear(); render(); } catch {} return; }
    try { App.minimizeApp ? App.minimizeApp() : App.exitApp(); } catch {}
  });

  /* 자동 업데이트: 서버(latest-android.json)의 빌드 번호가 이 앱보다 크면 아래쪽 알림 → [업데이트] 누르면 받아서 확인값 검사 후 설치 화면 */
  const UPD = 'https://raw.githubusercontent.com/miziwon77/media-manager-update/main/latest-android.json';
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let updBusy = false;
  async function checkUpdate(manual) {
    if (updBusy) return;
    let cur = 0; try { const i = App && App.getInfo ? await App.getInfo() : null; cur = +(i && i.build) || 0; } catch {}
    let m = null; try { const r = await fetch(UPD + '?t=' + Date.now(), { cache: 'no-store' }); if (r.ok) m = await r.json(); } catch {}
    if (!m || !m.url || !(+m.versionCode > cur)) { if (manual && typeof saved === 'function') saved(m ? '지금 최신 버전을 쓰고 있습니다.' : '업데이트 서버에 연결하지 못했습니다.'); return; }
    let box = $('#aUpd'); if (!box) { box = document.createElement('div'); box.id = 'aUpd'; box.setAttribute('role', 'dialog'); document.body.appendChild(box); }
    box.innerHTML = '<b>새 버전 ' + esc(m.version) + '이 있습니다</b>' + (m.notes && m.notes.length ? '<ul>' + m.notes.slice(0, 6).map((n) => '<li>' + esc(n) + '</li>').join('') + '</ul>' : '')
      + '<p class="aMsg" hidden></p><div class="aBtn"><button type="button" data-a="later">나중에</button><button type="button" class="pri" data-a="go">업데이트</button></div>';
    box.classList.add('open');
    const msg = box.querySelector('.aMsg'), go = box.querySelector('[data-a=go]');
    box.querySelector('[data-a=later]').onclick = () => box.classList.remove('open');
    go.onclick = async () => {
      if (go.dataset.mode === 'set') { try { await P.openInstallSettings(); } catch {} go.dataset.mode = ''; go.textContent = '업데이트'; msg.hidden = true; return; }
      let ok = true; try { ok = (await P.canInstall()).ok; } catch {}
      if (!ok) { msg.hidden = false; msg.textContent = '휴대폰 설정에서 이 앱의 "앱 설치 허용"을 켠 뒤 돌아와 다시 눌러 주세요.'; go.textContent = '설정 열기'; go.dataset.mode = 'set'; return; }
      updBusy = true; go.disabled = true; go.textContent = '받는 중…'; msg.hidden = true;
      let lis = null; try { lis = await P.addListener('updProgress', (e) => { if (e.total > 0) go.textContent = '받는 중 ' + Math.round(e.got * 100 / e.total) + '%'; }); } catch {}
      try { await P.installUpdate({ url: m.url, sha256: m.sha256 || '' }); go.textContent = '설치 화면을 열었습니다'; }
      catch (err) { msg.hidden = false; msg.textContent = '업데이트하지 못했습니다: ' + ((err && err.message) || err); go.disabled = false; go.textContent = '다시 시도'; }
      try { lis && lis.remove && lis.remove(); } catch {}
      updBusy = false;
    };
  }

  /* 터치: 재생화면 — 두 손가락 확대, 확대 안 했을 때 옆으로 밀어 이전·다음 / 썸네일 화면 — 두 손가락으로 크기 */
  function gestures() {
    const st = $('#stage'), main = $('#main');
    /* 재생화면 막대: 손가락으로 누르면 3.5초 보이고, 막대가 보일 때 빈 곳을 누르면 바로 숨김 */
    const lb = $('#lb'); let wasIdle = false, tapAt = null;
    if (lb) {
      lb.addEventListener('pointerdown', (e) => { wasIdle = lb.classList.contains('idle'); tapAt = e.pointerType === 'touch' ? { x: e.clientX, y: e.clientY, t: Date.now() } : null; }, true);
      lb.addEventListener('pointerup', (e) => {
        if (!tapAt || e.pointerType !== 'touch') return;
        const moved = Math.hypot(e.clientX - tapAt.x, e.clientY - tapAt.y) > 12 || Date.now() - tapAt.t > 500; tapAt = null; if (moved) return;
        const onUi = !!e.target.closest('#lbTop,#film,.vbar,#pbar,#lbHelp,#err');
        try { clearTimeout(idleT); } catch {}
        if (!wasIdle && !onUi) { lb.classList.add('idle'); return; }
        try { idleT = setTimeout(() => { const v = curVid(); if (lb.classList.contains('open') && !(v && v.paused)) lb.classList.add('idle'); }, 3500); } catch {}
      });
    }
    if (st) {
      const pts = new Map(); let d0 = 0, sw = null;
      const dist = () => { const a = [...pts.values()]; return Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y); };
      st.addEventListener('pointerdown', (e) => {
        if (e.pointerType !== 'touch') return;
        pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pts.size === 2) { d0 = dist(); sw = null; }
        else if (pts.size === 1 && !e.target.closest('.vbar,#pbar,#lbTop,#film,.nav,#err,#lbHelp')) sw = { x: e.clientX, y: e.clientY, t: Date.now() };
      });
      st.addEventListener('pointermove', (e) => {
        if (!pts.has(e.pointerId)) return;
        pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pts.size === 2 && d0 > 0 && typeof curImg === 'function' && curImg()) {
          const d = dist(), a = [...pts.values()], r = st.getBoundingClientRect();
          const cx = (a[0].x + a[1].x) / 2 - (r.left + r.width / 2), cy = (a[0].y + a[1].y) / 2 - (r.top + r.height / 2);
          if (d0 && d) { zoomAt(d / d0, cx, cy); d0 = d; }
        }
      });
      const up = (e) => {
        if (!pts.has(e.pointerId)) return;
        pts.delete(e.pointerId);
        if (pts.size < 2) d0 = 0;
        if (sw && pts.size === 0) {
          const dx = e.clientX - sw.x, dy = e.clientY - sw.y, dt = Date.now() - sw.t;
          const zoomed = typeof z !== 'undefined' && z.s > 1.001;
          if (!zoomed && dt < 700 && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) { try { go(dx < 0 ? 1 : -1); } catch {} }
          else if (!zoomed && dt < 700 && dy > 120 && Math.abs(dy) > Math.abs(dx) * 1.5) { try { close(); } catch {} }      // 아래로 쓸어내리면 닫기
          sw = null;
        }
      };
      st.addEventListener('pointerup', up); st.addEventListener('pointercancel', up);
    }
    if (main) {
      let d0 = 0;
      const td = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
      main.addEventListener('touchstart', (e) => { if (e.touches.length === 2) d0 = td(e.touches); }, { passive: true });
      main.addEventListener('touchmove', (e) => {
        if (e.touches.length !== 2 || !d0) return;
        e.preventDefault();
        const d = td(e.touches), sz = $('#size'); if (!sz) return;
        const v = Math.max(0, Math.min(1000, Math.round(+sz.value + (d - d0) * 3)));
        if (Math.abs(d - d0) > 6 && v !== +sz.value) { sz.value = v; d0 = d; sz.oninput && sz.oninput(); }
      }, { passive: false });
      main.addEventListener('touchend', (e) => { if (e.touches.length < 2) d0 = 0; }, { passive: true });
    }
  }
})();
