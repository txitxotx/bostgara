// lib/fund-prices.js — Fuente única de precios de fondos
// La usan api/morningstar.js (precios en vivo del dashboard) y
// api/cron-snapshot.js (snapshot diario).
//
// Por qué existe (dic-2026):
//   La API timeseries_price de tools.morningstar.* dejó de responder a
//   finales de jul-2026 (el cron lleva "fondos 0/18" desde el 27-jul).
//   Además la cascada antigua probaba hasta 24 combinaciones host/clave
//   SIN timeout, así que la función agotaba sus 30 s y el navegador
//   recibía un 504: por eso el dashboard se quedaba sin precios.
//
// Solución:
//   1) Yahoo Finance primero, con los tickers "0P….F" que usa Portfolio
//      Performance (los mismos de transacciones.json). Yahoo ya funciona
//      desde Vercel (benchmarks y acciones del cron salen OK).
//   2) Morningstar como respaldo, con timeout por petición y presupuesto
//      total de tiempo, para no volver a reventar la función.

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// ISIN -> { yf: [tickers Yahoo en orden de preferencia], pid, sfx(s) Morningstar }
export const FUNDS = {
  'ES0157640006': { name: 'RF Horizonte 2027',       yf: ['0P0001R4YK.F'], pid: '0P0001R4YK', sfx: 'FOESP$$ALL' },
  'ES0157639008': { name: 'RF Flexible A',           yf: ['0P0001B7DE.F'], pid: 'F00000Z653', sfx: 'FOESP$$ALL' },
  'ES0121776035': { name: 'Constantfons',            yf: ['0P00000DRB.F'], pid: 'F0GBR04DNI', sfx: 'FOESP$$ALL' },
  'ES0164839005': { name: 'Zebra US Small Caps A',   yf: ['0P0001RCAA.F'], pid: 'F00001GJDK', sfx: 'FOESP$$ALL' },
  'ES0164838007': { name: 'Value Minus Growth A',    yf: ['0P0001MJDQ.F'], pid: 'F0000173VQ', sfx: 'FOESP$$ALL' },
  'ES0157642002': { name: 'V.I.F. A',                yf: ['0P0001TFN9.F'], pid: '0P0001TFN9', sfx: 'FOESP$$ALL' },
  'ES0113319034': { name: 'Small Caps A',            yf: ['0P00000DS9.F'], pid: 'F0GBR04DOJ', sfx: 'FOESP$$ALL' },
  'ES0141113037': { name: 'Japón A',                 yf: ['0P00001QND.F'], pid: 'F0GBR06FL7', sfx: 'FOESP$$ALL' },
  'ES0143597005': { name: 'Global Equity DS A',      yf: ['0P0001OKCF.F'], pid: 'F00001DJ06', sfx: 'FOESP$$ALL' },
  'ES0140628035': { name: 'Emergentfond',            yf: ['0P00000DS1.F'], pid: 'F0GBR04DOB', sfx: 'FOESP$$ALL' },
  'ES0157638000': { name: '300 Places Worldwide A',  yf: ['0P000125T6.F'], pid: 'F00000SRXI', sfx: 'FOESP$$ALL' },
  'LU0625737910': { name: 'Pictet China Index P EUR',yf: ['0P0000TOUY.F'], pid: '0P0000TOUY', sfx: 'FOLUX$$ALL' },
  'IE00BYX5MX67': { name: 'Fidelity S&P 500 P EUR',  yf: ['0P0001CLDM.F'], pid: '0P0001CLDM', sfx: 'FOIRL$$ALL' },
  'IE00BYX5NX33': { name: 'Fidelity MSCI World P EUR',yf: ['0P0001CLDK.F'], pid: '0P0001CLDK', sfx: 'FOIRL$$ALL' },
  'IE000QAZP7L2': { name: 'iShares EM Index S EUR',  yf: ['0P0001XF3Z.F'], pid: '0P0001XF3Z', sfx: 'FOIRL$$ALL' },
  'ES0119199018': { name: 'Cobas Internacional D',   yf: ['0P0001LFVO.F'], pid: 'F000016A7V', sfx: 'FOESP$$ALL' },
  '0P0001L8Z8':   { name: 'Baskepensiones RF Corto', yf: ['0P0001L8Z8.F'], pid: '0P0001L8Z8', sfxs: ['FOESP$$ALL', 'FEESP$$ALL', 'FPESP$$ALL', 'XIESP$$ALL'] },
  '0P0001L8YS':   { name: 'Baskepensiones Bolsa',    yf: ['0P0001L8YS.F'], pid: '0P0001L8YS', sfxs: ['FOESP$$ALL', 'FEESP$$ALL', 'FPESP$$ALL', 'XIESP$$ALL'] },
};

