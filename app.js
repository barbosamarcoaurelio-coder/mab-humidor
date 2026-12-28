'use strict';
/* MAB Humidor 2.0 — dados no aparelho (IndexedDB + localStorage), sem servidor. */
const VERSION = '2.0.2', DB = 'mab-humidor-db', STORE = 'cigars', SAFETY_DB = 'mab-humidor-pre-v2';
const KEY = { suppliers: 'mab-suppliers', settings: 'mab-settings', backup: 'mab-last-backup', readings: 'mab-readings', wishes: 'mab-wishlist', timer: 'mab-timer' };
const DEFAULTS = { scoreScale: 5, goodThreshold: .72, referencePrice: 80, humMin: 65, humMax: 72, tempMin: 16, tempMax: 21 };
const BACKUP_DAYS = 7, FORGOTTEN_DAYS = 180, LOW_STOCK = 2;

/* ---------- utilidades ---------- */
const $ = (s, el = document) => el.querySelector(s);
const uid = () => crypto.randomUUID();
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d } catch { return d } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const esc = v => String(v ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const sum = (a, f) => a.reduce((t, x) => t + (+f(x) || 0), 0);
const money = n => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(n || 0);
const num = (n, d = 1) => (+n || 0).toLocaleString('pt-BR', { maximumFractionDigits: d });
const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;
const plain = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').toLowerCase();
/* Datas sempre no fuso do aparelho: toISOString() adiantava um dia à noite. */
const isoDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => isoDay(new Date());
const parseDay = s => { const [y, m, d] = String(s || '').slice(0, 10).split('-').map(Number); return y ? new Date(y, (m || 1) - 1, d || 1) : null };
const daysSince = s => { const d = parseDay(s); return d ? Math.max(0, Math.round((parseDay(today()) - d) / 864e5)) : null };
const showDay = s => { const d = parseDay(s); return d ? d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) }).replace(/\./g, '').replace(/ de /g, ' ') : 'Sem data' };
const LABEL = { Media: 'Média', Disponivel: 'Disponível', 'Em transito': 'A caminho', 'Loja fisica': 'Loja física' };
const label = v => LABEL[v] || v || '';

const ICON = {
  home: '<path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>',
  box: '<path d="M4 9h16v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM4 9l2-5h12l2 5M9 13h6"/>',
  book: '<path d="M6 4h12a1 1 0 0 1 1 1v15H7a2 2 0 0 1-2-2V5a1 1 0 0 1 1-1zM5 18a2 2 0 0 1 2-2h12M9 8h6"/>',
  gear: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', filter: '<path d="M4 7h16M7 12h10M10 17h4"/>', chevron: '<path d="M9 6l6 6-6 6"/>',
  flame: '<path d="M12 3c1 4 5 5.500 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 .3 1.500 1 2 1.500 2C11 8 10.500 6 12 3z"/>',
  cigar: '<path d="M3 14h14v4H3zM17 14h4v4h-4M7 14v4M19 10c0-2-2-2-2-4"/>'
};
const icon = n => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;

/* ---------- estado ---------- */
let cigars = [], ui = { tab: 'home', home: 'today', stat: 'pace', taste: 'origin', seg: 'all', q: '', dq: '', origin: '', strength: '', benefit: '', sort: 'name', archived: false };
let suppliers = load(KEY.suppliers, []), settings = { ...DEFAULTS, ...load(KEY.settings, {}) }, readings = load(KEY.readings, []), wishes = load(KEY.wishes, []), timer = load(KEY.timer, null);

