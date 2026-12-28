// Snow forecaster app: fetches NWS + Open-Meteo in the browser and draws the page.
(function () {
  const { SPOTS, MODELS, blockList, blockLabel, nwsBlocks, omBlocks, combine, inch, storms } = window.SF;
  const DAYS = 7;
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } }
  };

  let state = { keys: [], nws: {}, om: {}, nwsText: {}, ok: { nws: 0, om: 0 }, at: null, sel: store.get('sf.sel') || SPOTS[0].id };

  async function getJSON(url) {
    const r = await fetch(url, { headers: { Accept: 'application/geo+json, application/json' } });
    if (!r.ok) throw new Error(`${r.status} ${url}`);
    return r.json();
  }

  // NWS: /points once per spot (cached), then the grid data.
  async function nwsPoint(s) {
    const ck = `sf.pt.${s.id}`;
    let pt = store.get(ck);
    if (!pt) {
      const j = await getJSON(`https://api.weather.gov/points/${s.lat},${s.lon}`);
      pt = { grid: j.properties.forecastGridData, text: j.properties.forecast };
      store.set(ck, pt);
    }
    return pt;
  }
  async function loadNws(s) {
    const pt = await nwsPoint(s);
    const g = await getJSON(pt.grid);
    return g.properties;
  }

  // Open-Meteo: one request per model covering every spot.
  async function loadModel(m) {
    const q = new URLSearchParams({
      latitude: SPOTS.map(s => s.lat).join(','),
      longitude: SPOTS.map(s => s.lon).join(','),
      elevation: SPOTS.map(s => Math.round(s.elevFt / 3.28084)).join(','),
      hourly: 'snowfall,precipitation,freezing_level_height',
      models: m.id, forecast_days: String(DAYS + 1), timezone: 'GMT'
    });
    const j = await getJSON(`https://api.open-meteo.com/v1/forecast?${q}`);
    return Array.isArray(j) ? j : [j];
  }

  async function refresh() {
    $('status').textContent = 'Loading forecasts…';
    $('refresh').disabled = true;
    const keys = blockList(Date.now(), DAYS);
    const nws = {}, om = {};
    let okN = 0, okM = 0;
    const jobs = [
      ...SPOTS.map(s => loadNws(s).then(p => { nws[s.id] = { blocks: nwsBlocks(p, keys), updated: p.updateTime, elevM: p.elevation && p.elevation.value }; okN++; })
        .catch(e => { console.warn('NWS', s.id, e); store.set(`sf.pt.${s.id}`, null); })),
      ...MODELS.map(m => loadModel(m).then(arr => {
        SPOTS.forEach((s, i) => { (om[s.id] = om[s.id] || {})[m.id] = omBlocks(arr[i], m.id, keys); });
        okM++;
      }).catch(e => console.warn('Open-Meteo', m.id, e)))
    ];
    await Promise.all(jobs);
    $('refresh').disabled = false;
    if (!okN && !okM) {
      const old = store.get('sf.last');
      $('status').textContent = old ? 'Couldn’t reach the forecast services. Showing the last saved forecast.' : 'Couldn’t reach the forecast services. Check your connection and try again.';
      if (old) { state = { ...state, ...old }; draw(); }
      return;
    }
    state = { ...state, keys, nws, om, ok: { nws: okN, om: okM }, at: Date.now() };
    store.set('sf.last', { keys, nws, om, ok: state.ok, at: state.at });
    draw();
  }

  function grid() {
    const g = {};
    for (const s of SPOTS) {
      g[s.id] = {};
      for (const k of state.keys) {
        const n = state.nws[s.id] && state.nws[s.id].blocks[k];
        const ms = MODELS.map(m => state.om[s.id] && state.om[s.id][m.id] && state.om[s.id][m.id][k]).filter(Boolean);
        g[s.id][k] = combine(s, n, ms);
      }
    }
    return g;
  }

  const shade = c => {
    if (c.kind === 'rain') return 'r';
    if (c.kind === 'mix') return 'm';
    const v = c.main || 0;
    return v >= 8 ? 'a4' : v >= 4 ? 'a3' : v >= 1.5 ? 'a2' : v >= 0.5 ? 'a1' : 'd';
  };
  const range = c => {
    if (!(c.nModels > 1 && c.hi >= 0.5)) return '';
    const a = inch(c.lo), b = inch(c.hi);
    return a === b ? '' : `${a === '0' ? '0' : a}–${b}`;
  };
  const when = k => { const l = blockLabel(k); return k.endsWith('N') ? `${l.top} night` : l.top; };
  const spotName = id => SPOTS.find(s => s.id === id).name;

  function draw() {
    const g = grid(), keys = state.keys;
    const t = state.at ? new Date(state.at).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' }) : '';
    $('status').textContent = `Updated ${t} · NWS ${state.ok.nws}/${SPOTS.length} spots · ${state.ok.om}/${MODELS.length} models`;

    const st = storms(keys, g);
    $('storms').innerHTML = st.length ? st.slice(0, 4).map(s => {
      const span = s.from === s.to ? when(s.from) : `${when(s.from)} to ${when(s.to)}`;
      return `<div><b>${esc(span)}</b><span>Up to ${inch(s.peak.main)}″ at ${esc(spotName(s.peak.id))}${s.peak.fromNws ? '' : ' (models)'}</span></div>`;
    }).join('') : '<div><b>No big storms</b><span>Nothing over 3″ in a 12-hour block this week</span></div>';

    $('grid').innerHTML = '<thead><tr><th></th>' + keys.map(k => { const l = blockLabel(k); return `<th class="${k.endsWith('N') ? 'night' : ''}">${esc(l.top)}<br>${esc(l.sub)}</th>`; }).join('') + '</tr></thead><tbody>' +
      SPOTS.map(s => `<tr class="${s.id === state.sel ? 'sel' : ''}"><th><button data-id="${s.id}">${esc(s.name)}</button><small>${s.elevFt.toLocaleString()} ft</small></th>` +
        keys.map(k => { const c = g[s.id][k]; const r = range(c);
          const big = c.kind === 'rain' ? 'rain' : c.kind === 'dry' && !(c.main >= 0.5) ? '·' : inch(c.main) + '″';
          return `<td><div class="c ${shade(c)} ${c.fromNws ? '' : 'mod'}">${big}${r ? `<small>${r}</small>` : ''}</div></td>`; }).join('') + '</tr>').join('') + '</tbody>';

    drawDetail(g);
  }

  function drawDetail(g) {
    const s = SPOTS.find(x => x.id === state.sel) || SPOTS[0];
    const keys = state.keys;
    $('dname').textContent = s.name;
    $('dlinks').innerHTML = `<a href="https://forecast.weather.gov/MapClick.php?lat=${s.lat}&lon=${s.lon}">NWS forecast</a> · <a href="https://nwac.us/weather/forecast">NWAC mountain weather</a> · <a href="map.html?zone=${s.nwac}">${esc(s.zone)} avalanche map</a>`;
    const rows = keys.map(k => {
      const c = g[s.id][k], n = state.nws[s.id] && state.nws[s.id].blocks[k];
      const models = MODELS.map(m => { const b = state.om[s.id] && state.om[s.id][m.id] && state.om[s.id][m.id][k]; return b && b.snowIn != null ? inch(b.snowIn) : '–'; });
      let bar = '';
      if (c.lvl != null) {
        const w = s.top === s.base ? (c.lvl <= s.base ? 100 : 0) : Math.max(0, Math.min(100, (s.top - c.lvl) / (s.top - s.base) * 100));
        bar = `<span class="lv">${(Math.round(c.lvl / 100) * 100).toLocaleString()}′${n && n.lvlHiFt != null ? '' : '*'}</span><div class="bar"><i style="width:${w}%"></i></div>`;
      }
      return `<tr><th>${esc(when(k))}</th><td>${n && n.snowIn != null ? inch(n.snowIn) + '″' : '–'}</td>${models.map(v => `<td>${v}</td>`).join('')}<td>${c.water != null ? c.water.toFixed(2) + '″' : '–'}</td><td class="lvc">${bar}</td></tr>`;
    }).join('');
    $('detail').innerHTML = `<thead><tr><th></th><th>NWS</th>${MODELS.map(m => `<th>${m.label}</th>`).join('')}<th>Water</th><th>Snow level vs ${s.base === s.top ? s.base.toLocaleString() + ' ft' : s.base.toLocaleString() + '–' + s.top.toLocaleString() + ' ft'}</th></tr></thead><tbody>${rows}</tbody>`;
    loadText(s);
  }

  async function loadText(s) {
    const box = $('dtext');
    if (state.nwsText[s.id]) { box.innerHTML = state.nwsText[s.id]; return; }
    box.textContent = 'Loading the NWS text forecast…';
    try {
      const pt = await nwsPoint(s);
      const j = await getJSON(pt.text);
      const html = j.properties.periods.slice(0, 6).map(p => `<p><b>${esc(p.name)}:</b> ${esc(p.detailedForecast)}</p>`).join('');
      state.nwsText[s.id] = html;
      if (state.sel === s.id) box.innerHTML = html;
    } catch (e) { if (state.sel === s.id) box.textContent = 'The NWS text forecast didn’t load.'; }
  }

  $('grid').addEventListener('click', e => {
    const b = e.target.closest('button[data-id]');
    if (!b) return;
    state.sel = b.dataset.id; store.set('sf.sel', state.sel);
    draw();
    $('detailsec').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('refresh').addEventListener('click', refresh);

  const old = store.get('sf.last');
  if (old && old.keys) { state = { ...state, ...old }; draw(); }
  refresh();
})();
