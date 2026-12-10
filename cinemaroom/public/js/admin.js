import { $, esc, toast, api, hueOf } from './util.js';

const TOKEN_KEY = 'vc.adminToken';
const MAX_POSTER_CHARS = 380000;
const VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/x-m4v'];

/** Mounts the admin area: sign-in first, then the film manager. */
export async function mountAdmin(container) {
  const token = sessionStorage.getItem(TOKEN_KEY);
  if (!token) {
    showLogin(container);
    return;
  }
  try {
    await api('/api/admin/session', { token });
    await showManager(container, token);
  } catch (err) {
    sessionStorage.removeItem(TOKEN_KEY);
    showLogin(container, err.status === 401 ? 'Your admin session ended. Enter the key again.' : err.message);
  }
}

function showLogin(container, notice = '') {
  container.innerHTML = `
    <section class="auth">
      <div class="auth-card glass">
        <p class="eyebrow">Admin</p>
        <h1 style="font-size:2.2rem">Enter the admin key</h1>
        <p class="muted small">Only the cinema manager can upload or change films. The key is checked by the server and is never stored in this page.</p>
        <form id="loginForm" class="stack" autocomplete="off">
          <label class="field"><span>Admin key</span>
            <input id="adminKey" type="password" autocomplete="current-password" spellcheck="false" required>
          </label>
          <p class="form-error" id="loginError" role="alert">${esc(notice)}</p>
          <button class="btn btn-gold btn-lg btn-block" id="loginBtn" type="submit">Unlock admin</button>
        </form>
        <a class="back" href="#/">← Back to films</a>
      </div>
    </section>`;

  $('#loginForm', container).addEventListener('submit', async (e) => {
    e.preventDefault();
    const key = $('#adminKey', container).value;
    const error = $('#loginError', container);
    const button = $('#loginBtn', container);
    error.textContent = '';
    button.disabled = true;
    try {
      const { token } = await api('/api/admin/login', { method: 'POST', body: { key } });
      sessionStorage.setItem(TOKEN_KEY, token);
      await showManager(container, token);
    } catch (err) {
      error.textContent = err.message;
      button.disabled = false;
      $('#adminKey', container).select();
    }
  });
}

/** Uploads a video file. Resolves with the server path (/media/...). Reports progress 0..1. */
function uploadVideo(file, type, token, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/admin/upload');
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Content-Type', type);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data.url);
      else reject(Object.assign(new Error(data.error || `Upload failed (${xhr.status}).`), { status: xhr.status }));
    };
    xhr.onerror = () => reject(new Error('The upload was interrupted. Check your connection and try again.'));
    xhr.send(file);
  });
}

const megabytes = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;

