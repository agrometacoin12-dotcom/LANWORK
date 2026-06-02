process.on('uncaughtException',  err => console.error('[uncaughtException]', err.message));
process.on('unhandledRejection', err => console.error('[unhandledRejection]', err));

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const mime = require('mime-types');
const os = require('os');
const archiver = require('archiver');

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
const SHARE_FOLDER = process.argv[2] || process.env.SHARE_FOLDER || config.sharedFolder || null;
const SHARE_ROOT = SHARE_FOLDER ? path.resolve(SHARE_FOLDER) : null;

// Resolve a relative path within the shared folder, rejecting traversal attempts
function resolveShared(relPath) {
  if (!SHARE_ROOT) return null;
  const resolved = path.resolve(SHARE_ROOT, relPath || '');
  if (!resolved.startsWith(SHARE_ROOT + path.sep) && resolved !== SHARE_ROOT) return null;
  return resolved;
}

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

// ── Upload file metadata store ────────────────────────────────────────────────
const filesDb = [];

function fileMeta(f) {
  return { id: f.id, name: f.name, size: f.size, mimeType: f.mimeType,
           uploadedBy: f.uploadedBy, uploadedAt: f.uploadedAt, deletable: true };
}

(function loadExistingFiles() {
  const metaPath = path.join(__dirname, 'files.json');
  if (fs.existsSync(metaPath)) {
    try {
      JSON.parse(fs.readFileSync(metaPath, 'utf8'))
        .filter(f => fs.existsSync(f.path))
        .forEach(f => filesDb.push(f));
    } catch (_) {}
  }
})();

function saveFilesDb() {
  fs.writeFileSync(path.join(__dirname, 'files.json'), JSON.stringify(filesDb, null, 2));
}

// ── Multer ────────────────────────────────────────────────────────────────────
const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, UPLOADS_DIR),
  filename: (_, file, cb) => cb(null, `${uuidv4()}${path.extname(file.originalname)}`)
});
const upload = multer({ storage, limits: { fileSize: 10 * 1024 * 1024 * 1024 } });

// Saves directly into the shared folder, creating subdirs as needed
const browseStorage = multer.diskStorage({
  destination: (req, _, cb) => {
    if (!SHARE_ROOT) return cb(new Error('No shared folder'));
    const rel = (req.query.dir || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const abs = rel === '' ? SHARE_ROOT : resolveShared(rel);
    if (!abs) return cb(new Error('Invalid directory'));
    fs.mkdirSync(abs, { recursive: true });
    cb(null, abs);
  },
  filename: (_, file, cb) => cb(null, file.originalname)
});
const browseUpload = multer({ storage: browseStorage, limits: { fileSize: 10 * 1024 * 1024 * 1024 } });

// ── Static ────────────────────────────────────────────────────────────────────
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

// ── Config endpoint ───────────────────────────────────────────────────────────
app.get('/api/config', (_, res) => {
  res.json({
    hasSharedFolder: !!SHARE_ROOT,
    sharedFolderName: SHARE_ROOT ? path.basename(SHARE_ROOT) : null
  });
});

// ── Browse shared folder ──────────────────────────────────────────────────────
// GET /api/browse?dir=relative/path  →  { currentPath, dirs, files }
app.get('/api/browse', (req, res) => {
  if (!SHARE_ROOT) return res.status(404).json({ error: 'No shared folder configured' });

  const rel = (req.query.dir || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const abs = rel === '' ? SHARE_ROOT : resolveShared(rel);
  if (!abs) return res.status(403).json({ error: 'Access denied' });
  if (!fs.existsSync(abs)) return res.status(404).json({ error: 'Directory not found' });

  let entries;
  try { entries = fs.readdirSync(abs, { withFileTypes: true }); }
  catch (_) { return res.status(500).json({ error: 'Cannot read directory' }); }

  const dirs = [];
  const files = [];

  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;
    const entAbs = path.join(abs, ent.name);
    const entRel = rel ? `${rel}/${ent.name}` : ent.name;

    if (ent.isDirectory()) {
      let childCount = 0;
      try { childCount = fs.readdirSync(entAbs).filter(n => !n.startsWith('.')).length; } catch (_) {}
      dirs.push({ name: ent.name, path: entRel, childCount });
    } else if (ent.isFile()) {
      let size = 0, mtime = null;
      try { const s = fs.statSync(entAbs); size = s.size; mtime = s.mtime.toISOString(); } catch (_) {}
      files.push({ name: ent.name, path: entRel, size, mtime, mimeType: mime.lookup(ent.name) || 'application/octet-stream' });
    }
  }

  dirs.sort((a, b) => a.name.localeCompare(b.name));
  files.sort((a, b) => a.name.localeCompare(b.name));

  res.json({ currentPath: rel, dirs, files });
});

// Stream a shared-folder file (with range support)
app.get('/api/browse/stream', (req, res) => {
  if (!SHARE_ROOT) return res.status(404).end();
  const rel = (req.query.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const abs = resolveShared(rel);
  if (!abs || !fs.existsSync(abs)) return res.status(404).json({ error: 'File not found' });

  const mimeType = mime.lookup(abs) || 'application/octet-stream';
  const stat = fs.statSync(abs);
  const total = stat.size;
  const range = req.headers.range;

  if (range) {
    const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
    const start = parseInt(startStr, 10);
    const end = endStr ? parseInt(endStr, 10) : total - 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': mimeType
    });
    fs.createReadStream(abs, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { 'Content-Length': total, 'Content-Type': mimeType, 'Accept-Ranges': 'bytes' });
    fs.createReadStream(abs).pipe(res);
  }
});

