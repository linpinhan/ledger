'use strict';
const KEY = 'dad-ledger-v1';
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nt = n => Math.round(n).toLocaleString('zh-TW');
const dec = n => n.toLocaleString('zh-TW', { maximumFractionDigits: 2 });
const num = s => { const t = String(s).replace(/[,\s]/g, ''); return /^\d*\.?\d+$|^\d+\.$/.test(t) ? Number(t) : NaN; };
const pad = n => String(n).padStart(2, '0');
// 用手機當地時間；toISOString 是 UTC，台灣早上 8 點前會變成前一天
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
const cls = n => Math.round(n * 100) > 0 ? 'up' : Math.round(n * 100) < 0 ? 'down' : '';
const signed = (n, f = nt) => (cls(n) === 'up' ? '▲ ' : cls(n) === 'down' ? '▼ ' : '') + f(Math.abs(n));

const ACCTS = [1, 2, 3, 4]; // 股票帳戶編號
// 支出類別，顏色在 index.html 的 .k-xxx；以前沒有類別的支出當作一般支出
const KINDS = { card: '卡費', mgmt: '管理費', normal: '一般支出', insure: '保費' };
const kindOf = e => e.kind || 'normal';
const defaultNames = () => ACCTS.map(i => `帳戶 ${i}`);
const empty = () => ({ acct: 1, acctNames: defaultNames(), entries: [], stocks: [], trades: [], history: [], discount: 6, lastBackup: null, nextId: 1, feeRule: 6 });

// 檢查資料格式，讀取與還原備份共用；不合格就丟錯
function validate(d) {
  const bad = () => { throw new Error('備份檔格式不正確'); };
  const isN = x => typeof x === 'number' && Number.isFinite(x) && x >= 0;
  const isD = x => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x);
  const isS = x => typeof x === 'string';
  const isId = x => Number.isInteger(x) && x > 0;
  if (!d || ![d.entries, d.stocks, d.trades].every(Array.isArray)) bad();
  d.entries.forEach(e => { if (!(isId(e.id) && isD(e.date) && isN(e.amount) && ['out', 'in'].includes(e.type) && isS(e.cat) && isS(e.note) && (e.kind === undefined || Object.hasOwn(KINDS, e.kind)))) bad(); });
  d.stocks.forEach(s => { if (!(isId(s.id) && isS(s.name) && isS(s.code) && isN(s.price) && isD(s.priceDate) && (s.prev === null || isN(s.prev)) && (s.closeDate === undefined || isD(s.closeDate)) && [undefined, 'close', 'manual', 'trade'].includes(s.src))) bad(); });
  d.stocks.forEach(s => { if (s.acct === undefined) s.acct = 1; if (!ACCTS.includes(s.acct)) bad(); }); // 舊資料沒有帳戶，歸到第一個
  const names = d.acctNames;
  // 舊資料的手續費是用沒打折估的，一次換算成 6 折；和估算值不同的代表自己改過，保留
  if (d.feeRule !== 6) {
    d.trades.forEach(t => { if (t.fee === Calc.estimateFee(t.price, t.shares, 10)) t.fee = Calc.estimateFee(t.price, t.shares, 6); });
    d.discount = 6;
  }
  const ids = new Set(d.stocks.map(s => s.id));
  d.trades.forEach(t => { if (!(isId(t.id) && ids.has(t.stockId) && isD(t.date) && ['buy', 'sell'].includes(t.side) && isN(t.price) && isId(t.shares) && isN(t.fee) && isN(t.tax))) bad(); });
  if (d.history === undefined) d.history = []; // 舊資料沒有每日總值
  const isZ = x => typeof x === 'number' && Number.isFinite(x);
  const isHeld = h => h === undefined || (h && typeof h === 'object' && Object.values(h).every(v => Array.isArray(v) && v.length === 2 && v.every(isN)));
  if (!Array.isArray(d.history)) bad();
  d.history.forEach(h => { if (!(h && ACCTS.includes(h.acct) && isD(h.date) && isN(h.value) && (h.gain === null || isZ(h.gain)) && isZ(h.flow) && isHeld(h.held))) bad(); });
  const maxId = [...d.entries, ...d.stocks, ...d.trades].reduce((m, x) => Math.max(m, x.id), 0);
  return {
    acct: ACCTS.includes(d.acct) ? d.acct : 1,
    acctNames: Array.isArray(names) && names.length === ACCTS.length && names.every(x => isS(x) && x.trim()) ? names : defaultNames(),
    entries: d.entries, stocks: d.stocks, trades: d.trades, history: d.history,
    discount: isN(d.discount) && d.discount > 0 && d.discount <= 10 ? d.discount : 6,
    lastBackup: isD(d.lastBackup) ? d.lastBackup : null, nextId: maxId + 1, feeRule: 6
  };
}

let db = empty(), tab = 'money', day = today(), seenToday = day, form = null, catOpen = false;

function load() {
  const raw = localStorage.getItem(KEY);
  if (!raw) return;
  try { db = validate(JSON.parse(raw)); }
  catch { localStorage.setItem(`${KEY}-broken-${Date.now()}`, raw); setTimeout(() => toast('舊資料讀取失敗，已另外保留一份'), 0); }
}

// 先改副本，成功寫入才換上，避免畫面和實際存的不一樣
function commit(change) {
  const next = structuredClone(db);
  change(next);
  recordDays(next);
  try { localStorage.setItem(KEY, JSON.stringify(next)); }
  catch { toast('存檔失敗，手機空間可能不足'); return false; }
  db = next;
  render();
  return true;
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2800);
}

const stockOf = id => db.stocks.find(s => s.id === id);
const tradesOf = (id, d = db) => d.trades.filter(t => t.stockId === id);
// 價格只是買賣時填的成交價，不是現價（舊資料沒有 src，用同日同價的買賣紀錄判斷）
const noQuote = (s, d = db) => s.src === 'trade' || (s.src === undefined && tradesOf(s.id, d).some(t => t.date === s.priceDate && t.price === s.price));
function sumOf(s) {
  const r = Calc.summarize(tradesOf(s.id), s.price, s.code, db.discount);
  return noQuote(s) ? { ...r, value: r.cost, unrealized: 0, pct: 0 } : r; // 還沒有現價就先不算賺賠
}