/* ---------- banco ---------- */
function openDb(name = DB) {
  return new Promise((ok, no) => {
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => r.result.objectStoreNames.contains(STORE) || r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
}
async function readAll(name) {
  const d = await openDb(name);
  return new Promise((ok, no) => { const r = d.transaction(STORE).objectStore(STORE).getAll(); r.onsuccess = () => { d.close(); ok(r.result) }; r.onerror = () => { d.close(); no(r.error) } });
}
/* Uma única transação: ou grava tudo, ou não muda nada. */
async function write(fn, name) {
  const d = await openDb(name);
  return new Promise((ok, no) => {
    const t = d.transaction(STORE, 'readwrite');
    t.oncomplete = () => { d.close(); ok() };
    t.onabort = () => { d.close(); no(t.error || new Error('Gravação cancelada')) };
    try { fn(t.objectStore(STORE)) } catch (e) { t.abort() }
  });
}

/* ---------- regras de estoque e custo ---------- */
const lotsOf = c => c.purchases || [], smokesOf = c => c.smokeHistory || [];
function stock(c) {
  const lots = lotsOf(c), bought = sum(lots, p => p.quantity), transit = sum(lots.filter(p => p.status === 'Em transito'), p => p.quantity);
  const total = bought - smokesOf(c).filter(s => !s.retroactive).length + sum(c.adjustments || [], a => a.delta);
  return { bought, transit, total, available: total - transit };
}
/* Saldo de cada lote: os mais antigos já recebidos saem primeiro (FIFO). */
function remaining(c) {
  const s = stock(c), byDate = lotsOf(c).slice().sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  let used = s.bought - s.transit - s.available;
  const lots = byDate.map(p => {
    if (p.status === 'Em transito') return { p, left: +p.quantity };
    const out = Math.min(Math.max(used, 0), +p.quantity || 0); used -= out;
    return { p, left: (+p.quantity || 0) - out };
  });
  return { lots, extra: Math.max(0, -used) };
}
const lastPrice = c => { const p = lotsOf(c).slice().sort((a, b) => (a.date || '').localeCompare(b.date || '')).pop(); return +(p ? p.unitPrice : c.unitPrice) || 0 };
const nextLot = c => remaining(c).lots.find(x => x.left > 0 && x.p.status !== 'Em transito')?.p;
const nextCost = c => +(nextLot(c)?.unitPrice ?? lastPrice(c)) || 0;
const stockValue = c => { const r = remaining(c); return sum(r.lots, x => x.left * x.p.unitPrice) + r.extra * lastPrice(c) };
const invested = c => sum(lotsOf(c), p => p.quantity * p.unitPrice);
const smokedValue = c => sum(smokesOf(c), s => s.cost);
/* Investido + diferença = fumado + estoque. A diferença é o que entrou ou saiu sem compra registrada. */
const gap = c => Math.round((smokedValue(c) + stockValue(c) - invested(c)) * 100) / 100;
function gapWhy(c) {
  const off = smokesOf(c).filter(s => s.retroactive && +s.cost), adj = sum(c.adjustments || [], a => a.delta), why = [];
  if (off.length) why.push(`${plural(off.length, 'fumada', 'fumadas')} sem desconto do estoque (${money(sum(off, s => s.cost))})`);
  if (adj) why.push(`acerto de contagem de ${adj > 0 ? '+' : '−'}${plural(Math.abs(adj), 'unidade', 'unidades')}`);
  return why.join(' · ') || 'custo das fumadas diferente do preço da compra';
}
/* Transforma em compra o que foi fumado ou contado sem compra. O estoque não muda; presentes e perdas ficam como estão. */
function asBought(c) {
  if (!gap(c)) return c;
  let lots = lotsOf(c).map(p => ({ ...p }));
  /* Lote novo entra como o mais antigo, para ser o primeiro consumido. */
  const add = (q, price, date) => {
    let p = lots.find(x => x.status !== 'Em transito' && +x.unitPrice === +price);
    if (p) p.quantity = +p.quantity + q;
    else { date = [date || today(), ...lots.map(x => x.date).filter(Boolean)].sort()[0]; lots.unshift(p = { id: uid(), date, receivedDate: date, supplierId: c.supplierId || '', quantity: q, unitPrice: +price, status: 'Disponivel' }) }
    return p.id;
  };
  const smokeHistory = smokesOf(c).map(s => s.retroactive && +s.cost ? { ...s, retroactive: false, lotId: add(1, s.cost, s.date) } : s);
  const found = a => a.delta > 0 && a.reason !== 'Ganhei';
  (c.adjustments || []).filter(found).forEach(a => add(a.delta, lastPrice(c), c.purchaseDate || a.date));
  const next = { ...c, purchases: lots, smokeHistory, adjustments: (c.adjustments || []).filter(a => !found(a)) };
  return stock(next).available === stock(c).available && stock(next).transit === stock(c).transit ? next : c;
}
const fixable = () => cigars.map(c => [c, asBought(c)]).filter(([a, b]) => a !== b && invested(a) !== invested(b));
const signed = v => `${v < 0 ? '−' : '+'}${money(Math.abs(v))}`;
const avgRating = c => { const r = smokesOf(c).filter(s => +s.rating > 0); return r.length ? sum(r, s => s.rating) / r.length : +c.rating || 0 };
const avgMinutes = c => { const r = smokesOf(c).filter(s => +s.minutes > 0); return r.length ? Math.round(sum(r, s => s.minutes) / r.length) : +c.avgSmokeMinutes || 0 };
const lastSmoke = c => smokesOf(c).map(s => s.date || '').sort().pop() || '';
const restDays = c => { const p = nextLot(c); return p ? daysSince(p.receivedDate || p.date) : null };
const showRating = r => r ? num(r, settings.scoreScale === 5 ? 1 : 0) : '–';
/* 75% nota + 25% preço. As faixas partem do "Limite para Bom" dos Ajustes. */
function score(c) { const r = avgRating(c), p = lastPrice(c); return r && p ? .75 * r / settings.scoreScale + .25 * Math.min(1, settings.referencePrice / p) : null }
function benefit(c) {
  const s = score(c), t = settings.goodThreshold;
  return s == null ? 'Sem avaliação' : s < t - .15 ? 'Ruim' : s < t ? 'Regular' : s < t + (1 - t) * .5 ? 'Bom' : s < t + (1 - t) * .85 ? 'Muito bom' : 'Excelente';
}
/* Campos antigos mantidos em dia, para o backup continuar legível. */
function sync(c) {
  const s = stock(c), last = lotsOf(c)[lotsOf(c).length - 1];
  return { ...c, schema: 2, quantity: s.total, unitPrice: lastPrice(c), status: s.transit && s.available <= 0 ? 'Em transito' : 'Disponivel', supplierId: last?.supplierId || c.supplierId || '', updatedAt: new Date().toISOString() };
}

/* ---------- migração 1.x -> 2 ---------- */
function migrate(c) {
  if (c.schema === 2) return c;
  const q = Math.max(0, +c.quantity || 0), smokes = smokesOf(c).map(s => ({ ...s, id: s.id || uid() })), used = smokes.filter(s => !s.retroactive).length;
  const inTransit = c.status === 'Em transito' && q > 0;
  let lots = lotsOf(c).map(p => ({ ...p, id: p.id || uid(), quantity: +p.quantity || 0, unitPrice: +p.unitPrice || 0, supplierId: p.supplierId || c.supplierId || '' }));
  if (!lots.length && (q + used || +c.unitPrice)) lots = [{ id: uid(), date: c.purchaseDate || (c.createdAt || '').slice(0, 10) || today(), supplierId: c.supplierId || '', quantity: Math.max(q + used, 1), unitPrice: +c.unitPrice || 0, status: c.status || 'Disponivel', legacy: true }];
  /* Antes, "recebido" só mudava o charuto, nunca o lote. */
  lots.forEach((p, i) => {
    const arrived = !inTransit || (p.status !== 'Em transito' && i < lots.length - 1) || (i < lots.length - 1 && c.receivedDate && p.date <= c.receivedDate);
    if (arrived && (p.status === 'Em transito' || lots.length === 1)) p.receivedDate = p.receivedDate || c.receivedDate || p.date;
    p.status = arrived ? 'Disponivel' : 'Em transito';
  });
  const out = { ...c, purchases: lots, smokeHistory: smokes, adjustments: c.adjustments || [] };
  /* A quantidade que o usuário via é a verdade; a diferença vira um ajuste. */
  const diff = q - stock(out).total;
  if (diff) out.adjustments = [...out.adjustments, { id: uid(), date: today(), delta: diff, reason: 'Acerto da atualização 2.0' }];
  for (const p of lots) if (stock(out).available < 0 && p.status === 'Em transito') { p.status = 'Disponivel'; p.receivedDate = p.date }
  if (smokes.some(s => +s.rating > 0)) out.rating = null;
  return { ...sync(out), updatedAt: c.updatedAt };
}
/* Em 1.x a troca para 0–100 não convertia as notas já dadas. */
function fixScale(list, st) {
  const all = list.flatMap(c => [c.rating, ...smokesOf(c).map(s => s.rating)]).map(Number).filter(n => n > 0);
  return st.scoreScale === 100 && all.length && Math.max(...all) <= 5 ? scaleRatings(list, 20) : list;
}
const scaleRatings = (list, f) => { const k = v => v == null || v === '' ? v : Math.round(v * f * 100) / 100; return list.map(c => ({ ...c, rating: k(c.rating), smokeHistory: smokesOf(c).map(s => ({ ...s, rating: k(s.rating) })) })) };
function linkStores(list, sups) {
  sups = sups.slice();
  list = list.map(c => {
    const name = (c.store || '').trim(); if (c.supplierId || !name) return c;
    let s = sups.find(x => plain(x.name) === plain(name));
    if (!s) sups.push(s = { id: uid(), name, type: 'A definir', imported: true });
    return { ...c, supplierId: s.id };
  });
  return { list, sups };
}
function upgrade(raw, st, sups) {
  const linked = linkStores(raw, sups), old = raw.some(c => c.schema !== 2);
  return { list: (old ? fixScale(linked.list, st) : linked.list).map(migrate), sups: linked.sups };
}
async function boot() {
  const raw = await readAll();
  if (raw.some(c => c.schema !== 2)) {
    await write(s => { s.clear(); raw.forEach(c => s.put(c)); s.put({ id: '__meta', settings: load(KEY.settings, null), suppliers, exportedAt: new Date().toISOString() }) }, SAFETY_DB);
    const up = upgrade(raw, settings, suppliers);
    await write(s => up.list.forEach(c => s.put(c)));
    suppliers = up.sups; save(KEY.suppliers, suppliers);
    cigars = up.list;
  } else cigars = raw;
  render();
  navigator.storage?.persist?.().catch(() => { });
}

/* ---------- gravação com desfazer ---------- */
async function commit(c, msg, undoable = true) {
  const prev = cigars.find(x => x.id === c.id); c = sync(c);
  await write(s => s.put(c));
  cigars = prev ? cigars.map(x => x.id === c.id ? c : x) : [...cigars, c];
  render();
  if (msg) toast(msg, undoable && prev ? async () => { await write(s => s.put(prev)); cigars = cigars.map(x => x.id === prev.id ? prev : x); render() } : null);
}
let toastTimer;
function toast(msg, undo) {
  $('#toast')?.remove();
  const el = document.createElement('div'); el.id = 'toast'; el.setAttribute('role', 'status');
  el.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button type="button">Desfazer</button>' : ''}`;
  ([...document.querySelectorAll('dialog[open]')].pop() || document.body).append(el);
  if (undo) $('button', el).onclick = () => { el.remove(); undo().then(() => toast('Desfeito')).catch(fail) };
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.remove(), undo ? 7000 : 3000);
}
const fail = e => { console.error(e); toast(e?.name === 'QuotaExceededError' ? 'Sem espaço no aparelho. Nada foi alterado.' : e?.userMessage || 'Não foi possível concluir. Nada foi alterado.') };
const stop = msg => { throw Object.assign(new Error(msg), { userMessage: msg }) };

/* ---------- painéis ---------- */
function sheet({ title, body, onSave, saveText = 'Salvar', mount }) {
  const d = document.createElement('dialog'); d.className = 'sheet'; d.setAttribute('aria-label', title);
  d.innerHTML = `<form novalidate><header><button type="button" class="link" data-close>${onSave ? 'Cancelar' : 'Fechar'}</button><b>${esc(title)}</b>${onSave ? `<button class="link strong">${saveText}</button>` : '<span></span>'}</header><div class="sheetBody">${body}</div></form>`;
  document.body.append(d);
  const f = $('form', d); let busy = false;
  d.onclose = () => { const t = $('#toast', d); d.remove(); if (t) ([...document.querySelectorAll('dialog[open]')].pop() || document.body).append(t) };
  d.onclick = e => { if (e.target.closest('[data-close]') || (e.target === d && !onSave)) d.close() };
  f.onsubmit = async e => {
    e.preventDefault(); if (!onSave || busy) return;
    const bad = [...f.elements].find(x => x.willValidate && !x.checkValidity());
    if (bad) { const det = bad.closest('details'); if (det) det.open = true; bad.reportValidity(); return }
    busy = true;
    try { const after = await onSave(Object.fromEntries(new FormData(f)), f); d.close(); after?.() } catch (err) { fail(err) } finally { busy = false }
  };
  mount?.(f, d); d.showModal(); return d;
}
const closeSheets = () => document.querySelectorAll('dialog[open]').forEach(d => d.close());
const field = (name, text, value = '', attrs = '') => `<label class="field"><span>${text}</span><input name="${name}" value="${esc(value)}" ${attrs}></label>`;
const area = (name, text, value = '', ph = '') => `<label class="field tall"><span>${text}</span><textarea name="${name}" rows="2" placeholder="${esc(ph)}">${esc(value)}</textarea></label>`;
const pick = (name, text, value, opts) => `<label class="field"><span>${text}</span><select name="${name}">${opts.map(o => { const [v, t] = Array.isArray(o) ? o : [o, label(o)]; return `<option value="${esc(v)}" ${v === (value ?? '') ? 'selected' : ''}>${esc(t)}</option>` }).join('')}</select></label>`;
const toggle = (name, text, on) => `<label class="field"><span>${text}</span><input type="checkbox" class="switch" role="switch" name="${name}" ${on ? 'checked' : ''}></label>`;
const group = (title, html, foot = '') => `<section class="group">${title ? `<h3>${title}</h3>` : ''}<div class="cells">${html}</div>${foot ? `<p class="foot">${foot}</p>` : ''}</section>`;
const cell = (a, b, extra = '') => `<div class="cell"><span>${a}</span><b>${b}</b>${extra}</div>`;
const nav = (act, a, b = '', data = '') => `<button type="button" class="cell nav" data-act="${act}" ${data}><span>${a}</span><b>${b}</b>${icon('chevron')}</button>`;
const seg = (key, value, opts) => `<div class="segmented" role="group">${opts.map(([v, t]) => `<button type="button" data-act="seg" data-key="${key}" data-value="${v}" aria-pressed="${v === value}">${t}</button>`).join('')}</div>`;
const supplierOpts = () => [['', 'Não informar'], ...suppliers.slice().sort((a, b) => a.name.localeCompare(b.name)).map(s => [s.id, s.name])];
const supplierName = id => suppliers.find(s => s.id === id)?.name || '';
const photoOk = p => /^data:image\//.test(p || '');
const thumb = c => photoOk(c.photo) ? `<img class="thumb" src="${esc(c.photo)}" alt="" loading="lazy">` : `<span class="thumb">${icon('cigar')}</span>`;
const DEC = 'type="number" inputmode="decimal" step="any" min="0"', INT = 'type="number" inputmode="numeric" step="1"';

/* ---------- indicadores ---------- */
const allSmokes = () => cigars.flatMap(c => smokesOf(c).map(s => ({ c, s }))).sort((a, b) => (b.s.date || '').localeCompare(a.s.date || ''));
const allLots = () => cigars.flatMap(c => lotsOf(c).map(p => ({ c, p })));
const active = () => cigars.filter(c => !c.archived);
function pace() {
  const xs = allSmokes().filter(x => x.s.date), last = xs[0]?.s.date, first = xs[xs.length - 1]?.s.date;
  const span = Math.min(90, Math.max(30, daysSince(first) || 0)), recent = xs.filter(x => daysSince(x.s.date) < span).length;
  const perMonth = recent / span * 30.4, have = sum(active(), c => stock(c).available);
  return { total: xs.length, perMonth, since: last ? daysSince(last) : null, months: perMonth && have ? have / perMonth : null };
}
const duration = m => m == null ? '–' : m < 1 ? plural(Math.max(1, Math.round(m * 4.3)), 'semana', 'semanas') : m > 24 ? plural(Math.round(m / 12), 'ano', 'anos') : plural(Math.round(m), 'mês', 'meses');
const spent = (a, b) => sum(allLots().filter(x => x.p.date >= a && x.p.date <= b), x => x.p.quantity * x.p.unitPrice);
function spending() {
  const n = new Date(), t = today(), ym = t.slice(0, 7), dd = t.slice(8), pm = isoDay(new Date(n.getFullYear(), n.getMonth() - 1, 1)).slice(0, 7), y = n.getFullYear();
  return { month: spent(`${ym}-01`, t), prevMonth: spent(`${pm}-01`, `${pm}-${dd}`), year: spent(`${y}-01-01`, t), prevYear: spent(`${y - 1}-01-01`, `${y - 1}${t.slice(4)}`) };
}
function costs() {
  const xs = allSmokes().map(x => x.s).filter(s => +s.cost > 0), timed = xs.filter(s => +s.minutes > 0);
  return { hour: timed.length ? sum(timed, s => s.cost) / (sum(timed, s => s.minutes) / 60) : 0, unit: xs.length ? sum(xs, s => s.cost) / xs.length : 0 };
}
function lastMonths(n = 6) { const d = new Date(); return Array.from({ length: n }, (_, i) => { const m = new Date(d.getFullYear(), d.getMonth() - n + 1 + i, 1); return { key: isoDay(m).slice(0, 7), name: m.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '') } }) }
const rebuy = () => active().filter(c => avgRating(c) / settings.scoreScale >= .8 && stock(c).total <= LOW_STOCK).sort((a, b) => avgRating(b) - avgRating(a));
const idleDays = c => { const ds = [daysSince(lastSmoke(c)), restDays(c)].filter(x => x != null); return ds.length ? Math.min(...ds) : 0 };
const forgotten = () => active().filter(c => stock(c).available > 0 && idleDays(c) >= FORGOTTEN_DAYS).sort((a, b) => idleDays(b) - idleDays(a));
function suggestions() {
  return active().filter(c => stock(c).available > 0).map(c => {
    const r = avgRating(c), rest = restDays(c), ls = lastSmoke(c), since = ls ? daysSince(ls) : null, why = [];
    if (r) why.push(`nota ${showRating(r)}`); else why.push('você ainda não avaliou');
    if (rest >= 30) why.push(`descansando há ${rest} dias`);
    if (since >= 30) why.push(`último há ${since} dias`);
    return { c, why: why.join(' · '), pts: (r ? r / settings.scoreScale : .7) * 60 + Math.min(rest ?? 0, 180) / 9 + Math.min(since ?? 60, 60) / 3 };
  }).sort((a, b) => b.pts - a.pts).slice(0, 3);
}
const FLAVORS = ['Cedro', 'Couro', 'Café', 'Chocolate', 'Pimenta', 'Terra', 'Nozes', 'Madeira', 'Caramelo', 'Baunilha', 'Cremoso', 'Doce', 'Frutado', 'Floral', 'Feno', 'Especiarias'];
const splitFlavors = t => String(t || '').split(/[,;\n]/).map(x => x.trim()).filter(Boolean).map(x => FLAVORS.find(f => plain(f) === plain(x)) || x);
function likedFlavors() {
  const n = {}; allSmokes().filter(x => x.s.rating / settings.scoreScale >= .8).forEach(x => new Set(splitFlavors(x.s.flavors)).forEach(f => n[f] = (n[f] || 0) + 1));
  return Object.entries(n).sort((a, b) => b[1] - a[1]).slice(0, 6);
}
function tasteBy(k) {
  const g = {}; allSmokes().filter(x => +x.s.rating > 0 && x.c[k]).forEach(({ c, s }) => { const id = plain(c[k]); g[id] ??= { name: label(c[k]), n: 0, t: 0 }; g[id].n++; g[id].t += +s.rating });
  return Object.values(g).map(x => ({ ...x, avg: x.t / x.n })).sort((a, b) => b.avg - a.avg || b.n - a.n).slice(0, 6);
}
const readingAlert = r => r && ((r.humidity != null && (r.humidity < settings.humMin || r.humidity > settings.humMax)) || (r.temp != null && (r.temp < settings.tempMin || r.temp > settings.tempMax)));
const readingText = r => [r.humidity != null && `${num(r.humidity)}% de umidade`, r.temp != null && `${num(r.temp)} °C`].filter(Boolean).join(' · ');

