/* ── State ─────────────────────────────────────────────────────────────────── */
let myUser = null;
let allFiles = [];
let allUsers = [];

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

socket.on('user:joined', user => {
  addSysMsg(`${user.name} joined`);
});

socket.on('user:left', ({ name }) => {
  addSysMsg(`${name} left`);
});

socket.on('users:update', users => {
  allUsers = users;
  renderUsers();
});

socket.on('user:renamed', ({ name }) => {
  myUser.name = name;
  document.getElementById('my-name-display').textContent = name;
  setAvatarColor(document.getElementById('avatar'), name);
  renderUsers();
});

socket.on('file:added', file => {
  if (!allFiles.find(f => f.id === file.id)) {
    allFiles.unshift(file);
    renderFiles();
    addSysMsg(`${file.uploadedBy} shared "${file.name}"`);
  }
});

socket.on('file:removed', ({ id }) => {
  allFiles = allFiles.filter(f => f.id !== id);
  renderFiles();
});

socket.on('chat:message', msg => {
  addChatMsg(msg);
});

/* ── Identity ──────────────────────────────────────────────────────────────── */
function setMyIdentity(user) {
  document.getElementById('my-name-display').textContent = user.name;
  setAvatarColor(document.getElementById('avatar'), user.name);
}

function setAvatarColor(el, name) {
  const hue = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) & 0xffffff, 0) % 360;
  el.style.background = `hsl(${hue}, 65%, 50%)`;
  el.textContent = name[0]?.toUpperCase() || '?';
  el.style.display = 'flex';
  el.style.alignItems = 'center';
  el.style.justifyContent = 'center';
  el.style.color = '#fff';
  el.style.fontWeight = '700';
  el.style.fontSize = '13px';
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

/* ── Users list ────────────────────────────────────────────────────────────── */
function renderUsers() {
  const ul = document.getElementById('user-list');
  document.getElementById('user-count').textContent = allUsers.length;
  ul.innerHTML = allUsers.map(u => `
    <li class="${u.id === myUser?.id ? 'me' : ''}">
      <span class="dot"></span>
      <span>${escHtml(u.name)}${u.id === myUser?.id ? ' (you)' : ''}</span>
    </li>
  `).join('');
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

/* ── File upload ───────────────────────────────────────────────────────────── */
const mainEl = document.getElementById('main');
const dropOverlay = document.getElementById('drop-overlay');
let dragCounter = 0;

mainEl.addEventListener('dragenter', e => { e.preventDefault(); dragCounter++; dropOverlay.classList.add('active'); });
mainEl.addEventListener('dragleave', () => { dragCounter--; if (dragCounter <= 0) { dragCounter = 0; dropOverlay.classList.remove('active'); } });
mainEl.addEventListener('dragover', e => e.preventDefault());
mainEl.addEventListener('drop', e => {
  e.preventDefault();
  dragCounter = 0;
  dropOverlay.classList.remove('active');
  if (e.dataTransfer.files.length) uploadFiles(e.dataTransfer.files);
});

document.getElementById('file-input').addEventListener('change', e => {
  if (e.target.files.length) uploadFiles(e.target.files);
  e.target.value = '';
});

function uploadFiles(fileList) {
  [...fileList].forEach(file => uploadSingle(file));
}

function uploadSingle(file) {
  const id = Math.random().toString(36).slice(2);
  const queue = document.getElementById('upload-queue');
  const item = document.createElement('div');
  item.className = 'upload-item';
  item.id = `uq-${id}`;
  item.innerHTML = `
    <div class="uf-name">${escHtml(file.name)} <span class="uf-size">(${fmtSize(file.size)})</span></div>
    <div class="progress-bar"><div class="progress-fill" style="width:0%"></div></div>
  `;
  queue.appendChild(item);

  const formData = new FormData();
  formData.append('file', file);
  formData.append('username', myUser?.name || 'Anonymous');

  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/upload');

  xhr.upload.addEventListener('progress', e => {
    if (e.lengthComputable) {
      const pct = Math.round((e.loaded / e.total) * 100);
      item.querySelector('.progress-fill').style.width = `${pct}%`;
    }
  });

  xhr.addEventListener('load', () => {
    if (xhr.status === 200) {
      item.classList.add('done');
      setTimeout(() => item.remove(), 1500);
    } else {
      item.classList.add('error');
      item.querySelector('.uf-name').textContent += ' — upload failed';
    }
  });

  xhr.addEventListener('error', () => {
    item.classList.add('error');
    item.querySelector('.uf-name').textContent += ' — network error';
  });

  xhr.send(formData);
}

/* ── File grid ─────────────────────────────────────────────────────────────── */
let searchQuery = '';
document.getElementById('search-box').addEventListener('input', e => {
  searchQuery = e.target.value.toLowerCase();
  renderFiles();
});

function renderFiles() {
  const grid = document.getElementById('file-grid');
  const empty = document.getElementById('empty-state');
  const filtered = allFiles.filter(f => f.name.toLowerCase().includes(searchQuery));

  if (filtered.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');
  grid.innerHTML = filtered.map(f => fileCard(f)).join('');

  // Attach event listeners
  grid.querySelectorAll('.file-card').forEach(card => {
    const id = card.dataset.id;
    card.addEventListener('click', e => {
      if (e.target.closest('button')) return;
      openPreview(id);
    });
  });
  grid.querySelectorAll('.btn-download').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      downloadFile(btn.dataset.id);
    });
  });
  grid.querySelectorAll('.btn-delete').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      deleteFile(btn.dataset.id);
    });
  });
}

