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
    fov: store.get('fov', 78),
    az: 150, alt: 16,
    sensor: false,
    arMode: false,
    stream: null,
    sensorCam: null,
    userOffset: store.get('offset', 0),
    userPitch: store.get('pitch', 0),
    userRoll: store.get('roll', 0),
    calib: false,
    ghost: null,
    dmat: store.get('dmat', null),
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
    // ホーム画面から開いた直後などに、画面の大きさが 0 と読み取れる端末がある
    w = window.innerWidth || document.documentElement.clientWidth || 0;
    h = window.innerHeight || document.documentElement.clientHeight || 0;
    canvas.width = Math.max(1, Math.round(w * ratio));
    canvas.height = Math.max(1, Math.round(h * ratio));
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
  let smooth = null, lastCam = null;
  // 3x3 行列（固定で求めるずれの補正。列 = 画面の右・上・奥の逆向き）
  const matFrom = (r, u, f) => [[r[0], u[0], -f[0]], [r[1], u[1], -f[1]], [r[2], u[2], -f[2]]];
  const mT = (A) => [0, 1, 2].map((i) => [0, 1, 2].map((j) => A[j][i]));
  const mMul = (A, B) => A.map((row) => [0, 1, 2].map((j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
  const mApply = (A, v) => A.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
  function orthonormal(A) {
    const c0 = norm([A[0][0], A[1][0], A[2][0]]);
    let c1 = [A[0][1], A[1][1], A[2][1]];
    const d = Sky.dot(c1, c0);
    c1 = norm(c1.map((v, i) => v - c0[i] * d));
    const c2 = cross(c0, c1);
    return [[c0[0], c1[0], c2[0]], [c0[1], c1[1], c2[1]], [c0[2], c1[2], c2[2]]];
  }
  function currentCam(dt) {
    if (!state.sensor || !state.sensorCam) { smooth = null; return manualCam(); }
    const c = (declination() + state.userOffset) * RAD;
    const yaw = (v) => [v[0] * Math.cos(c) + v[1] * Math.sin(c), -v[0] * Math.sin(c) + v[1] * Math.cos(c), v[2]];
    let goal = { f: yaw(state.sensorCam.f), u: yaw(state.sensorCam.u) };
    if (state.dmat) goal = { f: mApply(state.dmat, goal.f), u: mApply(state.dmat, goal.u) };
    const k = smooth ? 1 - Math.exp(-dt / 90) : 1;
    smooth = smooth || goal;
    const f = norm(smooth.f.map((v, i) => v + (goal.f[i] - v) * k));
    let u = smooth.u.map((v, i) => v + (goal.u[i] - v) * k);
    const d = Sky.dot(u, f);
    u = norm(u.map((v, i) => v - f[i] * d));
    smooth = { f, u };
    const cam = tilted(f, u);
    lastCam = cam;
    // 指で操作に戻ったとき同じ方向を向くようにする
    const now = Sky.azAlt(cam.f);
    state.az = now.az;
    state.alt = Math.max(-80, Math.min(88, now.alt));
    return cam;
  }

  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  /** 手動の補正: 傾き（空が時計まわりに回る向きが＋）のあと、上下（カメラを上へ向ける向きが＋） */
  function tilted(f, u) {
    const p = state.userPitch * RAD, q = state.userRoll * RAD;
    let r = cross(f, u);
    if (q) {
      const cq = Math.cos(q), sq = Math.sin(q);
      u = u.map((v, i) => v * cq - r[i] * sq);
      r = cross(f, u);
    }
    if (p) {
      const cp = Math.cos(p), sp = Math.sin(p);
      const f2 = f.map((v, i) => v * cp + u[i] * sp);
      u = u.map((v, i) => v * cp - f[i] * sp);
      f = f2;
      r = cross(f, u);
    }
    return { r, u, f };
  }

  function showMode() {
    $('mode-touch').classList.toggle('on', !state.sensor);
    $('mode-sensor').classList.toggle('on', state.sensor);
    $('btn-calib').hidden = !state.sensor || state.calib;
  }

  async function setSensor(on) {
    if (!on) {
      state.sensor = false;
      if (state.calib) setCalib(false);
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
      state.fov = store.get('fov', 78);
      syncCalib();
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
      state.fov = store.get('fovAr', 68);
      $('btn-camera').classList.add('on');
      syncCalib();
    } catch (_) {
      setCamera(false);
      toast('カメラを使えませんでした');
    }
  }

  // =====================================================================
  // 指の操作
  // =====================================================================
  const pointers = new Map();
  let moved = 0, pinch = 0, twist = null, hits = [];
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    if (!pointers.size) moved = 0;
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    pinch = 0;
    twist = null;
  });
  canvas.addEventListener('pointermove', (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    if (state.ghost) { pointers.set(e.pointerId, [e.clientX, e.clientY]); return; }
    const dx = e.clientX - prev[0], dy = e.clientY - prev[1];
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    moved += Math.abs(dx) + Math.abs(dy);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (state.calib && state.sensor) {
        // 調整中は、2本指のひねりで傾きを合わせる
        const ang = Math.atan2(b[1] - a[1], b[0] - a[0]) / RAD;
        if (twist !== null) setCalibValue('roll', state.userRoll + ((ang - twist + 540) % 360) - 180);
        twist = ang;
        syncCalib();
      } else if (pinch) setFov(state.fov * pinch / d);
      pinch = d;
      moved += 20;
      return;
    }
    const scale = state.fov / Math.max(w, h);
    if (state.sensor) {
      // うっかり触れて向きが保存されてしまわないよう、調整パネルを開いているときだけ動かす
      if (state.calib) {
        state.userOffset = ((state.userOffset - dx * scale + 540) % 360) - 180;
        store.set('offset', state.userOffset);
        setCalibValue('pitch', state.userPitch + dy * scale);
        syncCalib();
      }
    } else {
      state.az = (state.az - dx * scale + 360) % 360;
      state.alt = Math.max(-80, Math.min(88, state.alt + dy * scale));
    }
  });
  const release = (e) => {
    if (!pointers.delete(e.pointerId) || pointers.size || moved > 10 || e.type !== 'pointerup') return;
    if (state.calib) return; // 調整中は、うっかりタップで詳細を開かない
    let best = null;
    hits.forEach((t) => {
      const d = Math.hypot(t.x - e.clientX, t.y - e.clientY);
      if (d <= t.radius && (!best || d < best.d)) best = { id: t.id, d };
    });
    if (best) openDetail(best.id); else closeSheets();
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('wheel', (e) => { setFov(state.fov + e.deltaY * 0.04); }, { passive: true });

  function setFov(v) {
    state.fov = Math.max(30, Math.min(100, v));
    store.set(state.arMode ? 'fovAr' : 'fov', Math.round(state.fov * 10) / 10);
    if (state.calib) syncCalib();
  }

  // =====================================================================
  // 画面の調整（星の位置のずれを手で合わせる）
  // =====================================================================
  const CALIB = {
    yaw: { label: '左右', get: () => state.userOffset, set: (v) => { state.userOffset = v; store.set('offset', v); } },
    pitch: { label: '上下', min: -45, max: 45, get: () => state.userPitch, set: (v) => { state.userPitch = v; store.set('pitch', v); } },
    roll: { label: '傾き', min: -45, max: 45, get: () => state.userRoll, set: (v) => { state.userRoll = v; store.set('roll', v); } },
    fov: { label: '広さ', min: 30, max: 100, get: () => state.fov, set: (v) => setFov(v) }
  };
  Object.values(CALIB).forEach((c) => { if (c.min === undefined) { c.min = -180; c.max = 180; } });

  function setCalibValue(key, v) {
    const c = CALIB[key];
    c.set(key === 'yaw' ? ((v + 540) % 360) - 180 : Math.max(c.min, Math.min(c.max, v)));
  }

  function syncCalib() {
    Object.entries(CALIB).forEach(([key, c]) => {
      const input = $('c-' + key), v = c.get();
      if (!input) return;
      if (document.activeElement !== input) input.value = v;
      const n = Math.round(v * 10) / 10;
      $('o-' + key).textContent = (key !== 'fov' && n > 0 ? '+' : '') + n + '°';
    });
  }

  let calibGuide = false;
  function endGuide() {
    state.guide = state.selected = null;
    calibGuide = false;
    $('guide-chip').hidden = true;
  }

  function setCalib(on) {
    state.calib = on;
    $('calib').hidden = !on;
    if (!on) closeCompass();
    $('mood').hidden = on;
    if (on) {
      closeSheets();
      if (!state.sensor) setSensor(true);
      buildCalibTargets();
      syncCalib();
    } else {
      if (state.ghost) cancelGhost();
      if (calibGuide) endGuide();
    }
    showMode();
  }

  function ghostUI() {
    const on = !!state.ghost;
    $('calib-save').hidden = on;
    $('calib-lock').hidden = !on;
    $('calib-cancel').hidden = !on;
    $('calib-targets').hidden = on;
    $('calib-note').textContent = on
      ? 'スマホを動かして、本物の月や星を水色の透かしに重ねてください。ぴったり重なったら「ここで固定」。'
      : '①本物の月や明るい星が見える向きにして「いまの位置を記憶」。②スマホを動かして、本物を水色の透かしに重ねます。③「ここで固定」で完了です。カメラが自動でオンになります。';
  }

  async function saveGhost() {
    if (!state.arMode) await setCamera(true);
    if (!lastCam) return;
    endGuide();
    state.ghost = { cam: { r: lastCam.r.slice(), u: lastCam.u.slice(), f: lastCam.f.slice() } };
    ghostUI();
    toast('記憶しました。スマホを動かして重ねてください');
  }

  function cancelGhost() {
    state.ghost = null;
    ghostUI();
  }

  function lockGhost() {
    if (!state.ghost || !state.sensorCam) return;
    const c = declination() * RAD;
    const yaw = (v) => [v[0] * Math.cos(c) + v[1] * Math.sin(c), -v[0] * Math.sin(c) + v[1] * Math.cos(c), v[2]];
    const f = yaw(state.sensorCam.f), u = yaw(state.sensorCam.u);
    const B0 = matFrom(cross(f, u), u, f);
    const G = state.ghost.cam;
    state.dmat = orthonormal(mMul(matFrom(G.r, G.u, G.f), mT(B0)));
    store.set('dmat', state.dmat);
    ['yaw', 'pitch', 'roll'].forEach((k) => setCalibValue(k, 0));
    syncCalib();
    state.ghost = null;
    ghostUI();
    toast('固定しました。ずれが直っているか確認してください');
  }

  /** 本物の空で見つけやすい目印（月・明るい惑星・明るい星）を並べる */
  function buildCalibTargets() {
    const box = $('calib-targets');
    box.innerHTML = '';
    const s = sky();
    const altOf = (v) => Sky.azAlt(v).alt;
    const list = [];
    s.bodies.forEach((b) => {
      if (['Moon', 'Venus', 'Jupiter', 'Saturn', 'Mars'].includes(b.id) && altOf(b.v) > 8) list.push({ id: b.id, name: b.info.ja, rank: b.id === 'Moon' ? -9 : -3 });
    });
    SKY_DATA.BRIGHT_STARS.filter((x) => x.mag < 1.7).forEach((x) => {
      if (altOf(s.rotate(Sky.eqVec(x.ra * 15, x.dec))) > 12) list.push({ id: x.id, name: x.ja.replace(/（.*?）/, ''), rank: x.mag });
    });
    list.sort((a, b) => a.rank - b.rank).slice(0, 6).forEach((x) => {
      const b = document.createElement('button');
      b.className = 'pill';
      b.textContent = x.name;
      b.onclick = () => {
        box.querySelectorAll('.pill').forEach((p) => p.classList.toggle('on', p === b));
        startGuide(x.id);
        calibGuide = true;
      };
      box.appendChild(b);
    });
    if (!list.length) box.innerHTML = '<small class="note">いま空に見える目印がありません</small>';
  }

  /** 長押しで連続して動かせるボタン */
  function hold(btn, fn) {
    let t1 = 0, t2 = 0;
    const stop = () => { clearTimeout(t1); clearInterval(t2); };
    btn.addEventListener('pointerdown', (e) => { e.preventDefault(); fn(); t1 = setTimeout(() => { t2 = setInterval(fn, 70); }, 350); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => btn.addEventListener(ev, stop));
  }

  function resetCalib() {
    ['yaw', 'pitch', 'roll'].forEach((k) => setCalibValue(k, 0));
    state.dmat = null;
    store.set('dmat', null);
    cancelGhost();
    setFov(state.arMode ? 68 : 78);
    syncCalib();
    toast('調整をリセットしました');
  }

  // =====================================================================
  // 方角の調整（方位磁石・太陽/月で自動）
  // =====================================================================
  const I3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const yawMat = (deg) => { const c = deg * RAD; return [[Math.cos(c), Math.sin(c), 0], [-Math.sin(c), Math.cos(c), 0], [0, 0, 1]]; };
  const wrap180 = (d) => ((d % 360) + 540) % 360 - 180;
  /** 世界を水平に deg 度まわす（方位がその分だけ増える）。保存される */
  function addYaw(deg) {
    if (!deg) return;
    state.dmat = orthonormal(mMul(yawMat(deg), state.dmat || I3));
    store.set('dmat', state.dmat);
  }
  const setHeading = (target) => addYaw(wrap180(target - state.az));

  let compassOpen = false;
  function openCompass() {
    if (!state.sensor) setSensor(true);
    if (!state.calib) setCalib(true);
    if (state.ghost) cancelGhost();
    compassOpen = true;
    $('calib').hidden = true;
    $('compass-win').hidden = false;
    updateCompass(true);
  }
  function closeCompass() {
    if (!compassOpen) return;
    compassOpen = false;
    $('compass-win').hidden = true;
    if (state.calib) $('calib').hidden = false;
  }

  function buildDial() {
    const ring = $('dial-ring');
    const NS = 'http://www.w3.org/2000/svg';
    const mk = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v)); if (text) e.textContent = text; ring.appendChild(e); return e; };
    mk('circle', { r: 100, class: 'bg' });
    for (let d = 0; d < 360; d += 15) {
      const major = d % 90 === 0, mid = d % 45 === 0;
      const r1 = 100, r2 = major ? 88 : mid ? 91 : 95, cs = Math.cos(d * RAD), sn = Math.sin(d * RAD);
      if (!major) mk('line', { x1: sn * r1, y1: -cs * r1, x2: sn * r2, y2: -cs * r2, class: 'tick' });
    }
    [['北', 0], ['東', 90], ['南', 180], ['西', 270]].forEach(([t, d]) => mk('text', { x: Math.sin(d * RAD) * 76, y: -Math.cos(d * RAD) * 76, class: d ? 'lbl' : 'lbl n' }, t));
    mk('path', { d: 'M0 -58 L9 0 L-9 0 Z', class: 'needle-n' });
    mk('path', { d: 'M0 58 L9 0 L-9 0 Z', class: 'needle-s' });
    mk('circle', { r: 4, fill: '#fff' });
    // 文字盤をなぞって回す
    const svg = $('dial');
    let last = null;
    const ang = (e) => { const b = svg.getBoundingClientRect(); return Math.atan2(e.clientX - (b.left + b.width / 2), -(e.clientY - (b.top + b.height / 2))) / RAD; };
    svg.addEventListener('pointerdown', (e) => { svg.setPointerCapture(e.pointerId); last = ang(e); });
    svg.addEventListener('pointermove', (e) => { if (last === null) return; const a2 = ang(e); addYaw(-wrap180(a2 - last)); last = a2; });
    ['pointerup', 'pointercancel'].forEach((ev) => svg.addEventListener(ev, () => { last = null; }));
    const box = $('dial-chips');
    ['北', '北東', '東', '南東', '南', '南西', '西', '北西'].forEach((name, i) => {
      const b = document.createElement('button');
      b.className = 'pill';
      b.textContent = name;
      b.onclick = () => { setHeading(i * 45); toast(`いま${name}を向いている、として合わせました`); };
      box.appendChild(b);
    });
    hold($('dial-minus'), () => addYaw(-1));
    hold($('dial-plus'), () => addYaw(1));
  }

  let dialKey = '';
  function updateCompass(force) {
    if (!compassOpen) return;
    const H = (state.az + 360) % 360;
    $('dial-ring').setAttribute('transform', `rotate(${-H.toFixed(1)})`);
    // 文字は回さず、いつも読める向きにする
    $('dial-ring').querySelectorAll('text.lbl').forEach((tx) => tx.setAttribute('transform', `rotate(${H.toFixed(1)} ${tx.getAttribute('x')} ${tx.getAttribute('y')})`));
    const t = direction(H), dg = Math.round(H) + '°';
    if ($('dial-dir').textContent !== t) $('dial-dir').textContent = t;
    if ($('dial-deg').textContent !== dg) $('dial-deg').textContent = dg;
    const s = sky();
    const raw = state.sensorCam ? (() => { const c = declination() * RAD, f = state.sensorCam.f; return Sky.azAlt([f[0] * Math.cos(c) + f[1] * Math.sin(c), -f[0] * Math.sin(c) + f[1] * Math.cos(c), f[2]]).az; })() : null;
    const parts = [];
    ['Sun', 'Moon'].forEach((id) => {
      const b = s.bodies.find((x) => x.id === id);
      if (!b) return;
      const p = Sky.azAlt(b.v);
      parts.push(`${b.info.ja}は${direction(p.az)}（${Math.round(p.az)}°）・高さ${Math.round(p.alt)}°${p.alt < 0 ? '（地平線の下）' : ''}`);
    });
    const corr = raw === null ? '' : `／センサーの値からの補正 ${wrap180(state.az - raw) >= 0 ? '+' : ''}${Math.round(wrap180(state.az - raw))}°`;
    const info = parts.join('、') + corr;
    if (force || info !== dialKey) { dialKey = info; $('dial-info').textContent = info; }
  }

  /** カメラ映像でいちばん明るいかたまり（太陽・月）の画面上の位置を探す */
  function findBright() {
    const v = $('camera');
    if (!v.videoWidth || !v.videoHeight) return null;
    const W = 96, H = Math.max(8, Math.round(W * v.videoHeight / v.videoWidth));
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const c2 = cv.getContext('2d', { willReadFrequently: true });
    c2.drawImage(v, 0, 0, W, H);
    const d = c2.getImageData(0, 0, W, H).data;
    let max = 0;
    for (let i = 0; i < d.length; i += 4) max = Math.max(max, d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11);
    if (max < 170) return null;
    let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11 >= max - 10) { n++; sx += x; sy += y; sxx += x * x; syy += y * y; }
    }
    const mx = sx / n, my = sy / n;
    const spread = Math.sqrt(Math.max(0, sxx / n - mx * mx) + Math.max(0, syy / n - my * my));
    if (spread > W * 0.22) return null; // 空全体が白いなど
    // 映像 → 画面（object-fit: cover）
    const k = Math.max(w / v.videoWidth, h / v.videoHeight);
    const ox = (w - v.videoWidth * k) / 2, oy = (h - v.videoHeight * k) / 2;
    return [ox + (mx + 0.5) / W * v.videoWidth * k, oy + (my + 0.5) / H * v.videoHeight * k];
  }

  let autoBusy = false;
  async function autoAlign() {
    if (autoBusy) return;
    autoBusy = true;
    try {
      const s = sky();
      const sun = s.bodies.find((b) => b.id === 'Sun'), moon = s.bodies.find((b) => b.id === 'Moon');
      const tgt = sun && Sky.azAlt(sun.v).alt > 3 ? sun : moon && Sky.azAlt(moon.v).alt > 3 ? moon : null;
      if (!tgt) { toast('いま空に太陽も月も出ていないため、自動では合わせられません'); return; }
      if (!state.arMode) { await setCamera(true); await new Promise((r) => setTimeout(r, 900)); }
      if (!state.arMode) return;
      if (state.ghost) cancelGhost();
      toast(`${tgt.info.ja}を画面に入れてください（${tgt.id === 'Sun' ? '太陽は直接見ないでね' : '月はどこに映っていても大丈夫'}）`);
      let hit = null;
      for (let i = 0; i < 14 && !hit; i++) {
        await new Promise((r) => setTimeout(r, 350));
        hit = findBright();
      }
      if (!hit) { toast(`${tgt.info.ja}が見つかりませんでした。画面に入れてもう一度押してください`); return; }
      const cam = lastCam, F = (Math.max(w, h) / 2) / Math.tan(state.fov * RAD / 2);
      const dx = hit[0] - w / 2, dy = h / 2 - hit[1];
      const dir = norm(cam.f.map((_, i) => cam.f[i] * F + cam.r[i] * dx + cam.u[i] * dy));
      const got = Sky.azAlt(dir), want = Sky.azAlt(tgt.v);
      if (Math.abs(got.alt - want.alt) > 25) { toast('画面で見つけたのは別の明るいもの（照明など）かもしれません。空に向けてもう一度'); return; }
      const dAz = wrap180(want.az - got.az);
      addYaw(dAz);
      toast(`${tgt.info.ja}に合わせました（方角を ${dAz >= 0 ? '+' : ''}${Math.round(dAz)}° 補正）`);
    } finally { autoBusy = false; }
  }

  // =====================================================================
  // 描画ループ
  // =====================================================================
  let last = 0, lastClock = '', sizeKey = '';
  function frame(t) {
    // 大きさが変わったのに通知が来ない場合や、最初が 0 だった場合に追いつく
    const key = window.innerWidth + 'x' + window.innerHeight;
    if (key !== sizeKey) { sizeKey = key; resize(); }
    if (!w || !h) { requestAnimationFrame(frame); return; }
    const dt = Math.min(100, t - last);
    last = t;
    if (state.live) state.date = new Date();
    const s = sky();
    const cam = currentCam(dt);
    const out = Sky.render(g, { cam, fov: state.fov, w, h, time: t, options: state.options, arMode: state.arMode, rotate: s.rotate, bodies: s.bodies, meteors: s.meteors, selected: state.selected });
    hits = out.targets;
    updateCompass();
    if (state.ghost) Sky.renderGhost(g, { cam: state.ghost.cam, fov: state.fov, w, h, rotate: s.rotate, bodies: s.bodies });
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
      const wi = x.cloud === null ? '' : x.rain >= 60 ? 'rain' : x.cloud >= 70 ? 'cloud' : x.cloud >= 30 ? 'partly' : 'clear';
      const icon = wi ? `<svg class="ic" aria-hidden="true"><use href="#i-${wi}"/></svg>` : '';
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
    $('place-name').textContent = name;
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
    $('btn-settings').onclick = $('chip-place').onclick = () => openSheet('sheet-settings');
    $('search-input').oninput = renderSearch;
    $('guide-end').onclick = endGuide;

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
    $('btn-calib').onclick = $('btn-calib-open').onclick = () => setCalib(true);
    $('calib-close').onclick = () => setCalib(false);
    buildDial();
    $('calib-compass').onclick = $('btn-compass-open').onclick = openCompass;
    $('calib-auto').onclick = $('compass-auto').onclick = () => { if (!state.calib) setCalib(true); autoAlign(); };
    $('compass-close').onclick = closeCompass;
    $('compass-reset').onclick = () => { state.dmat = null; store.set('dmat', null); toast('方角の補正をなしにしました'); };
    $('calib-save').onclick = saveGhost;
    $('calib-lock').onclick = lockGhost;
    $('calib-cancel').onclick = cancelGhost;
    $('calib-reset').onclick = $('btn-calib-reset').onclick = resetCalib;
    Object.entries(CALIB).forEach(([key, c]) => {
      const row = document.createElement('div');
      row.className = 'calib-row';
      row.innerHTML = `<span>${c.label}</span><button class="step" aria-label="${c.label}を減らす">−</button><input type="range" id="c-${key}" min="${c.min}" max="${c.max}" step="${key === 'fov' ? 1 : 0.5}" aria-label="${c.label}"><button class="step" aria-label="${c.label}を増やす">＋</button><output id="o-${key}"></output>`;
      const input = row.querySelector('input');
      const unit = key === 'fov' ? 2 : 0.5;
      input.oninput = () => { setCalibValue(key, Number(input.value)); syncCalib(); };
      const [minus, plus] = row.querySelectorAll('.step');
      hold(minus, () => { setCalibValue(key, c.get() - unit); syncCalib(); });
      hold(plus, () => { setCalibValue(key, c.get() + unit); syncCalib(); });
      $('calib-rows').appendChild(row);
    });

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
    $('place-name').textContent = state.loc.name;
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