/* ---------- 每日收盤總值 ---------- */
const markets = { listed: '', otc: '' }; // 兩邊收盤價各更新到哪一天
// 記下最近一個收盤日各帳戶的總值。那天還是最新時會跟著修正，換到下一個收盤日後就不再變動
function recordDays(n) {
  const date = [...n.stocks.filter(s => s.src === 'close').map(s => s.priceDate), ...n.history.map(h => h.date)].sort().at(-1);
  if (!date) return;
  const allOut = markets.listed >= date && markets.otc >= date; // 兩邊都公布了還沒有價格，就是當天沒成交或要自己輸入的
  for (const acct of ACCTS) {
    const held = {}, price = {};
    let ready = true;
    for (const s of n.stocks.filter(x => x.acct === acct)) {
      const r = Calc.summarize(tradesOf(s.id, n).filter(t => t.date <= date), s.price, s.code), none = noQuote(s, n);
      price[s.id] = none && r.shares ? r.cost / r.shares : s.price;
      if (!r.shares) continue;
      held[s.id] = [r.shares, price[s.id]];
      if (!(s.src === 'close' && s.priceDate === date) && !(allOut && (none || s.priceDate <= date))) ready = false;
    }
    if (!ready) continue; // 有股票還沒拿到當天收盤價，先不記，免得新舊混在一起
    const mine = n.history.filter(h => h.acct === acct && h.date < date), prev = mine.at(-1);
    n.history = n.history.filter(h => !(h.acct === acct && h.date === date));
    if (!Object.keys(held).length && !(prev && prev.value)) continue;
    const value = Object.values(held).reduce((a, [k, p]) => a + k * p, 0);
    // 總值變動拆成兩部分：gain 是股價漲跌，flow 是買賣（或事後補登、刪除）造成的增減
    let gain = null, flow = 0;
    if (prev && prev.held) {
      for (const id of new Set([...Object.keys(prev.held), ...Object.keys(held)])) {
        const [k0, p0] = prev.held[id] || [0, 0], k1 = (held[id] || [0])[0], p1 = price[id] ?? p0;
        const moved = tradesOf(Number(id), n).filter(t => t.date > prev.date && t.date <= date);
        const sum = f => moved.reduce((a, t) => a + (t.side === 'buy' ? 1 : -1) * f(t), 0);
        flow += sum(t => t.price * t.shares) + (k1 - k0 - sum(t => t.shares)) * p1;
      }
      gain = Math.round(value - mine.at(-1).value - flow);
    }
    n.history.push({ acct, date, value: Math.round(value), gain, flow: Math.round(flow), held });
    mine.slice(0, -1).forEach(h => { delete h.held; }); // 只有最近兩天需要明細，其餘省空間
  }
}
function keepDays() {
  const next = structuredClone(db);
  recordDays(next);
  if (JSON.stringify(next.history) !== JSON.stringify(db.history)) commit(() => {});
}
const daysOf = acct => db.history.filter(h => h.acct === acct).reverse(); // 新的在上面
function dayRow(h) {
  const [y, m, d] = h.date.split('-').map(Number);
  return `<div class="item"><div class="row"><strong>${h.date.slice(0, 4) === today().slice(0, 4) ? '' : y + '/'}${m}/${d}（${'日一二三四五六'[new Date(y, m - 1, d).getDay()]}）</strong><span class="num">${nt(h.value)} 元</span></div>
    ${h.gain === null ? '<div class="sub">第一次記錄</div>' : `<div class="row"><span class="sub">股價漲跌</span><span class="num ${cls(h.gain)}">${signed(h.gain)} 元</span></div>`}
    ${h.flow ? `<div class="row sub"><span>買賣${h.flow > 0 ? '增加' : '減少'}</span><span>${nt(Math.abs(h.flow))} 元</span></div>` : ''}</div>`;
}
function daysCard() {
  const list = daysOf(db.acct);
  return `<h3>每天收盤總值</h3>${list.length ? `<div class="list">${dayRow(list[0])}<button class="item more" data-act="days">看之前每一天 ›</button></div>`
    : '<div class="card sub">收盤價都更新後，就會自動記下這個帳戶當天的總值。</div>'}`;
}
// 依月份收起來，只有最近一個月先打開；月份那行是月底總值和整個月的股價漲跌
function monthsOfDays(acct) {
  const months = {};
  daysOf(acct).forEach(h => (months[h.date.slice(0, 7)] ||= []).push(h));
  return Object.entries(months).map(([k, list], i) => {
    const [y, m] = k.split('-').map(Number), known = list.filter(h => h.gain !== null), gain = known.reduce((n, h) => n + h.gain, 0);
    return `<details class="month" ${i ? '' : 'open'}><summary><div><div class="row"><span>${y} 年 ${m} 月</span><span class="num">${nt(list[0].value)} 元</span></div>
      ${known.length ? `<div class="row"><span class="sub">整個月漲跌</span><span class="num ${cls(gain)}">${signed(gain)} 元</span></div>` : ''}</div></summary>${list.map(dayRow).join('')}</details>`;
  }).join('');
}
function daysDialog() {
  form = null;
  open(`<h2>${esc(acctName(db.acct))}　每天收盤總值</h2><p class="sub">「股價漲跌」是和上一次記錄比，不含買賣進出的錢。</p>${monthsOfDays(db.acct)}<button class="wide" data-act="close">關閉</button>`);
}