/* ---------- telas ---------- */
const TITLES = { home: 'Início', humidor: 'Humidor', diary: 'Diário', settings: 'Ajustes' };
function render() {
  const title = TITLES[ui.tab], tools = ui.tab === 'humidor' ? `<button class="round" data-act="filters" aria-label="Filtros e ordenação">${icon('filter')}${ui.origin || ui.strength || ui.benefit || ui.archived ? '<i class="on"></i>' : ''}</button><button class="round" data-act="new" aria-label="Novo charuto">${icon('plus')}</button>` : ui.tab === 'diary' ? `<button class="round" data-act="pickSmoke" aria-label="Registrar fumada">${icon('plus')}</button>` : '';
  $('#barTitle').textContent = title; $('#barTools').innerHTML = tools;
  const focused = document.activeElement?.id, pos = document.activeElement?.selectionStart;
  $('#view').innerHTML = `<h1 id="big">${title}</h1>` + { home: homeView, humidor: humidorView, diary: diaryView, settings: settingsView }[ui.tab]();
  if (focused === 'q') { const i = $('#q'); i?.focus(); i?.setSelectionRange(pos, pos) }
  document.querySelectorAll('.tabbar button').forEach(b => b.dataset.tab === ui.tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if ($('dialog[data-list=gaps]')) gapList();
  const open = $('dialog[data-detail]'); if (open) { const c = cigars.find(x => x.id === open.dataset.detail); c ? $('.sheetBody', open).innerHTML = detailBody(c) : open.close() }
  watchTitle(); tick();
}
let titleObs;
function watchTitle() { titleObs?.disconnect(); titleObs = new IntersectionObserver(([e]) => $('#bar').classList.toggle('solid', !e.isIntersecting), { rootMargin: '-60px 0px 0px' }); titleObs.observe($('#big')) }
const empty = (t, p, btn = '') => `<div class="empty">${icon('cigar')}<b>${t}</b><p>${p}</p>${btn}</div>`;
const smallRow = (c, sub, btn = '') => `<div class="row"><button class="main" data-act="detail" data-id="${c.id}">${thumb(c)}<span class="txt"><b>${esc(c.name)}</b><small>${sub}</small></span></button>${btn}</div>`;
const lightBtn = c => `<button class="pill" data-act="light" data-id="${c.id}">Acender</button>`;

function notices() {
  let h = '';
  const tc = timer && cigars.find(c => c.id === timer.cigarId);
  if (tc) h += `<section class="live"><div><small>Fumando agora</small><b>${esc(tc.name)}</b><time data-clock></time></div><div class="liveBtns"><button class="pill fill" data-act="finish">Terminei</button><button class="link" data-act="cancelTimer">Cancelar</button></div></section>`;
  const last = localStorage.getItem(KEY.backup), d = last ? Math.floor((Date.now() - new Date(last)) / 864e5) : null;
  if (cigars.length && (d == null || d >= BACKUP_DAYS)) h += `<section class="notice"><p><b>${d == null ? 'Você ainda não fez backup' : `Último backup há ${d} dias`}</b>Os dados ficam só neste aparelho.</p><button class="pill" data-act="backup">Fazer</button></section>`;
  const r = readings[0]; if (readingAlert(r)) h += `<section class="notice warn"><p><b>Humidor fora da faixa</b>${readingText(r)} em ${showDay(r.date)}</p><button class="pill" data-act="readings">Ver</button></section>`;
  return h;
}
function homeView() {
  if (!cigars.length) return notices() + empty('Seu humidor está vazio', 'Cadastre o primeiro charuto ou traga um backup.', '<button class="cta" data-act="new">Cadastrar charuto</button><button class="link" data-act="import">Importar backup</button>');
  return notices() + seg('home', ui.home, [['today', 'Hoje'], ['stats', 'Indicadores']]) + (ui.home === 'today' ? todayView() : statsView());
}
function todayView() {
  const a = active(), have = sum(a, c => stock(c).available), way = sum(a, c => stock(c).transit), p = pace(), sg = suggestions(), rb = rebuy(), fg = forgotten();
  return `<section class="hero"><div><strong>${num(have)}</strong><span>${have === 1 ? 'charuto' : 'charutos'} em casa</span></div><p>${p.months ? `No seu ritmo, dura cerca de <b>${duration(p.months)}</b>.` : 'Registre fumadas para estimar quanto dura.'}</p><dl><div><dt>A caminho</dt><dd>${num(way)}</dd></div><div><dt>Valor em estoque</dt><dd>${money(sum(a, stockValue))}</dd></div></dl></section>`
    + group('O que fumar hoje', sg.map(x => smallRow(x.c, esc(x.why), lightBtn(x.c))).join('') || '<p class="pad">Nenhum charuto disponível em casa.</p>')
    + (rb.length ? group('Hora de recomprar', rb.slice(0, 4).map(c => { const s = stock(c); return smallRow(c, `Nota ${showRating(avgRating(c))} · ${s.total > 0 ? `${s.total === 1 ? 'resta' : 'restam'} ${s.total}` : 'acabou'}`, `<button class="pill" data-act="buy" data-id="${c.id}">Comprei</button>`) }).join('')) : '')
    + (fg.length ? group('Esquecidos no humidor', fg.slice(0, 4).map(c => smallRow(c, `Parado há ${idleDays(c)} dias`, lightBtn(c))).join('')) : '');
}
const delta = (a, b, t) => b ? `${a >= b ? '+' : '−'}${num(Math.abs(a - b) / b * 100, 0)}% ${t}` : `Sem gasto ${t.replace('sobre o', 'no')}`;
const tile = (t, v, s = '') => `<div class="tile"><span>${t}</span><b>${v}</b>${s ? `<small>${s}</small>` : ''}</div>`;
const bars = (rows, max, fmt, note = () => '') => rows.length ? `<div class="bars">${rows.map(r => `<div><span>${esc(r.name)}${note(r) ? ` <small>${note(r)}</small>` : ''}</span><b>${fmt(r)}</b><i><u style="width:${Math.max(2, r.v / max * 100)}%"></u></i></div>`).join('')}</div>` : '<p class="pad">Ainda não há dados suficientes.</p>';
function columns(ms, series) {
  const mx = Math.max(1, ...ms.flatMap(m => series.map(s => m[s.k])));
  return `<div class="cols">${ms.map(m => `<div><div>${series.map(s => `<i class="${s.c}" style="height:${m[s.k] / mx * 100}%" role="img" aria-label="${s.t} em ${m.name}: ${s.f(m[s.k])}">${m[s.k] ? `<em>${s.short(m[s.k])}</em>` : ''}</i>`).join('')}</div><span>${m.name}</span></div>`).join('')}</div>${series.length > 1 ? `<div class="legend">${series.map(s => `<span><i class="${s.c}"></i>${s.t}</span>`).join('')}</div>` : ''}`;
}
function statsView() { return seg('stat', ui.stat, [['pace', 'Ritmo'], ['taste', 'Gosto'], ['money', 'Dinheiro'], ['stock', 'Coleção']]) + { pace: paceView, taste: tasteView, money: moneyView, stock: stockView }[ui.stat]() }
function paceView() {
  const p = pace(), xs = allSmokes(), ms = lastMonths().map(m => ({ ...m, n: xs.filter(x => (x.s.date || '').startsWith(m.key)).length }));
  return `<div class="tiles">${tile('Por mês', num(p.perMonth), 'média recente')}${tile('Estoque dura', duration(p.months), 'no ritmo atual')}${tile('Desde o último', p.since == null ? '–' : p.since === 0 ? 'Hoje' : plural(p.since, 'dia', 'dias'))}${tile('Horas fumando', `${num(sum(xs, x => x.s.minutes) / 60)} h`, plural(p.total, 'fumada', 'fumadas'))}</div>`
    + group('Fumadas por mês', columns(ms, [{ k: 'n', t: 'Fumadas', c: 'a', f: num, short: num }]));
}
function tasteView() {
  const tb = tasteBy(ui.taste).map(x => ({ ...x, v: x.avg })), top = cigars.filter(avgRating).sort((a, b) => avgRating(b) - avgRating(a) || (score(b) || 0) - (score(a) || 0)).slice(0, 5), fl = likedFlavors().map(([name, v]) => ({ name, v }));
  const pts = cigars.filter(c => avgRating(c) && lastPrice(c)), mp = Math.max(1, ...pts.map(lastPrice));
  return seg('taste', ui.taste, [['origin', 'Origem'], ['strength', 'Força'], ['wrapper', 'Capa'], ['vitolaFormat', 'Vitola']])
    + group('Sua nota média', bars(tb, settings.scoreScale, r => showRating(r.avg), r => plural(r.n, 'fumada', 'fumadas')))
    + group('Seus cinco melhores', top.map(c => smallRow(c, `Nota ${showRating(avgRating(c))} · custo-benefício: ${benefit(c).toLowerCase()}`)).join('') || '<p class="pad">Avalie charutos para formar a lista.</p>')
    + group('Sabores nos que você mais gosta', bars(fl, Math.max(1, ...fl.map(x => x.v)), r => plural(r.v, 'vez', 'vezes')), 'Considera fumadas com nota igual ou acima de 80% da escala.')
    + (pts.length > 1 ? group('Nota e preço', `<div class="scatter"><span>Nota mais alta</span>${pts.map(c => `<button data-act="detail" data-id="${c.id}" aria-label="${esc(c.name)}, nota ${showRating(avgRating(c))}, ${money(lastPrice(c))}" style="left:${lastPrice(c) / mp * 88 + 5}%;top:${95 - avgRating(c) / settings.scoreScale * 88}%"></button>`).join('')}<span>Mais caro</span></div>`, 'No alto e à esquerda estão os de nota alta e preço baixo. Toque em um ponto para abrir.') : '');
}
function moneyView() {
  const s = spending(), k = costs(), xs = allSmokes(), ls = allLots(), ms = lastMonths().map(m => ({ ...m, buy: sum(ls.filter(x => (x.p.date || '').startsWith(m.key)), x => x.p.quantity * x.p.unitPrice), use: sum(xs.filter(x => (x.s.date || '').startsWith(m.key)), x => x.s.cost) }));
  const short = v => v >= 1000 ? num(v / 1000) + ' mil' : num(v, 0);
  return `<div class="tiles">${tile('Gasto no mês', money(s.month), delta(s.month, s.prevMonth, 'sobre o mês anterior'))}${tile('Gasto no ano', money(s.year), delta(s.year, s.prevYear, 'sobre o ano anterior'))}${tile('Custo por hora', k.hour ? money(k.hour) : '–', 'de fumada')}${tile('Custo por charuto', k.unit ? money(k.unit) : '–', 'média dos fumados')}</div>`
    + group('Compras e consumo', columns(ms, [{ k: 'buy', t: 'Compras', c: 'a', f: money, short }, { k: 'use', t: 'Consumo', c: 'b', f: money, short }]), 'Valores em reais. As comparações usam o mesmo número de dias do período anterior.')
    + group('Desde o início', cell('Compras registradas', money(sum(cigars, invested))) + (cigars.some(gap) ? nav('gaps', 'Fora das compras', signed(sum(cigars, gap))) : '') + cell('Valor fumado', '−' + money(sum(cigars, smokedValue))) + (sum(cigars.filter(c => c.archived), stockValue) ? cell('Estoque arquivado', '−' + money(sum(cigars.filter(c => c.archived), stockValue))) : '') + cell('Valor em estoque', money(sum(active(), stockValue))), cigars.some(gap) ? 'Fora das compras são charutos fumados ou contados no estoque sem compra registrada, ou que saíram sem ser fumados. Toque para ver quais.' : '');
}
function stockView() {
  const g = k => { const o = {}; active().forEach(c => { const n = Math.max(0, stock(c).total); if (n) { const id = plain(c[k]) || '-'; o[id] ??= { name: label(c[k]) || 'Não informado', v: 0 }; o[id].v += n } }); return Object.values(o).sort((a, b) => b.v - a.v).slice(0, 6) };
  const show = k => { const r = g(k), t = sum(active(), c => Math.max(0, stock(c).total)) || 1; return bars(r, t, x => `${num(x.v / t * 100, 0)}%`, x => plural(x.v, 'unidade', 'unidades')) };
  const best = active().filter(c => ['Bom', 'Muito bom', 'Excelente'].includes(benefit(c))).sort((a, b) => score(b) - score(a)).slice(0, 3);
  return group('Por origem', show('origin')) + group('Por força', show('strength')) + (best.length ? group('Melhor custo-benefício', best.map(c => smallRow(c, `${benefit(c)} · ${money(lastPrice(c))}`)).join('')) : '');
}
function filtered() {
  const q = plain(ui.q), by = { name: (a, b) => a.name.localeCompare(b.name), rating: (a, b) => avgRating(b) - avgRating(a), quantity: (a, b) => stock(b).total - stock(a).total, priceAsc: (a, b) => lastPrice(a) - lastPrice(b), priceDesc: (a, b) => lastPrice(b) - lastPrice(a) };
  return cigars.filter(c => {
    const s = stock(c);
    return !!c.archived === ui.archived && plain(`${c.name} ${c.manufacturer} ${c.origin} ${c.vitolaFormat}`).includes(q) && (ui.seg === 'all' || (ui.seg === 'have' && s.available > 0) || (ui.seg === 'way' && s.transit > 0) || (ui.seg === 'out' && s.total <= 0))
      && (!ui.origin || plain(c.origin) === ui.origin) && (!ui.strength || c.strength === ui.strength) && (!ui.benefit || benefit(c) === ui.benefit);
  }).sort(by[ui.sort]);
}
function humidorView() {
  const list = filtered();
  return `<input id="q" class="search" type="search" placeholder="Buscar nome, marca ou país" aria-label="Buscar charuto" value="${esc(ui.q)}">` + seg('seg', ui.seg, [['all', 'Todos'], ['have', 'Em casa'], ['way', 'A caminho'], ['out', 'Acabou']])
    + (ui.archived ? '<p class="foot">Mostrando os arquivados. Use os filtros para voltar.</p>' : '')
    + (list.length ? `<div class="cells list">${list.map(c => {
      const s = stock(c), r = avgRating(c), st = [s.available > 0 && `${num(s.available)} em casa`, s.transit > 0 && `${num(s.transit)} a caminho`].filter(Boolean).join(' · ') || 'Acabou';
      return smallRow(c, `${esc([c.origin, label(c.strength), c.vitolaFormat].filter(Boolean).join(' · '))}<br><em class="${s.total > 0 ? 'ok' : ''}">${st}</em>${r ? ` · ★ ${showRating(r)}` : ''}`, c.archived ? '' : s.available > 0 ? lightBtn(c) : s.transit > 0 ? `<button class="pill" data-act="receiveAll" data-id="${c.id}">Recebi</button>` : `<button class="pill" data-act="buy" data-id="${c.id}">Comprei</button>`);
    }).join('')}</div>` : empty('Nada por aqui', cigars.length ? 'Nenhum charuto corresponde à busca e aos filtros.' : 'Cadastre o primeiro charuto.', cigars.length ? '<button class="link" data-act="clearFilters">Limpar filtros</button>' : '<button class="cta" data-act="new">Cadastrar charuto</button>'));
}
const smokeRow = (c, s, named = true) => `<button class="smoke" data-act="editSmoke" data-id="${c.id}" data-sub="${s.id}">${named ? thumb(c) : ''}<span class="txt"><b>${named ? esc(c.name) : showDay(s.date)}</b><small>${[named && showDay(s.date), s.minutes && `${s.minutes} min`, s.cost && money(s.cost)].filter(Boolean).join(' · ')}</small>${s.flavors ? `<small>${esc(s.flavors)}</small>` : ''}${s.comments ? `<small class="quote">${esc(s.comments)}</small>` : ''}</span><strong>${+s.rating ? '★ ' + showRating(s.rating) : 'Sem nota'}</strong></button>`;
function diaryView() {
  const all = allSmokes(), xs = all.filter(x => plain(`${x.c.name} ${x.s.flavors} ${x.s.comments}`).includes(plain(ui.dq))), months = {};
  xs.forEach(x => (months[(x.s.date || '').slice(0, 7)] ??= []).push(x));
  if (!all.length) return empty('Nenhuma fumada ainda', 'Toque em Acender em um charuto do humidor, ou registre uma que já passou.', '<button class="cta" data-act="pickSmoke">Registrar fumada</button>');
  return `<input id="q" class="search" type="search" placeholder="Buscar charuto, sabor ou comentário" aria-label="Buscar no diário" value="${esc(ui.dq)}">` + (Object.entries(months).map(([m, l]) => group(m ? parseDay(m + '-01').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }) : 'Sem data', l.map(x => smokeRow(x.c, x.s)).join(''))).join('') || empty('Nada encontrado', 'Tente outra busca.'));
}
function settingsView() {
  const r = readings[0];
  return group('Coleção', nav('stores', 'Lojas', suppliers.length || '') + nav('wishes', 'Lista de desejos', wishes.length || '') + nav('readings', 'Umidade e temperatura', r?.humidity != null ? `${num(r.humidity)}%` : ''))
    + group('Avaliação', `<label class="field"><span>Escala de notas</span><select data-set="scoreScale"><option value="5" ${settings.scoreScale === 5 ? 'selected' : ''}>0 a 5 estrelas</option><option value="100" ${settings.scoreScale === 100 ? 'selected' : ''}>0 a 100</option></select></label><label class="field"><span>Preço de referência</span><input data-set="referencePrice" ${DEC} value="${settings.referencePrice}"></label><label class="field"><span>Limite para Bom: <b id="thr">${Math.round(settings.goodThreshold * 100)}%</b></span><input data-set="goodThreshold" type="range" min="0.5" max="0.9" step="0.01" value="${settings.goodThreshold}"></label>`, 'O custo-benefício é 75% da sua nota e 25% do preço comparado ao de referência. Ao trocar a escala, suas notas são convertidas.')
    + group('Dados', nav('backup', 'Fazer backup') + nav('import', 'Importar backup') + nav('shrink', 'Reduzir tamanho das fotos') + nav('safety', 'Cópia anterior à versão 2.0'), 'Tudo fica guardado só neste aparelho. Faça backup toda semana e antes de remover o app.')
    + `<p class="version">MAB Humidor ${VERSION}</p>`;
}

