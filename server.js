// Losowanie imion – serwer bez zależności (Node.js 16+)
// Start:  ADMIN_PASSWORD=twojehaslo node server.js
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const NAMES_FILE = path.join(__dirname, 'names.txt');
const RESULTS_FILE = path.join(__dirname, 'data', 'wyniki.csv'); // NIE jest serwowany publicznie
const INDEX_FILE = path.join(__dirname, 'public', 'index.html');

const norm = s => s.trim().toLowerCase();
const cleanText = s => String(s || '').trim().replace(/\s+/g, ' ').replace(/^[=+\-@]+/, '');
const digits = s => String(s).replace(/\D/g, '');
const csv = v => '"' + String(v).replace(/"/g, '""') + '"';

// names.txt: "Imię; Zabronione" – druga kolumna (opcjonalna) to imię, którego ta osoba nie może wylosować
function readNames() {
  return fs.readFileSync(NAMES_FILE, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
    const [name, forbidden] = l.split(';').map(x => (x || '').trim());
    return { name, forbidden: forbidden || '' };
  }).filter(e => e.name);
}
function readResults() {
  if (!fs.existsSync(RESULTS_FILE)) return [];
  return fs.readFileSync(RESULTS_FILE, 'utf8').split('\n').filter(Boolean).slice(1).map(line => {
    const c = [...line.matchAll(/"((?:[^"]|"")*)"/g)].map(m => m[1].replace(/""/g, '"'));
    return { time: c[0], drawer: c[1], phone: c[2], drawn: c[3] };
  });
}
function saveResult(r) {
  fs.mkdirSync(path.dirname(RESULTS_FILE), { recursive: true });
  if (!fs.existsSync(RESULTS_FILE)) fs.writeFileSync(RESULTS_FILE, 'czas,losujacy,telefon,wylosowane\n');
  fs.appendFileSync(RESULTS_FILE, [r.time, r.drawer, r.phone, r.drawn].map(csv).join(',') + '\n');
}

function send(res, code, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}
function readBody(req) {
  return new Promise((ok, fail) => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > 10000) { fail(new Error('too big')); req.destroy(); } });
    req.on('end', () => ok(d));
  });
}
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function isAdmin(req) {
  if (!ADMIN_PASSWORD) return false;
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const pass = Buffer.from(h.slice(6), 'base64').toString().split(':').slice(1).join(':');
  const a = crypto.createHash('sha256').update(pass).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}

function draw(name, phone) {
  name = cleanText(name);
  if (name.length < 2 || name.length > 60) return [400, { error: 'Podaj poprawne imię (2–60 znaków).' }];
  if (!/^[+0-9 ()-]{7,20}$/.test(phone || '') || digits(phone).length < 7)
    return [400, { error: 'Podaj poprawny numer telefonu.' }];
  const ph = digits(phone);

  const results = readResults();
  const prev = results.find(r => digits(r.phone) === ph);
  if (prev) {
    if (norm(prev.drawer) === norm(name)) return [200, { drawn: prev.drawn, again: true }];
    return [409, { error: 'Ten numer telefonu został już użyty do losowania.' }];
  }

  const taken = new Set(results.map(r => norm(r.drawn)));
  const all = readNames();
  const free = all.filter(e => !taken.has(norm(e.name)));
  if (!free.length) return [410, { error: 'Wszystkie imiona zostały już wylosowane.' }];
  const me = all.find(e => norm(e.name) === norm(name));
  const banned = new Set([norm(name)]);              // nie losujesz samego siebie
  if (me && me.forbidden) banned.add(norm(me.forbidden)); // ani imienia z drugiej kolumny
  const options = free.filter(e => !banned.has(norm(e.name))).map(e => e.name);
  if (!options.length) return [409, { error: 'Brak imion dostępnych dla Ciebie – skontaktuj się z administratorem.' }];

  const drawn = options[crypto.randomInt(options.length)];
  saveResult({ time: new Date().toISOString(), drawer: name, phone: String(phone).trim(), drawn });
  return [200, { drawn }];
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && url.pathname === '/') {
      return send(res, 200, fs.readFileSync(INDEX_FILE), 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && url.pathname === '/api/status') {
      const taken = new Set(readResults().map(r => norm(r.drawn)));
      const left = readNames().filter(e => !taken.has(norm(e.name))).length;
      return send(res, 200, { left });
    }
    if (req.method === 'POST' && url.pathname === '/api/draw') {
      let body; try { body = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: 'Błędne dane.' }); }
      const [code, data] = draw(body.name, body.phone);
      return send(res, code, data);
    }
    if (req.method === 'GET' && url.pathname === '/admin') {
      if (!isAdmin(req)) {
        return send(res, 401, 'Wymagane logowanie administratora', 'text/plain; charset=utf-8',
          { 'WWW-Authenticate': 'Basic realm="Admin", charset="UTF-8"' });
      }
      if (url.searchParams.get('format') === 'csv') {
        const f = fs.existsSync(RESULTS_FILE) ? fs.readFileSync(RESULTS_FILE) : 'czas,losujacy,telefon,wylosowane\n';
        return send(res, 200, f, 'text/csv; charset=utf-8', { 'Content-Disposition': 'attachment; filename="wyniki.csv"' });
      }
      const rows = readResults().map(r =>
        `<tr><td>${esc(r.time)}</td><td>${esc(r.drawer)}</td><td>${esc(r.phone)}</td><td>${esc(r.drawn)}</td></tr>`).join('');
      return send(res, 200,
        `<!doctype html><meta charset="utf-8"><title>Wyniki</title><style>body{font-family:sans-serif;padding:1rem}td,th{border:1px solid #888;padding:.4rem .7rem}table{border-collapse:collapse}</style>
<h1>Wyniki losowania</h1><p><a href="/admin?format=csv">Pobierz CSV</a></p>
<table><tr><th>Czas</th><th>Losujący</th><th>Telefon</th><th>Wylosowane</th></tr>${rows}</table>`,
        'text/html; charset=utf-8');
    }
    send(res, 404, { error: 'Nie znaleziono.' });
  } catch (e) {
    console.error(e); send(res, 500, { error: 'Błąd serwera.' });
  }
}).listen(PORT, () => console.log(`Działa na http://localhost:${PORT}  (admin: /admin ${ADMIN_PASSWORD ? '' : '– USTAW ADMIN_PASSWORD!'})`));
