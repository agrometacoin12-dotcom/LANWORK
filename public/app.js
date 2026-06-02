/* ── State ─────────────────────────────────────────────────────────────────── */
let myUser = null;
let allFiles = [];
let allUsers = [];
let currentTab = 'files';
let browsePath = '';        // current relative path in shared folder
let hasSharedFolder = false;
let sharedFolderName = 'Shared';

// Preview modal state
let previewMode = null;     // 'upload' | 'browse'
let previewId = null;
let previewBrowsePath = null;

/* ── Init ──────────────────────────────────────────────────────────────────── */
(async function init() {
  const cfg = await fetch('/api/config').then(r => r.json()).catch(() => ({}));
  hasSharedFolder = !!cfg.hasSharedFolder;
  sharedFolderName = cfg.sharedFolderName || 'Shared';

  if (hasSharedFolder) {
    document.getElementById('browse-tab-btn').classList.remove('hidden');
    document.getElementById('shared-folder-name').textContent = sharedFolderName;
  }
})();

/* ── Socket ────────────────────────────────────────────────────────────────── */
const socket = io({ transports: ['websocket', 'polling'] });

socket.on('init', ({ user, files, users }) => {
  myUser = user;
  allFiles = files;
  allUsers = users;
  setMyIdentity(user);
  renderUsers();
  renderFiles();
  addSysMsg(`You joined as ${user.name}`);
});

socket.on('user:joined', user => addSysMsg(`${user.name} joined`));
socket.on('user:left',   ({ name }) => addSysMsg(`${name} left`));

socket.on('users:update', users => { allUsers = users; renderUsers(); });

socket.on('user:renamed', ({ name }) => {
  myUser.name = name;
  document.getElementById('my-name-display').textContent = name;
  setAvatarColor(document.getElementById('avatar'), name);
  renderUsers();
});

socket.on('file:added', file => {
  if (!allFiles.find(f => f.id === file.id)) {
    allFiles.unshift(file);
    if (currentTab === 'files') renderFiles();
    addSysMsg(`${file.uploadedBy} shared "${file.name}"`);
  }
});

socket.on('file:removed', ({ id }) => {
  allFiles = allFiles.filter(f => f.id !== id);
  if (currentTab === 'files') renderFiles();
});

socket.on('chat:message', msg => addChatMsg(msg));

/* ── Tabs ──────────────────────────────────────────────────────────────────── */
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

function switchTab(tab) {
  currentTab = tab;
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.getElementById('tab-files').classList.toggle('hidden', tab !== 'files');
  document.getElementById('tab-browse').classList.toggle('hidden', tab !== 'browse');
  document.getElementById('search-box').classList.toggle('hidden', tab !== 'files');

  const isBrowse = tab === 'browse' && hasSharedFolder;
  document.querySelector('#upload-btn .upload-label-text').textContent = isBrowse ? 'Upload here' : 'Upload';
  document.getElementById('folder-upload-btn').classList.toggle('hidden', !isBrowse);

  if (tab === 'browse') loadBrowse(browsePath);
}

/* ── Identity ──────────────────────────────────────────────────────────────── */
function setMyIdentity(user) {
  document.getElementById('my-name-display').textContent = user.name;
  setAvatarColor(document.getElementById('avatar'), user.name);
}

function setAvatarColor(el, name) {
  const hue = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) & 0xffffff, 0) % 360;
  el.style.background = `hsl(${hue}, 65%, 50%)`;
  el.textContent = name[0]?.toUpperCase() || '?';
  Object.assign(el.style, { display:'flex', alignItems:'center', justifyContent:'center', color:'#fff', fontWeight:'700', fontSize:'13px' });
}

/* ── Rename ────────────────────────────────────────────────────────────────── */
document.getElementById('rename-btn').addEventListener('click', () => {
  document.getElementById('rename-form').classList.toggle('hidden');
  document.getElementById('rename-input').focus();
});
document.getElementById('rename-confirm').addEventListener('click', doRename);
document.getElementById('rename-input').addEventListener('keydown', e => { if (e.key === 'Enter') doRename(); });

function doRename() {
  const val = document.getElementById('rename-input').value.trim();
  if (!val) return;
  socket.emit('user:rename', { newName: val });
  document.getElementById('rename-form').classList.add('hidden');
  document.getElementById('rename-input').value = '';
}

/* ── Users ─────────────────────────────────────────────────────────────────── */
function renderUsers() {
  document.getElementById('user-count').textContent = allUsers.length;
  document.getElementById('user-list').innerHTML = allUsers.map(u => `
    <li class="${u.id === myUser?.id ? 'me' : ''}">
      <span class="dot"></span>
      <span>${escHtml(u.name)}${u.id === myUser?.id ? ' (you)' : ''}</span>
    </li>`).join('');
}

