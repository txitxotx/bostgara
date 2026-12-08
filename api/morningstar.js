// api/morningstar.js — Precios de fondos para el dashboard
// (el nombre se mantiene para no tocar las llamadas del index.html)
//
// dic-2026: la fuente principal pasa a ser Yahoo Finance (tickers 0P….F);
// Morningstar queda como respaldo con timeout. Toda la lógica vive en
// lib/fund-prices.js, compartida con el cron del snapshot.
//
// Uso:
//   /api/morningstar?action=nav&isin=ES0157640006
//   /api/morningstar?action=history&isin=ES0157640006&from=2021-01-01
//   /api/morningstar?action=debug     ← prueba TODOS los fondos y dice qué
//                                       fuente responde, precio y fecha

import { FUNDS, getFundNav, getFundHistory, yahooHistory, daysAgo } from '../lib/fund-prices.js';

export const config = { maxDuration: 30 };

// Caché best-effort entre invocaciones calientes de la misma instancia
const CACHE = new Map();
const NAV_TTL = 60 * 60 * 1000;        // 1 h
const HIST_TTL = 6 * 60 * 60 * 1000;   // 6 h

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { action, isin, from } = req.query;

  try {
    if (action === 'debug') return await handleDebug(res);

    if (!isin) return res.status(400).json({ error: 'isin requerido' });

    if (action === 'nav') {
      const key = 'nav:' + isin;
      const c = CACHE.get(key);
      if (c && Date.now() - c.ts < NAV_TTL) return res.json({ isin, ...c.data, cached: true });
      try {
        const data = await getFundNav(isin, { budgetMs: 22000 });
        CACHE.set(key, { ts: Date.now(), data });
        res.setHeader('Cache-Control', 's-maxage=1800, stale-while-revalidate=3600');
        return res.json({ isin, ...data });
      } catch (e) {
        // Mejor un precio viejo marcado que dejar el fondo sin dato
        if (c) return res.json({ isin, ...c.data, stale: true });
        throw e;
      }
    }

    if (action === 'history') {
      const fromDate = /^\d{4}-\d{2}-\d{2}$/.test(from || '') ? from : '2021-01-01';
      const key = 'hist:' + isin + ':' + fromDate;
      const c = CACHE.get(key);
      if (c && Date.now() - c.ts < HIST_TTL) return res.json(c.data);
      const r = await getFundHistory(isin, fromDate, { budgetMs: 22000 });
      const data = { isin, source: r.source, ticker: r.ticker, history: r.history };
      CACHE.set(key, { ts: Date.now(), data });
      res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=43200');
      return res.json(data);
    }

    return res.status(400).json({ error: 'action inválida. Usa: nav, history, debug' });
  } catch (err) {
    console.error('[fondos]', action, isin, err.message);
    return res.status(502).json({ isin, error: err.message });
  }
}

// Prueba cada fondo en Yahoo (en paralelo, rápido) y enseña el nombre que
// devuelve Yahoo para poder comprobar a ojo que el ticker es la clase correcta.
async function handleDebug(res) {
  const from = daysAgo(20);
  const rows = await Promise.all(Object.entries(FUNDS).map(async ([isin, f]) => {
    const out = { isin, fondo: f.name };
    for (const tk of f.yf) {
      try {
        const y = await yahooHistory(tk, from, 8000);
        const last = y.history[y.history.length - 1];
        return { ...out, ok: true, fuente: 'yahoo', ticker: tk, nombreYahoo: y.name,
                 divisa: y.currency, precio: last.nav, fecha: last.date };
      } catch (e) { out['error_' + tk] = e.message; }
    }
    return { ...out, ok: false };
  }));
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    resumen: `${rows.filter(r => r.ok).length}/${rows.length} fondos con precio en Yahoo`,
    fallan: rows.filter(r => !r.ok).map(r => r.fondo),
    detalle: rows,
  });
}
