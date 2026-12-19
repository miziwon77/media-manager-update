const { contextBridge, ipcRenderer, webUtils } = require('electron');
const dropCbs = [];
// 끌어다 놓은 폴더의 실제 경로는 preload에서만 읽을 수 있음
window.addEventListener('drop', (e) => {
  const paths = [...((e.dataTransfer && e.dataTransfer.files) || [])].map((f) => { try { return webUtils.getPathForFile(f); } catch { return ''; } }).filter(Boolean);
  const upd = paths.filter((p) => /\.(html?|js)$/i.test(p));
  if (upd.length) { ipcRenderer.invoke('applyUi', upd); return; }      // 여러 개를 놓으면 모두 한 번에 적용      // 업데이트 파일(.html / .js)을 놓으면 적용 여부를 확인
  if (paths.length) dropCbs.forEach((cb) => cb(paths));
}, true);
const inv = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('api', {
  pickDirs: inv('pickDirs'), list: inv('list'), stat: inv('stat'), read: inv('read'), write: inv('write'), writeBin: inv('writeBin'),
  trash: inv('trash'), rename: inv('rename'), reveal: inv('reveal'), quickShare: inv('quickShare'), setOrient: inv('setOrient'), updCheck: inv('updCheck'), flags: inv('flags'), updApply: inv('updApply'), open: inv('open'), thumb: inv('thumb'), thumbWarm: inv('thumbWarm'), thumbFocus: inv('thumbFocus'),
  fsMode: inv('fsMode'), winMin: inv('winMin'), winMax: inv('winMax'), winClose: inv('winClose'), winState: inv('winState'), drives: inv('drives'), knownDirs: inv('knownDirs'), visibleDirs: inv('visibleDirs'), hiddenDirs: inv('hiddenDirs'), copyFiles: inv('copyFiles'), openUrl: inv('openUrl'), watchRoots: inv('watchRoots'), onFsChange: (cb) => ipcRenderer.on('fsChange', (_e, d) => cb(d)), viewCover: inv('viewCover'), setBg: inv('setBg'), shown: inv('shown'), dirId: inv('dirId'), findDirById: inv('findDirById'), miniGet: inv('miniGet'), updHistory: inv('updHistory'), onMinis: (cb) => ipcRenderer.on('minis', (_e, d) => cb(d)),
  onDrop: (cb) => { dropCbs.push(cb); }
});
