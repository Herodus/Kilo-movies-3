const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const { createApp, createHttpServer } = require('../index');

function createTestR2({ uploadError } = {}) {
  const assets = new Map();
  const deleted = [];
  const uploads = [];
  return {
    assets,
    deleted,
    uploads,
    appOptions: {
      r2Client: {
        async send(command) {
          const { Key } = command.input;
          deleted.push(Key);
          assets.delete(Key);
          return {};
        },
      },
      r2Bucket: 'test-bucket',
      r2PublicBaseUrl: 'https://r2.test',
      r2UploadFactory: ({ params, queueSize, partSize, leavePartsOnError }) => ({
        async done() {
          if (uploadError) throw uploadError;
          const chunks = [];
          for await (const chunk of params.Body) chunks.push(Buffer.from(chunk));
          const content = Buffer.concat(chunks);
          assets.set(params.Key, { content, contentType: params.ContentType });
          uploads.push({
            key: params.Key,
            bucket: params.Bucket,
            content,
            contentType: params.ContentType,
            queueSize,
            partSize,
            leavePartsOnError,
          });
          return { Bucket: params.Bucket, Key: params.Key };
        }
      }),
    },
  };
}

test('admin can publish a persistent movie that hosts can watch, download, and comment on', async () => {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '.kilo-test-'));
  const testR2 = createTestR2();
  const server = createHttpServer(createApp({ dataDir, adminPassword: 'test-secret', ...testR2.appOptions }));
  assert.equal(server.requestTimeout, 6 * 60 * 60 * 1000);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const fetchOptions = { headers: { Connection: 'close' } };

  try {
    const homepage = await fetch(baseUrl, fetchOptions);
    assert.equal(homepage.status, 200);
    const homepageHtml = await homepage.text();
    assert.match(homepageHtml, /Kilo Movies/);
    const topNavigation = homepageHtml.match(/<nav class="top-actions"[^>]*>([\s\S]*?)<\/nav>/);
    assert.ok(topNavigation);
    assert.match(topNavigation[1], /href="#library">Library<\/a>/);
    assert.match(topNavigation[1], /id="admin-login"[^>]*>Admin sign in<\/button>/);
    assert.equal((topNavigation[1].match(/<(?:a|button)\b/g) || []).length, 2);
    assert.doesNotMatch(topNavigation[1], /admin-open|admin-logout|Admin page|Log out/);
    assert.match(homepageHtml, /id="edit-modal"/);

    const adminPage = await fetch(`${baseUrl}/admin`, fetchOptions);
    assert.equal(adminPage.status, 200);
    const adminHtml = await adminPage.text();
    assert.match(adminHtml, /name="poster" accept="[^"]*\.jfif/);
    assert.match(homepageHtml, /name="poster" type="file" accept="[^"]*\.jfif/);
    const adminNavigation = adminHtml.match(/<nav class="top-actions"[^>]*>([\s\S]*?)<\/nav>/);
    assert.ok(adminNavigation);
    assert.match(adminNavigation[1], /href="\/#library">Library<\/a>/);
    assert.match(adminNavigation[1], /href="\/\?adminLogin=1">Admin sign in<\/a>/);
    assert.equal((adminNavigation[1].match(/<(?:a|button)\b/g) || []).length, 2);
    assert.doesNotMatch(adminNavigation[1], /Log out|admin-logout/);
    assert.match(adminHtml, /id="admin-logout"/);
    assert.match(adminHtml, /<form[^>]*action="\/admin\/add"[^>]*method="POST"[^>]*enctype="multipart\/form-data"/);
    assert.match(adminHtml, /<input name="title" required>/);
    assert.match(adminHtml, /<textarea name="description"><\/textarea>/);
    assert.match(adminHtml, /<input name="videoUrl">/);
    assert.match(adminHtml, /<input type="file" name="video">/);
    assert.match(adminHtml, /Movies <span id="admin-movie-count">\(0\)<\/span>/);
    const adminScript = await fetch(`${baseUrl}/admin.js`, fetchOptions);
    assert.equal(adminScript.status, 200);
    const adminScriptText = await adminScript.text();
    assert.match(adminScriptText, /\.jfif/);
    assert.doesNotMatch(adminScriptText, /admin-upload-form|uploadInProgress|uploadSubmitButton/);
    assert.match(adminHtml, /id="admin-movie-list"/);
    assert.match(adminHtml, /id="admin-comment-list"/);

    const signedOutSession = await fetch(`${baseUrl}/api/session`, fetchOptions);
    assert.deepEqual(await signedOutSession.json(), { isAdmin: false });

    const unauthorized = await fetch(`${baseUrl}/api/admin/movies`, { ...fetchOptions, method: 'POST' });
    assert.equal(unauthorized.status, 401);
    const unauthorizedEdit = await fetch(`${baseUrl}/api/admin/movies/not-a-movie`, { ...fetchOptions, method: 'PATCH' });
    assert.equal(unauthorizedEdit.status, 401);

    const login = await fetch(`${baseUrl}/api/admin/login`, {
      ...fetchOptions,
      method: 'POST',
      headers: { ...fetchOptions.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'test-secret' }),
    });
    assert.equal(login.status, 200);
    const setCookie = login.headers.get('set-cookie');
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /Max-Age=/);
    const cookie = setCookie.split(';')[0];

    const signedInSession = await fetch(`${baseUrl}/api/session`, { ...fetchOptions, headers: { ...fetchOptions.headers, Cookie: cookie } });
    assert.deepEqual(await signedInSession.json(), { isAdmin: true });

    const form = new FormData();
    form.set('title', 'The Sample Movie');
    form.set('vjName', 'VJ Kilo');
    form.set('genre', 'Drama');
    form.set('year', '2025');
    form.set('description', 'A test movie for the library.');
    form.set('movie', new Blob(['sample video bytes'], { type: 'video/mp4' }), 'sample.mp4');
    form.set('poster', new Blob(['sample poster bytes'], { type: 'image/png' }), 'poster.png');
    const upload = await fetch(`${baseUrl}/api/admin/movies`, { ...fetchOptions, method: 'POST', headers: { ...fetchOptions.headers, Cookie: cookie }, body: form });
    assert.equal(upload.status, 201);
    const movie = await upload.json();
    assert.equal(movie.title, 'The Sample Movie');
    assert.equal(movie.vjName, 'VJ Kilo');
    assert.ok(movie.posterUrl);

    assert.equal(testR2.assets.get(movie.posterStorageName).content.toString(), 'sample poster bytes');
    const poster = await fetch(`${baseUrl}/api/movies/${movie.id}/poster`, { ...fetchOptions, redirect: 'manual' });
    assert.equal(poster.status, 302);
    assert.equal(poster.headers.get('location'), movie.posterUrl);

    const unauthorizedDelete = await fetch(`${baseUrl}/api/admin/movies/${movie.id}`, { ...fetchOptions, method: 'DELETE' });
    assert.equal(unauthorizedDelete.status, 401);

    assert.equal(testR2.assets.get(movie.storageName).content.toString(), 'sample video bytes');
    const watch = await fetch(`${baseUrl}/api/movies/${movie.id}/watch`, { ...fetchOptions, redirect: 'manual' });
    assert.equal(watch.status, 302);
    assert.equal(watch.headers.get('location'), movie.videoUrl);
    const download = await fetch(`${baseUrl}/api/movies/${movie.id}/download`, { ...fetchOptions, redirect: 'manual' });
    assert.equal(download.status, 302);
    assert.equal(download.headers.get('location'), movie.videoUrl);

    const invalidComment = await fetch(`${baseUrl}/api/movies/${movie.id}/comments`, {
      ...fetchOptions,
      method: 'POST',
      headers: { ...fetchOptions.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 123, text: true }),
    });
    assert.equal(invalidComment.status, 400);

    const comment = await fetch(`${baseUrl}/api/movies/${movie.id}/comments`, {
      ...fetchOptions,
      method: 'POST',
      headers: { ...fetchOptions.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Host One', text: 'Great VJ commentary!' }),
    });
    assert.equal(comment.status, 201);
    const commentRecord = await comment.json();
    const unauthorizedCommentDelete = await fetch(`${baseUrl}/api/admin/movies/${movie.id}/comments/${commentRecord.id}`, {
      ...fetchOptions, method: 'DELETE',
    });
    assert.equal(unauthorizedCommentDelete.status, 401);

    const library = await fetch(`${baseUrl}/api/movies`, fetchOptions);
    const savedMovies = await library.json();
    assert.equal(savedMovies.length, 1);
    assert.equal(savedMovies[0].comments[0].text, 'Great VJ commentary!');
    assert.equal(JSON.parse(await fs.readFile(path.join(dataDir, 'movies.json'), 'utf8'))[0].vjName, 'VJ Kilo');

    const editForm = new FormData();
    editForm.set('title', 'The Updated Sample Movie');
    editForm.set('vjName', 'VJ Updated');
    editForm.set('description', 'Updated movie synopsis.');
    editForm.set('poster', new Blob(['replacement poster bytes'], { type: 'image/jpeg' }), 'replacement.jfif');
    const edit = await fetch(`${baseUrl}/api/admin/movies/${movie.id}`, {
      ...fetchOptions, method: 'PATCH', headers: { ...fetchOptions.headers, Cookie: cookie }, body: editForm,
    });
    assert.equal(edit.status, 200);
    const updatedMovie = await edit.json();
    assert.equal(updatedMovie.title, 'The Updated Sample Movie');
    assert.equal(updatedMovie.vjName, 'VJ Updated');
    assert.equal(updatedMovie.description, 'Updated movie synopsis.');
    assert.notEqual(updatedMovie.posterStorageName, movie.posterStorageName);
    assert.match(updatedMovie.posterUrl, /^https:\/\/r2\.test\//);
    assert.equal(updatedMovie.comments[0].text, 'Great VJ commentary!');
    assert.equal(testR2.assets.get(updatedMovie.posterStorageName).content.toString(), 'replacement poster bytes');
    assert.equal(testR2.assets.has(movie.posterStorageName), false);
    assert.equal(JSON.parse(await fs.readFile(path.join(dataDir, 'movies.json'), 'utf8'))[0].title, 'The Updated Sample Movie');

    const commentDeletion = await fetch(`${baseUrl}/api/admin/movies/${movie.id}/comments/${commentRecord.id}`, {
      ...fetchOptions, method: 'DELETE', headers: { ...fetchOptions.headers, Cookie: cookie },
    });
    assert.equal(commentDeletion.status, 200);
    assert.deepEqual(await commentDeletion.json(), { deleted: true });
    const moviesAfterCommentDeletion = await fetch(`${baseUrl}/api/movies`, fetchOptions);
    assert.deepEqual((await moviesAfterCommentDeletion.json())[0].comments, []);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(dataDir, 'movies.json'), 'utf8'))[0].comments, []);

    const deletion = await fetch(`${baseUrl}/api/admin/movies/${movie.id}`, { ...fetchOptions, method: 'DELETE', headers: { ...fetchOptions.headers, Cookie: cookie } });
    assert.equal(deletion.status, 200);
    assert.deepEqual(await deletion.json(), { deleted: true });
    assert.deepEqual(await (await fetch(`${baseUrl}/api/movies`, fetchOptions)).json(), []);
    assert.equal(testR2.assets.has(movie.storageName), false);
    assert.equal(testR2.assets.has(updatedMovie.posterStorageName), false);

    const logout = await fetch(`${baseUrl}/api/admin/logout`, { ...fetchOptions, method: 'POST', headers: { ...fetchOptions.headers, Cookie: cookie } });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
    const sessionAfterLogout = await fetch(`${baseUrl}/api/session`, { ...fetchOptions, headers: { ...fetchOptions.headers, Cookie: cookie } });
    assert.deepEqual(await sessionAfterLogout.json(), { isAdmin: false });
    const uploadAfterLogout = await fetch(`${baseUrl}/api/admin/movies`, { ...fetchOptions, method: 'POST', headers: { ...fetchOptions.headers, Cookie: cookie } });
    assert.equal(uploadAfterLogout.status, 401);
    const deleteAfterLogout = await fetch(`${baseUrl}/api/admin/movies/${movie.id}`, { ...fetchOptions, method: 'DELETE', headers: { ...fetchOptions.headers, Cookie: cookie } });
    assert.equal(deleteAfterLogout.status, 401);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('admin can upload a movie without specifying a VJ name', async () => {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '.kilo-test-'));
  const testR2 = createTestR2();
  const server = createHttpServer(createApp({ dataDir, adminPassword: 'test-secret', ...testR2.appOptions }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ password: 'test-secret' }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const form = new FormData();
    form.set('title', 'Movie Without VJ');
    form.set('description', 'A movie description.');
    form.set('movie', new Blob(['sample MP4 bytes'], { type: 'video/mp4' }), 'sample.mp4');

    const upload = await fetch(`${baseUrl}/api/admin/movies`, {
      method: 'POST',
      headers: { Cookie: cookie, Connection: 'close' },
      body: form,
    });
    assert.equal(upload.status, 201);
    const movie = await upload.json();
    assert.equal(movie.title, 'Movie Without VJ');
    assert.equal(movie.vjName, 'Not specified');
    assert.equal(movie.description, 'A movie description.');
    assert.equal(testR2.assets.get(movie.storageName).content.toString(), 'sample MP4 bytes');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('plain Admin form adds URL-only movies and preserves the real count after refresh', async () => {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '.kilo-test-'));
  const server = createHttpServer(createApp({ dataDir, adminPassword: 'test-secret' }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const fetchOptions = { headers: { Connection: 'close' } };

  try {
    const login = await fetch(`${baseUrl}/api/admin/login`, {
      ...fetchOptions,
      method: 'POST',
      headers: { ...fetchOptions.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'test-secret' }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];

    for (const [title, fields, expectedCount] of [
      ['TEST1', { videoUrl: 'https://example.com/test1.mp4' }, 1],
      ['TEST2', { description: 'Second test movie.' }, 2],
    ]) {
      const form = new FormData();
      form.set('title', title);
      for (const [name, value] of Object.entries(fields)) form.set(name, value);
      const response = await fetch(`${baseUrl}/admin/add`, {
        ...fetchOptions,
        method: 'POST',
        headers: { ...fetchOptions.headers, Cookie: cookie },
        body: form,
        redirect: 'manual',
      });
      assert.equal(response.status, 302);
      assert.equal(response.headers.get('location'), '/admin');

      const adminPage = await fetch(`${baseUrl}/admin`, { ...fetchOptions, headers: { ...fetchOptions.headers, Cookie: cookie } });
      assert.equal(adminPage.status, 200);
      assert.match(await adminPage.text(), new RegExp(`Movies <span id="admin-movie-count">\\(${expectedCount}\\)<\\/span>`));
      const savedMovies = JSON.parse(await fs.readFile(path.join(dataDir, 'movies.json'), 'utf8'));
      assert.equal(savedMovies.length, expectedCount);
      assert.equal(savedMovies.at(-1).title, title);
    }

    const refreshedPage = await fetch(`${baseUrl}/admin`, { ...fetchOptions, headers: { ...fetchOptions.headers, Cookie: cookie } });
    assert.match(await refreshedPage.text(), /Movies <span id="admin-movie-count">\(2\)<\/span>/);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('plain Admin form streams optional poster and video files to R2 and stores URLs only', async () => {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '.kilo-test-'));
  const testR2 = createTestR2();
  let jsonBinMovies;
  const jsonBinFetch = async (_url, request = {}) => {
    if (request.method === 'PUT') jsonBinMovies = JSON.parse(request.body);
    return { ok: true, status: 200, json: async () => ({ record: [] }) };
  };
  const server = createHttpServer(createApp({
    dataDir,
    adminPassword: 'test-secret',
    ...testR2.appOptions,
    jsonBinBinId: 'test-bin',
    jsonBinKey: 'test-key',
    jsonBinFetch,
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ password: 'test-secret' }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const form = new FormData();
    form.set('title', 'Files Through Plain Form');
    form.set('poster', new Blob(['poster image bytes'], { type: 'image/jpeg' }), 'poster.jfif');
    form.set('video', new Blob(['video bytes'], { type: 'video/mp4' }), 'video.mp4');

    const response = await fetch(`${baseUrl}/admin/add`, {
      method: 'POST',
      headers: { Cookie: cookie, Connection: 'close' },
      body: form,
      redirect: 'manual',
    });
    assert.equal(response.status, 302);
    const [movie] = JSON.parse(await fs.readFile(path.join(dataDir, 'movies.json'), 'utf8'));
    assert.match(movie.videoUrl, /^https:\/\/r2\.test\/videos\//);
    assert.match(movie.posterUrl, /^https:\/\/r2\.test\/posters\//);
    assert.equal(movie.storageDirectory, 'r2');
    assert.equal(movie.posterStorageDirectory, 'r2');
    assert.equal(testR2.assets.get(movie.storageName).content.toString(), 'video bytes');
    assert.equal(testR2.assets.get(movie.posterStorageName).content.toString(), 'poster image bytes');
    assert.equal(testR2.uploads.length, 2);
    assert.deepEqual(testR2.uploads.map((upload) => ({
      bucket: upload.bucket,
      contentType: upload.contentType,
      queueSize: upload.queueSize,
      partSize: upload.partSize,
      leavePartsOnError: upload.leavePartsOnError,
    })).sort((a, b) => a.contentType.localeCompare(b.contentType)), [
      { bucket: 'test-bucket', contentType: 'image/jpeg', queueSize: 2, partSize: 32 * 1024 * 1024, leavePartsOnError: false },
      { bucket: 'test-bucket', contentType: 'video/mp4', queueSize: 2, partSize: 32 * 1024 * 1024, leavePartsOnError: false },
    ]);
    assert.equal(jsonBinMovies[0].videoUrl, movie.videoUrl);
    assert.equal(jsonBinMovies[0].posterUrl, movie.posterUrl);
    assert.doesNotMatch(JSON.stringify(jsonBinMovies), /poster image bytes|video bytes|base64/i);
    assert.equal(Object.hasOwn(jsonBinMovies[0], 'buffer'), false);

    const watch = await fetch(`${baseUrl}/api/movies/${movie.id}/watch`, { redirect: 'manual' });
    assert.equal(watch.status, 302);
    assert.equal(watch.headers.get('location'), movie.videoUrl);

    const deletion = await fetch(`${baseUrl}/api/admin/movies/${movie.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie, Connection: 'close' },
    });
    assert.equal(deletion.status, 200);
    assert.equal(testR2.assets.has(movie.storageName), false);
    assert.equal(testR2.assets.has(movie.posterStorageName), false);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('Admin upload gives a clear timeout response when an R2 video upload fails', async () => {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '.kilo-test-'));
  const testR2 = createTestR2({ uploadError: Object.assign(new Error('Request Timeout'), { name: 'TimeoutError' }) });
  const server = createHttpServer(createApp({ dataDir, adminPassword: 'test-secret', ...testR2.appOptions }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ password: 'test-secret' }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const form = new FormData();
    form.set('title', 'Timeout Test');
    form.set('video', new Blob(['video bytes'], { type: 'video/mp4' }), 'video.mp4');
    const response = await fetch(`${baseUrl}/admin/add`, {
      method: 'POST',
      headers: { Cookie: cookie, Connection: 'close' },
      body: form,
    });

    assert.equal(response.status, 504);
    assert.deepEqual(await response.json(), {
      error: 'The Cloudflare R2 movie video upload timed out. Retry on a stable connection.',
    });
    assert.deepEqual(await (await fetch(`${baseUrl}/api/movies`, { headers: { Connection: 'close' } })).json(), []);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('Admin upload reports R2 storage failures without crashing the server', async () => {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '.kilo-test-'));
  const testR2 = createTestR2({ uploadError: new Error('R2 service unavailable') });
  const server = createHttpServer(createApp({ dataDir, adminPassword: 'test-secret', ...testR2.appOptions }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ password: 'test-secret' }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const form = new FormData();
    form.set('title', 'Rejected Video');
    form.set('video', new Blob(['video bytes'], { type: 'video/mp4' }), 'video.mp4');
    const response = await fetch(`${baseUrl}/admin/add`, {
      method: 'POST',
      headers: { Cookie: cookie, Connection: 'close' },
      body: form,
    });

    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), {
      error: 'Cloudflare R2 could not save the movie video. Check the R2 credentials, bucket, and public URL configuration, then retry.',
    });
    assert.deepEqual(await (await fetch(`${baseUrl}/api/movies`, { headers: { Connection: 'close' } })).json(), []);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('Admin upload returns to the Admin interface when R2 is not configured and URL-only movies still work', async () => {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '.kilo-test-'));
  const server = createHttpServer(createApp({
    dataDir,
    adminPassword: 'test-secret',
    r2Client: { send: async () => ({}) },
    r2Bucket: 'test-bucket',
    r2PublicBaseUrl: '',
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ password: 'test-secret' }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const form = new FormData();
    form.set('title', 'Missing R2 Setup');
    form.set('video', new Blob(['video bytes'], { type: 'video/mp4' }), 'video.mp4');
    const response = await fetch(`${baseUrl}/admin/add`, {
      method: 'POST',
      headers: { Cookie: cookie, Connection: 'close' },
      body: form,
      redirect: 'manual',
    });

    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/admin?upload=storage-unavailable');

    const adminPage = await fetch(`${baseUrl}${response.headers.get('location')}`, {
      headers: { Cookie: cookie, Connection: 'close' },
    });
    assert.equal(adminPage.status, 200);
    const adminHtml = await adminPage.text();
    assert.match(adminHtml, /File uploads are unavailable right now/);
    assert.match(adminHtml, /action="\/admin\/add"/);
    assert.match(adminHtml, /Video URL/);

    const urlOnlyForm = new FormData();
    urlOnlyForm.set('title', 'URL-only movie');
    urlOnlyForm.set('videoUrl', 'https://example.com/movie.mp4');
    const urlOnlyResponse = await fetch(`${baseUrl}/admin/add`, {
      method: 'POST',
      headers: { Cookie: cookie, Connection: 'close' },
      body: urlOnlyForm,
      redirect: 'manual',
    });
    assert.equal(urlOnlyResponse.status, 302);
    assert.deepEqual(await (await fetch(`${baseUrl}/api/movies`, { headers: { Connection: 'close' } })).json().then((movies) => movies.map(({ title }) => title)), ['URL-only movie']);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('JSON body limit is increased and oversized requests receive a clear message', async () => {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '.kilo-test-'));
  const testR2 = createTestR2();
  const server = createHttpServer(createApp({
    dataDir,
    adminPassword: 'test-secret',
    ...testR2.appOptions,
    uploadFileSizeLimit: 32,
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const largerJson = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ password: 'x'.repeat(64 * 1024) }),
    });
    assert.equal(largerJson.status, 401);

    const oversizedJson = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ password: 'x'.repeat(1024 * 1024 + 1) }),
    });
    assert.equal(oversizedJson.status, 413);
    assert.deepEqual(await oversizedJson.json(), { error: 'File too large, use a URL or smaller file' });

    const login = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ password: 'test-secret' }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const form = new FormData();
    form.set('title', 'Oversized test');
    form.set('video', new Blob(['x'.repeat(128)], { type: 'video/mp4' }), 'large.mp4');
    const oversizedUpload = await fetch(`${baseUrl}/admin/add`, {
      method: 'POST',
      headers: { Cookie: cookie, Connection: 'close' },
      body: form,
    });
    assert.equal(oversizedUpload.status, 413);
    assert.deepEqual(await oversizedUpload.json(), { error: 'File too large, use a URL or smaller file' });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});