// Upload a file into the shared folder at the given subdirectory
app.post('/api/browse/upload', browseUpload.single('file'), (req, res) => {
  if (!SHARE_ROOT) return res.status(404).json({ error: 'No shared folder configured' });
  if (!req.file) return res.status(400).json({ error: 'No file provided' });
  const rel = (req.query.dir || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const filePath = rel ? `${rel}/${req.file.originalname}` : req.file.originalname;
  res.json({
    name: req.file.originalname,
    path: filePath,
    size: req.file.size,
    mimeType: mime.lookup(req.file.originalname) || 'application/octet-stream'
  });
});

// Recursively add files to a zip archive, silently skipping anything unreadable
function addDirToArchive(archive, dirAbs, archivePrefix) {
  let entries;
  try { entries = fs.readdirSync(dirAbs, { withFileTypes: true }); }
  catch (_) { return; }

  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;
    const fullPath = path.join(dirAbs, ent.name);
    const entryName = archivePrefix ? `${archivePrefix}/${ent.name}` : ent.name;

    if (ent.isDirectory()) {
      addDirToArchive(archive, fullPath, entryName);
    } else if (ent.isFile()) {
      try {
        fs.accessSync(fullPath, fs.constants.R_OK);
        archive.file(fullPath, { name: entryName });
      } catch (_) { /* skip locked / inaccessible files */ }
    }
  }
}

// Download an entire folder as a ZIP
app.get('/api/browse/download-folder', (req, res) => {
  if (!SHARE_ROOT) return res.status(404).end();
  const rel = (req.query.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const abs = rel === '' ? SHARE_ROOT : resolveShared(rel);
  if (!abs || !fs.existsSync(abs)) return res.status(404).json({ error: 'Folder not found' });

  const folderName = path.basename(abs);
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(folderName)}.zip"`);
  res.setHeader('Content-Type', 'application/zip');

  const archive = archiver('zip', { zlib: { level: 5 } });
  archive.on('warning', err => console.warn('[zip warning]', err.message));
  archive.on('error', err => {
    console.error('[zip error]', err.message);
    if (!res.headersSent) res.status(500).json({ error: 'Archive failed: ' + err.message });
    else res.destroy();
  });

  archive.pipe(res);
  addDirToArchive(archive, abs, folderName);
  archive.finalize();
});

// Download a shared-folder file
app.get('/api/browse/download', (req, res) => {
  if (!SHARE_ROOT) return res.status(404).end();
  const rel = (req.query.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const abs = resolveShared(rel);
  if (!abs || !fs.existsSync(abs)) return res.status(404).json({ error: 'File not found' });
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(path.basename(abs))}"`);
  res.setHeader('Content-Type', mime.lookup(abs) || 'application/octet-stream');
  res.sendFile(abs);
});

