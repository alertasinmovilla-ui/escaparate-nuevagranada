/* Escaparate Digital Nueva Granada - reproductor TV.
   ES5 puro (sin let/const, arrow, fetch, Promise, módulos) para navegadores antiguos (Tizen 2018). */
(function () {
  'use strict';
  var DATA_URL = 'data/listings.json', CONFIG_URL = 'data/config.json';
  var DEFAULTS = { slideSeconds: 15, photosPerListing: 3, promoEvery: 8, promoSeconds: 10, refreshMinutes: 10,
    promos: [], brand: { name: 'Inmobiliaria Nueva Granada' } };
  var cfg = DEFAULTS, listings = [], playlist = [], pos = -1, pending = null, promoIdx = 0;
  var timers = [], lastAdvance = new Date().getTime(), activeLayer = 0, imgCache = {}, imgOrder = [];
  var $ = function (id) { return document.getElementById(id); };
  var hash = location.hash || '';

  /* ---------- utilidades ---------- */
  function xhrJSON(url, ok, fail, headers) {
    var x = new XMLHttpRequest();
    x.open('GET', url + (url.indexOf('?') < 0 ? '?' : '&') + '_=' + new Date().getTime(), true);
    x.timeout = 20000;
    if (headers) {
      var k;
      for (k in headers) if (headers.hasOwnProperty(k)) x.setRequestHeader(k, headers[k]);
    }
    x.onreadystatechange = function () {
      if (x.readyState !== 4) return;
      noteServerDate(x);
      if (x.status === 200) {
        var d = null;
        try { d = JSON.parse(x.responseText); } catch (e) { d = null; }
        if (d) { ok(d); return; }
      }
      if (fail) fail();
    };
    x.ontimeout = function () { /* onreadystatechange gestiona el fallo */ };
    try { x.send(); } catch (e) { if (fail) fail(); }
  }

  /* ---------- hora del servidor (por si el reloj de la TV está mal) ---------- */
  var serverEpoch = null, serverLocalAt = 0;
  function noteServerDate(x) {
    try {
      var h = x.getResponseHeader && x.getResponseHeader('Date');
      if (!h) return;
      var t = Date.parse(h);
      if (!isNaN(t)) { serverEpoch = t; serverLocalAt = new Date().getTime(); }
    } catch (e) {}
  }
  function nowMs() {
    if (serverEpoch !== null) return serverEpoch + (new Date().getTime() - serverLocalAt);
    return new Date().getTime();
  }
  function parseIso(s) {
    if (!s) return NaN;
    var t = Date.parse(s);
    if (!isNaN(t)) return t;
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(s);
    if (!m) return NaN;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  }
  function specialActive() {
    var sp = cfg.special;
    if (!sp || sp.enabled === false) return false;
    var now = nowMs();
    var a = parseIso(sp.startsAt), b = parseIso(sp.endsAt);
    if (!isNaN(a) && now < a) return false;
    if (!isNaN(b) && now >= b) return false;
    return !!(sp.videoUrl || sp.photoUrl);
  }

  function merge(a, b) { var o = {}, k; for (k in a) o[k] = a[k]; for (k in b) if (b[k] !== null && b[k] !== undefined) o[k] = b[k]; return o; }
  function fmtNum(n) { var s = String(Math.round(n)), out = ''; while (s.length > 3) { out = '.' + s.slice(-3) + out; s = s.slice(0, -3); } return s + out; }
  function setText(id, t) { var el = $(id); el.textContent = t || ''; }
  function show(id, on) { var el = $(id); if (on) el.className = el.className.replace(/\s*hidden/g, ''); else if (el.className.indexOf('hidden') < 0) el.className += ' hidden'; }
  function cls(el, c, on) { var has = (' ' + el.className + ' ').indexOf(' ' + c + ' ') >= 0; if (on && !has) el.className += ' ' + c; if (!on && has) el.className = (' ' + el.className + ' ').replace(' ' + c + ' ', ' ').replace(/^\s+|\s+$/g, ''); }
  function later(fn, ms) { var t = setTimeout(fn, ms); timers.push(t); return t; }
  function clearTimers() { for (var i = 0; i < timers.length; i++) clearTimeout(timers[i]); timers = []; }
  function store(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function restore(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }

  /* ---------- escalado 1920x1080 a la pantalla real ---------- */
  function fit() {
    var w = window.innerWidth || document.documentElement.clientWidth, h = window.innerHeight || document.documentElement.clientHeight;
    var s = Math.min(w / 1920, h / 1080), st = $('stage');
    var tx = Math.round((w - 1920 * s) / 2), ty = Math.round((h - 1080 * s) / 2);
    var t = 'translate(' + tx + 'px,' + ty + 'px) scale(' + s + ')';
    st.style.webkitTransform = t; st.style.transform = t;
  }

  /* ---------- precarga de imágenes (caché limitada para ahorrar memoria) ---------- */
  function preload(url, cb) {
    var c = imgCache[url];
    if (c && c.done) { if (cb) cb(c.ok); return; }
    if (c) { if (cb) c.cbs.push(cb); return; }
    c = imgCache[url] = { done: false, ok: false, cbs: cb ? [cb] : [], img: new Image() };
    imgOrder.push(url);
    var finish = function (ok) { if (c.done) return; c.done = true; c.ok = ok; var l = c.cbs; c.cbs = []; for (var i = 0; i < l.length; i++) l[i](ok); };
    c.img.onload = function () { finish(true); };
    c.img.onerror = function () { finish(false); };
    setTimeout(function () { finish(false); }, 12000);
    c.img.src = url;
    while (imgOrder.length > 14) { var old = imgOrder.shift(); if (imgCache[old]) { imgCache[old].img.src = ''; delete imgCache[old]; } }
  }

  /* ---------- lista de reproducción ---------- */
  var playlistSpecialOn = null;
  function buildPlaylist(items) {
    var pl = [], n = 0, every = cfg.promoEvery || 8, havePromos = cfg.promos && cfg.promos.length;
    var spOn = specialActive(), spEvery = (cfg.special && cfg.special.every) || 3, pendF = false;
    playlistSpecialOn = spOn;
    for (var i = 0; i < items.length; i++) {
      pl.push({ kind: 'listing', item: items[i] });
      n++;
      var f = spOn && (n % spEvery === 0);
      var p = havePromos && (n % every === 0);
      if (p) pl.push({ kind: 'promo' });
      if (f && p) pendF = true;            /* no dos pantallas especiales seguidas: el destacado pasa tras la siguiente vivienda */
      else if (f) pl.push({ kind: 'special' });
      else if (pendF) { pl.push({ kind: 'special' }); pendF = false; }
    }
    if (pendF) {
      if (pl.length && pl[pl.length - 1].kind === 'promo' && pl.length > 1) {
        /* insertar tras la primera vivienda para no pegar F a P al dar la vuelta */
        pl.splice(1, 0, { kind: 'special' });
      } else {
        pl.push({ kind: 'special' });
      }
      pendF = false;
    }
    if (havePromos && (pl.length === 0 || pl[pl.length - 1].kind !== 'promo')) pl.push({ kind: 'promo' });
    return pl;
  }
  function applyPending() {
    if (!pending) return;
    var curKey = (playlist[pos] && playlist[pos].kind === 'listing') ? playlist[pos].item.key : null;
    listings = pending; pending = null;
    playlist = buildPlaylist(listings);
    pos = -1;
    if (curKey) for (var i = 0; i < playlist.length; i++) if (playlist[i].kind === 'listing' && playlist[i].item.key === curKey) { pos = i; break; }
  }

  /* ---------- pantallas ---------- */
  function setPhoto(url) {
    var next = 1 - activeLayer, a = $('ph' + next), b = $('ph' + activeLayer);
    a.style.backgroundImage = 'url("' + url.replace(/"/g, '%22') + '")';
    cls(a, 'on', true); cls(b, 'on', false);
    activeLayer = next;
  }
  function fillInfo(it) {
    var price = it.salePrice ? fmtNum(it.salePrice) + ' €' : (it.rentPrice ? fmtNum(it.rentPrice) + ' €/mes' : '');
    setText('price', price);
    setText('otype', it.offerType || '');
    var loc = it.city || '';
    if (it.zone && it.city && it.zone.toLowerCase() !== it.city.toLowerCase()) loc = it.zone + ', ' + it.city;
    else if (it.zone && !it.city) loc = it.zone;
    setText('loc', loc);
    show('sep1', !!(it.offerType && loc));
    var html = '';
    if (it.builtArea) html += '<div class="stat"><b>' + fmtNum(it.builtArea) + '</b><small>m²</small></div>';
    if (it.rooms) html += '<div class="stat"><b>' + it.rooms + '</b><small>' + (it.rooms === 1 ? 'dormitorio' : 'dormitorios') + '</small></div>';
    if (it.bathrooms) html += '<div class="stat"><b>' + it.bathrooms + '</b><small>' + (it.bathrooms === 1 ? 'baño' : 'baños') + '</small></div>';
    $('stats').innerHTML = html;
    setText('ref', it.ref ? 'Ref. ' + it.ref : '');
    setText('brandline', 'Infórmate en Inmobiliaria Nueva Granada');
    show('badge', !!it.featured);
  }
  function dots(n, i) {
    var h = ''; for (var k = 0; k < n; k++) h += '<span' + (k === i ? ' class="on"' : '') + '></span>';
    $('dots').innerHTML = n > 1 ? h : '';
  }

  function showListing(it, photos) {
    var info = $('info'), slide = (cfg.slideSeconds || 15) * 1000, per = Math.floor(slide / photos.length);
    var wasPromo = $('promo').className.indexOf(' on') >= 0;
    cls(info, 'fade', true);
    later(function () { fillInfo(it); cls(info, 'fade', false); }, wasPromo ? 0 : 700);
    setPhoto(photos[0]); dots(photos.length, 0);
    hideScreensExcept('listing'); stopVideo();
    for (var p = 1; p < photos.length; p++) (function (p) {
      later(function () { setPhoto(photos[p]); dots(photos.length, p); }, per * p);
    })(p);
    later(next, slide);
    prefetchNext();
  }
  function applyBrand() {
    var b = cfg.brand || {}, sm = b.logoSmUrl || b.logoUrl, wrap = $('flogoWrap');
    if (!wrap) return;
    if (sm) { $('flogo').src = sm; show('flogoWrap', true); }
    else show('flogoWrap', false);
  }
  function showPromo() {
    var ps = cfg.promos || [], pr = ps[promoIdx % ps.length] || {}, b = cfg.brand || {};
    promoIdx++;
    setText('ptitle', pr.title); setText('psub', pr.subtitle);
    setText('pname', b.name || '');
    if (b.logoUrl) { $('plogo').src = b.logoUrl; show('plogo', true); show('pname', false); }
    else { show('plogo', false); show('pname', !!(b.name)); }
    if (b.phone) { setText('pphone', b.phone); show('pphone', true); } else show('pphone', false);
    if (b.web) { setText('pweb', b.web); show('pweb', true); } else show('pweb', false);
    if (b.qrUrl) { $('pqr').src = b.qrUrl; show('pqrwrap', true); } else show('pqrwrap', false);
    applyBrand();
    hideScreensExcept('promo'); stopVideo();
    later(next, (cfg.promoSeconds || 10) * 1000);
    prefetchNext();
  }

  var videoReady = false, videoFailed = false, videoSrcSet = '';
  function hideScreensExcept(id) {
    var ids = ['listing', 'promo', 'special'], i;
    for (i = 0; i < ids.length; i++) cls($(ids[i]), 'on', ids[i] === id);
  }
  function stopVideo() {
    var v = $('svideo');
    if (!v) return;
    try { v.pause(); } catch (e) {}
  }
  function fillSpecial() {
    var sp = cfg.special || {};
    setText('sbadge', sp.badge || 'DESTACADO');
    var price = sp.salePrice ? fmtNum(sp.salePrice) + ' €' : '';
    setText('sprice', price);
    setText('sotype', sp.offerType || '');
    var loc = sp.city || '';
    if (sp.zone && sp.city && sp.zone.toLowerCase() !== sp.city.toLowerCase()) loc = sp.zone + ', ' + sp.city;
    else if (sp.zone && !sp.city) loc = sp.zone;
    setText('sloc', loc);
    show('ssep', !!(sp.offerType && loc));
    var html = '';
    if (sp.builtArea) html += '<div class="stat"><b>' + fmtNum(sp.builtArea) + '</b><small>m²</small></div>';
    if (sp.rooms) html += '<div class="stat"><b>' + sp.rooms + '</b><small>' + (sp.rooms === 1 ? 'dormitorio' : 'dormitorios') + '</small></div>';
    if (sp.bathrooms) html += '<div class="stat"><b>' + sp.bathrooms + '</b><small>' + (sp.bathrooms === 1 ? 'baño' : 'baños') + '</small></div>';
    $('sstats').innerHTML = html;
    setText('sref', sp.ref ? 'Ref. ' + sp.ref : '');
    setText('sbrand', 'Infórmate en Inmobiliaria Nueva Granada');
    var b = cfg.brand || {}, sm = b.logoSmUrl || b.logoUrl;
    if (sm) { $('slogo').src = sm; show('slogoWrap', true); } else show('slogoWrap', false);
  }
  function showSpecialPhoto() {
    var sp = cfg.special || {};
    var ph = $('sphoto'), v = $('svideo');
    if (sp.photoUrl) ph.style.backgroundImage = 'url("' + sp.photoUrl.replace(/"/g, '%22') + '")';
    cls(ph, 'on', true);
    if (v) v.style.opacity = '0';
  }
  function prepareVideo() {
    var sp = cfg.special || {}, v = $('svideo');
    if (!v || !sp.videoUrl || videoFailed) return;
    if (videoSrcSet === sp.videoUrl) return;
    videoSrcSet = sp.videoUrl;
    v.muted = true;
    v.setAttribute('muted', 'muted');
    v.onerror = function () { videoFailed = true; };
    v.oncanplay = function () { videoReady = true; };
    v.src = sp.videoUrl;
    try { v.load(); } catch (e) {}
  }
  function showSpecial() {
    var sp = cfg.special || {};
    var secs = sp.seconds || 30;
    var v = $('svideo');
    fillSpecial();
    hideScreensExcept('special');
    cls($('sphoto'), 'on', false);
    if (v) v.style.opacity = '1';
    prepareVideo();
    var startedPlay = false;
    var usePhoto = function () { showSpecialPhoto(); };
    if (!sp.videoUrl || videoFailed) {
      usePhoto();
    } else {
      try { v.currentTime = 0; } catch (e) {}
      var pr = null;
      try { pr = v.play(); } catch (e) { usePhoto(); }
      if (pr && typeof pr.then === 'function') {
        pr.then(function () { startedPlay = true; }, function () { usePhoto(); });
      }
      later(function () {
        if (videoFailed) { usePhoto(); return; }
        if (v.paused && v.currentTime < 0.2) usePhoto();
      }, 6000);
    }
    later(function () { stopVideo(); next(); }, secs * 1000);
    prefetchNext();
  }

  function photosFor(it) { return (it.photos || []).slice(0, Math.max(1, Math.min(3, cfg.photosPerListing || 3))); }
  function prefetchNext() {
    for (var k = 1; k <= playlist.length; k++) {
      var e = playlist[(pos + k) % playlist.length];
      if (e && e.kind === 'listing') { var ph = photosFor(e.item); for (var i = 0; i < ph.length; i++) preload(ph[i]); return; }
    }
  }

  var tries = 0;
  function next() {
    clearTimers();
    lastAdvance = new Date().getTime();
    if (pos === -1 || pos >= playlist.length - 1) applyPending(); else if (pending && playlist[pos] && playlist[pos].kind === 'promo') applyPending();
    // Si el destacado caduca (o empieza) mientras la tele sigue encendida, se rehace la lista sin esperar a nuevos datos.
    if (playlist.length && playlistSpecialOn !== null && specialActive() !== playlistSpecialOn && listings.length) {
      pending = listings;
      applyPending();
    }
    if (!playlist.length) { // sin datos aún: promo en bucle (nunca pantalla negra)
      if (cfg.promos && cfg.promos.length) showPromo(); else later(next, 5000);
      return;
    }
    pos = (pos + 1) % playlist.length;
    var e = playlist[pos];
    if (e.kind === 'promo') { tries = 0; showPromo(); return; }
    if (e.kind === 'special') { tries = 0; showSpecial(); return; }
    var photos = photosFor(e.item);
    // Esperamos a que la 1ª foto cargue; si falla, saltamos la vivienda (la anterior sigue en pantalla)
    preload(photos[0], function (ok) {
      if (!ok) { if (++tries > 20) { tries = 0; later(next, 3000); } else next(); return; }
      tries = 0;
      var ready = [photos[0]], left = photos.length - 1, done = false;
      var go = function () { if (done) return; done = true; showListing(e.item, ready); };
      if (!left) { go(); return; }
      for (var i = 1; i < photos.length; i++) (function (u) {
        preload(u, function (ok2) { if (ok2) ready.push(u); if (--left === 0) go(); });
      })(photos[i]);
      setTimeout(go, 4000); // no esperamos más de 4 s por fotos secundarias
    });
  }

  /* ---------- datos ---------- */
  function applyConfig(c, changedPlaylist) {
    if (!c) return;
    var changed = JSON.stringify(c) !== JSON.stringify(cfg._raw || null);
    cfg = merge(DEFAULTS, c); cfg._raw = c; store('ng_cfg', c); applyBrand();
    if (changed && changedPlaylist && !pending && listings.length) pending = listings;
  }
  function applyListings(items, first) {
    if (items && items.length) {
      var i, it, clean = [];
      for (i = 0; i < items.length; i++) {
        it = {};
        for (var k in items[i]) if (items[i].hasOwnProperty(k) && k !== 'agency' && k !== 'agencyNumber') it[k] = items[i][k];
        clean.push(it);
      }
      items = clean;
      store('ng_listings', items);
      pending = items;
      if (first) { applyPending(); startAt(); }
    } else if (first) { fallback(); }
  }
  function loadData(first) {
    var gotList = function () {
      xhrJSON(DATA_URL, function (d) {
        applyListings(d && d.listings, first);
      }, function () { if (first) fallback(); });
    };
    xhrJSON(CONFIG_URL, function (c) {
      applyConfig(c, !first);
      gotList();
    }, gotList);
  }
  function fallback() {
    var c = restore('ng_cfg'), l = restore('ng_listings');
    if (c && !cfg._raw) { cfg = merge(DEFAULTS, c); cfg._raw = c; } applyBrand();
    if (l && l.length) { pending = l; applyPending(); }
    startAt();
  }
  var started = false;
  function startAt() {
    if (started) return; started = true;
    var m = /i=(\d+)/.exec(hash);
    if (/special/.test(hash)) { for (var i = 0; i < playlist.length; i++) if (playlist[i].kind === 'special') { pos = i - 1; break; } }
    else if (/promo/.test(hash)) { for (var i = 0; i < playlist.length; i++) if (playlist[i].kind === 'promo') { pos = i - 1; break; } }
    else if (m) pos = parseInt(m[1], 10) - 1;
    next();
  }

  window.__ngDebug = function () { var k = []; for (var i = 0; i < playlist.length; i++) k.push(playlist[i].kind === 'promo' ? 'P' : (playlist[i].kind === 'special' ? 'S' : 'L')); return { pos: pos, len: playlist.length, kinds: k.join('').slice(0, 30), promos: (cfg.promos || []).length }; };
  /* ---------- arranque ---------- */
  fit();
  window.onresize = fit;
  var c0 = restore('ng_cfg'); if (c0) { cfg = merge(DEFAULTS, c0); cfg._raw = c0; } applyBrand();
  loadData(true);
  setTimeout(function () { if (!started) fallback(); }, 25000);
  setInterval(function () { loadData(false); }, Math.max(1, cfg.refreshMinutes || 10) * 60000);
  // Vigilante: si algo se atasca, avanzamos
  setInterval(function () {
    if (new Date().getTime() - lastAdvance > ((cfg.slideSeconds || 15) * 3 + 20) * 1000) next();
  }, 10000);
  // Recarga completa cada 12 h (libera memoria) solo si el servidor responde
  setTimeout(function () {
    xhrJSON(DATA_URL, function () { location.reload(); }, null);
  }, 12 * 3600 * 1000);
})();
