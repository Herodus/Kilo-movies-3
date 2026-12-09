const grid = document.querySelector('#movie-grid');
const searchInput = document.querySelector('#search');
const filters = document.querySelector('#filters');
const count = document.querySelector('#movie-count');
const toast = document.querySelector('#toast');
const palettes = [
  ['#45392b', '#d2a35a'], ['#263c43', '#6aab9f'], ['#422c3b', '#c57a96'], ['#343b27', '#a8bb5a'],
  ['#372b27', '#d17854'], ['#293246', '#718ac5'], ['#3d3326', '#d3b267'], ['#2b3a36', '#68a890'],
];

let movies = [];
let selectedGenre = 'All';
let activeMovie = null;
let editingMovie = null;
let isAdmin = false;
let toastTimeout;

const formatDate = (date) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(date));

async function request(url, options = {}) {
  const response = await fetch(url, options);
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Something went wrong. Please try again.');
  return result;
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toast.classList.remove('show'), 2800);
}

function setMessage(element, message, isError = false) {
  element.textContent = message;
  element.classList.toggle('error', isError);
}

function renderFilters() {
  const genres = ['All', ...new Set(movies.map((movie) => movie.genre).filter(Boolean))];
  filters.replaceChildren();
  genres.forEach((genre) => {
    const button = document.createElement('button');
    button.className = `filter${genre === selectedGenre ? ' active' : ''}`;
    button.type = 'button';
    button.dataset.genre = genre;
    button.textContent = genre === 'All' ? 'All movies' : genre;
    filters.append(button);
  });
}

function renderMovies() {
  const query = searchInput.value.trim().toLowerCase();
  const visible = movies.filter((movie) => {
    const matchesGenre = selectedGenre === 'All' || movie.genre === selectedGenre;
    const matchesSearch = `${movie.title} ${movie.vjName} ${movie.genre}`.toLowerCase().includes(query);
    return matchesGenre && matchesSearch;
  });
  count.textContent = `${visible.length} ${visible.length === 1 ? 'MOVIE' : 'MOVIES'}`;
  grid.replaceChildren();

  if (!visible.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const title = document.createElement('strong');
    const message = document.createElement('span');
    title.textContent = movies.length ? 'No movies found.' : 'The first reel is yours.';
    message.textContent = movies.length ? 'Try another search or genre.' : 'Your Kilo Movies collection will show up here once the admin adds a movie.';
    empty.append(title, message);
    grid.append(empty);
    return;
  }

  visible.forEach((movie) => {
    const palette = palettes[Array.from(movie.id).reduce((sum, character) => sum + character.charCodeAt(0), 0) % palettes.length];
    const card = document.createElement('article');
    card.className = 'movie-card';
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `Watch ${movie.title} with ${movie.vjName}`);

    const poster = document.createElement('div');
    poster.className = 'movie-poster';
    poster.style.setProperty('--poster-bg', `linear-gradient(145deg, ${palette[0]}, #141619 90%)`);
    poster.style.setProperty('--orb', palette[1]);
    if (movie.posterUrl) {
      poster.classList.add('has-poster');
      const image = document.createElement('img');
      image.className = 'movie-poster-image';
      image.src = movie.posterUrl;
      image.alt = `${movie.title} poster`;
      poster.append(image);
    }
    const vj = document.createElement('span');
    vj.className = 'poster-vj';
    vj.textContent = movie.vjName.toUpperCase();
    const genre = document.createElement('span');
    genre.className = 'poster-tag';
    genre.textContent = movie.year || movie.genre;
    const orb = document.createElement('span');
    orb.className = 'poster-orb';
    const lines = document.createElement('span');
    lines.className = 'poster-lines';
    const title = document.createElement('span');
    title.className = 'poster-title';
    title.textContent = movie.title;
    const play = document.createElement('span');
    play.className = 'poster-play';
    play.setAttribute('aria-hidden', 'true');
    play.textContent = '▶';
    poster.append(vj, genre, orb, lines, title, play);

    const info = document.createElement('div');
    info.className = 'movie-info';
    const movieTitle = document.createElement('div');
    movieTitle.className = 'movie-title';
    movieTitle.textContent = movie.title;
    const meta = document.createElement('div');
    meta.className = 'movie-meta';
    const metaText = document.createElement('span');
    metaText.textContent = `${movie.vjName}${movie.year ? ` · ${movie.year}` : ''}`;
    const comments = document.createElement('span');
    comments.className = 'comment-count';
    comments.textContent = `☷ ${movie.comments?.length || 0}`;
    meta.append(metaText, comments);
    info.append(movieTitle, meta);
    const actions = document.createElement('div');
    actions.className = 'admin-card-actions';
    actions.hidden = !isAdmin;
    const editButton = document.createElement('button');
    editButton.className = 'button button-outline';
    editButton.type = 'button';
    editButton.textContent = 'Edit';
    editButton.addEventListener('click', (event) => {
      event.stopPropagation();
      openEditMovie(movie);
    });
    const deleteButton = document.createElement('button');
    deleteButton.className = 'button button-danger';
    deleteButton.type = 'button';
    deleteButton.textContent = 'Delete';
    deleteButton.addEventListener('click', (event) => {
      event.stopPropagation();
      deleteMovie(movie, deleteButton);
    });
    actions.append(editButton, deleteButton);
    card.append(poster, info, actions);
    card.addEventListener('click', (event) => {
      if (!event.target.closest('button')) openMovie(movie);
    });
    card.addEventListener('keydown', (event) => {
      if (event.target.closest('button')) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openMovie(movie);
      }
    });
    grid.append(card);
  });
}