const acctName = id => db.acctNames[id - 1];
const byNewest = (a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id;

/* ---------- 畫面 ---------- */
function render() {
  document.querySelectorAll('nav button').forEach(b =>
    b.dataset.v === tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  $('#view').innerHTML = { money: moneyView, total: totalView, stock: stockView, backup: backupView }[tab]();
}

// 大數字依長度縮小，避免超出框外（width 是 360 寬手機上的可用寬度）
const bigNum = (text, max, width, c = '') => `<div class="total num ${c}" style="font-size:${Math.min(max, Math.floor(width / (text.length * 0.6)))}px">${text}</div>`;
const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const I = {
  down: icon('M6 9l6 6 6-6'), check: icon('M5 12.5l4.500 4.500L19 7.500'), left: icon('M15 5l-7 7 7 7'), right: icon('M9 5l7 7-7 7'),
  pen: icon('M4 20h4L19 9l-4-4L4 16zM13 7l4 4'), save: icon('M12 3v11M7 10l5 5 5-5M4 20h16'),
  table: icon('M4 5h16v14H4zM4 10h16M10 5v14'), cut: icon('M6 18L18 6M7.5 9a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM16.5 18a1.5 1.5 0 100-3 1.5 1.5 0 000 3z')
};

function moneyView() {
  const sum = (arr, type) => arr.filter(e => e.type === type).reduce((n, e) => n + e.amount, 0);
  const list = db.entries.filter(e => e.date === day).sort(byNewest);
  const mon = db.entries.filter(e => e.date.startsWith(day.slice(0, 7)));
  const inc = sum(list, 'in'), mOut = sum(mon, 'out'), mInc = sum(mon, 'in');
  const cats = {};
  mon.filter(e => e.type === 'out').forEach(e => { cats[e.cat] = (cats[e.cat] || 0) + e.amount; });
  const [y, m, dd] = day.split('-').map(Number), isToday = day === today();
  const noNext = day >= today() && !db.entries.some(e => e.date > day);
  let html = `<div class="hero"><div class="day"><button data-act="day" data-v="-1" aria-label="前一天">${I.left}</button>
  <button class="date" data-act="pick"><strong>${m} 月 ${dd} 日（${'日一二三四五六'[new Date(y, m - 1, dd).getDay()]}）</strong><span class="sub">${y} 年${isToday ? '・今天' : ''}</span></button>
  <button data-act="day" data-v="1" aria-label="後一天" ${noNext ? 'disabled' : ''}>${I.right}</button></div>
  <div class="center"><div class="sub">${isToday ? '今天' : '這天'}花了</div>${bigNum(nt(sum(list, 'out')) + ' 元', 46, 320)}
  ${inc ? `<div class="sub">收入 ${nt(inc)} 元</div>` : ''}
  ${isToday ? '' : '<button class="back" data-act="today">回到今天</button>'}</div></div>
  <button class="cta" data-act="entry">＋ 記一筆</button><div class="body">`;
  if (needBackup()) html += `<div class="card warn">很久沒備份了，記得備份一次。<button class="primary wide" style="margin-top:10px" data-act="export">現在備份</button></div>`;
  html += list.length ? `<div class="list">${list.map(e => `<button class="item ${e.type === 'out' ? `kind k-${kindOf(e)}` : ''}" data-act="entry" data-id="${e.id}">${e.type === 'out' ? `<span class="tag">${KINDS[kindOf(e)]}</span>` : ''}<span class="row"><span>${esc(e.cat)}</span><span class="num">${e.type === 'in' ? '收入 ' : ''}${nt(e.amount)} 元</span></span>${e.note ? `<span class="sub">${esc(e.note)}</span>` : ''}</button>`).join('')}</div>`
    : `<div class="empty">${I.pen}<div>${isToday ? '今天' : '這天'}還沒有紀錄</div></div>`;
  if (mon.length) html += `<details id="cats" class="card" ${catOpen ? 'open' : ''}><summary><span>${m} 月總共花了 ${nt(mOut)} 元</span></summary>
  ${mInc ? `<p class="sub">收入 ${nt(mInc)} 元，結餘 ${mInc < mOut ? '-' : ''}${nt(Math.abs(mInc - mOut))} 元</p>` : ''}${Object.entries(cats).sort((a, b) => b[1] - a[1]).map(([c, v]) =>
    `<div class="row"><span>${esc(c)}</span><span class="num">${nt(v)} 元</span></div><div class="bar"><i style="width:${v / mOut * 100}%"></i></div>`).join('')}</details>`;
  return html + '</div>';
}

// 從開始記帳到現在的總支出，依月份、日期往下看
function totalView() {
  const outs = db.entries.filter(e => e.type === 'out'), t = today();
  const sum = arr => arr.reduce((n, e) => n + e.amount, 0);
  const since = p => nt(sum(outs.filter(e => e.date.startsWith(p))));
  const inc = sum(db.entries.filter(e => e.type === 'in'));
  const months = {};
  outs.forEach(e => { const m = months[e.date.slice(0, 7)] ||= {}; m[e.date] = (m[e.date] || 0) + e.amount; });
  const first = outs.reduce((a, e) => e.date < a ? e.date : a, t);
  const tile = (name, v) => `<div><span class="sub">${name}</span><strong class="num">${v} 元</strong></div>`;
  let html = `<div class="hero end"><div class="center"><div class="sub">總支出</div>${bigNum(nt(sum(outs)) + ' 元', 46, 320)}
  ${outs.length ? `<div class="sub">從 ${first.replaceAll('-', '/')} 到現在，共 ${outs.length} 筆</div>` : ''}</div></div>
  <div class="body"><div class="tiles">${tile('今天', since(t))}${tile('這個月', since(t.slice(0, 7)))}${tile('今年', since(t.slice(0, 4)))}${inc ? tile('總收入', nt(inc)) : ''}</div>`;
  if (!outs.length) return html + `<div class="empty">${I.pen}<div>還沒有支出紀錄</div></div></div>`;
  const sums = Object.fromEntries(Object.entries(months).map(([k, d]) => [k, Object.values(d).reduce((a, b) => a + b, 0)]));
  const top = Math.max(...Object.values(sums));
  html += '<h3>每個月花了多少</h3>' + Object.keys(months).sort().reverse().map(k => {
    const days = months[k], [y, m] = k.split('-').map(Number);
    return `<details class="card"><summary><div><div class="row"><span>${y} 年 ${m} 月</span><span class="num">${nt(sums[k])} 元</span></div><div class="bar"><i style="width:${sums[k] / top * 100}%"></i></div></div></summary>
    ${Object.keys(days).sort().reverse().map(d => `<button class="item" style="padding-inline:4px" data-act="goto" data-v="${d}"><span class="row"><span>${m} 月 ${Number(d.slice(8))} 日</span><span class="num">${nt(days[d])} 元</span></span></button>`).join('')}</details>`;
  }).join('');
  return html + '<p class="sub">點月份看每天花多少，再點日期看那天的明細。買股票的錢不算在支出裡。</p></div>';
}

// 日期變了就自動換到新的今天
function rollDay() {
  const t = today();
  if (t === seenToday) return;
  seenToday = day = t;
  render();
}

// 有自動抓到收盤價就不用自己輸入；超過 10 天沒更新（例如下市、抓價停擺）才再開放
const needTyping = s => s.src !== 'close' || (new Date(today()) - new Date(s.priceDate)) / 864e5 > 10;
// 圓形頭像：取名字第一個字；還沒改名就用編號
const avatar = i => `<span class="avatar a${i}" aria-hidden="true">${esc(/^帳戶 \d$/.test(acctName(i)) ? i : [...acctName(i)][0])}</span>`;
function acctSheet() {
  form = null;
  open(`<h2>選擇帳戶</h2><p class="sub" style="margin:2px 0 0">右邊是股票現值和目前賺賠</p><div class="accts">${ACCTS.map(i => {
    const held = db.stocks.filter(s => s.acct === i).map(s => ({ s, r: sumOf(s) })).filter(x => x.r.shares);
    const add = k => held.reduce((n, x) => n + x.r[k], 0), un = add('unrealized');
    return `<button data-act="acctpick" data-v="${i}" ${i === db.acct ? 'aria-current="true"' : ''}>${avatar(i)}
      <span class="who-name"><strong>${esc(acctName(i))}</strong><span class="sub">${held.length ? `${held.length} 檔股票` : '還沒有股票'}</span></span>
      ${held.length ? `<span class="who-sum num"><strong>${nt(add('value'))} 元</strong><span class="${cls(un)}">${held.every(x => noQuote(x.s)) ? '還沒有現價' : signed(un)}</span></span>` : ''}
      <span class="tick">${i === db.acct ? I.check : ''}</span></button>`;
  }).join('')}</div><div class="btns"><button data-act="names">改名字</button><button data-act="close">關閉</button></div>`);
}

function stockView() {
  const all = db.stocks.filter(s => s.acct === db.acct).map(s => ({ s, r: sumOf(s) }));
  const held = all.filter(x => x.r.shares), gone = all.filter(x => !x.r.shares);
  const add = f => all.reduce((n, x) => n + f(x.r), 0);
  const un = add(r => r.unrealized), re = add(r => r.realized), cost = add(r => r.cost);
  const unpriced = held.filter(x => noQuote(x.s)).length;
  let html = `<div class="hero"><button class="who" data-act="accts" aria-label="切換帳戶，目前是${esc(acctName(db.acct))}">${avatar(db.acct)}<span><small>股票帳戶</small><strong>${esc(acctName(db.acct))}</strong></span>${I.down}</button>
    <div class="center"><div class="sub">股票現值</div>${bigNum(nt(add(r => r.value)) + ' 元', 46, 320)}
    ${!held.length ? '' : unpriced === held.length ? '<div class="pill">還沒有現價，先用成本計算</div>' : `<div class="pill num ${cls(un)}">${signed(un)} 元（${dec(Math.abs(un / cost * 100))}%）</div>`}
    ${unpriced && unpriced < held.length ? `<div class="sub" style="margin-top:6px">其中 ${unpriced} 檔還沒有現價，先用成本計算</div>` : ''}</div>
    <div class="panel"><div class="row"><span>投入成本</span><span class="num">${nt(cost)} 元</span></div>
    <div class="row"><span>已賣出賺賠</span><span class="num">${signed(re)} 元</span></div></div></div>
    <button class="cta" data-act="trade" data-side="buy">＋ 新增股票</button><div class="body">${priceStatus()}`;
  if (all.length || daysOf(db.acct).length) html += daysCard() + (held.length ? '<h3>我的股票</h3>' : '');
  html += held.map(({ s, r }) => {
    const none = noQuote(s), typed = needTyping(s), diff = none || s.prev === null ? null : s.price - s.prev;
    return `<div class="card"><div class="row"><h2>${esc(s.name)} <span class="sub">${esc(s.code)}</span></h2><span class="num">${r.shares.toLocaleString()} 股</span></div>
    ${none ? '<div class="gain"><strong>還沒有現價</strong><div class="sub">抓到收盤價或自己輸入現價後，就會算賺賠</div></div>'
      : `<div class="gain ${cls(r.unrealized)}">${bigNum(signed(r.unrealized) + ' 元', 36, 255, cls(r.unrealized))}<div class="pct num">${signed(r.pct, dec)}%</div></div>`}
    <div class="facts"><div><span class="sub">現值</span><strong class="num">${none ? '—' : nt(r.value)}</strong></div><div><span class="sub">投入成本</span><strong class="num">${nt(r.cost)}</strong></div><div><span class="sub">現價</span><strong class="num">${none ? '—' : dec(s.price)}</strong></div><div><span class="sub">平均成本</span><strong class="num">${dec(r.avg)}</strong></div></div>
    <div class="row" style="margin-top:6px"><span class="sub">損益平衡價</span><span class="num">${dec(r.even)} 元</span></div>
    ${diff === null ? '' : `<div class="row"><span class="sub">${s.src === 'close' ? '比前一天' : '比上次輸入'}</span><span class="num ${cls(diff)}">${signed(diff, dec)} 元${s.prev ? `（${dec(Math.abs(diff / s.prev * 100))}%）` : ''}</span></div>`}
    <div class="acts" ${typed ? '' : 'style="grid-template-columns:1fr 1fr"'}><button data-act="trade" data-side="buy" data-stock="${s.id}">買進</button><button data-act="trade" data-side="sell" data-stock="${s.id}">賣出</button>${typed ? `<button data-act="price" data-id="${s.id}">輸入現價</button>` : ''}</div>
    <div class="row" style="margin-top:6px"><span class="sub">${none ? '' : `${s.priceDate.slice(5).replace('-', '/')} ${s.src === 'close' ? '收盤價' : '自己輸入'}`}</span><span class="links"><button class="link red" data-act="delstock" data-id="${s.id}" aria-label="刪除${esc(s.name)}">刪除</button><button class="link" data-act="history" data-id="${s.id}">買賣紀錄 ›</button></span></div></div>`;
  }).join('');
  if (gone.length) html += '<h3>已經賣完</h3><div class="list">' + gone.map(({ s, r }) =>
    `<button class="item" data-act="history" data-id="${s.id}"><span class="row"><span>${esc(s.name)}</span><span class="num ${cls(r.realized)}">${signed(r.realized)} 元</span></span></button>`).join('') + '</div>';
  return html + '<p class="sub">紅色是賺，綠色是賠。現值是現價乘上股數。成本已含買進手續費；目前賺賠已先扣掉將來賣出的手續費和稅（預估）。漲到損益平衡價以上，賣掉才有賺。</p></div>';
}

function needBackup() {
  const dates = [...db.entries, ...db.trades].map(x => x.date).sort();
  if (!dates.length) return false;
  return (new Date(today()) - new Date(db.lastBackup || dates[0])) / 864e5 > 30;
}

function backupView() {
  return `<div class="hero end"><div class="center"><div class="sub">上次備份</div><div class="total num" style="font-size:36px">${db.lastBackup ? db.lastBackup.replaceAll('-', '/') : '還沒備份過'}</div></div></div>
    <div class="body"><div class="card"><div class="head">${I.save}<h2>備份</h2></div><p>資料只存在這支手機的瀏覽器裡。換手機或清除 Chrome 資料前，一定要先備份。</p>
    <button class="primary wide" data-act="export">備份到手機</button>
    <button class="wide" style="margin-top:10px" data-act="import">用備份檔還原</button></div>
    <div class="card"><div class="head">${I.table}<h2>匯出表格</h2></div><p>可以用 Excel 開啟。</p>
    <div class="btns"><button data-act="csv" data-v="money">收支表</button><button data-act="csv" data-v="stock">股票買賣表</button></div></div>
    <div class="card"><div class="head">${I.cut}<h2>股票手續費折扣</h2></div><p class="sub">預設 6 折。券商折扣不同再改，沒打折填 10。會用在之後新增的買賣，以及目前賺賠裡預估的賣出手續費。</p>
    <form id="discount"><input name="discount" aria-label="手續費幾折" inputmode="decimal" value="${db.discount}"><button class="wide" style="margin-top:10px">儲存折扣</button></form></div></div>`;
}

/* ---------- 表單 ---------- */
function open(html) {
  const d = $('#dlg');
  d.innerHTML = html;
  if (!d.open) d.showModal();
  d.scrollTop = 0;
}
const foot = del => `<div class="foot"><p class="err" role="alert" hidden></p><div class="btns"><button type="button" data-act="close">取消</button><button class="primary">儲存</button></div></div>
  ${del ? '<button type="button" class="wide danger" style="margin-top:10px" data-act="ask-delete">刪除這筆</button>' : ''}`;
const fail = msg => { const e = $('#dlg .err'); e.textContent = msg; e.hidden = false; e.scrollIntoView({ block: 'nearest' }); };

function entryForm(id) {
  const e = db.entries.find(x => x.id === id);
  form = { kind: 'entry', id, type: e ? e.type : 'out', cat: e ? kindOf(e) : 'normal' };
  const date = e ? e.date : day;
  open(`<form><div class="chips half"><button type="button" data-act="type" data-v="out">支出</button><button type="button" data-act="type" data-v="in">收入</button></div>
    <div id="kinds" class="kinds" role="group" aria-label="支出類別">${Object.entries(KINDS).map(([k, name]) => `<button type="button" class="k-${k}" data-act="kind" data-v="${k}">${I.check}${name}</button>`).join('')}</div>
    <label><span id="what"></span><input name="thing" maxlength="80" autocomplete="off" enterkeyhint="next" value="${e ? esc([e.cat, e.note].filter(Boolean).join(' ')) : ''}"></label>
    <label>金額（元）<input class="amount" name="amount" inputmode="decimal" autocomplete="off" value="${e ? e.amount : ''}"></label>
    <label>日期<input type="date" name="date" required value="${date}"></label>${foot(e)}</form>`);
  drawType();
  if (!e) $('#dlg [name=thing]').focus();
}
function drawType() {
  document.querySelectorAll('#dlg [data-act=type]').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === form.type));
  $('#kinds').hidden = form.type !== 'out';
  document.querySelectorAll('#dlg [data-act=kind]').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === form.cat));
  $('#what').textContent = form.type === 'out' ? '買了什麼、錢花在哪裡' : '什麼收入';
}

