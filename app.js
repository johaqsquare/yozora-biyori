/**
 * 夜空日和 — 画面操作・センサー・状態管理
 */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const RAD = Math.PI / 180;
  const pad = (n) => String(n).padStart(2, '0');
  const hm = (d) => (d ? `${d.getHours()}:${pad(d.getMinutes())}` : 'なし');
  const md = (d) => `${d.getMonth() + 1}/${d.getDate()}（${'日月火水木金土'[d.getDay()]}）`;
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const direction = (az) => ['北', '北東', '東', '南東', '南', '南西', '西', '北西'][Math.round(az / 45) % 8];

  // 保存（プライベートブラウズ等で使えなくても動くようにする）
  const store = {
    get(key, fallback) {
      try { const v = JSON.parse(localStorage.getItem('yozora_' + key)); return v === null ? fallback : v; } catch (_) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem('yozora_' + key, JSON.stringify(value)); } catch (_) {}
    }
  };

  const state = {
    loc: store.get('loc', { lat: 35.6762, lon: 139.6503, name: '東京' }),
    options: Object.assign({ lines: true, constNames: true, starNames: true, planets: true, milkyway: true, horizon: true }, store.get('options', {})),
    date: new Date(),
    live: true,
    fov: 78,
    az: 150, alt: 16,
    sensor: false,
    arMode: false,
    stream: null,
    sensorCam: null,
    userOffset: store.get('offset', 0),
    selected: null,
    guide: null,
    weather: null,
    weatherStatus: 'loading',
    night: Conditions.nightOf(new Date())
  };

  const canvas = $('sky');
  const g = canvas.getContext('2d');
  let w = 0, h = 0;
  function resize() {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = w * ratio;
    canvas.height = h * ratio;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  // =====================================================================
  // 天体の位置
  // =====================================================================
  let cache = null;
  function sky() {
    const key = Math.floor(state.date.getTime() / 1000) + ':' + state.loc.lat + ':' + state.loc.lon;
    if (cache && cache.key === key) return cache;
    const observer = Conditions.observerOf(state.loc);
    const bodies = SKY_DATA.PLANETS.map((info) => {
      const hz = Conditions.bodyHorizon(info.id, state.date, observer);
      return { id: info.id, info, v: Sky.horVec(hz.azimuth, hz.altitude), illum: info.id === 'Moon' ? Astronomy.Illumination('Moon', state.date).phase_fraction : 1 };
    });
    const night = Conditions.nightOf(state.date);
    const meteors = SKY_DATA.METEOR_SHOWERS.filter((m) => Math.abs(Conditions.meteorDistance(m, night)) <= 14);
    cache = { key, rotate: Sky.makeRotation(state.date, observer), bodies, meteors };
    return cache;
  }

  /** id → { id, kind, name, desc, v(東北天), extra } */
  function findTarget(id) {
    const s = sky();
    const body = s.bodies.find((b) => b.id === id);
    if (body) return { id, kind: id === 'Sun' ? '恒星' : id === 'Moon' ? '衛星' : '惑星', name: body.info.ja, desc: body.info.desc, v: body.v };
    if (id === 'MilkyWay') return { id, kind: '銀河', name: '天の川', v: s.rotate(Sky.galCenter), extra: [['方向', 'いて座'], ['見ごろ', '夏（7〜8月）']],
      desc: '私たちの太陽系がある天の川銀河を、内側から見た光の帯です。空をぐるっと一周していて、ここでは帯がいちばん濃い「中心」を目印にしています。日本では夏の夜、南の低い空に見えます。月明かりと街明かりが少ない場所ほど、くっきり見えます。' };
    const star = SKY_DATA.BRIGHT_STARS.find((x) => x.id === id);
    if (star) return { id, kind: '恒星', name: star.ja, desc: star.desc, v: s.rotate(Sky.eqVec(star.ra * 15, star.dec)), extra: [['明るさ', star.mag + '等'], ['距離', star.dist]] };
    const met = SKY_DATA.METEOR_SHOWERS.find((x) => x.id === id);
    if (met) return { id, kind: '流星群', name: met.ja, desc: met.desc, v: s.rotate(Sky.eqVec(met.ra * 15, met.dec)), extra: [['極大', `${met.peakMonth}/${met.peakDay}ごろ`], ['出現数', met.zhr]] };
    const con = SKY_DATA.CONSTELLATIONS[id];
    const center = Sky.centers.find((c) => c.id === id);
    if (con && center) return { id, kind: '星座', name: con.ja, desc: con.desc, v: s.rotate(center.v), extra: [['見ごろ', con.season]] };
    return null;
  }

  function allTargets() {
    return [
      ...SKY_DATA.PLANETS.map((p) => ({ id: p.id, words: p.ja + p.en })),
      { id: 'MilkyWay', words: '天の川あまのがわ銀河系天の川銀河ミルキーウェイMilky Wayいて座' },
      ...Object.entries(SKY_DATA.CONSTELLATIONS).sort((a, b) => b[1].popular - a[1].popular).map(([id, c]) => ({ id, words: c.ja + c.en })),
      ...SKY_DATA.BRIGHT_STARS.map((s) => ({ id: s.id, words: s.ja + s.en })),
      ...SKY_DATA.METEOR_SHOWERS.map((m) => ({ id: m.id, words: m.ja + m.en }))
    ];
  }

  // =====================================================================
  // カメラの向き
  // =====================================================================
  function manualCam() {
    const f = Sky.horVec(state.az, state.alt);
    const r = [Math.cos(state.az * RAD), -Math.sin(state.az * RAD), 0];
    const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
    return { r, u, f };
  }

  const orient = { absolute: false, iosOffset: null, iosCalibrated: false, got: false, timer: 0 };

  /** 日本付近の磁気偏角（国土地理院の2020年の近似式。東が正） */
  function declination() {
    const { lat, lon } = state.loc;
    if (lat < 20 || lat > 46 || lon < 122 || lon > 154) return 0;
    const p = lat - 37, l = lon - 138;
    return -(495.822 + 18.462 * p - 7.726 * l + 0.007 * p * p - 0.007 * p * l - 0.655 * l * l) / 60;
  }

  function onOrientation(e) {
    if (!state.sensor || e.beta === null || e.gamma === null || e.alpha === null) return;
    const compass = e.webkitCompassHeading;
    let alpha = e.alpha;

    if (typeof compass === 'number' && compass >= 0) {
      // iOS: alpha は相対値。コンパス値はスマホを上へ向けると反転するので、
      // 寝かせ気味のときだけ北との差を測り、あとはジャイロの滑らかな値を使う
      const flat = e.beta > -30 && e.beta < 65 && Math.abs(e.gamma) < 45;
      const diff = (360 - compass - e.alpha + 720) % 360;
      if (flat) {
        if (!orient.iosCalibrated) orient.iosOffset = diff;
        else orient.iosOffset += ((diff - orient.iosOffset + 540) % 360 - 180) * 0.03;
        orient.iosCalibrated = true;
      } else if (orient.iosOffset === null) {
        orient.iosOffset = diff;
      }
      alpha += orient.iosOffset;
      orient.absolute = true;
      showHint(orient.iosCalibrated ? '' : '方角を合わせます。スマホを一度、胸の前で寝かせてください');
    } else {
      const isAbsolute = e.type === 'deviceorientationabsolute' || e.absolute === true;
      if (orient.absolute && !isAbsolute) return;
      orient.absolute = orient.absolute || isAbsolute;
      showHint(orient.absolute ? '' : '方角センサーがないため、画面を左右になぞって向きを合わせてください');
    }
    orient.got = true;

    const a = alpha * RAD, b = e.beta * RAD, c = e.gamma * RAD;
    const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cg = Math.cos(c), sg = Math.sin(c);
    const x = [ca * cg - sa * sb * sg, sa * cg + ca * sb * sg, -cb * sg];
    const y = [-sa * cb, ca * cb, sb];
    const z = [ca * sg + sa * sb * cg, sa * sg - ca * sb * cg, cb * cg];
    const th = ((screen.orientation ? screen.orientation.angle : window.orientation) || 0) * RAD;
    const r = x.map((v, i) => v * Math.cos(th) - y[i] * Math.sin(th));
    const u = x.map((v, i) => v * Math.sin(th) + y[i] * Math.cos(th));
    state.sensorCam = { r, u, f: z.map((v) => -v) };
  }

  const norm = (v) => { const n = Math.hypot(...v) || 1; return v.map((x) => x / n); };
  let smooth = null;
  function currentCam(dt) {
    if (!state.sensor || !state.sensorCam) { smooth = null; return manualCam(); }
    const c = (declination() + state.userOffset) * RAD;
    const yaw = (v) => [v[0] * Math.cos(c) + v[1] * Math.sin(c), -v[0] * Math.sin(c) + v[1] * Math.cos(c), v[2]];
    const goal = { f: yaw(state.sensorCam.f), u: yaw(state.sensorCam.u) };
    const k = smooth ? 1 - Math.exp(-dt / 90) : 1;
    smooth = smooth || goal;
    const f = norm(smooth.f.map((v, i) => v + (goal.f[i] - v) * k));
    let u = smooth.u.map((v, i) => v + (goal.u[i] - v) * k);
    const d = Sky.dot(u, f);
    u = norm(u.map((v, i) => v - f[i] * d));
    smooth = { f, u };
    const r = [f[1] * u[2] - f[2] * u[1], f[2] * u[0] - f[0] * u[2], f[0] * u[1] - f[1] * u[0]];
    // 指で操作に戻ったとき同じ方向を向くようにする
    const now = Sky.azAlt(f);
    state.az = now.az;
    state.alt = Math.max(-80, Math.min(88, now.alt));
    return { r, u, f };
  }

  function showMode() {
    $('mode-touch').classList.toggle('on', !state.sensor);
    $('mode-sensor').classList.toggle('on', state.sensor);
  }

  async function setSensor(on) {
    if (!on) {
      state.sensor = false;
      showMode();
      toast('なぞるモード：指で空を動かします');
      clearTimeout(orient.timer);
      window.removeEventListener('deviceorientation', onOrientation);
      window.removeEventListener('deviceorientationabsolute', onOrientation);
      showHint('');
      return;
    }
    try {
      // iOS はタップ直後にしか許可を求められない
      if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        if (await DeviceOrientationEvent.requestPermission() !== 'granted') {
          toast('センサーが許可されていません。Safariを開き直して許可してください');
          return;
        }
      }
    } catch (_) {
      toast('センサーを使えませんでした');
      return;
    }
    Object.assign(orient, { absolute: false, iosOffset: null, iosCalibrated: false, got: false });
    state.sensor = true;
    state.sensorCam = null;
    showMode();
    toast('かざすモード：スマホを向けた方向の空が見えます');
    window.addEventListener('deviceorientationabsolute', onOrientation);
    window.addEventListener('deviceorientation', onOrientation);
    orient.timer = setTimeout(() => {
      if (!orient.got) {
        setSensor(false);
        toast('センサーが見つかりません。指でながめるモードにします');
      }
    }, 2500);
    if (navigator.wakeLock) navigator.wakeLock.request('screen').catch(() => {});
  }

  async function setCamera(on) {
    const video = $('camera');
    if (!on) {
      if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
      state.stream = null;
      state.arMode = false;
      video.hidden = true;
      $('btn-camera').classList.remove('on');
      return;
    }
    // iOS のセンサー許可はタップ直後に求める必要があるので先に呼ぶ
    if (!state.sensor) await setSensor(true);
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      video.srcObject = state.stream;
      video.hidden = false;
      await video.play();
      state.arMode = true;
      $('btn-camera').classList.add('on');
    } catch (_) {
      setCamera(false);
      toast('カメラを使えませんでした');
    }
  }

  // =====================================================================
  // 指の操作
  // =====================================================================
  const pointers = new Map();
  let moved = 0, pinch = 0, hits = [];
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    if (!pointers.size) moved = 0;
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    pinch = 0;
  });
  canvas.addEventListener('pointermove', (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    const dx = e.clientX - prev[0], dy = e.clientY - prev[1];
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    moved += Math.abs(dx) + Math.abs(dy);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch) state.fov = Math.max(30, Math.min(100, state.fov * pinch / d));
      pinch = d;
      moved += 20;
      return;
    }
    const scale = state.fov / Math.max(w, h);
    if (state.sensor) {
      state.userOffset = ((state.userOffset - dx * scale + 540) % 360) - 180;
      store.set('offset', state.userOffset);
    } else {
      state.az = (state.az - dx * scale + 360) % 360;
      state.alt = Math.max(-80, Math.min(88, state.alt + dy * scale));
    }
  });
  const release = (e) => {
    if (!pointers.delete(e.pointerId) || pointers.size || moved > 10 || e.type !== 'pointerup') return;
    let best = null;
    hits.forEach((t) => {
      const d = Math.hypot(t.x - e.clientX, t.y - e.clientY);
      if (d <= t.radius && (!best || d < best.d)) best = { id: t.id, d };
    });
    if (best) openDetail(best.id); else closeSheets();
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('wheel', (e) => { state.fov = Math.max(30, Math.min(100, state.fov + e.deltaY * 0.04)); }, { passive: true });

  // =====================================================================
  // 描画ループ
  // =====================================================================
  let last = 0, lastClock = '';
  function frame(t) {
    const dt = Math.min(100, t - last);
    last = t;
    if (state.live) state.date = new Date();
    const s = sky();
    const cam = currentCam(dt);
    const out = Sky.render(g, { cam, fov: state.fov, w, h, time: t, options: state.options, arMode: state.arMode, rotate: s.rotate, bodies: s.bodies, meteors: s.meteors, selected: state.selected });
    hits = out.targets;
    drawGuide(cam, out.project);

    const clock = `${md(state.date)} ${hm(state.date)}${state.live ? '' : '（時間移動中）'}`;
    if (clock !== lastClock) $('time-text').textContent = lastClock = clock;
    requestAnimationFrame(frame);
  }

  function drawGuide(cam, project) {
    if (!state.guide) return;
    const t = findTarget(state.guide);
    const pos = Sky.azAlt(t.v);
    const p = project(t.v);
    const inView = p && p[0] > 30 && p[0] < w - 30 && p[1] > 90 && p[1] < h - 190;
    const under = pos.alt < 0 ? '（いまは地平線の下）' : '';
    const text = inView ? `${t.name}はここ！${under}` : `${t.name}は${direction(pos.az)}・高さ${Math.round(pos.alt)}°${under}`;
    if ($('guide-text').textContent !== text) $('guide-text').textContent = text;
    g.save();
    g.strokeStyle = g.fillStyle = '#ffe27a';
    if (inView) {
      g.lineWidth = 3;
      g.setLineDash([8, 7]);
      g.lineDashOffset = -last / 40;
      g.beginPath();
      g.arc(p[0], p[1], 34, 0, 7);
      g.stroke();
    } else {
      const x = Sky.dot(t.v, cam.r), y = -Sky.dot(t.v, cam.u);
      const a = Math.atan2(y, x || 1e-6);
      const rad = Math.min(w, h) * 0.32 + Math.sin(last / 220) * 6;
      g.translate(w / 2 + Math.cos(a) * rad, h / 2 + Math.sin(a) * rad);
      g.rotate(a);
      g.lineJoin = 'round';
      g.lineWidth = 8;
      g.beginPath();
      g.moveTo(22, 0);
      g.lineTo(-12, -16);
      g.lineTo(-4, 0);
      g.lineTo(-12, 16);
      g.closePath();
      g.stroke();
      g.fill();
    }
    g.restore();
  }

  function startGuide(id) {
    state.guide = state.selected = id;
    $('guide-chip').hidden = false;
    closeSheets();
    if (!state.sensor) {
      const pos = Sky.azAlt(findTarget(id).v);
      state.az = pos.az;
      state.alt = Math.max(-30, Math.min(85, pos.alt));
    }
  }

  // =====================================================================
  // 月のキャラクター
  // =====================================================================
  function face(score, phase) {
    const lit = Math.max(0.12, (1 - Math.cos(phase * RAD)) / 2); // 新月でも細い光を残す
    const k = Math.abs(1 - 2 * lit) * 40;
    const waxing = phase < 180;
    const shape = `M50 10 A40 40 0 0 1 50 90 A${k.toFixed(1)} 40 0 0 ${lit < 0.5 ? 0 : 1} 50 10Z`;
    const mouth = score >= 60 ? '<path d="M41 57 Q50 70 59 57Z" fill="#4a3a6e"/>'
      : score >= 30 ? '<path d="M43 60 Q50 66 57 60" />'
        : '<path d="M43 64 Q50 58 57 64" />';
    const eyes = score >= 20
      ? '<circle cx="38" cy="48" r="4" fill="#4a3a6e" stroke="none"/><circle cx="62" cy="48" r="4" fill="#4a3a6e" stroke="none"/>'
      : '<path d="M32 48h12M56 48h12"/>';
    // 顔が読めるように、影の部分も淡く塗る
    return `<svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="40" fill="#b9b2ee"/>
      <path d="${shape}" fill="#ffe98f" ${waxing ? '' : 'transform="matrix(-1 0 0 1 100 0)"'}/>
      <g fill="none" stroke="#4a3a6e" stroke-width="3.5" stroke-linecap="round">${eyes}${mouth}</g>
      <g fill="#ff8fb4" opacity=".6"><ellipse cx="28" cy="59" rx="7" ry="4.5"/><ellipse cx="72" cy="59" rx="7" ry="4.5"/></g>
      <path d="M88 8q0 7 7 7q-7 0-7 7q0-7-7-7q7 0 7-7Z" fill="#fff"/></svg>`;
  }

  // =====================================================================
  // 夜空日和
  // =====================================================================
  function updateMood() {
    const now = new Date();
    const night = Conditions.nightOf(now);
    const e = Conditions.evaluate(night, state.loc, state.weather, now);
    const moon = Conditions.moonInfo(night, state.loc);
    $('mood-face').innerHTML = $('splash-face').innerHTML = face(e.score, moon.phase);
    $('mood-title').textContent = e.title;
    const weather = state.weatherStatus === 'ok' ? '' : state.weatherStatus === 'loading' ? '（雲を確認中）' : '（雲は未取得）';
    $('mood-sub').textContent = `ねらい目 ${hm(e.best.start.date)}ごろ・月齢${moon.age.toFixed(1)}${weather}`;
    $('mood-score').textContent = e.score;
  }

  const stat = (label, value) => `<div class="stat"><small>${label}</small><b>${esc(value)}</b></div>`;

  function renderNight() {
    const now = new Date();
    const tonight = Conditions.nightOf(now);
    $('days').innerHTML = '';
    for (let i = 0; i < 7; i++) {
      const d = Conditions.addDays(tonight, i);
      const e = Conditions.evaluate(d, state.loc, state.weather, now);
      const b = document.createElement('button');
      b.className = 'day' + (d.getTime() === state.night.getTime() ? ' on' : '');
      b.innerHTML = `${i === 0 ? '今夜' : `${d.getMonth() + 1}/${d.getDate()}`}<b>${e.score}</b>${e.hasWeather ? '' : '月のみ'}`;
      b.onclick = () => { state.night = d; renderNight(); };
      $('days').appendChild(b);
    }

    const e = Conditions.evaluate(state.night, state.loc, state.weather, now);
    const moon = Conditions.moonInfo(state.night, state.loc);
    const p = e.peak;
    const temp = p.temp === null ? '' : `<p>気温は${Math.round(p.temp)}℃くらい。${p.temp < 8 ? 'しっかり着込んでね。' : p.temp < 17 ? '上着があると安心です。' : '過ごしやすそうです。'}</p>`;
    const end = new Date(e.best.end.date.getTime() + 3600e3);
    $('night-summary').innerHTML = `<div class="summary"><small class="tag">${md(state.night)}の夜 ・ ${e.score}点</small><strong>${e.title}</strong>
      <p>${e.score >= 20 ? `ねらい目は ${hm(e.best.start.date)}〜${hm(end)}。` : ''}${e.reason}。</p>${temp}</div>`;

    $('hours').innerHTML = e.hours.map((x) => {
      const best = x === e.best.start || x === e.best.end;
      const icon = x.cloud === null ? '' : x.rain >= 60 ? '☔' : x.cloud >= 70 ? '☁️' : x.cloud >= 30 ? '⛅' : '✨';
      return `<div class="hour${best ? ' best' : ''}" title="${x.score}点"><em>${icon}</em><div class="bar"><i style="height:${x.score}%"></i></div>${x.date.getHours()}</div>`;
    }).join('');

    $('moon-info').innerHTML = stat('月の形', moon.name) + stat('月齢', moon.age.toFixed(1)) + stat('明るい部分', Math.round(moon.illum * 100) + '%')
      + stat('月の出', hm(moon.rise)) + stat('月の入り', hm(moon.set))
      + stat('雲の量', p.cloud === null ? '未取得' : p.cloud + '%');

    renderRecommend(p.date);
    $('weather-note').textContent = (state.weatherStatus === 'error' ? '天気を取得できなかったため、月と暗さだけで計算しています。' : '点数は暗さ・雲・雨・月明かりから計算した目安です。') + '街明かりは含みません。';
  }

  function renderRecommend(when) {
    const observer = Conditions.observerOf(state.loc);
    const rotate = Sky.makeRotation(when, observer);
    const list = [];
    SKY_DATA.METEOR_SHOWERS.forEach((m) => {
      const d = Conditions.meteorDistance(m, state.night);
      if (d >= -3 && d <= 14) list.push({ id: m.id, name: m.ja, note: d === 0 ? 'この夜が極大のころ！' : d > 0 ? `極大まであと${d}日` : '極大をすぎたばかり', v: rotate(Sky.eqVec(m.ra * 15, m.dec)), rank: 100 - Math.abs(d) });
    });
    ['Moon', 'Venus', 'Jupiter', 'Saturn', 'Mars'].forEach((id, i) => {
      const hz = Conditions.bodyHorizon(id, when, observer);
      if (hz.altitude < 10) return;
      const info = SKY_DATA.PLANETS.find((p) => p.id === id);
      list.push({ id, name: info.ja, note: id === 'Moon' ? '双眼鏡でクレーターも' : '明るくて見つけやすい惑星', v: Sky.horVec(hz.azimuth, hz.altitude), rank: 70 - i });
    });
    const gcAlt = Sky.azAlt(rotate(Sky.galCenter)).alt;
    const moonHi = Conditions.bodyHorizon('Moon', when, observer).altitude > 0 && Astronomy.Illumination('Moon', when).phase_fraction > 0.5;
    if (gcAlt > 8 && !moonHi) list.push({ id: 'MilkyWay', name: '天の川の中心', note: 'いて座の方向。暗い場所で', v: rotate(Sky.galCenter), rank: 75 });
    Object.entries(SKY_DATA.CONSTELLATIONS).filter(([, c]) => c.popular >= 5).forEach(([id, c]) => {
      const center = Sky.centers.find((x) => x.id === id);
      const v = rotate(center.v);
      const alt = Sky.azAlt(v).alt;
      if (alt > 20) list.push({ id, name: c.ja, note: c.season + 'の星座', v, rank: 40 - Math.abs(alt - 50) / 3 });
    });
    $('recommend').innerHTML = '';
    list.sort((a, b) => b.rank - a.rank).slice(0, 7).forEach((x) => {
      const pos = Sky.azAlt(x.v);
      addItem($('recommend'), x.name, x.note, pos.alt > 0 ? `${hm(when)} ${direction(pos.az)}<br>高さ${Math.round(pos.alt)}°` : 'のちほど昇る', () => {
        setTime(when);
        startGuide(x.id);
      });
    });
  }

  function addItem(parent, name, note, right, onClick) {
    const b = document.createElement('button');
    b.className = 'item';
    b.innerHTML = `<span><b>${esc(name)}</b><small>${esc(note)}</small></span><span>${right}</span>`;
    b.onclick = onClick;
    parent.appendChild(b);
  }

  let weatherSeq = 0;
  async function loadWeather() {
    const seq = ++weatherSeq;
    state.weatherStatus = 'loading';
    state.weather = null;
    updateMood();
    try {
      const data = await Conditions.fetchWeather(state.loc);
      if (seq !== weatherSeq) return;
      state.weather = data;
      state.weatherStatus = 'ok';
    } catch (err) {
      if (seq !== weatherSeq) return;
      console.warn('天気を取得できません', err);
      state.weatherStatus = 'error';
    }
    updateMood();
    if (!$('sheet-night').hidden) renderNight();
  }

  // =====================================================================
  // シートと各種操作
  // =====================================================================
  function closeSheets() {
    document.querySelectorAll('.sheet').forEach((s) => (s.hidden = true));
    if (!state.guide) state.selected = null;
  }
  function openSheet(id) {
    closeSheets();
    $(id).hidden = false;
  }

  function openDetail(id) {
    const t = findTarget(id);
    if (!t) return;
    openSheet('sheet-detail');
    state.selected = id;
    const pos = Sky.azAlt(t.v);
    $('detail-kind').textContent = t.kind;
    $('detail-name').textContent = t.name;
    $('detail-desc').textContent = t.desc;
    $('detail-stats').innerHTML = stat('方角', direction(pos.az)) + stat('高さ', Math.round(pos.alt) + '°') + stat('いま', pos.alt > 0 ? '空の上' : '地平線の下')
      + (t.extra || []).map(([a, b]) => stat(a, b)).join('');
    $('detail-guide').onclick = () => startGuide(id);
  }

  function renderSearch() {
    const q = $('search-input').value.trim().toLowerCase();
    const box = $('search-results');
    box.innerHTML = '';
    allTargets().filter((t) => !q || t.words.toLowerCase().includes(q)).slice(0, 40).forEach((x) => {
      const t = findTarget(x.id);
      const pos = Sky.azAlt(t.v);
      addItem(box, t.name, t.kind, pos.alt > 0 ? `${direction(pos.az)}・${Math.round(pos.alt)}°` : '地平線の下', () => openDetail(x.id));
    });
    if (!box.children.length) box.innerHTML = '<p class="note">見つかりませんでした</p>';
  }

  function setTime(date) {
    state.date = new Date(date);
    state.live = false;
    syncTime();
  }
  function syncTime() {
    const night = Conditions.nightOf(state.date);
    const minutes = (state.date - new Date(night.getFullYear(), night.getMonth(), night.getDate(), 17)) / 60000;
    $('time-range').value = Math.max(0, Math.min(840, minutes));
    $('date-input').value = ymd(night);
    $('time-title').textContent = `${md(state.date)} ${hm(state.date)}`;
  }
  function moveNight(night) {
    const minutes = Number($('time-range').value);
    setTime(new Date(night.getFullYear(), night.getMonth(), night.getDate(), 17, minutes));
  }

  let toastTimer = 0;
  function toast(message) {
    $('toast').textContent = message;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ($('toast').hidden = true), 3500);
  }
  function showHint(message) {
    const el = $('hint');
    if (el.textContent !== message) el.textContent = message;
    el.hidden = !message;
  }

  function setLocation(lat, lon, name) {
    state.loc = { lat, lon, name };
    store.set('loc', state.loc);
    $('place-name').textContent = '📍' + name;
    loadWeather();
  }

  function setupUI() {
    document.querySelectorAll('.sheet .x').forEach((b) => (b.onclick = closeSheets));
    $('mode-touch').onclick = () => { closeSheets(); if (state.sensor) setSensor(false); };
    $('mode-sensor').onclick = () => { closeSheets(); if (!state.sensor) setSensor(true); };
    $('btn-camera').onclick = () => setCamera(!state.arMode);
    $('btn-night').onclick = $('mood').onclick = () => { state.night = Conditions.nightOf(new Date()); openSheet('sheet-night'); renderNight(); };
    $('btn-time').onclick = () => { openSheet('sheet-time'); syncTime(); };
    $('btn-search').onclick = () => { openSheet('sheet-search'); renderSearch(); };
    $('btn-settings').onclick = $('chip-place').onclick = () => { openSheet('sheet-settings'); $('calib-value').textContent = Math.round(state.userOffset) + '°'; };
    $('search-input').oninput = renderSearch;
    $('guide-end').onclick = () => { state.guide = state.selected = null; $('guide-chip').hidden = true; };

    $('time-range').oninput = () => moveNight(Conditions.nightOf(state.date));
    $('date-input').onchange = (e) => { if (e.target.value) moveNight(new Date(e.target.value + 'T00:00')); };
    $('day-prev').onclick = () => moveNight(Conditions.addDays(Conditions.nightOf(state.date), -1));
    $('day-next').onclick = () => moveNight(Conditions.addDays(Conditions.nightOf(state.date), 1));
    $('time-now').onclick = () => { state.live = true; state.date = new Date(); syncTime(); closeSheets(); };

    const city = $('city');
    city.innerHTML = '<option value="">都市からえらぶ</option>' + SKY_DATA.CITIES.map((c, i) => `<option value="${i}">${esc(c.name)}</option>`).join('');
    city.onchange = () => { const c = SKY_DATA.CITIES[city.value]; if (c) { setLocation(c.lat, c.lon, c.name); toast(c.name + 'の空にしました'); } };
    $('btn-gps').onclick = () => {
      if (!navigator.geolocation) return toast('位置情報を使えません');
      toast('現在地を確認しています…');
      navigator.geolocation.getCurrentPosition(
        (p) => { setLocation(p.coords.latitude, p.coords.longitude, '現在地'); toast('現在地の空にしました'); },
        () => toast('現在地を取得できませんでした'),
        { timeout: 10000 }
      );
    };

    const names = { lines: '星座の線', constNames: '星座の名前', starNames: '星の名前', planets: '太陽・月・惑星', milkyway: '天の川', horizon: '地平線と方角' };
    Object.entries(names).forEach(([key, label]) => {
      const el = document.createElement('label');
      el.innerHTML = `<input type="checkbox"> ${label}`;
      const input = el.firstChild;
      input.checked = state.options[key];
      input.onchange = () => { state.options[key] = input.checked; store.set('options', state.options); };
      $('toggles').appendChild(el);
    });
    $('btn-calib-reset').onclick = () => { state.userOffset = 0; store.set('offset', 0); $('calib-value').textContent = '0°'; };

    const begin = (useSensor) => {
      $('splash').hidden = true;
      if (useSensor) setSensor(true);
      else showHint('');
    };
    $('start-sensor').onclick = () => begin(true);
    $('start-touch').onclick = () => begin(false);
  }

  // =====================================================================
  // 起動
  // =====================================================================
  function init() {
    resize();
    window.addEventListener('resize', resize);
    setupUI();
    $('place-name').textContent = '📍' + state.loc.name;
    loadWeather(); // 天気は待たずに起動する
    requestAnimationFrame((t) => {
      frame(t);
      window.__started = true;
      $('splash-msg').textContent = 'スマホを空へ向けると、その方向の星が見えます。';
      $('start-sensor').disabled = $('start-touch').disabled = false;
    });
    setInterval(updateMood, 5 * 60e3);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && state.arMode) setCamera(false);
    });
  }

  init();
})();