/* ---------- ficha ---------- */
function detailBody(c) {
  const s = stock(c), r = avgRating(c), rest = restDays(c), lots = remaining(c).lots.slice().reverse(), sm = smokesOf(c).slice().sort((a, b) => (b.date || '').localeCompare(a.date || '')), opt = (a, b) => b ? cell(a, esc(b)) : '', d = `data-id="${c.id}"`;
  return `${photoOk(c.photo) ? `<img class="cover" src="${esc(c.photo)}" alt="Foto de ${esc(c.name)}">` : ''}<h2>${esc(c.name)}</h2><p class="sub">${esc([c.manufacturer, c.origin, label(c.strength)].filter(Boolean).join(' · '))}</p>
  <div class="tiles three">${tile('Em casa', num(s.available), s.transit ? `${num(s.transit)} a caminho` : '')}${tile('Sua nota', showRating(r), sm.length ? plural(sm.length, 'fumada', 'fumadas') : '')}${tile('Descanso', rest == null ? '–' : plural(rest, 'dia', 'dias'))}</div>
  ${c.archived ? `<button type="button" class="cta" data-act="restore" ${d}>Tirar do arquivo</button>` : `<button type="button" class="cta" data-act="light" ${d} ${s.available > 0 ? '' : 'disabled'}>${icon('flame')} Acender agora</button><div class="duo"><button type="button" data-act="smoke" ${d}>Registrar fumada</button><button type="button" data-act="buy" ${d}>Nova compra</button></div>`}`
    + group('Compras', lots.map(({ p, left }) => `<div class="row"><button type="button" class="main" data-act="editLot" ${d} data-sub="${p.id}"><span class="txt"><b>${num(p.quantity)} × ${money(p.unitPrice)}</b><small>${[showDay(p.date), esc(supplierName(p.supplierId)), p.status === 'Em transito' ? 'a caminho' : left ? `${left === 1 ? 'resta' : 'restam'} ${num(left)}` : 'lote terminado'].filter(Boolean).join(' · ')}</small></span></button>${p.status === 'Em transito' ? `<button type="button" class="pill" data-act="receive" ${d} data-sub="${p.id}">Recebi</button>` : ''}</div>`).join('') + (c.adjustments || []).map(a => `<div class="cell"><span>${esc(a.reason)} · ${showDay(a.date)}</span><b>${a.delta > 0 ? '+' : '−'}${num(Math.abs(a.delta))}</b></div>`).join('') + nav('adjust', 'Acertar contagem do estoque', '', d))
    + (sm.length ? group('Fumadas', sm.map(x => smokeRow(c, x, false)).join('')) : '')
    + group('Características', (opt('Vitola', [c.vitolaFormat, c.length && `${c.length} mm`, c.ringGauge && `ring ${c.ringGauge}`].filter(Boolean).join(' · ')) + opt('Capa', c.wrapper) + opt('Capote', c.binder) + opt('Miolo', c.filler) + opt('Tempo médio', avgMinutes(c) ? `${avgMinutes(c)} min` : '') + opt('Sabores', c.flavors) + opt('Com álcool', c.pairingAlcoholic) + opt('Sem álcool', c.pairingNonAlcoholic) + opt('Comentários', c.comments)) || '<p class="pad">Nada informado ainda.</p>')
    + group('Valores', cell('Investido', money(invested(c))) + (gap(c) ? cell('Fora das compras', signed(gap(c))) : '') + cell('Fumado', money(smokedValue(c))) + cell('Em estoque', money(stockValue(c))) + cell('Custo-benefício', benefit(c)))
    + group('', nav('edit', 'Editar características', '', d) + nav('duplicate', 'Duplicar', '', d) + (c.archived ? '' : `<button type="button" class="cell nav" data-act="archive" ${d}><span>Arquivar</span></button>`) + `<button type="button" class="cell nav red" data-act="remove" ${d}><span>Excluir com todo o histórico</span></button>`, 'Arquivar tira o charuto da coleção, mas mantém fumadas e gastos nos indicadores.');
}