// 台／臺、全形半形、大小寫都當成一樣
const norm = s => s.normalize('NFKC').toUpperCase().replace(/臺/g, '台').replace(/\s/g, '');
const STOCK_KEYS = STOCKS.map(s => norm(s.name));
// 開頭符合的排前面，中間符合的排後面（打「台灣50」也找得到元大台灣50）
function searchStocks(q) {
  const k = norm(q), exact = [], head = [], mid = [];
  if (!k) return [];
  STOCKS.forEach((s, i) => {
    const n = STOCK_KEYS[i];
    if (s.code === k || n === k) exact.push(s);
    else if (s.code.startsWith(k) || n.startsWith(k)) head.push(s);
    else if (n.includes(k)) mid.push(s);
  });
  return [...exact, ...head, ...mid];
}
function drawStocks() {
  const q = $('#dlg [name=q]').value.trim(), found = searchStocks(q);
  $('#dlg .err').hidden = true;
  $('#found').innerHTML = found.slice(0, 40).map(s =>
    `<button type="button" class="item" data-act="stockpick" data-v="${esc(s.code)}"><span class="row"><strong>${esc(s.name)}</strong><span class="num">${esc(s.code)}</span></span></button>`).join('')
    + (found.length > 40 ? `<p class="sub">還有 ${found.length - 40} 檔，多打幾個字會更準</p>` : '')
    + (q && !found.length ? `<p class="sub">找不到「${esc(q)}」（名單日期 ${STOCKS_DATE}）</p><button type="button" class="wide" data-act="stockcustom">直接用這個名稱</button>` : '');
}
function pickStock(s) {
  form.picked = s;
  $('#search').hidden = true; $('#rest').hidden = false; $('#picked').hidden = false;
  $('#picked strong').textContent = `${s.name} ${s.code}`.trim();
  $('#dlg .err').hidden = true;
  autoFee();
  $('#dlg [name=price]').focus();
}

