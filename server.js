const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const mime = require('mime-types');
const os = require('os');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e8 });

const PORT = process.env.PORT || 3000;
const UPLOADS_DIR = path.join(__dirname, 'uploads');

if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// ── Config & shared folder ────────────────────────────────────────────────────
const configPath = path.join(__dirname, 'config.json');
let config = {};
if (fs.existsSync(configPath)) {
  try { config = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch (_) {}
}
// Priority: CLI arg > env var > config.json
const SHARE_FOLDER = process.argv[2] || process.env.SHARE_FOLDER || config.sharedFolder || null;

// ── Name generation ───────────────────────────────────────────────────────────
const ADJECTIVES = [
  'Red','Blue','Green','Gold','Silver','Purple','Orange','Cyan','Pink','Jade',
  'Bold','Calm','Fast','Wild','Wise','Cool','Keen','Brave','Swift','Dark',
  'Bright','Lucky','Mighty','Noble','Quirky','Rapid','Sharp','Tough','Vivid','Zesty'
];
const ANIMALS = [
  'Fox','Wolf','Bear','Eagle','Shark','Tiger','Lynx','Crow','Hawk','Deer',
  'Otter','Panda','Koala','Gecko','Viper','Raven','Bison','Moose','Crane','Heron',
  'Falcon','Jaguar','Badger','Ferret','Weasel','Marmot','Osprey','Condor','Stoat','Ibis'
];
const usedNames = new Set();

function generateName() {
  const shuffled = [...ADJECTIVES].sort(() => Math.random() - 0.5);
  const anim = [...ANIMALS].sort(() => Math.random() - 0.5);
  for (const adj of shuffled) {
    for (const animal of anim) {
      const name = `${adj}${animal}`;
      if (!usedNames.has(name)) { usedNames.add(name); return name; }
    }
  }
  return `User${Date.now()}`;
}

// ── File metadata store ───────────────────────────────────────────────────────
// entry shape: { id, name, size, mimeType, uploadedBy, uploadedAt, path, source, deletable }
// source: 'upload' | 'shared'
const filesDb = [];

function fileMeta(f) {
  return { id: f.id, name: f.name, size: f.size, mimeType: f.mimeType,
           uploadedBy: f.uploadedBy, uploadedAt: f.uploadedAt,
           source: f.source, deletable: f.deletable };
}

// Load persisted uploaded files (shared-folder entries are never saved to disk)
(function loadExistingFiles() {
  const metaPath = path.join(__dirname, 'files.json');
  if (fs.existsSync(metaPath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      saved
        .filter(f => f.source !== 'shared' && fs.existsSync(f.path))
        .forEach(f => filesDb.push(f));
    } catch (_) {}
  }
})();

function saveFilesDb() {
  const toSave = filesDb.filter(f => f.source !== 'shared');
  fs.writeFileSync(path.join(__dirname, 'files.json'), JSON.stringify(toSave, null, 2));
}

// ── Shared folder ─────────────────────────────────────────────────────────────
function sharedEntry(filePath) {
  const name = path.basename(filePath);
  let stat;
  try { stat = fs.statSync(filePath); } catch (_) { return null; }
  if (!stat.isFile()) return null;
  return {
    id: uuidv4(),
    name,
    size: stat.size,
    mimeType: mime.lookup(name) || 'application/octet-stream',
    uploadedBy: '📂 Shared folder',
    uploadedAt: stat.mtime.toISOString(),
    path: filePath,
    source: 'shared',
    deletable: false
  };
}

function loadSharedFolder(folderPath) {
  if (!fs.existsSync(folderPath)) {
    console.warn(`[shared] Folder not found: ${folderPath}`);
    return;
  }
  // Remove any stale shared entries, then re-add
  const toRemove = filesDb.filter(f => f.source === 'shared').map(f => f.id);
  toRemove.forEach(id => { const i = filesDb.findIndex(f => f.id === id); if (i !== -1) filesDb.splice(i, 1); });

  let entries;
  try { entries = fs.readdirSync(folderPath); } catch (_) { return; }

  for (const name of entries) {
    if (name.startsWith('.')) continue;
    const full = path.join(folderPath, name);
    const entry = sharedEntry(full);
    if (entry) filesDb.unshift(entry);
  }
  console.log(`[shared] Loaded ${filesDb.filter(f => f.source === 'shared').length} files from ${folderPath}`);
}

function watchSharedFolder(folderPath) {
  if (!fs.existsSync(folderPath)) return;

  // Debounce map: filename → timer
  const debounce = new Map();

  try {
    fs.watch(folderPath, { persistent: false }, (event, filename) => {
      if (!filename || filename.startsWith('.')) return;
      if (debounce.has(filename)) clearTimeout(debounce.get(filename));
      debounce.set(filename, setTimeout(() => {
        debounce.delete(filename);
        const full = path.join(folderPath, filename);
        const existing = filesDb.find(f => f.source === 'shared' && f.path === full);

        if (fs.existsSync(full)) {
          // File added or modified
          if (!existing) {
            const entry = sharedEntry(full);
            if (entry) {
              filesDb.unshift(entry);
              io.emit('file:added', fileMeta(entry));
              console.log(`[shared] + ${filename}`);
            }
          }
        } else {
          // File removed
          if (existing) {
            filesDb.splice(filesDb.indexOf(existing), 1);
            io.emit('file:removed', { id: existing.id });
            console.log(`[shared] - ${filename}`);
          }
        }
      }, 200));
    });
    console.log(`[shared] Watching ${folderPath}`);
  } catch (err) {
    console.warn(`[shared] Could not watch folder: ${err.message}`);
  }
}

// ── Multer storage ────────────────────────────────────────────────────────────
const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, UPLOADS_DIR),
  filename: (_, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, `${uuidv4()}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 * 1024 }, // 10 GB
});

// ── Static files ──────────────────────────────────────────────────────────────
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

// ── REST API ──────────────────────────────────────────────────────────────────
app.get('/api/files', (_, res) => {
  res.json(filesDb.map(fileMeta));
});

app.post('/api/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file provided' });

  const uploader = req.body.username || 'Anonymous';
  const entry = {
    id: uuidv4(),
    name: req.file.originalname,
    size: req.file.size,
    mimeType: mime.lookup(req.file.originalname) || req.file.mimetype,
    uploadedBy: uploader,
    uploadedAt: new Date().toISOString(),
    path: req.file.path,
    source: 'upload',
    deletable: true
  };
  filesDb.push(entry);
  saveFilesDb();

  io.emit('file:added', fileMeta(entry));
  res.json(fileMeta(entry));
});

app.delete('/api/files/:id', (req, res) => {
  const idx = filesDb.findIndex(f => f.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'File not found' });

  const entry = filesDb[idx];
  if (!entry.deletable) return res.status(403).json({ error: 'Shared folder files cannot be deleted through the app' });

  filesDb.splice(idx, 1);
  if (fs.existsSync(entry.path)) fs.unlinkSync(entry.path);
  saveFilesDb();

  io.emit('file:removed', { id: entry.id });
  res.json({ ok: true });
});

// Download
app.get('/api/files/:id/download', (req, res) => {
  const entry = filesDb.find(f => f.id === req.params.id);
  if (!entry || !fs.existsSync(entry.path)) return res.status(404).json({ error: 'File not found' });
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(entry.name)}"`);
  res.setHeader('Content-Type', entry.mimeType || 'application/octet-stream');
  res.sendFile(entry.path);
});