// ── Upload files ──────────────────────────────────────────────────────────────
app.get('/api/files', (_, res) => res.json(filesDb.map(fileMeta)));

app.post('/api/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file provided' });
  const entry = {
    id: uuidv4(),
    name: req.file.originalname,
    size: req.file.size,
    mimeType: mime.lookup(req.file.originalname) || req.file.mimetype,
    uploadedBy: req.body.username || 'Anonymous',
    uploadedAt: new Date().toISOString(),
    path: req.file.path
  };
  filesDb.push(entry);
  saveFilesDb();
  io.emit('file:added', fileMeta(entry));
  res.json(fileMeta(entry));
});

app.delete('/api/files/:id', (req, res) => {
  const idx = filesDb.findIndex(f => f.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'File not found' });
  const [entry] = filesDb.splice(idx, 1);
  if (fs.existsSync(entry.path)) fs.unlinkSync(entry.path);
  saveFilesDb();
  io.emit('file:removed', { id: entry.id });
  res.json({ ok: true });
});

app.get('/api/files/:id/download', (req, res) => {
  const entry = filesDb.find(f => f.id === req.params.id);
  if (!entry || !fs.existsSync(entry.path)) return res.status(404).end();
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(entry.name)}"`);
  res.setHeader('Content-Type', entry.mimeType || 'application/octet-stream');
  res.sendFile(entry.path);
});

app.get('/api/files/:id/stream', (req, res) => {
  const entry = filesDb.find(f => f.id === req.params.id);
  if (!entry || !fs.existsSync(entry.path)) return res.status(404).end();
  const total = fs.statSync(entry.path).size;
  const mimeType = entry.mimeType || 'application/octet-stream';
  const range = req.headers.range;
  if (range) {
    const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
    const start = parseInt(startStr, 10);
    const end = endStr ? parseInt(endStr, 10) : total - 1;
    res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${total}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Content-Type': mimeType });
    fs.createReadStream(entry.path, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { 'Content-Length': total, 'Content-Type': mimeType, 'Accept-Ranges': 'bytes' });
    fs.createReadStream(entry.path).pipe(res);
  }
});

// ── Socket.io ─────────────────────────────────────────────────────────────────
const onlineUsers = new Map();

io.on('connection', socket => {
  const name = generateName();
  const user = { id: socket.id, name, joinedAt: new Date().toISOString() };
  onlineUsers.set(socket.id, user);

  socket.emit('init', { user, files: filesDb.map(fileMeta), users: [...onlineUsers.values()] });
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
    io.emit('chat:message', { from: user.name, text: text.slice(0, 500), at: new Date().toISOString() });
  });

  socket.on('disconnect', () => {
    usedNames.delete(user.name);
    onlineUsers.delete(socket.id);
    io.emit('user:left', { id: socket.id, name: user.name });
    io.emit('users:update', [...onlineUsers.values()]);
  });
});

// ── Start ─────────────────────────────────────────────────────────────────────
server.listen(PORT, '0.0.0.0', () => {
  const lanIps = [];
  for (const iface of Object.values(os.networkInterfaces())) {
    for (const addr of iface) {
      if (addr.family === 'IPv4' && !addr.internal) lanIps.push(addr.address);
    }
  }
  console.log('\n╔══════════════════════════════════════════════╗');
  console.log('║          LAN Share  —  running!              ║');
  console.log('╠══════════════════════════════════════════════╣');
  console.log(`║  Local:   http://localhost:${PORT}               ║`);
  lanIps.forEach(ip => console.log(`║${`  Network: http://${ip}:${PORT}`.padEnd(46)}║`));
  if (SHARE_ROOT) {
    console.log('╠══════════════════════════════════════════════╣');
    console.log(`║${`  Sharing: ${SHARE_ROOT}`.padEnd(46)}║`);
  }
  console.log('╚══════════════════════════════════════════════╝\n');
});