function tradeForm(side, stockId, id) {
  const t = db.trades.find(x => x.id === id), s = stockOf(stockId);
  form = { kind: 'trade', side, stockId, id, auto: !t };
  open(`<form><h2>${side === 'buy' ? '買進' : '賣出'}${s ? '　' + esc(s.name) : '股票'}</h2><p class="sub">帳戶：${esc(acctName(s ? s.acct : db.acct))}</p>
    ${s ? (side === 'sell' && !t ? `<p class="sub">目前有 ${sumOf(s).shares.toLocaleString()} 股</p>` : '') : `<div id="search"><label>輸入代號或名稱<input name="q" maxlength="20" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" placeholder="例如 2330 或 台積"></label><div id="found"></div></div>
    <div id="picked" class="row" hidden><strong></strong><button type="button" data-act="stockagain">重選</button></div>`}
    <div id="rest" ${s ? '' : 'hidden'}>
    <label>每股價格（元）<input class="amount" name="price" inputmode="decimal" autocomplete="off" value="${t ? t.price : ''}"></label>
    <label>股數（1 張 = 1000 股）<input class="amount" name="shares" inputmode="numeric" autocomplete="off" value="${t ? t.shares : ''}"></label>
    <div class="chips"><button type="button" data-act="lots" data-v="1">1 張</button><button type="button" data-act="lots" data-v="2">2 張</button><button type="button" data-act="lots" data-v="5">5 張</button></div>
    <div class="two"><label>手續費<input name="fee" inputmode="numeric" autocomplete="off" value="${t ? t.fee : ''}"></label>
    ${side === 'sell' ? `<label>交易稅<input name="tax" inputmode="numeric" autocomplete="off" value="${t ? t.tax : ''}"></label>` : ''}</div>
    <p class="sub">手續費和稅會自動估算，和券商不同時可以直接改。</p>
    <label>日期<input type="date" name="date" required value="${t ? t.date : today()}"></label></div>${foot(t)}</form>`);
  if (!t) $(s ? '#dlg [name=price]' : '#dlg [name=q]').focus();
}
function autoFee() {
  if (!form || form.kind !== 'trade' || !form.auto) return;
  const f = $('#dlg form').elements, p = num(f.price.value), n = num(f.shares.value);
  const ok = p > 0 && n > 0;
  const code = form.stockId ? stockOf(form.stockId).code : form.picked ? form.picked.code : '';
  f.fee.value = ok ? Calc.estimateFee(p, n, db.discount) : '';
  if (f.tax) f.tax.value = ok ? Calc.estimateTax(p, n, code) : '';
}

function namesForm() {
  form = { kind: 'names' };
  open(`<form><h2>帳戶名字</h2>${ACCTS.map(i => `<label>第 ${i} 個帳戶<input name="acct${i}" maxlength="10" autocomplete="off" value="${esc(acctName(i))}"></label>`).join('')}${foot(false)}</form>`);
}

function priceForm(id) {
  const s = stockOf(id);
  form = { kind: 'price', id };
  open(`<form><h2>${esc(s.name)} 現在的價格</h2><p class="sub">${noQuote(s) ? '還沒有現價' : `目前是 ${dec(s.price)} 元（${s.priceDate}）`}</p>
    <label>每股現價（元）<input class="amount" name="price" inputmode="decimal" autocomplete="off"></label><p id="preview" class="num"></p>${foot(false)}</form>`);
  $('#dlg [name=price]').focus();
}