function fileCard(f) {
  const icon = fileIcon(f.mimeType, f.name);
  const isVideo = f.mimeType?.startsWith('video/');
  const isImage = f.mimeType?.startsWith('image/');
  const date = new Date(f.uploadedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const isShared = f.source === 'shared';

  let thumb = `<span class="type-icon">${icon}</span>`;
  if (isImage) thumb = `<img src="/api/files/${f.id}/stream" loading="lazy" onerror="this.style.display='none'" />`;

  return `
    <div class="file-card${isShared ? ' is-shared' : ''}" data-id="${f.id}">
      <div class="file-thumb">
        ${thumb}
        ${isVideo ? '<span class="video-badge">▶ VIDEO</span>' : ''}
        ${isShared ? '<span class="shared-badge">📂 Shared</span>' : ''}
      </div>
      <div class="file-info">
        <div class="file-name" title="${escHtml(f.name)}">${escHtml(f.name)}</div>
        <div class="file-meta">${fmtSize(f.size)} · ${escHtml(f.uploadedBy)}</div>
        <div class="file-meta">${date}</div>
      </div>
      <div class="file-actions">
        <button class="btn btn-ghost btn-download" data-id="${f.id}">⬇ Download</button>
        ${f.deletable ? `<button class="btn btn-danger btn-delete" data-id="${f.id}" title="Delete">🗑</button>` : ''}
      </div>
    </div>
  `;
}

function downloadFile(id) {
  const a = document.createElement('a');
  a.href = `/api/files/${id}/download`;
  a.click();
}

async function deleteFile(id) {
  if (!confirm('Delete this file for everyone?')) return;
  await fetch(`/api/files/${id}`, { method: 'DELETE' });
}

/* ── Preview modal ─────────────────────────────────────────────────────────── */
let currentPreviewId = null;

function openPreview(id) {
  const f = allFiles.find(f => f.id === id);
  if (!f) return;
  currentPreviewId = id;

  document.getElementById('modal-title').textContent = f.name;
  const body = document.getElementById('modal-body');
  body.innerHTML = '';

  const url = `/api/files/${id}/stream`;
  const mime = f.mimeType || '';

  if (mime.startsWith('video/')) {
    const v = document.createElement('video');
    v.src = url; v.controls = true; v.autoplay = false;
    v.style.maxWidth = '100%'; v.style.maxHeight = '70vh';
    body.appendChild(v);
  } else if (mime.startsWith('audio/')) {
    const a = document.createElement('audio');
    a.src = url; a.controls = true;
    body.appendChild(a);
  } else if (mime.startsWith('image/')) {
    const img = document.createElement('img');
    img.src = url; img.alt = f.name;
    body.appendChild(img);
  } else if (mime === 'application/pdf') {
    const embed = document.createElement('embed');
    embed.src = url; embed.type = 'application/pdf';
    embed.style.cssText = 'width:100%;height:70vh;';
    body.appendChild(embed);
  } else if (mime.startsWith('text/')) {
    fetch(url).then(r => r.text()).then(text => {
      const pre = document.createElement('pre');
      pre.textContent = text.slice(0, 100_000);
      pre.style.cssText = 'padding:16px;white-space:pre-wrap;word-break:break-all;font-size:13px;max-height:65vh;overflow:auto;width:100%;background:var(--bg3);color:var(--text)';
      body.appendChild(pre);
    });
  } else {
    body.innerHTML = `<div class="no-preview">No preview available for this file type<br/><small>${escHtml(mime || 'unknown type')}</small></div>`;
  }

  document.getElementById('modal-overlay').classList.remove('hidden');
}

document.getElementById('modal-close').addEventListener('click', closeModal);
document.getElementById('modal-overlay').addEventListener('click', e => { if (e.target === document.getElementById('modal-overlay')) closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

document.getElementById('modal-download').addEventListener('click', () => {
  if (currentPreviewId) downloadFile(currentPreviewId);
});

function closeModal() {
  document.getElementById('modal-overlay').classList.add('hidden');
  // Stop any media playing
  document.getElementById('modal-body').querySelectorAll('video,audio').forEach(el => el.pause());
  document.getElementById('modal-body').innerHTML = '';
  currentPreviewId = null;
}

/* ── Helpers ───────────────────────────────────────────────────────────────── */
function fmtSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function escHtml(str) {
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function fileIcon(mime, name) {
  if (!mime) mime = '';
  if (mime.startsWith('video/')) return '🎬';
  if (mime.startsWith('audio/')) return '🎵';
  if (mime.startsWith('image/')) return '🖼️';
  if (mime === 'application/pdf') return '📄';
  if (mime.startsWith('text/')) return '📝';
  if (mime.includes('zip') || mime.includes('tar') || mime.includes('rar') || mime.includes('7z')) return '🗜️';
  if (mime.includes('word') || name?.endsWith('.docx') || name?.endsWith('.doc')) return '📃';
  if (mime.includes('excel') || name?.endsWith('.xlsx') || name?.endsWith('.csv')) return '📊';
  if (mime.includes('powerpoint') || name?.endsWith('.pptx')) return '📊';
  if (mime.includes('executable') || name?.endsWith('.exe') || name?.endsWith('.msi')) return '⚙️';
  return '📁';
}