/* ---------- foto ---------- */
function shrink(src, max = 1000) {
  return new Promise((ok, no) => {
    const i = new Image(); i.onerror = () => no(Object.assign(new Error(), { userMessage: 'Não foi possível abrir esta foto.' }));
    i.onload = () => { const k = Math.min(1, max / Math.max(i.width, i.height)), v = document.createElement('canvas'); v.width = Math.round(i.width * k); v.height = Math.round(i.height * k); const x = v.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, v.width, v.height); x.drawImage(i, 0, 0, v.width, v.height); ok(v.toDataURL('image/jpeg', .8)) };
    i.src = src;
  });
}

/* ---------- formulários ---------- */
function cigarForm(c, base = {}, wishId) {
  const v = c || base; let photo = v.photo || '', loading = null;
  const rated = c && smokesOf(c).some(s => +s.rating > 0);
  sheet({
    title: c ? 'Editar charuto' : 'Novo charuto',
    body: `<label class="photoPick"><input type="file" accept="image/*" hidden><img alt="" ${photoOk(photo) ? `src="${esc(photo)}"` : 'hidden'}><span>${icon('cigar')} ${photo ? 'Trocar foto' : 'Adicionar foto'}</span></label>`
      + group('', field('name', 'Nome', v.name, 'required placeholder="Obrigatório" autocomplete="off"'))
      + (c ? '' : group('Compra', field('quantity', 'Quantidade', 1, `${INT} min="1" required`) + field('unitPrice', 'Preço por unidade', v.unitPrice || '', `${DEC} required placeholder="0,00"`) + pick('supplierId', 'Loja', v.supplierId || '', supplierOpts()) + field('date', 'Data', today(), 'type="date" required') + toggle('transit', 'Ainda está a caminho', false)))
      + `<details ${c ? 'open' : ''}><summary>Mais detalhes</summary>`
      + group('Charuto', field('manufacturer', 'Fabricante', v.manufacturer) + field('origin', 'País', v.origin) + pick('strength', 'Força', v.strength || 'Media', ['Leve', 'Media', 'Forte']) + field('vitolaFormat', 'Vitola', v.vitolaFormat, 'placeholder="Robusto"') + field('length', 'Comprimento (mm)', v.length, DEC) + field('ringGauge', 'Ring gauge', v.ringGauge, DEC) + field('avgSmokeMinutes', 'Tempo estimado (min)', v.avgSmokeMinutes, DEC))
      + group('Composição', field('wrapper', 'Capa', v.wrapper) + field('binder', 'Capote', v.binder) + field('filler', 'Miolo', v.filler))
      + group('Notas', area('flavors', 'Sabores', v.flavors, 'Cedro, café, couro') + area('pairingAlcoholic', 'Harmonização com álcool', v.pairingAlcoholic, 'Rum, uísque') + area('pairingNonAlcoholic', 'Harmonização sem álcool', v.pairingNonAlcoholic, 'Café, chocolate') + (rated ? '' : field('rating', `Nota inicial (0 a ${settings.scoreScale})`, c?.rating ?? '', `${DEC} max="${settings.scoreScale}"`)) + area('comments', 'Comentários', v.comments)) + '</details>',
    mount: f => {
      $('input[type=file]', f).onchange = e => {
        const file = e.target.files[0]; if (!file) return; const url = URL.createObjectURL(file);
        loading = shrink(url).then(p => { photo = p; const i = $('.photoPick img', f); i.src = p; i.hidden = false }).catch(fail).finally(() => URL.revokeObjectURL(url));
      };
    },
    onSave: async x => {
      await loading; const { quantity, unitPrice, supplierId, date, transit, ...info } = x; info.name = info.name.trim(); if (!info.name) stop('Informe o nome.');
      if ('rating' in info) info.rating = info.rating ? +info.rating : null;
      if (c) return void await commit({ ...cigars.find(z => z.id === c.id), ...info, photo }, 'Charuto atualizado');
      await commit({ ...info, photo, id: uid(), createdAt: new Date().toISOString(), smokeHistory: [], adjustments: [], purchases: [{ id: uid(), date, supplierId, quantity: +quantity, unitPrice: +unitPrice, status: transit ? 'Em transito' : 'Disponivel', receivedDate: transit ? '' : date }] }, 'Charuto cadastrado');
      if (wishId) { wishes = wishes.filter(w => w.id !== wishId); save(KEY.wishes, wishes) }
      return () => { if (wishId) closeSheets(); render() };
    }
  });
}
function lotForm(c, p) {
  const v = p || { date: today(), quantity: 1, unitPrice: lastPrice(c), supplierId: c.supplierId, status: 'Disponivel' };
  sheet({
    title: p ? 'Editar compra' : 'Nova compra', body: `<p class="sub">${esc(c.name)}</p>` + group('', field('quantity', 'Quantidade', v.quantity, `${INT} min="1" required`) + field('unitPrice', 'Preço por unidade', v.unitPrice, `${DEC} required`) + pick('supplierId', 'Loja', v.supplierId || '', supplierOpts()) + field('date', 'Data', v.date, 'type="date" required') + toggle('transit', 'Ainda está a caminho', v.status === 'Em transito')) + (p ? group('', `<button type="button" class="cell nav red" data-act="removeLot" data-id="${c.id}" data-sub="${p.id}"><span>Excluir compra</span></button>`) : ''),
    onSave: async x => {
      const now = cigars.find(z => z.id === c.id), lot = { ...(p || { id: uid() }), date: x.date, supplierId: x.supplierId, quantity: +x.quantity, unitPrice: +x.unitPrice, status: x.transit ? 'Em transito' : 'Disponivel' };
      lot.receivedDate = x.transit ? '' : p?.receivedDate || (p?.status === 'Em transito' ? today() : x.date);
      const next = { ...now, archived: p ? now.archived : false, purchases: p ? lotsOf(now).map(z => z.id === p.id ? lot : z) : [...lotsOf(now), lot] };
      if (p && stock(next).available < Math.min(0, stock(now).available)) stop('Você já fumou mais unidades do que essa compra deixaria em casa.');
      /* Corrigir o preço do lote corrige também o custo das fumadas dele. */
      if (p && +p.unitPrice !== lot.unitPrice) next.smokeHistory = smokesOf(now).map(s => s.lotId === p.id || (!s.lotId && +s.cost === +p.unitPrice) ? { ...s, cost: lot.unitPrice } : s);
      await commit(next, p ? 'Compra atualizada' : 'Compra registrada');
    }
  });
}
function adjustForm(c) {
  const have = stock(c).available;
  sheet({
    title: 'Acertar estoque', body: group('', field('count', 'Quantos há em casa', have, `${INT} min="0" required`) + pick('reason', 'Motivo', 'Contagem corrigida', ['Contagem corrigida', 'Dei de presente', 'Ganhei', 'Perda ou dano'])), onSave: async x => {
      const now = cigars.find(z => z.id === c.id), delta = +x.count - stock(now).available; if (!delta) return;
      await commit({ ...now, adjustments: [...(now.adjustments || []), { id: uid(), date: today(), delta, reason: x.reason }] }, 'Estoque acertado');
    }
  });
}
const RATE = ['Toque nas estrelas para avaliar', 'Ruim, não repetiria', 'Regular, abaixo do esperado', 'Bom, fumaria de novo', 'Muito bom, compraria de novo', 'Excelente, sempre no humidor'];
function smokeForm(c, s, preset = {}) {
  const v = s || { date: today(), ...preset }, can = stock(c).available > 0, known = splitFlavors(v.flavors), five = settings.scoreScale === 5; let rating = +v.rating || 0;
  sheet({
    title: s ? 'Editar fumada' : 'Registrar fumada',
    body: `<div class="who">${thumb(c)}<b>${esc(c.name)}</b></div>`
      + (five ? `<div class="stars">${[1, 2, 3, 4, 5].map(n => `<button type="button" data-star="${n}" aria-label="${n} ${n === 1 ? 'estrela' : 'estrelas'}"><i>★</i></button>`).join('')}<p aria-live="polite"></p><small>Toque de novo na mesma estrela para meio ponto.</small></div>` : group('', field('rating', 'Nota (0 a 100)', rating || '', `${DEC} max="100"`)))
      + `<section class="group"><h3>Sabores</h3><div class="chips">${FLAVORS.map(f => `<label><input type="checkbox" name="chip" value="${f}" ${known.includes(f) ? 'checked' : ''}><span>${f}</span></label>`).join('')}</div></section>`
      + group('', field('other', 'Outros sabores', known.filter(f => !FLAVORS.includes(f)).join(', ')) + field('minutes', 'Tempo (min)', v.minutes || '', `${INT} min="1"`) + field('date', 'Data', v.date, `type="date" required max="${today()}"`) + area('comments', 'Comentários', v.comments, 'Construção, queima, evolução'))
      + group('', toggle('deduct', 'Descontar do estoque', s ? !s.retroactive : can) + cell('Custo', money(s ? s.cost : nextCost(c))), 'Desligue se esse charuto não saiu do estoque registrado aqui.')
      + (s ? group('', `<button type="button" class="cell nav red" data-act="removeSmoke" data-id="${c.id}" data-sub="${s.id}"><span>Excluir fumada</span></button>`) : ''),
    mount: f => {
      if (!five) return;
      const paint = () => { f.querySelectorAll('[data-star]').forEach(b => b.style.setProperty('--f', `${Math.min(1, Math.max(0, rating - b.dataset.star + 1)) * 100}%`)); $('.stars p', f).textContent = rating ? `${num(rating)} · ${RATE[Math.max(1, Math.min(5, Math.floor(rating + .5)))]}` : RATE[0] };
      $('.stars', f).onclick = e => { const n = +e.target.closest('[data-star]')?.dataset.star; if (!n) return; rating = rating === n ? n - .5 : n === 1 && rating === .5 ? 0 : n; paint() }; paint();
    },
    onSave: async (x, f) => {
      const now = cigars.find(z => z.id === c.id), chips = [...f.querySelectorAll('[name=chip]:checked')].map(i => i.value), lot = nextLot(now), hist = smokesOf(now);
      const rec = { ...(s || { id: uid(), cost: nextCost(now), lotId: x.deduct ? lot?.id : undefined }), date: x.date, rating: five ? rating || null : +x.rating || null, minutes: +x.minutes || null, flavors: [...chips, ...splitFlavors(x.other).filter(o => !chips.includes(o))].join(', '), comments: x.comments.trim(), retroactive: !x.deduct };
      const next = { ...now, smokeHistory: s ? hist.map(z => z.id === s.id ? rec : z) : [...hist, rec] };
      if (x.deduct && (!s || s.retroactive) && stock(next).available < 0) stop('Não há unidade em casa para descontar.');
      await commit(next, s ? 'Fumada atualizada' : 'Fumada registrada');
      if (!s && timer?.cigarId === c.id && preset.timed) { setTimer(null); render() }
      return s ? null : () => { $('dialog[data-detail]')?.close() };
    }
  });
}
const setTimer = t => { timer = t; t ? save(KEY.timer, t) : localStorage.removeItem(KEY.timer) };
function tick() { const el = $('[data-clock]'); if (!el || !timer) return; const s = Math.max(0, Math.floor((Date.now() - timer.start) / 1000)); el.textContent = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(n => String(n).padStart(2, '0')).join(':') }
setInterval(tick, 1000);

