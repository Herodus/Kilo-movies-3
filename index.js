const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const multer = require('multer');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.KILO_DATA_DIR || path.join(__dirname, 'data');
const ALLOWED_EXTENSIONS = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.ogv']);
const POSTER_MIME_TYPES = new Map([
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.jfif', 'image/jpeg'], ['.png', 'image/png'], ['.webp', 'image/webp'],
]);
const VIDEO_MIME_TYPES = new Map([
  ['.mp4', 'video/mp4'], ['.m4v', 'video/mp4'], ['.mov', 'video/quicktime'], ['.webm', 'video/webm'],
  ['.mkv', 'video/x-matroska'], ['.avi', 'video/x-msvideo'], ['.ogv', 'video/ogg'],
]);
const SESSION_MAX_AGE = 8 * 60 * 60 * 1000;
const MAX_POSTER_SIZE = 10 * 1024 * 1024;
const UPLOAD_REQUEST_TIMEOUT_MS = 6 * 60 * 60 * 1000;

function safePasswordMatches(candidate, expected) {
  if (typeof candidate !== 'string' || !expected) return false;
  const candidateBuffer = Buffer.from(candidate);
  const expectedBuffer = Buffer.from(expected);
  return candidateBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(candidateBuffer, expectedBuffer);
}

function createApp(options = {}) {
  const dataDir = options.dataDir || DATA_DIR;
  const uploadsDir = path.join(dataDir, 'movies');
  const formUploadsDir = path.join(dataDir, 'uploads');
  const databasePath = path.join(dataDir, 'movies.json');
  const adminPassword = options.adminPassword ?? process.env.ADMIN_PASSWORD ?? 'kezia123';
  const sessions = new Map();

  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.mkdirSync(formUploadsDir, { recursive: true });

  function readMovies() {
    try {
      return JSON.parse(fs.readFileSync(databasePath, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  function saveMovies(movies) {
    const temporaryPath = `${databasePath}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(temporaryPath, JSON.stringify(movies, null, 2));
    fs.renameSync(temporaryPath, databasePath);
  }

  function findMovie(id) {
    return readMovies().find((movie) => movie.id === id);
  }

  function isAdmin(req) {
    const cookie = req.headers.cookie || '';
    const token = cookie.match(/(?:^|;\s*)kilo_admin=([a-f0-9]+)/)?.[1];
    const expiresAt = token && sessions.get(token);
    if (!expiresAt || expiresAt <= Date.now()) {
      if (token) sessions.delete(token);
      return false;
    }
    return true;
  }

  function requireAdmin(req, res, next) {
    if (!isAdmin(req)) return res.status(401).json({ error: 'Admin sign-in required.' });
    next();
  }

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, callback) => callback(null, uploadsDir),
      filename: (_req, file, callback) => {
        const extension = path.extname(file.originalname).toLowerCase();
        callback(null, `${crypto.randomUUID()}${extension}`);
      },
    }),
    limits: { fileSize: 5 * 1024 * 1024 * 1024, files: 2 },
    fileFilter: (_req, file, callback) => {
      const extension = path.extname(file.originalname).toLowerCase();
      if (file.fieldname === 'movie' && !ALLOWED_EXTENSIONS.has(extension)) {
        return callback(new Error('Choose a video file such as MP4, MOV, WebM, or MKV.'));
      }
      if (file.fieldname === 'poster' && !POSTER_MIME_TYPES.has(extension)) {
        return callback(new Error('Choose a poster image in JPG, JFIF, PNG, or WebP format.'));
      }
      if (!['movie', 'poster'].includes(file.fieldname)) {
        return callback(new Error('Choose a video file and an optional poster image.'));
      }
      callback(null, true);
    },
  });
  const addMovieUpload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, callback) => callback(null, formUploadsDir),
      filename: (_req, file, callback) => callback(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`),
    }),
    limits: { fileSize: 5 * 1024 * 1024 * 1024, files: 2 },
    fileFilter: (_req, file, callback) => {
      const extension = path.extname(file.originalname).toLowerCase();
      if (file.fieldname === 'video' && !ALLOWED_EXTENSIONS.has(extension)) {
        return callback(new Error('Choose a video file such as MP4, MOV, WebM, or MKV.'));
      }
      if (file.fieldname === 'poster' && !POSTER_MIME_TYPES.has(extension)) {
        return callback(new Error('Choose a poster image in JPG, JFIF, PNG, or WebP format.'));
      }
      callback(null, true);
    },
  });

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '20kb' }));
  app.use(express.static(path.join(__dirname, 'public')));
  app.use('/uploads', express.static(formUploadsDir, {
    setHeaders: (res, filePath) => {
      if (path.extname(filePath).toLowerCase() === '.jfif') res.setHeader('Content-Type', 'image/jpeg');
    },
  }));

  app.get('/admin', (_req, res, next) => {
    try {
      const adminHtml = fs.readFileSync(path.join(__dirname, 'public', 'admin.html'), 'utf8');
      res.type('html').send(adminHtml.replace('<!-- MOVIE_COUNT -->', `(${readMovies().length})`));
    } catch (error) {
      next(error);
    }
  });

  app.post('/admin/add', requireAdmin, addMovieUpload.fields([{ name: 'poster', maxCount: 1 }, { name: 'video', maxCount: 1 }]), (req, res, next) => {
    console.log('GOT ADD', req.body);
    const videoFile = req.files?.video?.[0];
    const posterFile = req.files?.poster?.[0];
    const removeUploads = () => {
      for (const file of [videoFile, posterFile]) {
        if (file) fs.rmSync(file.path, { force: true });
      }
    };
    const readField = (name) => typeof req.body?.[name] === 'string' ? req.body[name].trim() : '';
    const title = readField('title');
    const description = readField('description');
    const vjName = readField('vj') || 'Not specified';
    const category = readField('category') || 'Uncategorized';
    const posterUrlValue = readField('posterUrl');
    const videoUrlValue = readField('videoUrl');
    const safeMediaUrl = (value) => {
      if (!value) return null;
      if (value.startsWith('/') && !value.startsWith('//')) return value;
      try {
        const url = new URL(value);
        return ['http:', 'https:'].includes(url.protocol) ? url.toString() : null;
      } catch {
        return null;
      }
    };
    const posterUrl = posterFile ? `/uploads/${posterFile.filename}` : safeMediaUrl(posterUrlValue);
    const videoUrl = videoFile ? `/uploads/${videoFile.filename}` : safeMediaUrl(videoUrlValue);

    if (!title || title.length > 120 || description.length > 1000 || vjName.length > 80 || category.length > 60 || (posterUrlValue && !posterFile && !posterUrl) || (videoUrlValue && !videoFile && !videoUrl)) {
      removeUploads();
      return res.status(400).send('Enter a movie title, use valid media URLs, and keep text fields within their limits.');
    }
    if (posterFile && posterFile.size > MAX_POSTER_SIZE) {
      removeUploads();
      return res.status(413).send('The poster image must be 10 MB or smaller.');
    }

    try {
      const movies = readMovies();
      const id = crypto.randomUUID();
      const videoUrlPath = videoUrl ? (videoUrl.startsWith('/') ? videoUrl : new URL(videoUrl).pathname) : null;
      const videoFileName = videoFile ? path.basename(videoFile.originalname) : (videoUrlPath ? path.basename(videoUrlPath) : null);
      const movie = {
        id,
        title,
        vjName,
        genre: category,
        category,
        description,
        year: '',
        fileName: videoFileName,
        storageName: videoFile?.filename || null,
        storageDirectory: videoFile ? 'uploads' : null,
        mimeType: videoFile ? VIDEO_MIME_TYPES.get(path.extname(videoFile.originalname).toLowerCase()) : null,
        size: videoFile?.size || 0,
        videoUrl,
        posterStorageName: posterFile?.filename || null,
        posterStorageDirectory: posterFile ? 'uploads' : null,
        posterMimeType: posterFile ? POSTER_MIME_TYPES.get(path.extname(posterFile.originalname).toLowerCase()) : null,
        posterUrl: posterUrl || null,
        uploadedAt: new Date().toISOString(),
        comments: [],
      };
      movies.push(movie);
      saveMovies(movies);
      res.redirect('/admin');
    } catch (error) {
      removeUploads();
      next(error);
    }
  });

  app.get('/api/session', (req, res) => res.json({ isAdmin: isAdmin(req) }));

  app.post('/api/admin/login', (req, res) => {
    if (!adminPassword) {
      return res.status(503).json({ error: 'Admin access is not configured. Set ADMIN_PASSWORD and restart the site.' });
    }
    if (!safePasswordMatches(req.body?.password, adminPassword)) {
      return res.status(401).json({ error: 'That admin password is not correct.' });
    }

    const now = Date.now();
    for (const [token, expiry] of sessions) {
      if (expiry <= now) sessions.delete(token);
    }
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, now + SESSION_MAX_AGE);
    res.setHeader('Set-Cookie', `kilo_admin=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MAX_AGE / 1000}`);
    res.json({ isAdmin: true });
  });

  app.post('/api/admin/logout', (req, res) => {
    const token = req.headers.cookie?.match(/(?:^|;\s*)kilo_admin=([a-f0-9]+)/)?.[1];
    if (token) sessions.delete(token);
    res.setHeader('Set-Cookie', 'kilo_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    res.json({ isAdmin: false });
  });

  app.get('/api/movies', (_req, res) => {
    const movies = readMovies().sort((first, second) => second.uploadedAt.localeCompare(first.uploadedAt));
    res.json(movies);
  });

  app.post('/api/admin/movies', requireAdmin, upload.fields([{ name: 'movie', maxCount: 1 }, { name: 'poster', maxCount: 1 }]), (req, res, next) => {
    const movieFile = req.files?.movie?.[0];
    const posterFile = req.files?.poster?.[0];
    const removeUploads = () => {
      for (const file of [movieFile, posterFile]) {
        if (file) fs.rmSync(file.path, { force: true });
      }
    };
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const vjName = typeof req.body?.vjName === 'string' ? req.body.vjName.trim() || 'Not specified' : 'Not specified';
    const genre = typeof req.body?.genre === 'string' ? req.body.genre.trim() || 'Uncategorized' : 'Uncategorized';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    const year = typeof req.body?.year === 'string' ? req.body.year.trim() : '';

    if (!movieFile || !title || title.length > 120 || vjName.length > 80 || genre.length > 60 || description.length > 1000 || (year && !/^\d{4}$/.test(year))) {
      removeUploads();
      return res.status(400).json({ error: 'Add a video and movie title. Check the other field lengths and year.' });
    }
    if (posterFile && posterFile.size > MAX_POSTER_SIZE) {
      removeUploads();
      return res.status(413).json({ error: 'The poster image must be 10 MB or smaller.' });
    }

    try {
      const movies = readMovies();
      const id = crypto.randomUUID();
      const movie = {
        id,
        title,
        vjName,
        genre,
        description,
        year,
        fileName: path.basename(movieFile.originalname),
        storageName: movieFile.filename,
        storageDirectory: 'movies',
        mimeType: VIDEO_MIME_TYPES.get(path.extname(movieFile.originalname).toLowerCase()),
        size: movieFile.size,
        posterStorageName: posterFile?.filename || null,
        posterStorageDirectory: posterFile ? 'movies' : null,
        posterMimeType: posterFile ? POSTER_MIME_TYPES.get(path.extname(posterFile.originalname).toLowerCase()) : null,
        posterUrl: posterFile ? `/api/movies/${id}/poster` : null,
        uploadedAt: new Date().toISOString(),
        comments: [],
      };
      movies.push(movie);
      saveMovies(movies);
      res.status(201).json(movie);
    } catch (error) {
      removeUploads();
      next(error);
    }
  });

  app.patch('/api/admin/movies/:id', requireAdmin, upload.single('poster'), (req, res, next) => {
    const posterFile = req.file;
    const removePosterUpload = () => {
      if (posterFile) fs.rmSync(posterFile.path, { force: true });
    };
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const vjName = typeof req.body?.vjName === 'string' ? req.body.vjName.trim() : '';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : null;

    if (!title || title.length > 120 || !vjName || vjName.length > 80 || (description !== null && description.length > 1000)) {
      removePosterUpload();
      return res.status(400).json({ error: 'Add a movie title and VJ name, and keep the description within 1,000 characters.' });
    }
    if (posterFile && posterFile.size > MAX_POSTER_SIZE) {
      removePosterUpload();
      return res.status(413).json({ error: 'The poster image must be 10 MB or smaller.' });
    }

    try {
      const movies = readMovies();
      const movie = movies.find((entry) => entry.id === req.params.id);
      if (!movie) {
        removePosterUpload();
        return res.status(404).json({ error: 'Movie not found.' });
      }

      const oldPosterStorageName = movie.posterStorageName;
      const oldPosterStorageDirectory = movie.posterStorageDirectory;
      movie.title = title;
      movie.vjName = vjName;
      if (description !== null) movie.description = description;
      if (posterFile) {
        movie.posterStorageName = posterFile.filename;
        movie.posterStorageDirectory = 'movies';
        movie.posterMimeType = POSTER_MIME_TYPES.get(path.extname(posterFile.originalname).toLowerCase());
        movie.posterUrl = `/api/movies/${movie.id}/poster?v=${Date.now()}`;
      }
      saveMovies(movies);
      if (posterFile && oldPosterStorageName) {
        try {
          const oldPosterDir = oldPosterStorageDirectory === 'uploads' ? formUploadsDir : uploadsDir;
          fs.rmSync(path.join(oldPosterDir, path.basename(oldPosterStorageName)), { force: true });
        } catch (error) {
          console.error(error);
        }
      }
      res.json(movie);
    } catch (error) {
      removePosterUpload();
      next(error);
    }
  });

  app.delete('/api/admin/movies/:id', requireAdmin, (req, res, next) => {
    try {
      const movies = readMovies();
      const movieIndex = movies.findIndex((entry) => entry.id === req.params.id);
      if (movieIndex === -1) return res.status(404).json({ error: 'Movie not found.' });

      const [movie] = movies.splice(movieIndex, 1);
      saveMovies(movies);
      if (movie.storageName) {
        const movieDir = movie.storageDirectory === 'uploads' ? formUploadsDir : uploadsDir;
        fs.rmSync(path.join(movieDir, path.basename(movie.storageName)), { force: true });
      }
      if (movie.posterStorageName) {
        const posterDir = movie.posterStorageDirectory === 'uploads' ? formUploadsDir : uploadsDir;
        fs.rmSync(path.join(posterDir, path.basename(movie.posterStorageName)), { force: true });
      }
      res.json({ deleted: true });
    } catch (error) {
      next(error);
    }
  });

  app.delete('/api/admin/movies/:id/comments/:commentId', requireAdmin, (req, res, next) => {
    try {
      const movies = readMovies();
      const movie = movies.find((entry) => entry.id === req.params.id);
      if (!movie) return res.status(404).json({ error: 'Movie not found.' });
      const commentIndex = movie.comments.findIndex((comment) => comment.id === req.params.commentId);
      if (commentIndex === -1) return res.status(404).json({ error: 'Comment not found.' });
      movie.comments.splice(commentIndex, 1);
      saveMovies(movies);
      res.json({ deleted: true });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/movies/:id/poster', (req, res, next) => {
    const movie = findMovie(req.params.id);
    if (!movie?.posterStorageName) return res.status(404).json({ error: 'Movie poster not found.' });
    const posterDir = movie.posterStorageDirectory === 'uploads' ? formUploadsDir : uploadsDir;
    res.type(movie.posterMimeType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(movie.posterStorageName, { root: posterDir }, (error) => {
      if (error && !res.headersSent) next(error);
    });
  });

  app.post('/api/movies/:id/comments', (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!name || name.length > 40 || !text || text.length > 1000) {
      return res.status(400).json({ error: 'Enter a name (up to 40 characters) and a comment (up to 1,000 characters).' });
    }

    const movies = readMovies();
    const movie = movies.find((entry) => entry.id === req.params.id);
    if (!movie) return res.status(404).json({ error: 'Movie not found.' });
    const comment = { id: crypto.randomUUID(), name, text, createdAt: new Date().toISOString() };
    movie.comments.push(comment);
    saveMovies(movies);
    res.status(201).json(comment);
  });

  app.get('/api/movies/:id/watch', (req, res, next) => {
    const movie = findMovie(req.params.id);
    if (!movie) return res.status(404).json({ error: 'Movie not found.' });
    if (movie.videoUrl) return res.redirect(movie.videoUrl);
    if (!movie.storageName) return res.status(404).json({ error: 'Movie video not found.' });
    const movieDir = movie.storageDirectory === 'uploads' ? formUploadsDir : uploadsDir;
    res.type(movie.mimeType);
    res.sendFile(movie.storageName, { root: movieDir }, (error) => {
      if (error && !res.headersSent) next(error);
    });
  });

  app.get('/api/movies/:id/download', (req, res, next) => {
    const movie = findMovie(req.params.id);
    if (!movie) return res.status(404).json({ error: 'Movie not found.' });
    if (movie.videoUrl) return res.redirect(movie.videoUrl);
    if (!movie.storageName) return res.status(404).json({ error: 'Movie video not found.' });
    const movieDir = movie.storageDirectory === 'uploads' ? formUploadsDir : uploadsDir;
    res.download(path.join(movieDir, movie.storageName), movie.fileName, (error) => {
      if (error && !res.headersSent) next(error);
    });
  });

  app.use((error, _req, res, _next) => {
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      if (error.field === 'poster') return res.status(413).json({ error: 'The poster image must be 10 MB or smaller.' });
      return res.status(413).json({ error: 'This video is larger than the 5 GB upload limit.' });
    }
    if (error instanceof multer.MulterError && error.code === 'LIMIT_UNEXPECTED_FILE') {
      return res.status(400).json({ error: 'Upload one video and at most one poster image.' });
    }
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_COUNT') {
      return res.status(400).json({ error: 'Upload one video and at most one poster image.' });
    }
    if (error.message?.startsWith('Choose a video file') || error.message?.startsWith('Choose a poster image')) {
      return res.status(400).json({ error: error.message });
    }
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  });

  return app;
}

function createHttpServer(app) {
  const server = http.createServer(app);
  server.requestTimeout = UPLOAD_REQUEST_TIMEOUT_MS;
  return server;
}

if (require.main === module) {
  const app = createApp();
  const server = app.listen(PORT, '0.0.0.0', () => console.log(`Server running on port ${PORT}`));
  server.requestTimeout = UPLOAD_REQUEST_TIMEOUT_MS;
}

module.exports = { createApp, createHttpServer };