// Fondo no mapeado: si el identificador ya es un id Morningstar (0P…/F0…),
// se intenta directamente en Yahoo como "<id>.F". Sirve para fondos
// añadidos desde el panel Gestión sin tocar este archivo.
export function resolveFund(isin) {
  if (FUNDS[isin]) return FUNDS[isin];
  if (/^(0P|F0)[0-9A-Z]{8}$/i.test(isin || '')) {
    const id = isin.toUpperCase();
    return { name: id, yf: [id + '.F'], pid: id, sfx: 'FOESP$$ALL' };
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Utilidades
// ─────────────────────────────────────────────────────────────────────────────
export const today = () => new Date().toISOString().slice(0, 10);
export function daysAgo(n) { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); }
const tsToDate = s => new Date(s * 1000).toISOString().slice(0, 10);
const msToDate = ms => new Date(ms).toISOString().slice(0, 10);

async function fetchT(url, options = {}, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('timeout ' + timeoutMs + 'ms');
    throw e;
  } finally {
    clearTimeout(t);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Yahoo Finance
// ─────────────────────────────────────────────────────────────────────────────
// Devuelve { history:[{date,nav}], currency, name, ticker } o lanza error.
export async function yahooHistory(ticker, fromDate, timeoutMs = 8000) {
  const p1 = Math.floor(new Date(fromDate + 'T00:00:00Z').getTime() / 1000);
  const p2 = Math.floor(Date.now() / 1000) + 86400;
  let lastErr;
  for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(ticker)}` +
        `?period1=${p1}&period2=${p2}&interval=1d&events=history`;
      const r = await fetchT(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json' } }, timeoutMs);
      if (!r.ok) throw new Error('Yahoo HTTP ' + r.status);
      const d = await r.json();
      const q = d?.chart?.result?.[0];
      if (!q) throw new Error('Yahoo sin resultado' + (d?.chart?.error?.description ? ': ' + d.chart.error.description : ''));
      const ts = q.timestamp || [];
      // adjclose = cierre ajustado; en fondos de acumulación coincide con close.
      const cl = q.indicators?.adjclose?.[0]?.adjclose || q.indicators?.quote?.[0]?.close || [];
      const byDate = new Map();
      for (let i = 0; i < ts.length; i++) {
        const v = cl[i];
        if (v == null || !(v > 0)) continue;
        byDate.set(tsToDate(ts[i]), v); // dedup por fecha: se queda el último
      }
      const history = [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0]))
        .map(([date, nav]) => ({ date, nav }));
      if (!history.length) throw new Error('Yahoo serie vacía');
      return {
        history,
        currency: q.meta?.currency || null,
        name: q.meta?.longName || q.meta?.shortName || ticker,
        ticker,
      };
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

// ─────────────────────────────────────────────────────────────────────────────
// Morningstar (respaldo)
// ─────────────────────────────────────────────────────────────────────────────
const MS_HEADERS = {
  'User-Agent': UA,
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'es-ES,es;q=0.9',
  'Referer': 'https://www.morningstar.es/',
  'Origin': 'https://www.morningstar.es',
};
const MS_HOSTS = ['tools.morningstar.es', 'lt.morningstar.com', 'tools.morningstar.co.uk'];
const MS_KEYS = ['t92wz0sj7c', 'jbseuq1ymf'];
let MS_WORKING = null; // combinación host/clave que funcionó la última vez

async function msTry(host, key, pid, sfx, startDate, endDate, timeoutMs) {
  const url = `https://${host}/api/rest.svc/timeseries_price/${key}` +
    `?currencyId=EUR&idtype=Morningstar&frequency=daily&outputType=COMPACTJSON` +
    `&startDate=${startDate}&endDate=${endDate}&id=${encodeURIComponent(pid + ']2]0]' + sfx)}`;
  const r = await fetchT(url, { headers: MS_HEADERS, redirect: 'manual' }, timeoutMs);
  if (r.status >= 300 && r.status < 400) throw new Error('MS redirect ' + r.status);
  if (!r.ok) throw new Error('MS HTTP ' + r.status);
  const txt = (await r.text()).trim();
  if (!txt || txt[0] === '<') throw new Error('MS devuelve HTML/vacío');
  const data = JSON.parse(txt);
  if (!Array.isArray(data) || !data.length) throw new Error('MS sin datos');
  return data.map(([ms, nav]) => ({ date: msToDate(ms), nav })).filter(p => p.nav > 0);
}

// deadline = timestamp (ms) a partir del cual se deja de intentar.
export async function morningstarHistory(fund, startDate, deadline) {
  const sfxs = fund.sfxs || [fund.sfx];
  const combos = [];
  if (MS_WORKING) combos.push(MS_WORKING);
  for (const host of MS_HOSTS) for (const key of MS_KEYS) {
    if (!MS_WORKING || MS_WORKING.host !== host || MS_WORKING.key !== key) combos.push({ host, key });
  }
  let lastErr = new Error('MS sin intentos');
  for (const c of combos) {
    for (const sfx of sfxs) {
      const left = deadline - Date.now();
      if (left < 1500) throw new Error('MS sin tiempo (' + lastErr.message + ')');
      try {
        const h = await msTry(c.host, c.key, fund.pid, sfx, startDate, today(), Math.min(5000, left));
        MS_WORKING = c;
        return h;
      } catch (e) { lastErr = e; }
    }
  }
  throw lastErr;
}

// ─────────────────────────────────────────────────────────────────────────────
// API principal
// ─────────────────────────────────────────────────────────────────────────────
// Devuelve { history, source, ticker, currency } o lanza error con el detalle
// de todos los intentos.
export async function getFundHistory(isin, fromDate, { budgetMs = 20000 } = {}) {
  const fund = resolveFund(isin);
  if (!fund) throw new Error('ISIN no mapeado: ' + isin);
  const deadline = Date.now() + budgetMs;
  const errs = [];

  for (const tk of fund.yf || []) {
    try {
      const y = await yahooHistory(tk, fromDate, Math.min(8000, deadline - Date.now()));
      // Si Yahoo cotiza la clase en otra divisa, no la mezclamos con costes en EUR
      if (y.currency && y.currency !== 'EUR') throw new Error('divisa ' + y.currency + ' (se esperaba EUR)');
      return { history: y.history, source: 'yahoo', ticker: tk, currency: y.currency, yahooName: y.name };
    } catch (e) { errs.push(tk + ': ' + e.message); }
  }

  try {
    const h = await morningstarHistory(fund, fromDate, deadline);
    return { history: h, source: 'morningstar', ticker: fund.pid, currency: 'EUR' };
  } catch (e) { errs.push('morningstar: ' + e.message); }

  throw new Error(errs.join(' | '));
}

// Último precio + variación diaria. stale=true si el último dato tiene
// más de 7 días (fondo sin publicar valor liquidativo o fuente congelada).
export async function getFundNav(isin, opts) {
  const r = await getFundHistory(isin, daysAgo(20), opts);
  const h = r.history;
  const last = h[h.length - 1];
  const prev = h.length > 1 ? h[h.length - 2] : last;
  const ageDays = (Date.now() - new Date(last.date + 'T00:00:00Z').getTime()) / 86400000;
  return {
    nav: last.nav,
    change1d: prev.nav ? ((last.nav - prev.nav) / prev.nav) * 100 : 0,
    date: last.date,
    stale: ageDays > 7,
    source: r.source,
    ticker: r.ticker,
  };
}