function historyDialog(id) {
  const s = stockOf(id), r = sumOf(s);
  form = null;
  open(`<h2>${esc(s.name)} 買賣紀錄</h2><p class="sub">點一筆可以修改或刪除</p>` + tradesOf(id).sort(byNewest).map(t =>
    `<button class="item" data-act="trade" data-side="${t.side}" data-stock="${id}" data-id="${t.id}"><span class="row"><strong>${t.side === 'buy' ? '買進' : '賣出'}</strong><span class="num">${t.shares.toLocaleString()} 股 × ${dec(t.price)}</span></span>
    <span class="row sub"><span>${t.date}</span>${t.side === 'sell' ? `<span class="num ${cls(r.realizedById[t.id])}">${signed(r.realizedById[t.id])} 元</span>` : ''}</span></button>`).join('')
    + `${r.shares ? '' : `<button class="wide" style="margin-bottom:10px" data-act="trade" data-side="buy" data-stock="${id}">再買進</button>`}<div class="btns"><button class="danger" data-act="delstock" data-id="${id}">刪除整檔</button><button data-act="close">關閉</button></div>`);
}

function confirmDialog(msg, yes, onYes, detail = '') {
  form = { kind: 'confirm', onYes };
  open(`<h2>${esc(msg)}</h2>${detail ? `<p>${esc(detail)}</p>` : ''}<div class="btns"><button data-act="close">取消</button><button class="danger" data-act="yes">${esc(yes)}</button></div>`);
}

// 一次刪掉整檔股票和它所有的買賣紀錄（只刪這個帳戶的）
function deleteStock(id) {
  const s = stockOf(id), list = tradesOf(id);
  const sold = list.some(t => t.side === 'sell') ? '，已賣出的賺賠也會一起消失' : '';
  confirmDialog(`要刪除「${acctName(s.acct)}」的${s.name}嗎？`, '刪除', () => {
    if (commit(n => {
      n.trades = n.trades.filter(t => t.stockId !== id);
      n.stocks = n.stocks.filter(x => x.id !== id);
    })) toast(`已刪除${s.name}`);
  }, `${list.length} 筆買賣紀錄會全部刪除${sold}，刪了就不能復原。`);
}

function setPrice(n, id, price, date) {
  const me = n.stocks.find(x => x.id === id);
  // 同一檔股票在別的帳戶也有的話，現價一起改
  for (const s of n.stocks.filter(x => x === me || (me.code && x.code === me.code))) {
    s.prev = noQuote(s, n) ? null : s.price;
    s.price = price; s.priceDate = date; s.src = 'manual';
  }
}

/* ---------- 每日收盤價 ---------- */
let closes = null, priceState = '', lastTry = 0; // closes：代號 → { date, price, change }
const rocDate = s => `${Number(s.slice(0, -4)) + 1911}-${s.slice(-4, -2)}-${s.slice(-2)}`;
const addClose = (map, code, date, price, change) => {
  const p = num(price), g = /^[+-]?\s*[\d.]+$/.test(change) ? Number(change.replace(/\s/g, '')) : NaN; // 除權息等文字就當作沒有漲跌
  if (p > 0) map[code] = { date, price: p, change: Number.isFinite(g) ? g : null };
};
async function getText(url) {
  const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new Error(r.status);
  return r.text();
}
const twTime = ms => new Date(ms + 8 * 36e5).toISOString(); // 台灣時間，不受手機時區影響
// 主要來源：鉅亨網報價，上市上櫃都有，13:30 收盤後約 1 分鐘就有收盤價。盤中的價格不採用
async function fetchQuotes(codes, now = Date.now()) {
  const list = codes.filter(c => /^[0-9A-Z]{4,7}$/.test(c)), quotes = [], map = {};
  for (let i = 0; i < list.length; i += 50)
    quotes.push(...JSON.parse(await getText('https://ws.api.cnyes.com/ws/api/v1/quote/quotes/' + list.slice(i, i + 50).map(c => `TWS:${c}:STOCK`).join(','))).data);
  const t = twTime(now), day = t.slice(0, 10), hm = t.slice(11, 16);
  const last = q => q[200007] ? twTime(q[200007] * 1000) : ''; // 最後成交時間，當天沒成交會是空的
  // 收盤那一筆是 13:30；少數延後收盤的股票等到 13:35
  const trading = q => last(q).startsWith(day) && hm < '13:35' && !(hm >= '13:31' && last(q).slice(11, 16) >= '13:30');
  const waiting = quotes.some(trading);
  const date = quotes.filter(q => !trading(q)).map(q => last(q).slice(0, 10)).sort().at(-1) || '';
  for (const q of quotes) {
    const d = last(q).slice(0, 10) || (waiting ? '' : date);
    if (q[6] > 0 && d && !trading(q)) map[q[200010]] = { date: d, price: q[6], change: Number.isFinite(q[11]) ? q[11] : null };
  }
  return { map, date: waiting ? '' : date, missing: list.some(c => !map[c] && !quotes.some(q => q[200010] === c && trading(q))) };
}
// 備用來源：官方收盤報表，較晚公布。上市：證交所允許瀏覽器直接讀。第一個網址當天就有，第二個較慢但格式穩定，當備用
async function fetchListed() {
  const map = {};
  try {
    const text = await getText('https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY_ALL?response=json');
    for (const line of text.split('\n')) {
      const c = [...line.matchAll(/"([^"]*)"/g)].map(m => m[1]);
      if (c.length >= 10 && /^\d{7}$/.test(c[0])) addClose(map, c[1], rocDate(c[0]), c[8], c[9]);
    }
  } catch { /* 改用備用網址 */ }
  if (!Object.keys(map).length) {
    for (const r of JSON.parse(await getText('https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL')))
      addClose(map, r.Code, rocDate(r.Date), r.ClosingPrice, r.Change);
  }
  return map;
}
// 上櫃：櫃買中心不讓瀏覽器直接讀，由 GitHub 每天抓好放在 otc.json
async function fetchOtc() {
  const user = /^([\w-]+)\.github\.io$/.exec(location.hostname);
  if (!user) return {};
  const repo = location.pathname.split('/')[1] || location.hostname;
  const d = JSON.parse(await getText(`https://raw.githubusercontent.com/${user[1]}/${repo}/HEAD/otc.json`)), map = {};
  for (const [code, [price, change]] of Object.entries(d.prices)) addClose(map, code, d.date, price, change);
  return map;
}
const heldStocks = () => db.stocks.filter(s => sumOf(s).shares);
// 收盤價比手上的新才換；自己輸入的若和收盤價同一天，以收盤價為準
const isNewer = s => { const c = closes && s.code && closes[s.code]; return c && (noQuote(s) || c.date > s.priceDate || (c.date === s.priceDate && s.src !== 'close')); };
function applyCloses() {
  if (!db.stocks.some(isNewer)) return;
  commit(n => n.stocks.filter(isNewer).forEach(s => {
    const c = closes[s.code];
    s.price = c.price; s.priceDate = c.date; s.src = 'close';
    s.prev = c.change === null ? null : Math.max(0, Math.round((c.price - c.change) * 1e4) / 1e4);
  }));
}
// 平日收盤後還沒拿到當天收盤價：14:00 前每 1 分鐘、20:00 前每 3 分鐘再抓；其他時間 30 分鐘
function retryGap(now = new Date()) {
  const min = now.getHours() * 60 + now.getMinutes();
  const closed = now.getDay() % 6 && min >= 13 * 60 + 30 && min < 20 * 60;
  const waiting = closed && heldStocks().some(s => s.code && (s.src !== 'close' || s.priceDate < ymd(now)));
  return (waiting ? (min < 14 * 60 ? 1 : 3) : 30) * 60000;
}
let lastOfficial = 0;
const lastWeekday = () => { const d = new Date(); do d.setDate(d.getDate() - 1); while (!(d.getDay() % 6)); return ymd(d); };
async function updatePrices(manual) {
  if (priceState === 'loading' || !(heldStocks().length || db.trades.some(t => t.date === today()))) return; // 今天剛賣光也要抓，才記得到今天
  if (!manual && Date.now() - lastTry < retryGap()) return applyCloses();
  lastTry = Date.now();
  priceState = 'loading';
  if (tab === 'stock') render();
  const merge = map => { closes ||= {}; for (const [c, q] of Object.entries(map)) if (!closes[c] || q.date >= closes[c].date) closes[c] = q; };
  const codes = [...new Set(db.stocks.map(x => x.code).filter(Boolean))];
  let main = null;
  try { main = await fetchQuotes(codes); merge(main.map); if (main.date) markets.listed = markets.otc = main.date; } catch { /* 改用官方報表 */ }
  // 官方報表檔案大，只在主要來源抓不到，或盤中還缺前一個交易日的收盤價時才用
  const needOld = heldStocks().some(x => x.code && !closes?.[x.code] && (noQuote(x) || x.priceDate < lastWeekday()));
  let ok = !!main;
  if (!main || ((main.missing || needOld) && (manual || Date.now() - lastOfficial > 30 * 60000))) {
    lastOfficial = Date.now();
    const got = await Promise.allSettled([fetchListed(), fetchOtc()]);
    ['listed', 'otc'].forEach((k, i) => {
      if (got[i].status !== 'fulfilled') return;
      merge(got[i].value);
      const c = Object.values(got[i].value)[0];
      if (c && c.date > markets[k]) markets[k] = c.date;
    });
    ok ||= got[0].status === 'fulfilled';
  }
  priceState = ok ? 'ok' : 'fail';
  if (!ok) lastTry = 0;
  applyCloses();
  keepDays();
  if (tab === 'stock') render();
  if (manual) toast(priceState === 'ok' ? '收盤價已更新' : '抓不到收盤價，請檢查網路');
}
function priceStatus() {
  const mine = heldStocks().filter(s => s.acct === db.acct);
  if (!mine.length) return '';
  const miss = closes ? mine.filter(s => !closes[s.code]).map(s => s.name) : [];
  const msg = priceState === 'loading' ? '正在抓收盤價…' : priceState === 'fail' ? '抓不到收盤價，請檢查網路'
    : miss.length ? `這幾檔沒有抓到，請自己輸入現價：${miss.join('、')}` : '';
  return `<div style="margin-bottom:16px"><button class="wide" data-act="refresh" ${priceState === 'loading' ? 'disabled' : ''}>更新收盤價</button>${msg ? `<p class="sub" style="margin:8px 4px">${esc(msg)}</p>` : ''}</div>`;
}