async function loadMovies() {
  movies = await request('/api/movies');
  if (selectedGenre !== 'All' && !movies.some((movie) => movie.genre === selectedGenre)) selectedGenre = 'All';
  renderFilters();
  renderMovies();
}

function setAdminButton(adminState) {
  isAdmin = adminState;
  document.querySelector('#delete-movie').hidden = !isAdmin || !activeMovie;
  document.querySelector('#edit-movie').hidden = !isAdmin || !activeMovie;
  renderMovies();
}

function openModal(id) {
  document.querySelector(`#${id}`).hidden = false;
  document.body.style.overflow = 'hidden';
  document.querySelector(`#${id} input:not([type="file"])`)?.focus();
}

function closeModal(id) {
  document.querySelector(`#${id}`).hidden = true;
  if (![...document.querySelectorAll('.modal-backdrop')].some((modal) => !modal.hidden)) document.body.style.overflow = '';
  if (id === 'watch-modal') {
    const video = document.querySelector('#video-player');
    video.pause();
    video.removeAttribute('src');
    video.load();
    activeMovie = null;
  }
  if (id === 'edit-modal') {
    editingMovie = null;
    document.querySelector('#edit-form').reset();
    document.querySelector('#edit-poster-label').textContent = 'Choose a new poster photo';
  }
}

function renderComments(comments = []) {
  const list = document.querySelector('#comment-list');
  list.replaceChildren();
  if (!comments.length) {
    const empty = document.createElement('p');
    empty.className = 'no-comments';
    empty.textContent = 'No comments yet. Start the conversation.';
    list.append(empty);
    return;
  }
  [...comments].reverse().forEach((comment) => {
    const article = document.createElement('article');
    article.className = 'comment';
    const head = document.createElement('div');
    head.className = 'comment-head';
    const name = document.createElement('strong');
    name.textContent = comment.name;
    const time = document.createElement('time');
    time.dateTime = comment.createdAt;
    time.textContent = formatDate(comment.createdAt);
    head.append(name, time);
    const text = document.createElement('p');
    text.textContent = comment.text;
    article.append(head, text);
    list.append(article);
  });
}

function updateWatchDetails(movie) {
  document.querySelector('#watch-vj').textContent = `${movie.vjName} · ${movie.genre}${movie.year ? ` · ${movie.year}` : ''}`;
  document.querySelector('#watch-title').textContent = movie.title;
  document.querySelector('#watch-description').textContent = movie.description || 'Press play and enjoy the movie.';
  document.querySelector('#delete-movie').hidden = !isAdmin;
  document.querySelector('#edit-movie').hidden = !isAdmin;
}

function openMovie(movie) {
  activeMovie = movie;
  updateWatchDetails(movie);
  const video = document.querySelector('#video-player');
  video.src = `/api/movies/${encodeURIComponent(movie.id)}/watch`;
  document.querySelector('#download-link').href = `/api/movies/${encodeURIComponent(movie.id)}/download`;
  document.querySelector('#comment-form').reset();
  setMessage(document.querySelector('#comment-message'), '');
  renderComments(movie.comments);
  openModal('watch-modal');
}

function openEditMovie(movie) {
  if (!isAdmin) return;
  editingMovie = movie;
  const form = document.querySelector('#edit-form');
  form.elements.title.value = movie.title;
  form.elements.vjName.value = movie.vjName;
  form.elements.description.value = movie.description || '';
  form.elements.poster.value = '';
  document.querySelector('#edit-poster-label').textContent = 'Choose a new poster photo';
  setMessage(document.querySelector('#edit-message'), '');
  openModal('edit-modal');
}

document.querySelector('#admin-login').addEventListener('click', () => {
  if (isAdmin) {
    window.location.assign('/admin');
    return;
  }
  setMessage(document.querySelector('#login-message'), '');
  openModal('login-modal');
});

document.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => closeModal(button.dataset.close)));
document.querySelectorAll('.modal-backdrop').forEach((backdrop) => backdrop.addEventListener('click', (event) => {
  if (event.target === backdrop) closeModal(backdrop.id);
}));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    const open = [...document.querySelectorAll('.modal-backdrop')].find((modal) => !modal.hidden);
    if (open) closeModal(open.id);
  }
  if (event.key === '/' && !['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
    event.preventDefault();
    searchInput.focus();
  }
});

searchInput.addEventListener('input', renderMovies);
filters.addEventListener('click', (event) => {
  const button = event.target.closest('[data-genre]');
  if (!button) return;
  selectedGenre = button.dataset.genre;
  renderFilters();
  renderMovies();
});

