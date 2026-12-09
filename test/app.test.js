const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const { createApp, createHttpServer } = require('../index');

test('admin can publish a persistent movie that hosts can watch, download, and comment on', async () => {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '.kilo-test-'));
  const server = createHttpServer(createApp({ dataDir, adminPassword: 'test-secret' }));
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

    const poster = await fetch(`${baseUrl}${movie.posterUrl}`, fetchOptions);
    assert.equal(poster.status, 200);
    assert.equal(poster.headers.get('content-type'), 'image/png');
    assert.equal(await poster.text(), 'sample poster bytes');

    const unauthorizedDelete = await fetch(`${baseUrl}/api/admin/movies/${movie.id}`, { ...fetchOptions, method: 'DELETE' });
    assert.equal(unauthorizedDelete.status, 401);

    const watch = await fetch(`${baseUrl}/api/movies/${movie.id}/watch`, fetchOptions);
    assert.equal(watch.status, 200);
    assert.equal(await watch.text(), 'sample video bytes');
    const download = await fetch(`${baseUrl}/api/movies/${movie.id}/download`, fetchOptions);
    assert.equal(download.status, 200);
    assert.match(download.headers.get('content-disposition'), /sample\.mp4/);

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
    assert.match(updatedMovie.posterUrl, /\?v=/);
    assert.equal(updatedMovie.comments[0].text, 'Great VJ commentary!');
    const replacementPoster = await fetch(`${baseUrl}${updatedMovie.posterUrl}`, fetchOptions);
    assert.equal(replacementPoster.status, 200);
    assert.equal(replacementPoster.headers.get('content-type'), 'image/jpeg');
    assert.equal(await replacementPoster.text(), 'replacement poster bytes');
    await assert.rejects(fs.access(path.join(dataDir, 'movies', movie.posterStorageName)));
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
    await assert.rejects(fs.access(path.join(dataDir, 'movies', movie.storageName)));
    await assert.rejects(fs.access(path.join(dataDir, 'movies', updatedMovie.posterStorageName)));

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
  const server = createHttpServer(createApp({ dataDir, adminPassword: 'test-secret' }));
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

test('plain Admin form saves optional poster and video files under uploads', async () => {
  const dataDir = await fs.mkdtemp(path.join(__dirname, '.kilo-test-'));
  const server = createHttpServer(createApp({ dataDir, adminPassword: 'test-secret' }));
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
    assert.match(movie.videoUrl, /^\/uploads\//);
    assert.match(movie.posterUrl, /^\/uploads\//);
    assert.equal(await (await fetch(`${baseUrl}${movie.videoUrl}`)).text(), 'video bytes');
    const poster = await fetch(`${baseUrl}${movie.posterUrl}`);
    assert.equal(poster.headers.get('content-type'), 'image/jpeg');
    assert.equal(await poster.text(), 'poster image bytes');

    const watch = await fetch(`${baseUrl}/api/movies/${movie.id}/watch`, { redirect: 'manual' });
    assert.equal(watch.status, 302);
    assert.equal(watch.headers.get('location'), movie.videoUrl);

    const deletion = await fetch(`${baseUrl}/api/admin/movies/${movie.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie, Connection: 'close' },
    });
    assert.equal(deletion.status, 200);
    await assert.rejects(fs.access(path.join(dataDir, 'uploads', movie.storageName)));
    await assert.rejects(fs.access(path.join(dataDir, 'uploads', movie.posterStorageName)));
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});