/* ---------- listas dos ajustes ---------- */
function listSheet(title, html, name) { const old = $(`dialog[data-list=${name}]`); if (old) return void ($('.sheetBody', old).innerHTML = html); sheet({ title, body: html, mount: (f, d) => d.dataset.list = name }) }
function stores() {
  const rows = suppliers.slice().sort((a, b) => a.name.localeCompare(b.name)).map(s => {
    const ls = allLots().filter(x => x.p.supplierId === s.id), q = sum(ls, x => x.p.quantity), t = sum(ls, x => x.p.quantity * x.p.unitPrice), rs = [...new Set(ls.map(x => x.c))].map(avgRating).filter(Boolean), r = rs.length ? sum(rs, x => x) / rs.length : 0;
    return { s, q, t, r };
  }).sort((a, b) => b.r - a.r || b.t - a.t);
  listSheet('Lojas', '<button type="button" class="cta" data-act="editStore">Nova loja</button>' + (rows.length ? group('Ordenadas pela nota dos charutos', rows.map(({ s, q, t, r }) => `<button type="button" class="smoke" data-act="editStore" data-id="${s.id}"><span class="txt"><b>${esc(s.name)}</b><small>${esc([label(s.type), s.location].filter(Boolean).join(' · '))}</small><small>${q ? `${plural(q, 'unidade', 'unidades')} · ${money(t)} · média ${money(t / q)}` : 'Nenhuma compra'}</small></span><strong>${r ? '★ ' + showRating(r) : ''}</strong></button>`).join('')) : empty('Nenhuma loja', 'Cadastre onde você compra para comparar preço e nota.')), 'stores');
}
function storeForm(s) {
  const v = s || {};
  sheet({
    title: s ? 'Editar loja' : 'Nova loja', body: group('', field('name', 'Nome', v.name, 'required') + pick('type', 'Tipo', v.type || 'Loja fisica', ['A definir', 'Grupo de WhatsApp', 'Loja fisica', 'E-commerce', 'Vendedor particular', 'Outro']) + field('location', 'Cidade / UF', v.location) + field('url', 'Site', v.url, 'inputmode="url" autocapitalize="off"') + field('contact', 'Contato', v.contact, 'inputmode="tel"') + area('notes', 'Observações', v.notes)) + (/^https?:\/\//i.test(v.url || '') ? `<a class="link" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">Abrir site</a>` : '') + (s ? group('', `<button type="button" class="cell nav red" data-act="removeStore" data-id="${s.id}"><span>Excluir loja</span></button>`) : ''),
    onSave: async x => { x = { ...v, ...x, name: x.name.trim(), id: s?.id || uid() }; if (!x.name) stop('Informe o nome.'); suppliers = s ? suppliers.map(z => z.id === s.id ? x : z) : [...suppliers, x]; save(KEY.suppliers, suppliers); render(); return stores }
  });
}
function wishList() { listSheet('Lista de desejos', '<button type="button" class="cta" data-act="editWish">Adicionar desejo</button>' + (wishes.length ? group('', wishes.map(w => `<div class="row"><button type="button" class="main" data-act="editWish" data-id="${w.id}"><span class="txt"><b>${esc(w.name)}</b><small>${esc([w.price && `até ${money(w.price)}`, w.notes].filter(Boolean).join(' · '))}</small></span></button><button type="button" class="pill" data-act="boughtWish" data-id="${w.id}">Comprei</button></div>`).join('')) : empty('Lista vazia', 'Anote aqui os charutos que quer provar.')), 'wishes') }
function wishForm(w) {
  const v = w || {};
  sheet({ title: w ? 'Editar desejo' : 'Novo desejo', body: group('', field('name', 'Nome', v.name, 'required') + field('price', 'Pagar até', v.price || '', DEC) + area('notes', 'Observações', v.notes, 'Quem indicou, onde encontrar')) + (w ? group('', `<button type="button" class="cell nav red" data-act="removeWish" data-id="${w.id}"><span>Excluir desejo</span></button>`) : ''), onSave: async x => { x = { ...v, ...x, price: +x.price || null, id: w?.id || uid() }; wishes = w ? wishes.map(z => z.id === w.id ? x : z) : [x, ...wishes]; save(KEY.wishes, wishes); render(); return wishList } });
}
function readingList() {
  listSheet('Umidade e temperatura', '<button type="button" class="cta" data-act="newReading">Registrar medição</button>'
    + group('Faixa ideal', [['humMin', 'Umidade mínima (%)'], ['humMax', 'Umidade máxima (%)'], ['tempMin', 'Temperatura mínima (°C)'], ['tempMax', 'Temperatura máxima (°C)']].map(([k, t]) => `<label class="field"><span>${t}</span><input data-set="${k}" ${DEC} value="${settings[k]}"></label>`).join(''), 'Fora dessa faixa, o Início mostra um alerta.')
    + (readings.length ? group('Medições', readings.slice(0, 60).map(r => `<div class="row"><div class="main"><span class="txt"><b>${readingText(r)}</b><small>${showDay(r.date)}${readingAlert(r) ? ' · fora da faixa' : ''}</small></span></div><button type="button" class="pill red" data-act="removeReading" data-id="${r.id}">Excluir</button></div>`).join('')) : ''), 'readings');
}
function readingForm() {
  sheet({ title: 'Nova medição', body: group('', field('humidity', 'Umidade (%)', '', `${DEC} max="100"`) + field('temp', 'Temperatura (°C)', '', DEC) + field('date', 'Data', today(), 'type="date" required')), onSave: async x => { if (!x.humidity && !x.temp) stop('Informe a umidade ou a temperatura.'); readings = [{ id: uid(), date: x.date, humidity: x.humidity ? +x.humidity : null, temp: x.temp ? +x.temp : null }, ...readings].sort((a, b) => b.date.localeCompare(a.date)); save(KEY.readings, readings); render(); return readingList } });
}
function gapList() {
  const l = cigars.filter(gap).sort((a, b) => Math.abs(gap(b)) - Math.abs(gap(a)));
  listSheet('Fora das compras', (fixable().length ? '<button type="button" class="cta" data-act="fixGaps">Registrar como comprados</button><p class="foot">Aumenta a quantidade nas compras pelo preço já registrado. A quantidade em estoque não muda.</p>' : '') + '<p class="sub">Para corrigir um por vez, abra o charuto e corrija a quantidade em Compras. Depois, ligue "Descontar do estoque" na fumada ou acerte a contagem.</p>' + group('', l.map(c => `<button type="button" class="smoke" data-act="detail" data-id="${c.id}"><span class="txt"><b>${esc(c.name)}</b><small>${gapWhy(c)}</small></span><strong>${signed(gap(c))}</strong></button>`).join('') || '<p class="pad">Tudo confere.</p>'), 'gaps');
}
function filterSheet() {
  const origins = {}; cigars.forEach(c => c.origin && (origins[plain(c.origin)] ??= c.origin));
  sheet({ title: 'Filtros', saveText: 'Aplicar', body: group('', pick('sort', 'Ordenar por', ui.sort, [['name', 'Nome'], ['rating', 'Maior nota'], ['quantity', 'Maior estoque'], ['priceAsc', 'Menor preço'], ['priceDesc', 'Maior preço']])) + group('', pick('origin', 'Origem', ui.origin, [['', 'Todas'], ...Object.entries(origins)]) + pick('strength', 'Força', ui.strength, [['', 'Todas'], 'Leve', 'Media', 'Forte']) + pick('benefit', 'Custo-benefício', ui.benefit, [['', 'Todos'], 'Excelente', 'Muito bom', 'Bom', 'Regular', 'Ruim', 'Sem avaliação']) + toggle('archived', 'Ver arquivados', ui.archived)), onSave: async x => { Object.assign(ui, x, { archived: !!x.archived }); render() } });
}

/* ---------- backup ---------- */
async function shareJson(data, name) {
  const file = new File([JSON.stringify(data)], name, { type: 'application/json' });
  if (navigator.maxTouchPoints && navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); return true } catch (e) { if (e.name === 'AbortError') return false } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 6e4); return true;
}
async function backup() {
  const ok = await shareJson({ app: 'MAB Humidor', version: VERSION, exportedAt: new Date().toISOString(), settings, suppliers, cigars, readings, wishes, smokes: load('mab-smokes', []) }, `mab-humidor-backup-${today()}.json`);
  if (ok) { localStorage.setItem(KEY.backup, new Date().toISOString()); render(); toast('Backup gerado') }
}
async function restore(file) {
  let data; try { data = JSON.parse(await file.text()) } catch { stop('Este arquivo não é um backup válido.') }
  if (!Array.isArray(data?.cigars) || data.cigars.some(c => !c || typeof c.id !== 'string' || typeof c.name !== 'string' || (c.purchases && !Array.isArray(c.purchases)) || (c.smokeHistory && !Array.isArray(c.smokeHistory)))) stop('Este arquivo não é um backup válido.');
  if (!confirm(`Substituir os dados atuais por este backup, com ${plural(data.cigars.length, 'charuto', 'charutos')}?`)) return;
  const st = { ...DEFAULTS, ...(data.settings || settings) }, up = upgrade(data.cigars, st, Array.isArray(data.suppliers) ? data.suppliers : suppliers);
  await write(s => { s.clear(); up.list.forEach(c => s.put(c)) });
  cigars = up.list; suppliers = up.sups; settings = st; if (Array.isArray(data.readings)) readings = data.readings; if (Array.isArray(data.wishes)) wishes = data.wishes;
  save(KEY.suppliers, suppliers); save(KEY.settings, settings); save(KEY.readings, readings); save(KEY.wishes, wishes); if (Array.isArray(data.smokes)) save('mab-smokes', data.smokes); setTimer(null);
  render(); toast('Backup importado');
}