document.querySelector('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = true;
  setMessage(document.querySelector('#login-message'), 'Signing in...');
  try {
    await request('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: new FormData(form).get('password') }) });
    setAdminButton(true);
    form.reset();
    closeModal('login-modal');
    window.location.assign('/admin');
  } catch (error) {
    setMessage(document.querySelector('#login-message'), error.message, true);
  } finally {
    submit.disabled = false;
  }
});

const videoInput = document.querySelector('#upload-form input[name="movie"]');
const posterInput = document.querySelector('#upload-form input[name="poster"]');
const uploadForm = document.querySelector('#upload-form');
uploadForm.addEventListener('invalid', () => {
  setMessage(document.querySelector('#upload-message'), 'Enter the movie title and VJ name, choose a video file, and correct any highlighted fields.', true);
}, true);
videoInput.addEventListener('change', () => {
  document.querySelector('#file-label').textContent = videoInput.files[0]?.name || 'Choose a video file';
});
posterInput.addEventListener('change', () => {
  document.querySelector('#poster-label').textContent = posterInput.files[0]?.name || 'Choose a poster photo';
});
document.querySelector('#edit-form input[name="poster"]').addEventListener('change', (event) => {
  document.querySelector('#edit-poster-label').textContent = event.currentTarget.files[0]?.name || 'Choose a new poster photo';
});

uploadForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = true;
  setMessage(document.querySelector('#upload-message'), 'Uploading your movie... Large videos may take a little while.');
  try {
    await request('/api/admin/movies', { method: 'POST', body: new FormData(form) });
    form.reset();
    document.querySelector('#file-label').textContent = 'Choose a video file';
    document.querySelector('#poster-label').textContent = 'Choose a poster photo';
    closeModal('upload-modal');
    await loadMovies();
    showToast('Movie added to the Kilo Movies library.');
  } catch (error) {
    setMessage(document.querySelector('#upload-message'), error.message, true);
  } finally {
    submit.disabled = false;
  }
});

document.querySelector('#edit-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!editingMovie || !isAdmin) return;
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = true;
  setMessage(document.querySelector('#edit-message'), 'Saving changes...');
  try {
    const updatedMovie = await request(`/api/admin/movies/${encodeURIComponent(editingMovie.id)}`, {
      method: 'PATCH', body: new FormData(form),
    });
    const wasActiveMovie = activeMovie?.id === updatedMovie.id;
    await loadMovies();
    const refreshedMovie = movies.find((movie) => movie.id === updatedMovie.id) || updatedMovie;
    if (wasActiveMovie) {
      activeMovie = refreshedMovie;
      updateWatchDetails(refreshedMovie);
    }
    closeModal('edit-modal');
    showToast('Movie details updated.');
  } catch (error) {
    setMessage(document.querySelector('#edit-message'), error.message, true);
  } finally {
    submit.disabled = false;
  }
});

document.querySelector('#comment-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!activeMovie) return;
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = true;
  setMessage(document.querySelector('#comment-message'), 'Posting...');
  try {
    const values = new FormData(form);
    const comment = await request(`/api/movies/${encodeURIComponent(activeMovie.id)}/comments`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: values.get('name'), text: values.get('text') }),
    });
    activeMovie.comments.push(comment);
    const storedMovie = movies.find((movie) => movie.id === activeMovie.id);
    if (storedMovie) storedMovie.comments.push(comment);
    form.reset();
    setMessage(document.querySelector('#comment-message'), '');
    renderComments(activeMovie.comments);
    renderMovies();
  } catch (error) {
    setMessage(document.querySelector('#comment-message'), error.message, true);
  } finally {
    submit.disabled = false;
  }
});

async function deleteMovie(movie, button) {
  if (!movie || !isAdmin || !window.confirm(`Are you sure you want to delete “${movie.title}” from the library forever?`)) return;
  button.disabled = true;
  try {
    await request(`/api/admin/movies/${encodeURIComponent(movie.id)}`, { method: 'DELETE' });
    if (activeMovie?.id === movie.id) closeModal('watch-modal');
    await loadMovies();
    showToast('Movie deleted from the Kilo Movies library.');
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
  }
}

document.querySelector('#delete-movie').addEventListener('click', (event) => deleteMovie(activeMovie, event.currentTarget));
document.querySelector('#edit-movie').addEventListener('click', () => {
  if (activeMovie) openEditMovie(activeMovie);
});

document.querySelector('#year-now').textContent = new Date().getFullYear();
request('/api/session').then((session) => setAdminButton(session.isAdmin)).catch(() => {});
if (new URLSearchParams(window.location.search).has('adminLogin')) {
  setMessage(document.querySelector('#login-message'), 'Please sign in to manage the library.');
  openModal('login-modal');
}
loadMovies().catch((error) => {
  const empty = document.createElement('div');
  empty.className = 'empty-state';
  const title = document.createElement('strong');
  title.textContent = 'The library could not load.';
  const message = document.createElement('span');
  message.textContent = error.message;
  empty.append(title, message);
  grid.replaceChildren(empty);
});