// Stream with range support for video/audio
app.get('/api/files/:id/stream', (req, res) => {
  const entry = filesDb.find(f => f.id === req.params.id);
  if (!entry || !fs.existsSync(entry.path)) return res.status(404).json({ error: 'File not found' });

  const stat = fs.statSync(entry.path);
  const total = stat.size;
  const mimeType = entry.mimeType || 'application/octet-stream';

  const range = req.headers.range;
  if (range) {
    const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
    const start = parseInt(startStr, 10);
    const end = endStr ? parseInt(endStr, 10) : total - 1;
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': mimeType
    });
    fs.createReadStream(entry.path, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': total,
      'Content-Type': mimeType,
      'Accept-Ranges': 'bytes'
    });
    fs.createReadStream(entry.path).pipe(res);
  }
});

// ── Socket.io ─────────────────────────────────────────────────────────────────
const onlineUsers = new Map();

io.on('connection', socket => {
  const name = generateName();
  const user = { id: socket.id, name, joinedAt: new Date().toISOString() };
  onlineUsers.set(socket.id, user);

  socket.emit('init', {
    user,
    files: filesDb.map(fileMeta),
    users: [...onlineUsers.values()]
  });

  socket.broadcast.emit('user:joined', user);
  io.emit('users:update', [...onlineUsers.values()]);

  socket.on('user:rename', ({ newName }) => {
    const sanitized = String(newName).replace(/[^a-zA-Z0-9_\- ]/g, '').trim().slice(0, 24);
    if (!sanitized) return;
    usedNames.delete(user.name);
    user.name = sanitized;
    usedNames.add(sanitized);
    io.emit('users:update', [...onlineUsers.values()]);
    socket.emit('user:renamed', { name: sanitized });
  });

  socket.on('chat:message', ({ text }) => {
    if (!text || typeof text !== 'string') return;
    const msg = { from: user.name, text: text.slice(0, 500), at: new Date().toISOString() };
    io.emit('chat:message', msg);
  });

  socket.on('disconnect', () => {
    usedNames.delete(user.name);
    onlineUsers.delete(socket.id);
    io.emit('user:left', { id: socket.id, name: user.name });
    io.emit('users:update', [...onlineUsers.values()]);
  });
});

// ── Start ─────────────────────────────────────────────────────────────────────
if (SHARE_FOLDER) {
  loadSharedFolder(SHARE_FOLDER);
  watchSharedFolder(SHARE_FOLDER);
}

server.listen(PORT, '0.0.0.0', () => {
  const ifaces = os.networkInterfaces();
  const lanIps = [];
  for (const iface of Object.values(ifaces)) {
    for (const addr of iface) {
      if (addr.family === 'IPv4' && !addr.internal) lanIps.push(addr.address);
    }
  }

  console.log('\n╔══════════════════════════════════════════════╗');
  console.log('║          LAN Share  —  running!              ║');
  console.log('╠══════════════════════════════════════════════╣');
  console.log(`║  Local:   http://localhost:${PORT}               ║`);
  lanIps.forEach(ip => {
    const line = `  Network: http://${ip}:${PORT}`;
    console.log(`║${line.padEnd(46)}║`);
  });
  if (SHARE_FOLDER) {
    const line = `  Sharing: ${SHARE_FOLDER}`;
    console.log(`╠══════════════════════════════════════════════╣`);
    console.log(`║${line.padEnd(46)}║`);
  }
  console.log('╚══════════════════════════════════════════════╝\n');
  if (!SHARE_FOLDER) {
    console.log('Tip: set a shared folder via config.json, CLI arg, or SHARE_FOLDER env var.\n');
  }
});