/* ---------- ações ---------- */
const byId = e => cigars.find(c => c.id === e.dataset.id);
const receive = (c, ids) => commit({ ...c, purchases: lotsOf(c).map(p => p.status === 'Em transito' && (!ids || ids.includes(p.id)) ? { ...p, status: 'Disponivel', receivedDate: today() } : p) }, 'Recebido no humidor');
const ACT = {
  seg: e => { ui[e.dataset.key] = e.dataset.value; render() }, new: () => cigarForm(), filters: filterSheet, clearFilters: () => { Object.assign(ui, { q: '', seg: 'all', origin: '', strength: '', benefit: '', archived: false }); render() },
  detail: e => { const c = byId(e); sheet({ title: 'Charuto', body: detailBody(c), mount: (f, d) => d.dataset.detail = c.id }) },
  light: e => { const c = byId(e); if (timer && cigars.some(x => x.id === timer.cigarId) && !confirm('Já há um charuto aceso. Trocar por este?')) return; setTimer({ cigarId: c.id, start: Date.now() }); closeSheets(); ui.tab = 'home'; render(); scrollTo(0, 0) },
  finish: () => { const c = cigars.find(x => x.id === timer?.cigarId); if (c) smokeForm(c, null, { timed: true, date: isoDay(new Date(timer.start)), minutes: Math.max(1, Math.round((Date.now() - timer.start) / 6e4)) }) },
  cancelTimer: () => { const t = timer; setTimer(null); render(); toast('Cronômetro cancelado', async () => { setTimer(t); render() }) },
  smoke: e => smokeForm(byId(e)), editSmoke: e => { const c = byId(e); smokeForm(c, smokesOf(c).find(s => s.id === e.dataset.sub)) },
  removeSmoke: async e => { const c = byId(e); await commit({ ...c, smokeHistory: smokesOf(c).filter(s => s.id !== e.dataset.sub) }); e.closest('dialog').close(); toast('Fumada excluída', async () => commit(c)) },
  pickSmoke: () => { const l = active().sort((a, b) => stock(b).available - stock(a).available || a.name.localeCompare(b.name)); listSheet('Qual charuto?', l.length ? group('', l.map(c => `<button type="button" class="smoke" data-act="picked" data-id="${c.id}">${thumb(c)}<span class="txt"><b>${esc(c.name)}</b><small>${num(Math.max(0, stock(c).available))} em casa</small></span></button>`).join('')) : empty('Humidor vazio', 'Cadastre um charuto primeiro.'), 'pick') },
  picked: e => { const c = byId(e); e.closest('dialog').close(); smokeForm(c) },
  buy: e => lotForm(byId(e)), editLot: e => { const c = byId(e); lotForm(c, lotsOf(c).find(p => p.id === e.dataset.sub)) },
  removeLot: async e => { const c = byId(e), next = { ...c, purchases: lotsOf(c).filter(p => p.id !== e.dataset.sub) }; if (stock(next).available < Math.min(0, stock(c).available)) stop('Já há fumadas dessa compra. Exclua as fumadas antes.'); await commit(next); e.closest('dialog').close(); toast('Compra excluída', async () => commit(c)) },
  receive: e => receive(byId(e), [e.dataset.sub]), receiveAll: e => receive(byId(e)), adjust: e => adjustForm(byId(e)),
  edit: e => cigarForm(byId(e)), duplicate: e => { const { id, rating, comments, ...c } = byId(e); closeSheets(); cigarForm(null, { ...c, name: `${c.name} (cópia)` }) },
  archive: async e => { const c = byId(e); closeSheets(); await commit({ ...c, archived: true }, 'Charuto arquivado') }, restore: e => commit({ ...byId(e), archived: false }, 'De volta à coleção'),
  remove: async e => { const c = byId(e); if (!confirm(`Excluir "${c.name}" com ${plural(lotsOf(c).length, 'compra', 'compras')} e ${plural(smokesOf(c).length, 'fumada', 'fumadas')}? Os totais vão mudar.`)) return; await write(s => s.delete(c.id)); cigars = cigars.filter(x => x.id !== c.id); if (timer?.cigarId === c.id) setTimer(null); closeSheets(); render(); toast('Charuto excluído', async () => commit(c)) },
  fixGaps: async () => {
    const pairs = fixable(), old = pairs.map(p => p[0]), done = pairs.map(p => sync(p[1])), diff = sum(done, invested) - sum(old, invested);
    if (!pairs.length || !confirm(`Registrar ${money(diff)} em compras de ${plural(pairs.length, 'charuto', 'charutos')}? O estoque não muda.`)) return;
    const put = async list => { await write(s => list.forEach(c => s.put(c))); cigars = cigars.map(c => list.find(x => x.id === c.id) || c); render() };
    await put(done); toast('Compras registradas', () => put(old));
  },
  gaps: gapList, stores, editStore: e => storeForm(suppliers.find(s => s.id === e.dataset.id)),
  removeStore: async e => { const id = e.dataset.id; if (cigars.some(c => c.supplierId === id || lotsOf(c).some(p => p.supplierId === id))) stop('Esta loja tem compras registradas e não pode ser excluída.'); if (!confirm('Excluir esta loja?')) return; suppliers = suppliers.filter(s => s.id !== id); save(KEY.suppliers, suppliers); e.closest('dialog').close(); render(); stores() },
  wishes: wishList, editWish: e => wishForm(wishes.find(w => w.id === e.dataset.id)), boughtWish: e => { const w = wishes.find(x => x.id === e.dataset.id); cigarForm(null, { name: w.name, unitPrice: w.price, comments: w.notes }, w.id) },
  removeWish: e => { wishes = wishes.filter(w => w.id !== e.dataset.id); save(KEY.wishes, wishes); e.closest('dialog').close(); render(); wishList() },
  readings: readingList, newReading: readingForm, removeReading: e => { readings = readings.filter(r => r.id !== e.dataset.id); save(KEY.readings, readings); render(); readingList() },
  backup, import: () => $('#importFile').click(),
  shrink: async () => { const big = cigars.filter(c => photoOk(c.photo) && c.photo.length > 4e5); if (!big.length) return toast('As fotos já estão leves'); toast('Reduzindo fotos…'); const done = []; for (const c of big) { const p = await shrink(c.photo).catch(() => null); if (p && p.length < c.photo.length) done.push({ ...c, photo: p }) } await write(s => done.forEach(c => s.put(c))); cigars = cigars.map(c => done.find(d => d.id === c.id) || c); render(); toast(`${plural(done.length, 'foto reduzida', 'fotos reduzidas')}`) },
  safety: async () => { const all = await readAll(SAFETY_DB), m = all.find(x => x.id === '__meta'); if (!m) return toast('Não há cópia anterior neste aparelho'); await shareJson({ app: 'MAB Humidor', version: '1.6.0', exportedAt: m.exportedAt, settings: m.settings || undefined, suppliers: m.suppliers, cigars: all.filter(x => x.id !== '__meta') }, 'mab-humidor-antes-da-2.0.json') }
};
document.addEventListener('click', async e => { const b = e.target.closest('[data-act]'); if (!b || b.disabled) return; try { await ACT[b.dataset.act]?.(b) } catch (err) { fail(err) } });
document.addEventListener('input', e => { if (e.target.id === 'q') { ui[ui.tab === 'diary' ? 'dq' : 'q'] = e.target.value; render() } if (e.target.dataset.set === 'goodThreshold') $('#thr').textContent = Math.round(e.target.value * 100) + '%' });
document.addEventListener('change', async e => {
  const k = e.target.dataset?.set; if (!k) return;
  try {
    const v = +e.target.value; if (e.target.value === '' || !Number.isFinite(v) || (k === 'referencePrice' && v <= 0)) { e.target.value = settings[k]; return }
    if (k === 'scoreScale' && v !== settings.scoreScale) { const next = scaleRatings(cigars, v / settings.scoreScale); await write(s => next.forEach(c => s.put(c))); cigars = next }
    settings = { ...settings, [k]: v }; save(KEY.settings, settings); render(); if (k === 'scoreScale') toast('Notas convertidas para a nova escala');
  } catch (err) { fail(err) }
});
$('#importFile').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) try { await restore(f) } catch (err) { fail(err) } };
document.querySelectorAll('.tabbar button').forEach(b => { b.innerHTML = icon(b.dataset.icon) + b.innerHTML; b.onclick = () => { ui.tab = b.dataset.tab; render(); scrollTo(0, 0) } });
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('service-worker.js?v=2.0.2', { updateViaCache: 'none' }).then(r => r.update()).catch(() => { }));
boot().catch(e => { console.error(e); $('#view').innerHTML = '<div class="empty"><b>Não foi possível abrir seus dados</b><p>Nada foi apagado. Feche e abra o app novamente.</p></div>' });
