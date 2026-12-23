const $ = (id) => document.getElementById(id);
const STUBS = 'cloakroom-stubs';

let limitBytes = Infinity;
let current = null;

const dashed = (id) => id.replace(/(.{4})(?=.)/g, '$1-');
const linkFor = (id) => `${location.origin}/t/${dashed(id)}`;

function sizeText(bytes) {
  const units = ['bytes', 'KB', 'MB', 'GB'];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++; }
  return `${Number(bytes.toFixed(1))} ${units[i]}`;
}

const untilText = (iso) => new Date(iso).toLocaleString(undefined, {
  weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
});

function say(text, bad = false) {
  $('message').textContent = text;
  $('message').classList.toggle('bad', bad);
  $('message').hidden = !text;
}

// The stubs (delete tokens) live only in this browser.
function stubs() {
  try {
    const now = Date.now();
    return JSON.parse(localStorage.getItem(STUBS) ?? '[]').filter((s) => Date.parse(s.expiresAt) > now);
  } catch {
    return [];
  }
}
function keepStubs(list) {
  try { localStorage.setItem(STUBS, JSON.stringify(list)); } catch { /* private mode: the ticket still works */ }
  drawMine();
}

function drawMine() {
  const list = stubs();
  $('mine').hidden = list.length === 0;
  $('mineList').replaceChildren(...list.map((s) => {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = `/t/${dashed(s.id)}`;
    a.textContent = dashed(s.id);
    const file = document.createElement('span');
    file.className = 'file';
    file.textContent = s.name;
    const until = document.createElement('span');
    until.className = 'until';
    until.textContent = `until ${untilText(s.expiresAt)}`;
    li.append(a, file, until);
    return li;
  }));
}

function showTicket(file, isNew = false) {
  current = file;
  const mine = stubs().some((s) => s.id === file.id);
  $('ticketNumber').textContent = dashed(file.id);
  $('ticketFile').textContent = file.name;
  const times = file.downloads === 1 ? 'once' : `${file.downloads} times`;
  $('ticketMeta').textContent = `${sizeText(file.size)}, kept until ${untilText(file.expiresAt)}. `
    + (file.downloads ? `Downloaded ${times}.` : 'Not downloaded yet.');
  $('download').href = `/download/${file.id}`;
  $('stub').hidden = !mine;
  $('ticket').classList.toggle('whole', !mine);
  $('ticket').classList.toggle('new', isNew);
  $('ticket').hidden = false;
  $('ticket').focus({ preventScroll: true });
  if (isNew) $('ticket').scrollIntoView({ block: 'nearest' });
}

async function api(url, options) {
  let res;
  try {
    res = await fetch(url, options);
  } catch {
    throw new Error('Cannot reach the server. Check that it is running.');
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? `The server answered ${res.status}.`), { status: res.status });
  return data;
}

async function find(number) {
  say('');
  $('ticket').hidden = true;
  try {
    showTicket(await api(`/file/${encodeURIComponent(number)}`));
    return true;
  } catch (err) {
    say(err.message, true);
    return false;
  }
}

// XMLHttpRequest because fetch cannot report upload progress.
function send(form) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/upload');
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) $('progress').value = (e.loaded / e.total) * 100; };
    xhr.onload = () => (xhr.status === 201
      ? resolve(xhr.response)
      : reject(new Error(xhr.response?.error ?? `The server answered ${xhr.status}.`)));
    xhr.onerror = () => reject(new Error('The upload was cut off. Check the connection and try again.'));
    xhr.send(form);
  });
}

function picked() {
  const file = $('file').files[0];
  $('picked').textContent = file ? file.name : 'Drop a file here or choose one';
  const tooBig = file && file.size > limitBytes;
  $('limit').textContent = file
    ? `${sizeText(file.size)}${tooBig ? `, over the ${sizeText(limitBytes)} limit` : ''}`
    : (Number.isFinite(limitBytes) ? `Up to ${sizeText(limitBytes)}` : '');
  $('send').disabled = Boolean(tooBig);
}

$('file').addEventListener('change', picked);

for (const type of ['dragenter', 'dragover']) {
  $('counter').addEventListener(type, (e) => { e.preventDefault(); $('counter').classList.add('over'); });
}
for (const type of ['dragleave', 'drop']) {
  $('counter').addEventListener(type, (e) => { e.preventDefault(); $('counter').classList.remove('over'); });
}
$('counter').addEventListener('drop', (e) => {
  if (e.dataTransfer.files.length > 1) return say('Hand in one file at a time. Zip them to send several together.', true);
  if (e.dataTransfer.files.length) { $('file').files = e.dataTransfer.files; say(''); picked(); }
});

$('upload').addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = $('file').files[0];
  if (!file) return say('Choose a file first.', true);

  const form = new FormData();
  form.append('keepHours', new FormData(e.target).get('keepHours')); // fields go before the file
  form.append('file', file);

  say('');
  $('send').disabled = true;
  $('send').textContent = 'Handing in';
  $('progress').value = 0;
  $('progress').hidden = false;
  try {
    const { deleteToken, ...saved } = await send(form);
    keepStubs([{ id: saved.id, name: saved.name, expiresAt: saved.expiresAt, deleteToken }, ...stubs()]);
    e.target.reset();
    showTicket(saved, true);
  } catch (err) {
    say(err.message, true);
  } finally {
    $('progress').hidden = true;
    $('send').textContent = 'Hand in file';
    $('send').disabled = false;
    picked();
  }
});

$('collect').addEventListener('submit', async (e) => {
  e.preventDefault();
  const number = $('number').value.trim();
  if (await find(number)) {
    history.pushState(null, '', `/t/${dashed(current.id)}`);
    document.body.classList.add('visiting');
  }
});

$('copy').addEventListener('click', async () => {
  const link = linkFor(current.id);
  try {
    await navigator.clipboard.writeText(link);
    $('copy').textContent = 'Link copied';
    setTimeout(() => { $('copy').textContent = 'Copy link'; }, 2000);
  } catch {
    say(`Copy this link: ${link}`);
  }
});

$('takeBack').addEventListener('click', async () => {
  const stub = stubs().find((s) => s.id === current.id);
  try {
    await api(`/file/${current.id}`, { method: 'DELETE', headers: { 'X-Delete-Token': stub.deleteToken } });
  } catch (err) {
    if (err.status !== 404) return say(err.message, true); // 404: it has already gone
  }
  keepStubs(stubs().filter((s) => s.id !== current.id));
  $('ticket').hidden = true;
  say(`Deleted ${current.name}. Its ticket no longer works.`);
  if (location.pathname !== '/') {
    history.replaceState(null, '', '/');
    document.body.classList.remove('visiting');
  }
});

function openFromAddress() {
  const match = location.pathname.match(/^\/t\/([^/]+)$/);
  document.body.classList.toggle('visiting', Boolean(match));
  if (match) find(decodeURIComponent(match[1]));
  else { $('ticket').hidden = true; say(''); }
}
window.addEventListener('popstate', openFromAddress);

drawMine();
picked();
openFromAddress();
api('/config').then((c) => { limitBytes = c.maxFileBytes; picked(); }).catch((err) => say(err.message, true));