function submit(el) {
  const f = el.elements, val = n => num(f[n].value);
  if (el.id === 'discount') {
    const d = val('discount');
    if (!(d > 0 && d <= 10)) return toast('請填大於 0、最多 10 的數字');
    if (commit(n => { n.discount = d; })) toast('已儲存');
    return;
  }
  if (form.kind === 'names') {
    const names = ACCTS.map(i => f['acct' + i].value.trim());
    if (names.some(x => !x)) return fail('名字不能空白');
    if (new Set(names).size < names.length) return fail('名字不能重複');
    if (!commit(n => { n.acctNames = names; })) return;
  }
  if (form.kind === 'pick') { day = f.date.value; render(); return $('#dlg').close(); }
  if (form.kind === 'entry') {
    const amount = val('amount'), item = f.thing.value.trim().replace(/\s+/g, ' ');
    if (!item) { f.thing.focus(); return fail(form.type === 'out' ? '請輸入買了什麼' : '請輸入是什麼收入'); }
    if (!(amount > 0)) {
      f.amount.focus(); // 打完項目按鍵盤的「下一步」也會走到這裡，直接跳去填金額
      return fail('請輸入金額');
    }
    if (f.date.value > today() && f.date.value !== f.date.defaultValue) return fail('日期不能是未來');
    const e = { type: form.type, cat: item, amount, note: '', date: f.date.value, kind: form.type === 'out' ? form.cat : undefined };
    if (!commit(n => {
      if (form.id) Object.assign(n.entries.find(x => x.id === form.id), e);
      else n.entries.push({ id: n.nextId++, ...e });
    })) return;
    day = e.date;
    render();
  } else if (form.kind === 'price') {
    const p = val('price');
    if (!(p > 0)) return fail('請輸入價格');
    if (!commit(n => setPrice(n, form.id, p, today()))) return;
  } else if (form.kind === 'trade') {
    if (!form.stockId && !form.picked) {
      const found = searchStocks(f.q.value), k = norm(f.q.value);
      const hit = found.length === 1 ? found[0] : found.find(s => s.code === k || norm(s.name) === k);
      return hit ? pickStock(hit) : fail(k ? '請從列表點選股票' : '請輸入股票代號或名稱');
    }
    const price = val('price'), shares = val('shares'), fee = val('fee'), tax = f.tax ? val('tax') : 0;
    const { name, code } = form.picked || {};
    if (!(price > 0)) return fail('請輸入每股價格');
    if (!(Number.isInteger(shares) && shares > 0)) return fail('股數要是整數');
    if (!(fee >= 0 && tax >= 0)) return fail('手續費和稅請填數字，沒有就填 0');
    const date = f.date.value;
    if (date > today()) return fail('日期不能是未來');
    // 同名或同代號就併入原本那檔，不要重複建立
    const same = !form.stockId && db.stocks.find(s => s.acct === db.acct && (code && s.code ? s.code === code : s.name === name));
    const sid = form.stockId || (same && same.id);
    const t = { side: form.side, date, price, shares, fee, tax };
    const others = sid ? tradesOf(sid).filter(x => x.id !== form.id) : [];
    const check = Calc.summarize([...others, { id: form.id || db.nextId + 1, ...t }], price);
    if (check.error) return fail(check.error);
    if (!commit(n => {
      let s = n.stocks.find(x => x.id === sid);
      if (!s) { s = { id: n.nextId++, acct: n.acct, name, code, price, prev: null, priceDate: date, src: 'trade' }; n.stocks.push(s); }
      else if (code && !s.code) s.code = code;
      if (form.id) Object.assign(n.trades.find(x => x.id === form.id), t);
      else n.trades.push({ id: n.nextId++, stockId: s.id, ...t });
    })) return;
  }
  $('#dlg').close();
  toast('已儲存');
  if (form.kind === 'trade') updatePrices();
}

