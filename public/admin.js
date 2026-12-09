const movieList = document.querySelector('#admin-movie-list');
const commentList = document.querySelector('#admin-comment-list');
const notice = document.querySelector('#admin-notice');

async function request(url, options = {}) {
  const response = await fetch(url, options);
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Something went wrong. Please try again.');
  return result;
}

function showNotice(message, isError = false) {
  notice.textContent = message;
  notice.classList.toggle('error', isError);
}

function createField(labelText, name, value, options = {}) {
  const label = document.createElement('label');
  label.textContent = labelText;
  const input = options.multiline ? document.createElement('textarea') : document.createElement('input');
  input.name = name;
  input.value = value || '';
  if (options.multiline) {
    input.rows = 3;
    input.maxLength = 1000;
  } else {
    input.maxLength = options.maxLength;
    input.required = true;
  }
  label.append(input);
  return label;
}

function createMovieCard(movie) {
  const article = document.createElement('article');
  article.className = 'admin-movie-card';
  const heading = document.createElement('div');
  heading.className = 'admin-movie-heading';
  if (movie.posterUrl) {
    const poster = document.createElement('img');
    poster.className = 'admin-movie-poster';
    poster.src = movie.posterUrl;
    poster.alt = `${movie.title} poster`;
    heading.append(poster);
  }
  const movieInfo = document.createElement('div');
  const title = document.createElement('h3');
  title.textContent = movie.title;
  const meta = document.createElement('p');
  meta.textContent = `${movie.vjName}${movie.year ? ` · ${movie.year}` : ''} · ${movie.comments?.length || 0} comments`;
  movieInfo.append(title, meta);
  heading.append(movieInfo);

  const form = document.createElement('form');
  form.className = 'stack-form admin-edit-form';
  form.dataset.movieId = movie.id;
  form.append(
    createField('Movie title', 'title', movie.title, { maxLength: 120 }),
    createField('VJ name', 'vjName', movie.vjName, { maxLength: 80 }),
    createField('Description', 'description', movie.description, { multiline: true }),
  );
  const posterLabel = document.createElement('label');
  posterLabel.className = 'file-picker';
  const icon = document.createElement('span');
  icon.className = 'file-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = '↑';
  const fileDescription = document.createElement('span');
  const fileName = document.createElement('b');
  fileName.textContent = 'Choose a new poster photo';
  const fileHelp = document.createElement('small');
  fileHelp.textContent = 'JPG, JFIF, PNG or WebP · optional · up to 10 MB';
  fileDescription.append(fileName, fileHelp);
  const posterInput = document.createElement('input');
  posterInput.name = 'poster';
  posterInput.type = 'file';
  posterInput.accept = '.jpg,.jpeg,.jfif,.png,.webp,image/jpeg,image/png,image/webp';
  posterInput.addEventListener('change', () => {
    fileName.textContent = posterInput.files[0]?.name || 'Choose a new poster photo';
  });
  posterLabel.append(icon, fileDescription, posterInput);

  const actions = document.createElement('div');
  actions.className = 'admin-row-actions';
  const saveButton = document.createElement('button');
  saveButton.className = 'button button-primary';
  saveButton.type = 'submit';
  saveButton.textContent = 'Save changes';
  const deleteButton = document.createElement('button');
  deleteButton.className = 'button button-danger';
  deleteButton.type = 'button';
  deleteButton.textContent = 'Delete movie';
  deleteButton.addEventListener('click', () => deleteMovie(movie, deleteButton));
  actions.append(saveButton, deleteButton);
  form.append(posterLabel, actions);
  form.addEventListener('submit', saveMovie);
  article.append(heading, form);
  return article;
}

function createCommentCard(movie, comment) {
  const article = document.createElement('article');
  article.className = 'admin-comment-card';
  const details = document.createElement('div');
  const heading = document.createElement('h3');
  heading.textContent = `${comment.name} · ${movie.title}`;
  const time = document.createElement('time');
  time.dateTime = comment.createdAt;
  time.textContent = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(comment.createdAt));
  const text = document.createElement('p');
  text.textContent = comment.text;
  details.append(heading, time, text);
  const deleteButton = document.createElement('button');
  deleteButton.className = 'button button-danger';
  deleteButton.type = 'button';
  deleteButton.textContent = 'Delete comment';
  deleteButton.addEventListener('click', () => deleteComment(movie, comment, deleteButton));
  article.append(details, deleteButton);
  return article;
}

async function loadDashboard() {
  const movies = await request('/api/movies');
  const comments = movies.flatMap((movie) => (movie.comments || []).map((comment) => ({ movie, comment })));
  document.querySelector('#admin-movie-count').textContent = `(${movies.length})`;
  document.querySelector('#admin-comment-count').textContent = `(${comments.length})`;
  movieList.replaceChildren();
  commentList.replaceChildren();
  if (!movies.length) {
    const empty = document.createElement('p');
    empty.className = 'admin-empty';
    empty.textContent = 'No movies in the library yet. Add the first one above.';
    movieList.append(empty);
  } else {
    movies.forEach((movie) => movieList.append(createMovieCard(movie)));
  }
  if (!comments.length) {
    const empty = document.createElement('p');
    empty.className = 'admin-empty';
    empty.textContent = 'There are no comments to manage yet.';
    commentList.append(empty);
  } else {
    comments.sort((first, second) => second.comment.createdAt.localeCompare(first.comment.createdAt));
    comments.forEach(({ movie, comment }) => commentList.append(createCommentCard(movie, comment)));
  }
}

async function saveMovie(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = true;
  showNotice('Saving movie details...');
  try {
    await request(`/api/admin/movies/${encodeURIComponent(form.dataset.movieId)}`, { method: 'PATCH', body: new FormData(form) });
    await loadDashboard();
    showNotice('Movie details updated.');
  } catch (error) {
    showNotice(error.message, true);
    submit.disabled = false;
  }
}

async function deleteMovie(movie, button) {
  if (!window.confirm(`Are you sure you want to delete “${movie.title}” and its comments? This cannot be undone.`)) return;
  button.disabled = true;
  try {
    await request(`/api/admin/movies/${encodeURIComponent(movie.id)}`, { method: 'DELETE' });
    await loadDashboard();
    showNotice('Movie deleted from the library.');
  } catch (error) {
    showNotice(error.message, true);
    button.disabled = false;
  }
}

async function deleteComment(movie, comment, button) {
  if (!window.confirm(`Delete this comment from ${movie.title}?`)) return;
  button.disabled = true;
  try {
    await request(`/api/admin/movies/${encodeURIComponent(movie.id)}/comments/${encodeURIComponent(comment.id)}`, { method: 'DELETE' });
    await loadDashboard();
    showNotice('Comment deleted.');
  } catch (error) {
    showNotice(error.message, true);
    button.disabled = false;
  }
}

document.querySelector('#admin-logout').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await request('/api/admin/logout', { method: 'POST' });
    window.location.assign('/');
  } catch (error) {
    showNotice(error.message, true);
    button.disabled = false;
  }
});

document.querySelector('#year-now').textContent = new Date().getFullYear();
request('/api/session').then((session) => {
  if (!session.isAdmin) {
    window.location.replace('/?adminLogin=1');
    return;
  }
  return loadDashboard();
}).catch((error) => showNotice(error.message, true));