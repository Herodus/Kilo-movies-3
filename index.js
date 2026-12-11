const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const { DeleteObjectCommand, S3Client } = require('@aws-sdk/client-s3');
const { Upload } = require('@aws-sdk/lib-storage');
const cloudinary = require('cloudinary').v2;

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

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
  const mediaCloudinary = options.cloudinary || cloudinary;
  const r2AccountId = options.r2AccountId ?? process.env.CLOUDFLARE_ACCOUNT_ID;
  const r2AccessKeyId = options.r2AccessKeyId ?? process.env.R2_ACCESS_KEY_ID;
  const r2SecretAccessKey = options.r2SecretAccessKey ?? process.env.R2_SECRET_ACCESS_KEY;
  const r2Bucket = options.r2Bucket ?? process.env.R2_BUCKET_NAME;
  const r2PublicBaseUrl = (options.r2PublicBaseUrl ?? process.env.R2_PUBLIC_BASE_URL ?? '').replace(/\/+$/, '');
  const r2Client = options.r2Client || (r2AccountId && r2AccessKeyId && r2SecretAccessKey
    ? new S3Client({
      region: 'auto',
      endpoint: `https://${r2AccountId}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: r2AccessKeyId, secretAccessKey: r2SecretAccessKey },
    })
    : null);
  const r2UploadFactory = options.r2UploadFactory || ((uploadOptions) => new Upload(uploadOptions));
  const r2PartSize = options.r2PartSize ?? 32 * 1024 * 1024;
  const jsonBinBinId = options.jsonBinBinId ?? process.env.JSONBIN_BIN_ID;
  const jsonBinKey = options.jsonBinKey ?? process.env.JSONBIN_KEY;
  const jsonBinFetch = options.jsonBinFetch || globalThis.fetch;
  const sessions = new Map();

  fs.mkdirSync(dataDir, { recursive: true });

  async function readMovies() {
    try {
      const localMovies = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
      if (Array.isArray(localMovies) && localMovies.length > 0) return localMovies;
    } catch {}

    try {
      if (!jsonBinBinId || !jsonBinKey) return [];
      const response = await jsonBinFetch(`https://api.jsonbin.io/v3/b/${jsonBinBinId}/latest`, {
        headers: { 'X-Master-Key': jsonBinKey },
      });
      if (!response.ok) return [];
      const result = await response.json();
      const movies = Array.isArray(result.record) ? result.record : [];
      fs.writeFileSync(databasePath, JSON.stringify(movies, null, 2));
      return movies;
    } catch {
      return [];
    }
  }

  async function saveMovies(movies) {
    const temporaryPath = `${databasePath}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(temporaryPath, JSON.stringify(movies, null, 2));
    fs.renameSync(temporaryPath, databasePath);

    try {
      if (!jsonBinBinId || !jsonBinKey) return;
      const mediaUrl = (value) => {
        if (typeof value !== 'string') return null;
        if (value.startsWith('/') && !value.startsWith('//')) return value;
        try {
          const url = new URL(value);
          return ['http:', 'https:'].includes(url.protocol) ? url.toString() : null;
        } catch {
          return null;
        }
      };
      const jsonBinMovies = movies.map((movie) => ({
        id: movie.id,
        title: movie.title,
        vjName: movie.vjName,
        genre: movie.genre,
        category: movie.category,
        description: movie.description,
        year: movie.year,
        fileName: movie.fileName,
        storageName: movie.storageName,
        storageDirectory: movie.storageDirectory,
        mimeType: movie.mimeType,
        size: movie.size,
        videoUrl: mediaUrl(movie.videoUrl),
        posterStorageName: movie.posterStorageName,
        posterStorageDirectory: movie.posterStorageDirectory,
        posterMimeType: movie.posterMimeType,
        posterUrl: mediaUrl(movie.posterUrl),
        uploadedAt: movie.uploadedAt,
        comments: Array.isArray(movie.comments) ? movie.comments.map((comment) => ({
          id: comment.id,
          name: comment.name,
          text: comment.text,
          createdAt: comment.createdAt,
        })) : [],
      }));
      const response = await jsonBinFetch(`https://api.jsonbin.io/v3/b/${jsonBinBinId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Master-Key': jsonBinKey,
        },
        body: JSON.stringify(jsonBinMovies),
      });
      if (!response.ok) console.error(`JSONBin library update failed with HTTP ${response.status}.`);
    } catch (error) {
      console.error('JSONBin library update failed.', error);
    }
  }

  async function findMovie(id) {
    return (await readMovies()).find((movie) => movie.id === id);
  }

  function r2AssetUrl(key) {
    return `${r2PublicBaseUrl}/${key.split('/').map(encodeURIComponent).join('/')}`;
  }

  async function deleteR2Asset(key) {
    if (!key || !r2Client || !r2Bucket) return;
    await r2Client.send(new DeleteObjectCommand({ Bucket: r2Bucket, Key: key }));
  }

  async function deleteCloudinaryAsset(publicId, resourceType) {
    if (publicId) {
      await mediaCloudinary.uploader.destroy(publicId, { resource_type: resourceType }).catch(() => {});
    }
  }

  async function removeUploadedFiles(files) {
    await Promise.all(files.filter(Boolean).map((file) => deleteStoredAsset(
      file.filename,
      file.storageDirectory,
      file.fieldname === 'poster' ? 'image' : 'video',
    ).catch(() => {})));
  }

  async function deleteStoredAsset(storageName, storageDirectory, resourceType) {
    if (!storageName) return;
    if (storageDirectory === 'r2') {
      await deleteR2Asset(storageName);
      return;
    }
    if (storageDirectory == null) {
      await deleteCloudinaryAsset(storageName, resourceType);
      return;
    }
    const directory = storageDirectory === 'uploads' ? formUploadsDir : uploadsDir;
    fs.rmSync(path.join(directory, path.basename(storageName)), { force: true });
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

  const r2Storage = {
    _handleFile(_req, file, callback) {
      if (!r2Client || !r2Bucket || !r2PublicBaseUrl) {
        const error = new Error('Cloudflare R2 is not configured. Set CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME, and R2_PUBLIC_BASE_URL.');
        error.code = 'R2_NOT_CONFIGURED';
        callback(error);
        return;
      }

      const key = `${file.fieldname === 'poster' ? 'posters' : 'videos'}/${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`;
      let size = 0;
      file.stream.on('data', (chunk) => { size += chunk.length; });

      try {
        const upload = r2UploadFactory({
          client: r2Client,
          params: {
            Bucket: r2Bucket,
            Key: key,
            Body: file.stream,
            ContentType: file.mimetype,
            CacheControl: 'public, max-age=31536000, immutable',
          },
          queueSize: options.r2QueueSize ?? 2,
          partSize: r2PartSize,
          leavePartsOnError: false,
        });
        upload.done().then(() => callback(null, {
          filename: key,
          path: r2AssetUrl(key),
          size,
          storageDirectory: 'r2',
        }), (cause) => {
          const error = new Error('Cloudflare R2 upload failed.');
          error.code = 'R2_UPLOAD_FAILED';
          error.cause = cause;
          error.uploadField = file.fieldname;
          callback(error);
        });
      } catch (cause) {
        const error = new Error('Cloudflare R2 upload failed.');
        error.code = 'R2_UPLOAD_FAILED';
        error.cause = cause;
        error.uploadField = file.fieldname;
        callback(error);
      }
    },
    _removeFile(_req, file, callback) {
      deleteR2Asset(file.filename).then(() => callback(null), callback);
    },
  };
  const fileFilter = (_req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    if (['movie', 'video'].includes(file.fieldname) && !ALLOWED_EXTENSIONS.has(extension)) {
      return callback(new Error('Choose a video file such as MP4, MOV, WebM, or MKV.'));
    }
    if (file.fieldname === 'poster' && !POSTER_MIME_TYPES.has(extension)) {
      return callback(new Error('Choose a poster image in JPG, JFIF, PNG, or WebP format.'));
    }
    if (!['movie', 'video', 'poster'].includes(file.fieldname)) {
      return callback(new Error('Choose a video file and an optional poster image.'));
    }
    callback(null, true);
  };
  const uploadOptions = {
    storage: r2Storage,
    limits: { fileSize: options.uploadFileSizeLimit ?? 5 * 1024 * 1024 * 1024, files: 2 },
    fileFilter,
  };
  const upload = multer(uploadOptions);
  const addMovieUpload = multer(uploadOptions);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));
  app.use(express.static(path.join(__dirname, 'public')));
  app.use('/uploads', express.static(formUploadsDir, {
    setHeaders: (res, filePath) => {
      if (path.extname(filePath).toLowerCase() === '.jfif') res.setHeader('Content-Type', 'image/jpeg');
    },
  }));

  app.get('/admin', async (req, res, next) => {
    try {
      const adminHtml = fs.readFileSync(path.join(__dirname, 'public', 'admin.html'), 'utf8');
      const uploadNotice = req.query.upload === 'storage-unavailable'
        ? 'File uploads are unavailable right now. You can still add a movie by entering a direct HTTPS link in Video URL.'
        : '';
      res.type('html').send(adminHtml
        .replace('<!-- MOVIE_COUNT -->', `(${(await readMovies()).length})`)
        .replace('<!-- ADMIN_NOTICE -->', uploadNotice));
    } catch (error) {
      next(error);
    }
  });

  app.post('/admin/add', requireAdmin, addMovieUpload.fields([
    { name: 'video', maxCount: 1 },
    { name: 'movie', maxCount: 1 },
    { name: 'poster', maxCount: 1 },
  ]), async (req, res, next) => {
    console.log('GOT ADD', req.body);
    const videoFile = req.files?.video?.[0] || req.files?.movie?.[0];
    const posterFile = req.files?.poster?.[0];
    const uploadedFiles = Object.values(req.files || {}).flat();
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
    const posterUrl = posterFile ? posterFile.path : safeMediaUrl(posterUrlValue);
    const videoUrl = videoFile ? videoFile.path : safeMediaUrl(videoUrlValue);

    if (!title || title.length > 120 || description.length > 1000 || vjName.length > 80 || category.length > 60 || (req.files?.video?.length && req.files?.movie?.length) || (posterUrlValue && !posterFile && !posterUrl) || (videoUrlValue && !videoFile && !videoUrl)) {
      await removeUploadedFiles(uploadedFiles);
      return res.status(400).send('Enter a movie title, use valid media URLs, and keep text fields within their limits.');
    }
    if (posterFile && posterFile.size > MAX_POSTER_SIZE) {
      await removeUploadedFiles(uploadedFiles);
      return res.status(413).send('File too large, use a URL or smaller file');
    }

    try {
      const movies = await readMovies();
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
        storageDirectory: videoFile ? 'r2' : null,
        mimeType: videoFile ? VIDEO_MIME_TYPES.get(path.extname(videoFile.originalname).toLowerCase()) : null,
        size: videoFile?.size || 0,
        videoUrl,
        posterStorageName: posterFile?.filename || null,
        posterStorageDirectory: posterFile ? 'r2' : null,
        posterMimeType: posterFile ? POSTER_MIME_TYPES.get(path.extname(posterFile.originalname).toLowerCase()) : null,
        posterUrl: posterUrl || null,
        uploadedAt: new Date().toISOString(),
        comments: [],
      };
      movies.push(movie);
      await saveMovies(movies);
      res.redirect('/admin');
    } catch (error) {
      await removeUploadedFiles(uploadedFiles);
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

  app.get('/api/movies', async (_req, res) => {
    const movies = (await readMovies()).sort((first, second) => second.uploadedAt.localeCompare(first.uploadedAt));
    res.json(movies);
  });

  app.post('/api/admin/movies', requireAdmin, upload.fields([
    { name: 'video', maxCount: 1 },
    { name: 'movie', maxCount: 1 },
    { name: 'poster', maxCount: 1 },
  ]), async (req, res, next) => {
    const movieFile = req.files?.movie?.[0] || req.files?.video?.[0];
    const posterFile = req.files?.poster?.[0];
    const uploadedFiles = Object.values(req.files || {}).flat();
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const vjName = typeof req.body?.vjName === 'string' ? req.body.vjName.trim() || 'Not specified' : 'Not specified';
    const genre = typeof req.body?.genre === 'string' ? req.body.genre.trim() || 'Uncategorized' : 'Uncategorized';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    const year = typeof req.body?.year === 'string' ? req.body.year.trim() : '';

    if (!movieFile || (req.files?.video?.length && req.files?.movie?.length) || !title || title.length > 120 || vjName.length > 80 || genre.length > 60 || description.length > 1000 || (year && !/^\d{4}$/.test(year))) {
      await removeUploadedFiles(uploadedFiles);
      return res.status(400).json({ error: 'Add a video and movie title. Check the other field lengths and year.' });
    }
    if (posterFile && posterFile.size > MAX_POSTER_SIZE) {
      await removeUploadedFiles(uploadedFiles);
      return res.status(413).json({ error: 'File too large, use a URL or smaller file' });
    }

    try {
      const movies = await readMovies();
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
        storageDirectory: 'r2',
        mimeType: VIDEO_MIME_TYPES.get(path.extname(movieFile.originalname).toLowerCase()),
        size: movieFile.size,
        posterStorageName: posterFile?.filename || null,
        posterStorageDirectory: posterFile ? 'r2' : null,
        posterMimeType: posterFile ? POSTER_MIME_TYPES.get(path.extname(posterFile.originalname).toLowerCase()) : null,
        videoUrl: movieFile.path,
        posterUrl: posterFile?.path || null,
        uploadedAt: new Date().toISOString(),
        comments: [],
      };
      movies.push(movie);
      await saveMovies(movies);
      res.status(201).json(movie);
    } catch (error) {
      await removeUploadedFiles(uploadedFiles);
      next(error);
    }
  });

  app.patch('/api/admin/movies/:id', requireAdmin, upload.single('poster'), async (req, res, next) => {
    const posterFile = req.file;
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const vjName = typeof req.body?.vjName === 'string' ? req.body.vjName.trim() : '';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : null;

    if (!title || title.length > 120 || !vjName || vjName.length > 80 || (description !== null && description.length > 1000)) {
      await removeUploadedFiles([posterFile]);
      return res.status(400).json({ error: 'Add a movie title and VJ name, and keep the description within 1,000 characters.' });
    }
    if (posterFile && posterFile.size > MAX_POSTER_SIZE) {
      await removeUploadedFiles([posterFile]);
      return res.status(413).json({ error: 'File too large, use a URL or smaller file' });
    }

    try {
      const movies = await readMovies();
      const movie = movies.find((entry) => entry.id === req.params.id);
      if (!movie) {
        await removeUploadedFiles([posterFile]);
        return res.status(404).json({ error: 'Movie not found.' });
      }

      const oldPosterStorageName = movie.posterStorageName;
      const oldPosterStorageDirectory = movie.posterStorageDirectory;
      movie.title = title;
      movie.vjName = vjName;
      if (description !== null) movie.description = description;
      if (posterFile) {
        movie.posterStorageName = posterFile.filename;
        movie.posterStorageDirectory = 'r2';
        movie.posterMimeType = POSTER_MIME_TYPES.get(path.extname(posterFile.originalname).toLowerCase());
        movie.posterUrl = posterFile.path;
      }
      await saveMovies(movies);
      if (posterFile && oldPosterStorageName) await deleteStoredAsset(oldPosterStorageName, oldPosterStorageDirectory, 'image');
      res.json(movie);
    } catch (error) {
      await removeUploadedFiles([posterFile]);
      next(error);
    }
  });

  app.delete('/api/admin/movies/:id', requireAdmin, async (req, res, next) => {
    try {
      const movies = await readMovies();
      const movieIndex = movies.findIndex((entry) => entry.id === req.params.id);
      if (movieIndex === -1) return res.status(404).json({ error: 'Movie not found.' });

      const [movie] = movies.splice(movieIndex, 1);
      await saveMovies(movies);
      await deleteStoredAsset(movie.storageName, movie.storageDirectory, 'video');
      await deleteStoredAsset(movie.posterStorageName, movie.posterStorageDirectory, 'image');
      res.json({ deleted: true });
    } catch (error) {
      next(error);
    }
  });

  app.delete('/api/admin/movies/:id/comments/:commentId', requireAdmin, async (req, res, next) => {
    try {
      const movies = await readMovies();
      const movie = movies.find((entry) => entry.id === req.params.id);
      if (!movie) return res.status(404).json({ error: 'Movie not found.' });
      const commentIndex = movie.comments.findIndex((comment) => comment.id === req.params.commentId);
      if (commentIndex === -1) return res.status(404).json({ error: 'Comment not found.' });
      movie.comments.splice(commentIndex, 1);
      await saveMovies(movies);
      res.json({ deleted: true });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/movies/:id/poster', async (req, res, next) => {
    const movie = await findMovie(req.params.id);
    if (!movie) return res.status(404).json({ error: 'Movie poster not found.' });
    if (movie.posterUrl?.startsWith('http')) return res.redirect(movie.posterUrl);
    if (!movie.posterStorageName) return res.status(404).json({ error: 'Movie poster not found.' });
    const posterDir = movie.posterStorageDirectory === 'uploads' ? formUploadsDir : uploadsDir;
    res.type(movie.posterMimeType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(movie.posterStorageName, { root: posterDir }, (error) => {
      if (error && !res.headersSent) next(error);
    });
  });

  app.post('/api/movies/:id/comments', async (req, res, next) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!name || name.length > 40 || !text || text.length > 1000) {
      return res.status(400).json({ error: 'Enter a name (up to 40 characters) and a comment (up to 1,000 characters).' });
    }

    try {
      const movies = await readMovies();
      const movie = movies.find((entry) => entry.id === req.params.id);
      if (!movie) return res.status(404).json({ error: 'Movie not found.' });
      const comment = { id: crypto.randomUUID(), name, text, createdAt: new Date().toISOString() };
      movie.comments.push(comment);
      await saveMovies(movies);
      res.status(201).json(comment);
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/movies/:id/watch', async (req, res, next) => {
    const movie = await findMovie(req.params.id);
    if (!movie) return res.status(404).json({ error: 'Movie not found.' });
    if (movie.videoUrl?.startsWith('http')) return res.redirect(movie.videoUrl);
    if (!movie.storageName) return res.status(404).json({ error: 'Movie video not found.' });
    const movieDir = movie.storageDirectory === 'uploads' ? formUploadsDir : uploadsDir;
    res.type(movie.mimeType);
    res.sendFile(movie.storageName, { root: movieDir }, (error) => {
      if (error && !res.headersSent) next(error);
    });
  });

  app.get('/api/movies/:id/download', async (req, res, next) => {
    const movie = await findMovie(req.params.id);
    if (!movie) return res.status(404).json({ error: 'Movie not found.' });
    if (movie.videoUrl?.startsWith('http')) return res.redirect(movie.videoUrl);
    if (!movie.storageName) return res.status(404).json({ error: 'Movie video not found.' });
    const movieDir = movie.storageDirectory === 'uploads' ? formUploadsDir : uploadsDir;
    res.download(path.join(movieDir, movie.storageName), movie.fileName, (error) => {
      if (error && !res.headersSent) next(error);
    });
  });

  app.use((error, req, res, _next) => {
    if (error.type === 'entity.too.large' || error.status === 413) {
      return res.status(413).json({ error: 'File too large, use a URL or smaller file' });
    }
    if (error.code === 'R2_NOT_CONFIGURED') {
      if (req.method === 'POST' && req.path === '/admin/add') {
        return res.redirect(303, '/admin?upload=storage-unavailable');
      }
      return res.status(503).json({ error: error.message });
    }
    if (error.code === 'R2_UPLOAD_FAILED') {
      console.error('Cloudflare R2 upload failed:', error.cause || error);
      const cause = error.cause || {};
      const uploadLabel = error.uploadField === 'poster' ? 'poster image' : 'movie video';
      if (cause.name === 'TimeoutError' || cause.name === 'AbortError' || ['ETIMEDOUT', 'ECONNRESET'].includes(cause.code)) {
        return res.status(504).json({ error: `The Cloudflare R2 ${uploadLabel} upload timed out. Retry on a stable connection.` });
      }
      return res.status(502).json({ error: `Cloudflare R2 could not save the ${uploadLabel}. Check the R2 credentials, bucket, and public URL configuration, then retry.` });
    }
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'File too large, use a URL or smaller file' });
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