/* ── Chat ──────────────────────────────────────────────────────────────────── */
document.getElementById('chat-send').addEventListener('click', sendChat);
document.getElementById('chat-input').addEventListener('keydown', e => { if (e.key === 'Enter') sendChat(); });

function sendChat() {
  const input = document.getElementById('chat-input');
  const text = input.value.trim();
  if (!text) return;
  socket.emit('chat:message', { text });
  input.value = '';
}

function addChatMsg(msg) {
  const box = document.getElementById('chat-box');
  const div = document.createElement('div');
  div.className = `chat-msg${msg.from === myUser?.name ? ' me' : ''}`;
  div.innerHTML = `<span class="who">${escHtml(msg.from)}</span>${escHtml(msg.text)}`;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

function addSysMsg(text) {
  const box = document.getElementById('chat-box');
  const div = document.createElement('div');
  div.className = 'chat-msg sys';
  div.textContent = text;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

/* ── Upload ────────────────────────────────────────────────────────────────── */
const mainEl = document.getElementById('main');
const dropOverlay = document.getElementById('drop-overlay');
let dragCounter = 0;

mainEl.addEventListener('dragenter', e => { e.preventDefault(); dragCounter++; dropOverlay.classList.add('active'); });
mainEl.addEventListener('dragleave', () => { if (--dragCounter <= 0) { dragCounter = 0; dropOverlay.classList.remove('active'); } });
mainEl.addEventListener('dragover', e => e.preventDefault());
mainEl.addEventListener('drop', async e => {
  e.preventDefault(); dragCounter = 0; dropOverlay.classList.remove('active');

  // Use FileSystem API to support dropped folders
  const items = [...(e.dataTransfer.items || [])];
  if (items.length && items[0].webkitGetAsEntry) {
    const entries = items.map(i => i.webkitGetAsEntry()).filter(Boolean);
    const hasDir = entries.some(en => en.isDirectory);
    if (hasDir && currentTab === 'browse' && hasSharedFolder) {
      const allFiles = (await Promise.all(entries.map(en => readEntryRecursive(en, '')))).flat();
      uploadFolderFiles(allFiles);
      return;
    }
  }
  if (e.dataTransfer.files.length) [...e.dataTransfer.files].forEach(uploadSingle);
});
document.getElementById('file-input').addEventListener('change', e => {
  if (e.target.files.length) [...e.target.files].forEach(uploadSingle);
  e.target.value = '';
});

document.getElementById('folder-input').addEventListener('change', e => {
  if (e.target.files.length) uploadFolderFiles([...e.target.files]);
  e.target.value = '';
});

// Recursively read a FileSystem API entry into flat File array
async function readEntryRecursive(entry, prefix) {
  if (entry.isFile) {
    return new Promise(resolve => {
      entry.file(f => {
        // Attach relative path so uploadFolderFiles can compute the dest dir
        Object.defineProperty(f, 'webkitRelativePath', { value: prefix + entry.name, configurable: true });
        resolve([f]);
      });
    });
  }
  if (entry.isDirectory) {
    const reader = entry.createReader();
    const entries = await new Promise(resolve => {
      const all = [];
      (function readBatch() {
        reader.readEntries(batch => { if (!batch.length) return resolve(all); all.push(...batch); readBatch(); });
      })();
    });
    const nested = await Promise.all(entries.map(e => readEntryRecursive(e, prefix + entry.name + '/')));
    return nested.flat();
  }
  return [];
}

// Upload a collection of files that have webkitRelativePath set (folder upload)
async function uploadFolderFiles(files) {
  const queue = document.getElementById('upload-queue');

  // Build a summary progress item
  const item = document.createElement('div');
  item.className = 'upload-item';
  item.innerHTML = `<div class="uf-name">📁 Uploading ${files.length} file${files.length !== 1 ? 's' : ''}…</div>
    <div class="progress-bar"><div class="progress-fill" style="width:0%"></div></div>`;
  queue.appendChild(item);
  const fill = item.querySelector('.progress-fill');

  let done = 0;
  const concurrency = 4;
  const tasks = [...files];

  async function runNext() {
    if (!tasks.length) return;
    const file = tasks.shift();
    const relPath = file.webkitRelativePath || file.name;
    const parts = relPath.split('/');
    const subDirs = parts.slice(0, -1).join('/');
    const dir = [browsePath, subDirs].filter(Boolean).join('/');

    await new Promise(resolve => {
      const fd = new FormData();
      fd.append('file', file, parts[parts.length - 1]);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/browse/upload?dir=${encodeURIComponent(dir)}`);
      xhr.addEventListener('loadend', () => {
        done++;
        fill.style.width = `${Math.round(done / files.length * 100)}%`;
        resolve();
      });
      xhr.send(fd);
    });
    return runNext();
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, runNext));
  item.classList.add('done');
  setTimeout(() => item.remove(), 1500);
  loadBrowse(browsePath);
}

function uploadSingle(file) {
  const isBrowse = currentTab === 'browse' && hasSharedFolder;
  const url = isBrowse
    ? `/api/browse/upload?dir=${encodeURIComponent(browsePath)}`
    : '/api/upload';

  const queue = document.getElementById('upload-queue');
  const item = document.createElement('div');
  item.className = 'upload-item';
  item.innerHTML = `<div class="uf-name">${escHtml(file.name)} <span>(${fmtSize(file.size)})</span></div>
    <div class="progress-bar"><div class="progress-fill" style="width:0%"></div></div>`;
  queue.appendChild(item);

  const fd = new FormData();
  fd.append('file', file);
  if (!isBrowse) fd.append('username', myUser?.name || 'Anonymous');

  const xhr = new XMLHttpRequest();
  xhr.open('POST', url);
  xhr.upload.addEventListener('progress', e => {
    if (e.lengthComputable) item.querySelector('.progress-fill').style.width = `${Math.round(e.loaded/e.total*100)}%`;
  });
  xhr.addEventListener('load', () => {
    const ok = xhr.status === 200;
    item.classList.add(ok ? 'done' : 'error');
    setTimeout(() => item.remove(), 1500);
    if (ok && isBrowse) loadBrowse(browsePath); // refresh the folder view
  });
  xhr.addEventListener('error', () => { item.classList.add('error'); });
  xhr.send(fd);
}

/* ── Files tab ─────────────────────────────────────────────────────────────── */
let searchQuery = '';
document.getElementById('search-box').addEventListener('input', e => { searchQuery = e.target.value.toLowerCase(); renderFiles(); });

function renderFiles() {
  const grid  = document.getElementById('file-grid');
  const empty = document.getElementById('empty-state');
  const filtered = allFiles.filter(f => f.name.toLowerCase().includes(searchQuery));

  if (!filtered.length) { grid.innerHTML = ''; empty.classList.remove('hidden'); return; }
  empty.classList.add('hidden');
  grid.innerHTML = filtered.map(uploadCard).join('');

  grid.querySelectorAll('.file-card').forEach(card => {
    card.addEventListener('click', e => { if (e.target.closest('button')) return; openUploadPreview(card.dataset.id); });
  });
  grid.querySelectorAll('.btn-download').forEach(btn => btn.addEventListener('click', e => { e.stopPropagation(); downloadUpload(btn.dataset.id); }));
  grid.querySelectorAll('.btn-delete').forEach(btn => btn.addEventListener('click', e => { e.stopPropagation(); deleteFile(btn.dataset.id); }));
}

function uploadCard(f) {
  const isVideo = f.mimeType?.startsWith('video/');
  const isImage = f.mimeType?.startsWith('image/');
  const date = new Date(f.uploadedAt).toLocaleString([], { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' });
  let thumb = `<span class="type-icon">${fileIcon(f.mimeType, f.name)}</span>`;
  if (isImage) thumb = `<img src="/api/files/${f.id}/stream" loading="lazy" onerror="this.style.display='none'" />`;
  return `
    <div class="file-card" data-id="${f.id}">
      <div class="file-thumb">${thumb}${isVideo ? '<span class="video-badge">▶ VIDEO</span>' : ''}</div>
      <div class="file-info">
        <div class="file-name" title="${escHtml(f.name)}">${escHtml(f.name)}</div>
        <div class="file-meta">${fmtSize(f.size)} · ${escHtml(f.uploadedBy)}</div>
        <div class="file-meta">${date}</div>
      </div>
      <div class="file-actions">
        <button class="btn btn-ghost btn-download" data-id="${f.id}">⬇ Download</button>
        <button class="btn btn-danger btn-delete" data-id="${f.id}">🗑</button>
      </div>
    </div>`;
}

function downloadUpload(id) { const a = document.createElement('a'); a.href = `/api/files/${id}/download`; a.click(); }

async function deleteFile(id) {
  if (!confirm('Delete this file for everyone?')) return;
  await fetch(`/api/files/${id}`, { method: 'DELETE' });
}

/* ── Browse tab ────────────────────────────────────────────────────────────── */
async function loadBrowse(relPath) {
  browsePath = relPath || '';
  const res = await fetch(`/api/browse?dir=${encodeURIComponent(browsePath)}`);
  if (!res.ok) { renderBrowseError(await res.json().then(j => j.error).catch(() => 'Error')); return; }
  const data = await res.json();
  renderBrowse(data);
}

function renderBrowse({ currentPath, dirs, files }) {
  // Breadcrumb
  const bc = document.getElementById('breadcrumb');
  const parts = currentPath ? currentPath.split('/') : [];
  let crumbs = `<span class="crumb crumb-root" data-path="">📂 ${escHtml(sharedFolderName)}</span>`;
  parts.forEach((part, i) => {
    const p = parts.slice(0, i + 1).join('/');
    crumbs += `<span class="crumb-sep">›</span><span class="crumb" data-path="${escHtml(p)}">${escHtml(part)}</span>`;
  });
  bc.innerHTML = crumbs;
  bc.querySelectorAll('.crumb').forEach(c => {
    c.addEventListener('click', () => loadBrowse(c.dataset.path));
  });

  const grid = document.getElementById('browse-grid');
  const empty = document.getElementById('browse-empty');

  if (!dirs.length && !files.length) { grid.innerHTML = ''; empty.classList.remove('hidden'); return; }
  empty.classList.add('hidden');

  grid.innerHTML = [
    ...dirs.map(d => folderCard(d)),
    ...files.map(f => browseFileCard(f))
  ].join('');

  grid.querySelectorAll('.folder-card').forEach(card => {
    card.addEventListener('click', e => { if (e.target.closest('button')) return; loadBrowse(card.dataset.path); });
  });
  grid.querySelectorAll('.btn-dl-zip').forEach(btn => {
    btn.addEventListener('click', e => { e.stopPropagation(); downloadZip(btn.dataset.path, btn.dataset.name); });
  });
  grid.querySelectorAll('.browse-file-card').forEach(card => {
    card.addEventListener('click', e => { if (e.target.closest('button')) return; openBrowsePreview(card.dataset.path, card.dataset.mime, card.dataset.name, card.dataset.size); });
  });
  grid.querySelectorAll('.btn-browse-dl').forEach(btn => {
    btn.addEventListener('click', e => { e.stopPropagation(); downloadBrowse(btn.dataset.path, btn.dataset.name); });
  });
}

function folderCard(d) {
  return `
    <div class="file-card folder-card" data-path="${escHtml(d.path)}">
      <div class="file-thumb folder-thumb">
        <span class="type-icon">📁</span>
      </div>
      <div class="file-info">
        <div class="file-name" title="${escHtml(d.name)}">${escHtml(d.name)}</div>
        <div class="file-meta">${d.childCount} item${d.childCount !== 1 ? 's' : ''}</div>
      </div>
      <div class="file-actions">
        <button class="btn btn-ghost btn-dl-zip" data-path="${escHtml(d.path)}" data-name="${escHtml(d.name)}">⬇ ZIP</button>
      </div>
    </div>`;
}

function browseFileCard(f) {
  const isVideo = f.mimeType?.startsWith('video/');
  const isImage = f.mimeType?.startsWith('image/');
  const date = f.mtime ? new Date(f.mtime).toLocaleString([], { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' }) : '';
  const streamUrl = `/api/browse/stream?path=${encodeURIComponent(f.path)}`;
  let thumb = `<span class="type-icon">${fileIcon(f.mimeType, f.name)}</span>`;
  if (isImage) thumb = `<img src="${streamUrl}" loading="lazy" onerror="this.style.display='none'" />`;
  return `
    <div class="file-card browse-file-card" data-path="${escHtml(f.path)}" data-mime="${escHtml(f.mimeType)}" data-name="${escHtml(f.name)}" data-size="${f.size}">
      <div class="file-thumb">${thumb}${isVideo ? '<span class="video-badge">▶ VIDEO</span>' : ''}</div>
      <div class="file-info">
        <div class="file-name" title="${escHtml(f.name)}">${escHtml(f.name)}</div>
        <div class="file-meta">${fmtSize(f.size)}${date ? ' · ' + date : ''}</div>
      </div>
      <div class="file-actions">
        <button class="btn btn-ghost btn-browse-dl" data-path="${escHtml(f.path)}" data-name="${escHtml(f.name)}">⬇ Download</button>
      </div>
    </div>`;
}

function downloadBrowse(relPath, name) {
  const a = document.createElement('a');
  a.href = `/api/browse/download?path=${encodeURIComponent(relPath)}`;
  a.download = name;
  a.click();
}

function downloadZip(relPath, name) {
  const a = document.createElement('a');
  a.href = `/api/browse/download-folder?path=${encodeURIComponent(relPath)}`;
  a.download = `${name}.zip`;
  a.click();
}

function renderBrowseError(msg) {
  document.getElementById('browse-grid').innerHTML = `<div style="color:var(--danger);padding:20px">${escHtml(msg)}</div>`;
}

/* ── Preview modal ─────────────────────────────────────────────────────────── */
function openUploadPreview(id) {
  const f = allFiles.find(f => f.id === id);
  if (!f) return;
  previewMode = 'upload'; previewId = id; previewBrowsePath = null;
  openModal(f.name, f.mimeType, `/api/files/${id}/stream`, id, null);
}

function openBrowsePreview(relPath, mimeType, name, size) {
  previewMode = 'browse'; previewId = null; previewBrowsePath = relPath;
  openModal(name, mimeType, `/api/browse/stream?path=${encodeURIComponent(relPath)}`, null, relPath);
}

function openModal(name, mimeType, streamUrl, uploadId, browsePath) {
  document.getElementById('modal-title').textContent = name;
  const body = document.getElementById('modal-body');
  body.innerHTML = '';
  const mime = mimeType || '';

  if (mime.startsWith('video/')) {
    const v = document.createElement('video');
    Object.assign(v, { src: streamUrl, controls: true, autoplay: false });
    v.style.cssText = 'max-width:100%;max-height:70vh;';
    body.appendChild(v);
  } else if (mime.startsWith('audio/')) {
    const a = document.createElement('audio');
    Object.assign(a, { src: streamUrl, controls: true });
    body.appendChild(a);
  } else if (mime.startsWith('image/')) {
    const img = document.createElement('img');
    Object.assign(img, { src: streamUrl, alt: name });
    body.appendChild(img);
  } else if (mime === 'application/pdf') {
    const embed = document.createElement('embed');
    Object.assign(embed, { src: streamUrl, type: 'application/pdf' });
    embed.style.cssText = 'width:100%;height:70vh;';
    body.appendChild(embed);
  } else if (mime.startsWith('text/')) {
    fetch(streamUrl).then(r => r.text()).then(text => {
      const pre = document.createElement('pre');
      pre.textContent = text.slice(0, 100_000);
      pre.style.cssText = 'padding:16px;white-space:pre-wrap;word-break:break-all;font-size:13px;max-height:65vh;overflow:auto;width:100%;background:var(--bg3);color:var(--text)';
      body.appendChild(pre);
    });
  } else {
    body.innerHTML = `<div class="no-preview">No preview available<br/><small>${escHtml(mime || 'unknown type')}</small></div>`;
  }

  document.getElementById('modal-overlay').classList.remove('hidden');
}

document.getElementById('modal-close').addEventListener('click', closeModal);
document.getElementById('modal-overlay').addEventListener('click', e => { if (e.target.id === 'modal-overlay') closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

document.getElementById('modal-download').addEventListener('click', () => {
  if (previewMode === 'upload' && previewId) downloadUpload(previewId);
  if (previewMode === 'browse' && previewBrowsePath) downloadBrowse(previewBrowsePath, document.getElementById('modal-title').textContent);
});

function closeModal() {
  document.getElementById('modal-overlay').classList.add('hidden');
  document.getElementById('modal-body').querySelectorAll('video,audio').forEach(el => el.pause());
  document.getElementById('modal-body').innerHTML = '';
  previewMode = previewId = previewBrowsePath = null;
}

/* ── Helpers ───────────────────────────────────────────────────────────────── */
function fmtSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024**2) return `${(bytes/1024).toFixed(1)} KB`;
  if (bytes < 1024**3) return `${(bytes/1024**2).toFixed(1)} MB`;
  return `${(bytes/1024**3).toFixed(2)} GB`;
}

function escHtml(str) {
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function fileIcon(mime, name) {
  if (!mime) mime = '';
  if (mime.startsWith('video/'))  return '🎬';
  if (mime.startsWith('audio/'))  return '🎵';
  if (mime.startsWith('image/'))  return '🖼️';
  if (mime === 'application/pdf') return '📄';
  if (mime.startsWith('text/'))   return '📝';
  if (/zip|tar|rar|7z/.test(mime)) return '🗜️';
  if (/word|docx?/.test(mime) || /\.docx?$/.test(name||'')) return '📃';
  if (/excel|xlsx?|csv/.test(mime)) return '📊';
  if (/executable|\.exe$|\.msi$/.test((mime||'')+(name||''))) return '⚙️';
  return '📁';
}