function askDelete() {
  const { kind, id, stockId } = form;
  if (kind === 'trade') {
    const err = Calc.summarize(tradesOf(stockId).filter(t => t.id !== id), 0).error;
    if (err) return fail(`不能刪除：${err}。請先處理那筆賣出。`);
  }
  confirmDialog('確定要刪除這筆嗎？', '刪除', () => {
    if (commit(n => {
      if (kind === 'entry') n.entries = n.entries.filter(x => x.id !== id);
      else {
        n.trades = n.trades.filter(x => x.id !== id);
        if (!tradesOf(stockId, n).length) n.stocks = n.stocks.filter(x => x.id !== stockId);
      }
    })) toast('已刪除');
  });
}

/* ---------- 備份 ---------- */
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
function csv(kind) {
  // 文字欄若以 = + - @ 開頭，Excel 會當公式執行，前面補單引號
  const cell = v => { let s = String(v); if (typeof v === 'string' && /^[=+\-@]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
  const rows = kind === 'money'
    ? [['日期', '收支', '類別', '項目', '金額', '備註'], ...[...db.entries].sort(byNewest).map(e => [e.date, e.type === 'in' ? '收入' : '支出', e.type === 'in' ? '' : KINDS[kindOf(e)], e.cat, e.amount, e.note])]
    : [['帳戶', '日期', '股票', '代號', '買賣', '每股價格', '股數', '手續費', '交易稅', '賣出賺賠'], ...[...db.trades].sort(byNewest).map(t => {
      const s = stockOf(t.stockId), g = sumOf(s).realizedById[t.id];
      return [acctName(s.acct), t.date, s.name, s.code, t.side === 'buy' ? '買進' : '賣出', t.price, t.shares, t.fee, t.tax, g === undefined ? '' : Math.round(g)];
    })];
  download(`${kind === 'money' ? '收支表' : '股票買賣表'}-${today()}.csv`, '\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n'), 'text/csv');
}
$('#file').addEventListener('change', async ev => {
  const file = ev.target.files[0];
  if (!file) return;
  try {
    const next = validate(JSON.parse(await file.text()));
    for (const s of next.stocks) if (Calc.summarize(next.trades.filter(t => t.stockId === s.id), 0).error) throw new Error();
    confirmDialog(`備份檔有 ${next.entries.length} 筆收支、${next.trades.length} 筆股票買賣。還原後會取代手機裡現在的 ${db.entries.length} 筆收支、${db.trades.length} 筆買賣，確定嗎？`, '還原',
      () => { if (commit(n => Object.assign(n, next))) toast('已還原'); });
  } catch { toast('這個檔案不是可用的備份檔'); }
  ev.target.value = '';
});

/* ---------- 事件 ---------- */
document.addEventListener('click', ev => {
  const b = ev.target.closest('[data-act]');
  if (!b) return;
  const { v, side } = b.dataset, id = Number(b.dataset.id) || undefined;
  ({
    tab() { tab = v; render(); scrollTo(0, 0); },
    day() { const [y, m, d] = day.split('-').map(Number); day = ymd(new Date(y, m - 1, d + Number(v))); render(); },
    today() { day = today(); render(); },
    goto() { day = v; tab = 'money'; render(); scrollTo(0, 0); },
    pick() { form = { kind: 'pick' }; open(`<form><h2>看哪一天？</h2><label>日期<input type="date" name="date" required max="${today()}" value="${day}"></label><p class="err" hidden></p><div class="btns"><button type="button" data-act="close">取消</button><button class="primary">前往</button></div></form>`); },
    entry() { entryForm(id); },
    type() { form.type = v; drawType(); },
    kind() { form.cat = v; drawType(); },
    trade() { tradeForm(side, Number(b.dataset.stock) || undefined, id); },
    lots() { $('#dlg [name=shares]').value = v * 1000; autoFee(); },
    stockpick() { pickStock(STOCKS.find(s => s.code === v)); },
    stockcustom() { pickStock({ name: $('#dlg [name=q]').value.trim(), code: '' }); },
    stockagain() { form.picked = null; $('#search').hidden = false; $('#rest').hidden = $('#picked').hidden = true; $('#dlg [name=q]').select(); },
    refresh() { updatePrices(true); },
    days: daysDialog,
    names: namesForm,
    accts: acctSheet,
    acctpick() { if (commit(n => { n.acct = Number(v); })) { $('#dlg').close(); scrollTo(0, 0); } },
    price() { priceForm(id); },
    history() { historyDialog(id); },
    delstock() { deleteStock(id); },
    close() { $('#dlg').close(); },
    'ask-delete': askDelete,
    yes() { const run = form.onYes; $('#dlg').close(); run(); },
    export() {
      if (!commit(n => { n.lastBackup = today(); })) return;
      download(`記帳備份-${today()}.json`, JSON.stringify(db), 'application/json');
      toast('備份檔會存到手機的「下載」');
    },
    import() { $('#file').click(); },
    csv() { csv(v); }
  })[b.dataset.act]();
});
document.addEventListener('submit', ev => { ev.preventDefault(); submit(ev.target); });
document.addEventListener('input', ev => {
  if (!form) return;
  if (form.kind === 'trade') {
    if (ev.target.name === 'q') drawStocks();
    else if (['fee', 'tax'].includes(ev.target.name)) form.auto = false;
    else autoFee();
  }
  if (form.kind === 'price') {
    const p = num(ev.target.value), r = Calc.summarize(tradesOf(form.id), p, stockOf(form.id).code, db.discount), el = $('#preview');
    el.className = 'num ' + (p > 0 ? cls(r.unrealized) : '');
    el.textContent = p > 0 ? `賺賠 ${signed(r.unrealized)} 元（${signed(r.pct, dec)}%）` : '';
  }
});
document.addEventListener('toggle', ev => { if (ev.target.id === 'cats') catOpen = ev.target.open; }, true);

load();
keepDays();
render();
setInterval(() => { rollDay(); if (!document.hidden && !$('#dlg').open && retryGap() < 30 * 60000) updatePrices(); }, 20000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { rollDay(); updatePrices(); } });
updatePrices();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); // 請瀏覽器不要自動清掉資料
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js');