async function showManager(container, token) {
  container.innerHTML = `
    <section class="admin">
      <header class="admin-head">
        <div><p class="eyebrow">Admin</p><h1 style="font-size:2.4rem">Film library</h1></div>
        <div class="admin-actions">
          <a class="btn btn-glass" href="#/rooms">Party rooms</a>
          <button class="btn btn-ghost" id="logout" type="button">Sign out</button>
        </div>
      </header>
      <div class="admin-grid">
        <div class="admin-form glass">
          <h2 id="formTitle">Upload a film</h2>
          <form id="filmForm" class="stack" novalidate>
            <div class="row2">
              <label class="field grow"><span>Title</span><input name="title" maxlength="120" required></label>
              <label class="field"><span>Year</span><input name="year" type="number" min="1888" max="2100" required></label>
            </div>
            <div class="row2">
              <label class="field"><span>Duration (minutes)</span><input name="duration" type="number" min="0" max="1000"></label>
              <label class="field"><span>Rating</span><input name="rating" maxlength="12" placeholder="e.g. 13+"></label>
            </div>
            <label class="field"><span>Genres (comma separated)</span><input name="genres" placeholder="Action, Drama"></label>
            <label class="field"><span>Synopsis</span><textarea name="synopsis" maxlength="1500" rows="4"></textarea></label>

            <div class="field">
              <span>Poster</span>
              <div class="poster-field">
                <div class="poster-preview" id="posterPreview">No poster</div>
                <div class="stack" style="gap:10px">
                  <input name="posterUrl" placeholder="Image link (https://…), optional">
                  <label class="btn btn-glass btn-sm file-btn">Upload image
                    <input id="posterFile" type="file" accept="image/*">
                  </label>
                  <button class="link" id="posterClear" type="button">Remove poster</button>
                </div>
              </div>
            </div>

            <fieldset class="source-field">
              <legend>Film file</legend>
              <label class="btn btn-gold btn-lg file-btn">Choose an MP4 or WebM file
                <input id="videoFile" type="file" accept="video/mp4,video/webm,video/x-m4v">
              </label>
              <div class="progress" id="progress" hidden><span id="progressBar"></span></div>
              <p class="upload-status" id="uploadStatus" role="status"></p>
              <p class="hint">MP4 (H.264 video, AAC sound) plays best. Up to 2 GB.</p>
            </fieldset>

            <fieldset class="source-field" id="subsBox">
              <legend>Subtitles (each viewer picks their own)</legend>
              <div class="sub-list" id="subList"></div>
              <div class="row2">
                <label class="field"><span>Language name</span><input id="subLabel" placeholder="English"></label>
                <label class="field"><span>Code</span><input id="subLang" placeholder="en" maxlength="10"></label>
              </div>
              <label class="btn btn-glass btn-sm file-btn">Add subtitle file (.srt or .vtt)
                <input id="subFile" type="file" accept=".srt,.vtt,text/vtt">
              </label>
              <p class="upload-status" id="subStatus" role="status"></p>
            </fieldset>

            <p class="form-error" id="formError" role="alert"></p>
            <div class="form-actions">
              <button class="btn btn-gold btn-lg" id="saveBtn" type="submit">Save film</button>
              <button class="btn btn-ghost" id="cancelEdit" type="button">Clear form</button>
            </div>
          </form>
        </div>

        <div class="admin-list glass">
          <div class="list-head"><h2>Films (<span id="filmCount">0</span>)</h2></div>
          <div class="film-rows" id="filmList"></div>
        </div>
      </div>
    </section>`;

  const form = $('#filmForm', container);
  const field = (name) => form.elements[name];
  let posterValue = '';
  let editingId = null;
  let fileUrl = '';
  let uploading = false;
  let list = [];

  const expire = () => {
    sessionStorage.removeItem(TOKEN_KEY);
    toast('Your admin session ended. Sign in again.', 'warn');
    showLogin(container);
  };

  const setSaveEnabled = () => {
    $('#saveBtn', container).disabled = uploading;
  };

  const setUploadStatus = (message, isError = false) => {
    const el = $('#uploadStatus', container);
    el.textContent = message;
    el.classList.toggle('is-error', isError);
  };

  const setPoster = (value) => {
    posterValue = value || '';
    const preview = $('#posterPreview', container);
    preview.innerHTML = posterValue ? `<img src="${esc(posterValue)}" alt="">` : 'No poster';
    field('posterUrl').value = posterValue.startsWith('data:') ? '' : posterValue;
  };

  const resetForm = () => {
    form.reset();
    editingId = null;
    fileUrl = '';
    setPoster('');
    $('#formTitle', container).textContent = 'Upload a film';
    $('#saveBtn', container).textContent = 'Save film';
    $('#formError', container).textContent = '';
    $('#progress', container).hidden = true;
    setSubsAvailable(false);
    setUploadStatus('');
  };

  const fillForm = (movie) => {
    editingId = movie.id;
    field('title').value = movie.title;
    field('year').value = movie.year;
    field('duration').value = movie.duration || '';
    field('rating').value = movie.rating || '';
    field('genres').value = (movie.genres ?? []).join(', ');
    field('synopsis').value = movie.synopsis || '';
    setPoster(movie.poster || '');
    fileUrl = movie.source.url;
    setUploadStatus('This film has a file. Choose a new file to replace it.');
    $('#formTitle', container).textContent = `Edit “${movie.title}”`;
    $('#saveBtn', container).textContent = 'Save changes';
    setSubsAvailable(true);
    renderSubs(movie);
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const payload = () => ({
    title: field('title').value,
    year: field('year').value,
    duration: field('duration').value,
    rating: field('rating').value,
    genres: field('genres').value,
    synopsis: field('synopsis').value,
    poster: posterValue,
    sourceType: 'video',
    source: fileUrl,
  });

  const rowMarkup = (movie) => {
    const subs = movie.subtitles?.length ?? 0;
    return `
    <div class="film-row">
      <div class="thumb" style="--h:${hueOf(movie.title)}">${movie.poster ? `<img src="${esc(movie.poster)}" alt="">` : ''}</div>
      <div class="film-row-info">
        <strong>${esc(movie.title)}</strong>
        <span>${esc(movie.year)}${movie.duration ? ` · ${esc(movie.duration)} min` : ''} · ${subs} subtitle${subs === 1 ? '' : 's'}</span>
      </div>
      <div class="row-actions">
        <button class="btn btn-sm btn-glass" type="button" data-subs="${esc(movie.id)}">Subtitles</button>
        <button class="btn btn-sm btn-glass" type="button" data-edit="${esc(movie.id)}">Edit</button>
        <button class="btn btn-sm btn-danger" type="button" data-del="${esc(movie.id)}">Delete</button>
      </div>
    </div>`;
  };

  const refresh = async () => {
    list = (await api('/api/movies')).movies;
    $('#filmCount', container).textContent = list.length;
    $('#filmList', container).innerHTML = list.length
      ? list.map(rowMarkup).join('')
      : '<p class="muted pad">No films yet. Upload the first one with the form.</p>';
  };

  // ---- events ----
  field('posterUrl').addEventListener('change', (e) => setPoster(e.target.value.trim()));
  $('#posterClear', container).addEventListener('click', () => setPoster(''));
  $('#posterFile', container).addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      setPoster(await shrinkImage(file));
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  $('#videoFile', container).addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const type = file.type || (file.name.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4');
    if (!VIDEO_TYPES.includes(type)) {
      setUploadStatus('Choose an MP4 or WebM file.', true);
      return;
    }
    uploading = true;
    setSaveEnabled();
    const bar = $('#progressBar', container);
    $('#progress', container).hidden = false;
    bar.style.width = '0%';
    fileUrl = '';
    setUploadStatus(`Uploading ${file.name} (${megabytes(file.size)})…`);
    try {
      fileUrl = await uploadVideo(file, type, token, (fraction) => {
        bar.style.width = `${Math.round(fraction * 100)}%`;
      });
      setUploadStatus(`Uploaded ${file.name} (${megabytes(file.size)}). Save the film to publish it.`);
    } catch (err) {
      if (err.status === 401) {
        expire();
        return;
      }
      setUploadStatus(err.message, true);
    } finally {
      uploading = false;
      setSaveEnabled();
      setTimeout(() => {
        $('#progress', container).hidden = true;
      }, 800);
    }
  });

  $('#cancelEdit', container).addEventListener('click', resetForm);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const error = $('#formError', container);
    const button = $('#saveBtn', container);
    error.textContent = '';
    if (uploading) {
      toast('Wait for the upload to finish.', 'warn');
      return;
    }
    if (!fileUrl) {
      error.textContent = 'Choose the film file first.';
      return;
    }
    button.disabled = true;
    button.textContent = 'Saving…';
    try {
      let saved;
      if (editingId) {
        saved = await api(`/api/admin/movies/${editingId}`, { method: 'PUT', token, body: payload() });
        toast('Film updated', 'ok');
      } else {
        saved = await api('/api/admin/movies', { method: 'POST', token, body: payload() });
        toast('Film saved. You can add its subtitles now.', 'ok');
      }
      await refresh();
      // keep the film open, so its subtitles section is right there
      fillForm(saved.movie);
    } catch (err) {
      if (err.status === 401) {
        expire();
        return;
      }
      error.textContent = err.message;
    } finally {
      button.disabled = uploading;
      button.textContent = editingId ? 'Save changes' : 'Save film';
    }
  });

  $('#filmList', container).addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-edit]');
    const delBtn = e.target.closest('[data-del]');
    const subsBtn = e.target.closest('[data-subs]');
    if (editBtn || subsBtn) {
      const btn = editBtn ?? subsBtn;
      const movie = list.find((m) => m.id === (btn.dataset.edit ?? btn.dataset.subs));
      if (movie) fillForm(movie);
      return;
    }
    if (delBtn) {
      const movie = list.find((m) => m.id === delBtn.dataset.del);
      if (!movie || !confirm(`Delete “${movie.title}”? Its file is removed too. This cannot be undone.`)) return;
      try {
        await api(`/api/admin/movies/${movie.id}`, { method: 'DELETE', token });
        if (editingId === movie.id) resetForm();
        toast('Film deleted');
        await refresh();
      } catch (err) {
        if (err.status === 401) expire();
        else toast(err.message, 'error');
      }
    }
  });

  $('#logout', container).addEventListener('click', async () => {
    try {
      await api('/api/admin/logout', { method: 'POST', token });
    } catch {
      /* the session expires on its own */
    }
    sessionStorage.removeItem(TOKEN_KEY);
    toast('Signed out');
    showLogin(container);
  });

  function setSubsAvailable(on) {
    $('#subFile', container).disabled = !on;
    $('#subLabel', container).disabled = !on;
    $('#subLang', container).disabled = !on;
    if (!on) {
      $('#subList', container).innerHTML = '<p class="muted small">Save the film first. Then you can add its subtitles here.</p>';
    }
  }

  function renderSubs(movie) {
    const subs = movie.subtitles ?? [];
    $('#subList', container).innerHTML = subs.length
      ? subs.map((sub) => `<div class="film-row"><div class="film-row-info"><strong>${esc(sub.label)}</strong><span>${esc(sub.lang)}</span></div>
          <div class="row-actions"><button class="btn btn-sm btn-danger" type="button" data-sub-del="${esc(sub.id)}">Remove</button></div></div>`).join('')
      : '<p class="muted small">No subtitles yet.</p>';
  }

  const reloadEditing = async () => {
    await refresh();
    const movie = list.find((m) => m.id === editingId);
    if (movie) renderSubs(movie);
  };

  $('#subFile', container).addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const status = $('#subStatus', container);
    if (!file || !editingId) return;
    const label = $('#subLabel', container).value.trim() || file.name.replace(/\.(srt|vtt)$/i, '');
    const lang = $('#subLang', container).value.trim() || 'en';
    status.textContent = `Adding ${file.name}…`;
    status.classList.remove('is-error');
    try {
      const res = await fetch(`/api/admin/subtitles?movie=${encodeURIComponent(editingId)}&label=${encodeURIComponent(label)}&lang=${encodeURIComponent(lang)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain' },
        body: await file.text(),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) return expire();
      if (!res.ok) throw new Error(data.error || 'The subtitle file could not be added.');
      $('#subLabel', container).value = '';
      $('#subLang', container).value = '';
      status.textContent = `Added ${label}.`;
      await reloadEditing();
    } catch (err) {
      status.textContent = err.message;
      status.classList.add('is-error');
    }
  });

  $('#subList', container).addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-sub-del]');
    if (!btn || !editingId) return;
    try {
      await api(`/api/admin/subtitles/${editingId}/${btn.dataset.subDel}`, { method: 'DELETE', token });
      await reloadEditing();
    } catch (err) {
      if (err.status === 401) expire();
      else toast(err.message, 'error');
    }
  });

  setSubsAvailable(false);
  await refresh();
}

/** Resizes an uploaded image to a poster-sized JPEG data URL that stays within the server's limit. */
async function shrinkImage(file) {
  const image = await new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('That file is not a readable image.'));
    };
    img.src = url;
  });

  const scale = Math.min(1, 420 / image.naturalWidth);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.naturalWidth * scale);
  canvas.height = Math.round(image.naturalHeight * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0b0b0f';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

  let quality = 0.86;
  let out = canvas.toDataURL('image/jpeg', quality);
  while (out.length > MAX_POSTER_CHARS && quality > 0.5) {
    quality -= 0.08;
    out = canvas.toDataURL('image/jpeg', quality);
  }
  if (out.length > MAX_POSTER_CHARS) throw new Error('That image is too detailed. Try a smaller picture.');
  return out;
}
