/**
 * STAR GAZER — 星空観察AR メインロジック
 * Three.js 3D天球描画 / Astronomy Engine 天文計算 / ジャイロ＆AR / 星空ガイド / GAS連携
 */

(() => {
  'use strict';

  const DEG2RAD = Math.PI / 180;
  const RAD2DEG = 180 / Math.PI;
  const SKY_RADIUS = 100;

  // 外部公開星表データ（d3-celestial OSS CDN）
  const DATA_URLS = {
    stars: 'https://cdn.jsdelivr.net/npm/d3-celestial@0.7.35/data/stars.6.json',
    lines: 'https://cdn.jsdelivr.net/npm/d3-celestial@0.7.35/data/constellations.lines.json',
    centers: 'https://cdn.jsdelivr.net/npm/d3-celestial@0.7.35/data/constellations.json',
    milkyway: 'https://cdn.jsdelivr.net/npm/d3-celestial@0.7.35/data/mw.json'
  };

  // ローカルストレージキー
  const LS = {
    GAS_URL: 'stargazer_gas_url',
    PASSCODE: 'stargazer_passcode',
    LOCATION: 'stargazer_location',
    OPTIONS: 'stargazer_options'
  };

  // アプリ全体状態
  const state = {
    lat: 35.6762,
    lon: 139.6503,
    locName: '東京',
    date: new Date(),
    isRealTime: true,
    isPlayingTime: false,
    sensorMode: false,
    arMode: false,
    arStream: null,
    compassOffsetDeg: 0,
    // 手動カメラ向き（azimuth: 北=0, 東=90, 南=180, 西=270 / altitude: -85..+89）
    manualAz: 180,
    manualAlt: 35,
    targetAz: 180,
    targetAlt: 35,
    fov: 62,
    // センサー計算用クォータニオン
    sensorQuat: new THREE.Quaternion(),
    hasSensorData: false,
    // 表示オプション
    options: {
      constLines: true,
      constLabels: true,
      starLabels: true,
      planets: true,
      milkyway: true,
      meteors: true,
      horizon: true
    },
    // 選択・ナビ状態
    selectedTarget: null,
    navTarget: null,
    // GAS認証＆ユーザーデータ
    gasUrl: SKY_DATA.DEFAULT_GAS_URL || '',
    passcode: '',
    user: null,
    userData: { logs: [], collection: [], favorites: [] },
    // 天体データキャッシュ
    constCenters: {}, // { Ori: { ra, dec } }
    constLineMeshes: {}, // { Ori: LineSegments }
    planetPositions: {}, // { Sun: { ra, dec, az, alt, mag, dist, phaseFraction } }
    projectedTargets: [], // タップ判定用の直近画面座標
    lastPlanetCalcMs: 0,
    lastMoonDateKey: ''
  };

  // Three.jsオブジェクト
  let renderer, scene, camera;
  let celestialGroup, horizonGroup, planetGroup, highlightGroup;
  let starPoints, milkywayGroup, meteorGroup;

  // DOMショートカット
  const $ = (id) => document.getElementById(id);

  // =========================================================================
  // 1. 初期化
  // =========================================================================
  function init() {
    loadSavedSettings();
    initThree();
    buildHorizon();
    buildBrightAndMeteorMarkers();
    setupUIEvents();
    setupCanvasInteractions();
    syncTimeControlsFromState();
    updateMoonSummary(state.date);
    loadCelestialDatasets();

    // 自動ログイン（保存済みURL＆パスコードがある場合）
    if (state.gasUrl && state.passcode) {
      loginWithGas(state.gasUrl, state.passcode, true);
    } else {
      renderAuthUI();
    }

    requestAnimationFrame(animate);
  }

  function loadSavedSettings() {
    const savedUrl = localStorage.getItem(LS.GAS_URL);
    if (savedUrl) state.gasUrl = savedUrl;
    const savedPass = localStorage.getItem(LS.PASSCODE);
    if (savedPass) state.passcode = savedPass;

    try {
      const savedLoc = JSON.parse(localStorage.getItem(LS.LOCATION) || 'null');
      if (savedLoc && typeof savedLoc.lat === 'number' && typeof savedLoc.lon === 'number') {
        state.lat = savedLoc.lat;
        state.lon = savedLoc.lon;
        state.locName = savedLoc.name || 'カスタム地点';
      }
    } catch (_) {}

    try {
      const savedOpts = JSON.parse(localStorage.getItem(LS.OPTIONS) || 'null');
      if (savedOpts) Object.assign(state.options, savedOpts);
    } catch (_) {}

    $('display-location').textContent = '📍 ' + state.locName;
    $('input-gas-url').value = state.gasUrl;
    $('input-lat').value = state.lat.toFixed(4);
    $('input-lon').value = state.lon.toFixed(4);

    // 都市プルダウン生成
    const citySel = $('select-city');
    citySel.innerHTML = '<option value="">主要都市を選択...</option>';
    SKY_DATA.CITIES.forEach((c, idx) => {
      const opt = document.createElement('option');
      opt.value = idx;
      opt.textContent = c.name;
      citySel.appendChild(opt);
    });

    // オプションチェックボックス反映
    $('opt-const-lines').checked = state.options.constLines;
    $('opt-const-labels').checked = state.options.constLabels;
    $('opt-star-labels').checked = state.options.starLabels;
    $('opt-planets').checked = state.options.planets;
    $('opt-milkyway').checked = state.options.milkyway;
    $('opt-meteors').checked = state.options.meteors;
    $('opt-horizon').checked = state.options.horizon;
  }

  // =========================================================================
  // 2. Three.js 3D天球シーン構築
  // =========================================================================
  function initThree() {
    const canvas = $('sky-canvas');
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setClearColor(0x040814, 1);

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(state.fov, window.innerWidth / window.innerHeight, 0.1, 500);
    camera.position.set(0, 0, 0);

    // 赤道座標系グループ（時刻と緯度経度で一括回転）
    celestialGroup = new THREE.Group();
    celestialGroup.rotation.order = 'XYZ';
    scene.add(celestialGroup);

    // 選択星座の発光ハイライト用
    highlightGroup = new THREE.Group();
    celestialGroup.add(highlightGroup);

    // 天の川グループ
    milkywayGroup = new THREE.Group();
    celestialGroup.add(milkywayGroup);

    // 流星群放射点グループ
    meteorGroup = new THREE.Group();
    celestialGroup.add(meteorGroup);

    // 惑星グループ（水平座標系へ直接配置）
    planetGroup = new THREE.Group();
    scene.add(planetGroup);

    // 地平線・方位グループ（水平座標系へ固定）
    horizonGroup = new THREE.Group();
    scene.add(horizonGroup);

    window.addEventListener('resize', () => {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
    });
  }

  /**
   * 赤道座標 (raHours: 0..24, decDeg: -90..90) → celestialGroup内3D座標
   */
  function eqToLocalVec3(raHours, decDeg, radius = SKY_RADIUS) {
    const ra = raHours * 15 * DEG2RAD;
    const dec = decDeg * DEG2RAD;
    const cosDec = Math.cos(dec);
    return new THREE.Vector3(
      radius * cosDec * Math.sin(ra),
      radius * Math.sin(dec),
      radius * cosDec * Math.cos(ra)
    );
  }

  /**
   * 水平座標 (azDeg: 北0/東90/南180/西270, altDeg: -90..90) → 世界3D座標
   */
  function horToWorldVec3(azDeg, altDeg, radius = SKY_RADIUS) {
    const az = azDeg * DEG2RAD;
    const alt = altDeg * DEG2RAD;
    const cosAlt = Math.cos(alt);
    return new THREE.Vector3(
      radius * cosAlt * Math.sin(az),
      radius * Math.sin(alt),
      -radius * cosAlt * Math.cos(az)
    );
  }

  /**
   * d3-celestial GeoJSON 経度(-180..180) → 赤経(hours 0..24)
   */
  function geoLonToRaHours(lon) {
    const deg = lon < 0 ? lon + 360 : lon;
    return deg / 15;
  }

  /**
   * B-V色指数 → 星のRGB色
   */
  function bvToColor(bv) {
    const val = isNaN(bv) ? 0.4 : bv;
    if (val < -0.1) return new THREE.Color(0x9bb8ff);
    if (val < 0.2) return new THREE.Color(0xcad8ff);
    if (val < 0.5) return new THREE.Color(0xf8f7ff);
    if (val < 0.9) return new THREE.Color(0xfff1d6);
    if (val < 1.3) return new THREE.Color(0xffd2a1);
    return new THREE.Color(0xffa46b);
  }

  /**
   * 丸い光点テクスチャ生成（星・惑星用）
   */
  function createGlowTexture() {
    const size = 64;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.28, 'rgba(255,255,255,0.85)');
    grad.addColorStop(0.6, 'rgba(200,225,255,0.22)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    return new THREE.CanvasTexture(c);
  }

  const glowTexture = createGlowTexture();

  /**
   * 地平線・高度グリッド・地表グラデーション構築
   */
  function buildHorizon() {
    // 地平線リング（Alt=0）
    const pts = [];
    for (let a = 0; a <= 360; a += 3) {
      pts.push(horToWorldVec3(a, 0, SKY_RADIUS * 0.96));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({ color: 0x3f78b8, transparent: true, opacity: 0.7 });
    horizonGroup.add(new THREE.Line(geo, mat));

    // 高度30度・60度の補助円
    [30, 60].forEach((alt) => {
      const cPts = [];
      for (let a = 0; a <= 360; a += 6) {
        cPts.push(horToWorldVec3(a, alt, SKY_RADIUS * 0.96));
      }
      const cGeo = new THREE.BufferGeometry().setFromPoints(cPts);
      const cMat = new THREE.LineBasicMaterial({ color: 0x26446b, transparent: true, opacity: 0.25 });
      horizonGroup.add(new THREE.Line(cGeo, cMat));
    });

    // 地表半球（半透明の暗いシェード：沈んだ星も透けて見える）
    const groundGeo = new THREE.SphereGeometry(SKY_RADIUS * 0.94, 32, 16, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2);
    const groundMat = new THREE.MeshBasicMaterial({
      color: 0x050e1c,
      side: THREE.BackSide,
      transparent: true,
      opacity: 0.55,
      depthWrite: false
    });
    const groundMesh = new THREE.Mesh(groundGeo, groundMat);
    groundMesh.name = 'groundShade';
    horizonGroup.add(groundMesh);
  }

  /**
   * 流星群放射点マーカー構築
   */
  function buildBrightAndMeteorMarkers() {
    const nowMonth = state.date.getMonth() + 1;
    const nowDay = state.date.getDate();

    SKY_DATA.METEOR_SHOWERS.forEach((m) => {
      const pos = eqToLocalVec3(m.ra, m.dec, SKY_RADIUS * 0.97);
      const isPeak = isMeteorNearPeak(m, nowMonth, nowDay);
      const spriteMat = new THREE.SpriteMaterial({
        map: glowTexture,
        color: isPeak ? 0x6affc6 : 0x72c2b2,
        transparent: true,
        opacity: isPeak ? 0.95 : 0.65,
        depthWrite: false
      });
      const sp = new THREE.Sprite(spriteMat);
      sp.position.copy(pos);
      sp.scale.set(isPeak ? 4.2 : 2.8, isPeak ? 4.2 : 2.8, 1);
      meteorGroup.add(sp);
    });
  }

  function isMeteorNearPeak(m, month, day) {
    const d1 = new Date(2026, month - 1, day);
    const d2 = new Date(2026, m.peakMonth - 1, m.peakDay);
    const diff = Math.abs((d1 - d2) / 86400000);
    return diff <= 7 || diff >= 358;
  }

  /**
   * 星表・星座線・天の川の公開OSSデータを並列読み込み
   */
  async function loadCelestialDatasets() {
    const banner = $('loading-banner');
    try {
      const [starsRes, linesRes, centersRes, mwRes] = await Promise.all([
        fetch(DATA_URLS.stars).then((r) => r.json()),
        fetch(DATA_URLS.lines).then((r) => r.json()),
        fetch(DATA_URLS.centers).then((r) => r.json()),
        fetch(DATA_URLS.milkyway).then((r) => r.json())
      ]);

      buildStarsFromGeoJSON(starsRes);
      buildConstellationsFromGeoJSON(linesRes, centersRes);
      buildMilkyWayFromGeoJSON(mwRes);
      applyLayerVisibility();
      banner.classList.add('hidden');
    } catch (err) {
      console.error('星表データ読込失敗:', err);
      // ネットワーク遮断時は内蔵主要恒星のみでフォールバック描画
      buildFallbackStars();
      banner.textContent = 'オフライン軽量モードで起動しました';
      setTimeout(() => banner.classList.add('hidden'), 3000);
    }
  }

  function buildStarsFromGeoJSON(geojson) {
    const features = geojson.features || [];
    const positions = [];
    const colors = [];
    const sizes = [];

    features.forEach((f) => {
      const [lon, dec] = f.geometry.coordinates;
      const mag = parseFloat(f.properties.mag);
      const bv = parseFloat(f.properties.bv);
      const raH = geoLonToRaHours(lon);
      const v = eqToLocalVec3(raH, dec, SKY_RADIUS);
      positions.push(v.x, v.y, v.z);

      const c = bvToColor(bv);
      // 暗い星はやや彩度・輝度を落とす
      const bright = Math.max(0.32, Math.min(1.0, (6.5 - mag) / 5.5));
      colors.push(c.r * bright, c.g * bright, c.b * bright);

      const ptSize = Math.max(1.8, Math.min(10.5, (6.4 - mag) * 1.45));
      sizes.push(ptSize);
    });

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1));

    // カスタムシェーダーで星ごとに等級対応サイズ＋美しい丸グローを描画
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
        uTex: { value: glowTexture }
      },
      vertexShader: `
        attribute float aSize;
        varying vec3 vColor;
        uniform float uPixelRatio;
        void main() {
          vColor = color;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * uPixelRatio * (1.2);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        uniform sampler2D uTex;
        varying vec3 vColor;
        void main() {
          vec4 tex = texture2D(uTex, gl_PointCoord);
          if (tex.a < 0.05) discard;
          gl_FragColor = vec4(vColor, tex.a);
        }
      `,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });

    starPoints = new THREE.Points(geo, mat);
    celestialGroup.add(starPoints);
  }

  function buildFallbackStars() {
    const positions = [];
    const colors = [];
    SKY_DATA.BRIGHT_STARS.forEach((s) => {
      const v = eqToLocalVec3(s.ra, s.dec, SKY_RADIUS);
      positions.push(v.x, v.y, v.z);
      colors.push(1, 0.96, 0.88);
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    const mat = new THREE.PointsMaterial({ size: 3.5, vertexColors: true, map: glowTexture, transparent: true, depthWrite: false });
    starPoints = new THREE.Points(geo, mat);
    celestialGroup.add(starPoints);
  }

  function buildConstellationsFromGeoJSON(linesGeo, centersGeo) {
    // 星座中心座標を保存
    (centersGeo.features || []).forEach((f) => {
      const id = f.id;
      const [lon, dec] = f.geometry.coordinates;
      state.constCenters[id] = {
        ra: geoLonToRaHours(lon),
        dec: dec
      };
    });

    // 星座線メッシュを星座IDごとに構築（個別ハイライト可能にする）
    (linesGeo.features || []).forEach((f) => {
      const id = f.id;
      const multi = f.geometry.coordinates || [];
      const verts = [];
      multi.forEach((line) => {
        for (let i = 0; i < line.length - 1; i++) {
          const p1 = eqToLocalVec3(geoLonToRaHours(line[i][0]), line[i][1], SKY_RADIUS * 0.99);
          const p2 = eqToLocalVec3(geoLonToRaHours(line[i + 1][0]), line[i + 1][1], SKY_RADIUS * 0.99);
          verts.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
        }
      });
      if (!verts.length) return;

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0x4b8ad4,
        transparent: true,
        opacity: 0.48
      });
      const segs = new THREE.LineSegments(geo, mat);
      segs.userData.constId = id;
      celestialGroup.add(segs);
      state.constLineMeshes[id] = segs;
    });
  }

  function buildMilkyWayFromGeoJSON(mwGeo) {
    const features = mwGeo.features || [];
    features.forEach((f, idx) => {
      const multiPoly = f.geometry.coordinates || [];
      // 外側ほど淡く、内側ほど少し明るく表現
      const opacity = idx === 0 ? 0.08 : 0.12;
      const mat = new THREE.LineBasicMaterial({
        color: 0x8bb6ff,
        transparent: true,
        opacity
      });
      multiPoly.forEach((poly) => {
        poly.forEach((ring) => {
          const pts = ring.map(([lon, dec]) => eqToLocalVec3(geoLonToRaHours(lon), dec, SKY_RADIUS * 0.985));
          const geo = new THREE.BufferGeometry().setFromPoints(pts);
          milkywayGroup.add(new THREE.Line(geo, mat));
        });
      });
    });
  }

  function applyLayerVisibility() {
    Object.values(state.constLineMeshes).forEach((m) => (m.visible = state.options.constLines));
    milkywayGroup.visible = state.options.milkyway;
    meteorGroup.visible = state.options.meteors;
    planetGroup.visible = state.options.planets;
    horizonGroup.visible = state.options.horizon;
  }

  /**
   * 選択中の星座を発光ハイライト
   */
  function updateConstellationHighlight() {
    // 既存ハイライト除去
    while (highlightGroup.children.length) {
      const ch = highlightGroup.children.pop();
      ch.geometry.dispose();
      ch.material.dispose();
    }

    const selId = state.selectedTarget && state.selectedTarget.type === 'constellation' ? state.selectedTarget.id : null;
    const navId = state.navTarget && state.navTarget.type === 'constellation' ? state.navTarget.id : null;
    const activeId = selId || navId;

    Object.entries(state.constLineMeshes).forEach(([id, mesh]) => {
      const isActive = id === activeId;
      mesh.material.color.setHex(isActive ? 0xffdf80 : 0x4b8ad4);
      mesh.material.opacity = isActive ? 0.98 : 0.45;
    });

    if (activeId && state.constCenters[activeId]) {
      const c = state.constCenters[activeId];
      const pos = eqToLocalVec3(c.ra, c.dec, SKY_RADIUS * 0.975);
      const glowMat = new THREE.SpriteMaterial({
        map: glowTexture,
        color: 0x5bb8ff,
        transparent: true,
        opacity: 0.35,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      });
      const halo = new THREE.Sprite(glowMat);
      halo.position.copy(pos);
      halo.scale.set(28, 28, 1);
      highlightGroup.add(halo);
    }
  }

  // =========================================================================
  // 3. 天文計算（恒星時回転・惑星・月齢・月の出入り・おすすめ星座）
  // =========================================================================
  function updateSkyRotation() {
    const gmst = Astronomy.SiderealTime(state.date); // hours
    const lstHours = (gmst + state.lon / 15 + 24) % 24;
    const lstRad = lstHours * 15 * DEG2RAD;
    const latRad = state.lat * DEG2RAD;

    // 先にY回転(-LST)、次にX回転(lat - 90°)
    celestialGroup.rotation.x = latRad - Math.PI / 2;
    celestialGroup.rotation.y = -lstRad;
    celestialGroup.rotation.z = 0;
  }

  function updatePlanets(force = false) {
    const nowMs = Date.now();
    if (!force && nowMs - state.lastPlanetCalcMs < 1000) return;
    state.lastPlanetCalcMs = nowMs;

    const observer = new Astronomy.Observer(state.lat, state.lon, 0);

    // 既存惑星スプライトをクリア
    while (planetGroup.children.length) {
      const ch = planetGroup.children.pop();
      ch.material.dispose();
    }

    SKY_DATA.PLANETS.forEach((p) => {
      const eq = Astronomy.Equator(p.id, state.date, observer, true, true);
      const hor = Astronomy.Horizon(state.date, observer, eq.ra, eq.dec, 'normal');
      let mag = null;
      let phaseFraction = null;
      try {
        const illum = Astronomy.Illumination(p.id, state.date);
        mag = illum.mag;
        phaseFraction = illum.phase_fraction;
      } catch (_) {}

      state.planetPositions[p.id] = {
        ra: eq.ra,
        dec: eq.dec,
        dist: eq.dist,
        az: hor.azimuth,
        alt: hor.altitude,
        mag,
        phaseFraction
      };

      const pos = horToWorldVec3(hor.azimuth, hor.altitude, SKY_RADIUS * 0.95);
      const spMat = new THREE.SpriteMaterial({
        map: glowTexture,
        color: new THREE.Color(p.color),
        transparent: true,
        opacity: 0.98,
        depthWrite: false
      });
      const sp = new THREE.Sprite(spMat);
      sp.position.copy(pos);
      sp.scale.set(p.size * 0.85, p.size * 0.85, 1);
      planetGroup.add(sp);
    });
  }

  /**
   * 指定日の月齢・月の出・月の入り・観察しやすさを算出
   */
  function computeMoonInfoForDate(targetDate) {
    const observer = new Astronomy.Observer(state.lat, state.lon, 0);
    // 基準時刻（当日の21:00）での月齢と満ち欠けを計算
    const refTime = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate(), 21, 0, 0);
    const dayStart = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate(), 0, 0, 0);

    // 直前の新月から正確な月齢を算出
    let age = 0;
    try {
      const prevNew = Astronomy.SearchMoonPhase(0, refTime, -31);
      if (prevNew) {
        age = (refTime.getTime() - prevNew.date.getTime()) / 86400000;
      }
    } catch (_) {
      age = (Astronomy.MoonPhase(refTime) / 360) * 29.53;
    }

    const phaseDeg = Astronomy.MoonPhase(refTime);
    const illum = Astronomy.Illumination('Moon', refTime);
    const pct = Math.round(illum.phase_fraction * 100);

    let riseStr = '--:--';
    let setStr = '--:--';
    try {
      const rise = Astronomy.SearchRiseSet('Moon', observer, +1, dayStart, 1);
      if (rise && rise.date.getDate() === dayStart.getDate()) riseStr = formatHHMM(rise.date);
      const set = Astronomy.SearchRiseSet('Moon', observer, -1, dayStart, 1);
      if (set && set.date.getDate() === dayStart.getDate()) setStr = formatHHMM(set.date);
    } catch (_) {}

    const { icon, label } = getMoonPhaseLabel(phaseDeg);
    let condition = '🌙 月明かり弱め・星空観察に好適';
    if (pct >= 80) condition = '🌕 月明かり強め・明るい星や惑星向き';
    else if (pct >= 40) condition = '🌓 ほどよい月明かり・主要星座が良好';

    return { age, pct, riseStr, setStr, icon, label, condition, phaseDeg };
  }

  function getMoonPhaseLabel(deg) {
    if (deg < 22.5 || deg >= 337.5) return { icon: '🌑', label: '新月' };
    if (deg < 67.5) return { icon: '🌒', label: '三日月〜若月' };
    if (deg < 112.5) return { icon: '🌓', label: '上弦の月' };
    if (deg < 157.5) return { icon: '🌔', label: '十三夜〜宵月' };
    if (deg < 202.5) return { icon: '🌕', label: '満月' };
    if (deg < 247.5) return { icon: '🌖', label: '更待月' };
    if (deg < 292.5) return { icon: '🌗', label: '下弦の月' };
    return { icon: '🌘', label: '有明の月' };
  }

  function updateMoonSummary(date) {
    const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}-${state.lat.toFixed(2)}-${state.lon.toFixed(2)}`;
    if (key === state.lastMoonDateKey) return;
    state.lastMoonDateKey = key;

    const info = computeMoonInfoForDate(date);
    $('mini-moon-icon').textContent = info.icon;
    $('mini-moon-text').textContent = `月齢 ${info.age.toFixed(1)} (${info.label}) | 出 ${info.riseStr} / 入 ${info.setStr}`;
  }

  /**
   * 任意天体の現在水平座標 (az, alt) を取得
   */
  function getTargetHorizontal(target, atDate = state.date) {
    const observer = new Astronomy.Observer(state.lat, state.lon, 0);
    if (target.type === 'planet') {
      const eq = Astronomy.Equator(target.id, atDate, observer, true, true);
      return Astronomy.Horizon(atDate, observer, eq.ra, eq.dec, 'normal');
    }
    if (target.type === 'constellation') {
      const c = state.constCenters[target.id];
      if (!c) return { azimuth: 180, altitude: 0 };
      return Astronomy.Horizon(atDate, observer, c.ra, c.dec, 'normal');
    }
    if (target.type === 'star' || target.type === 'meteor') {
      return Astronomy.Horizon(atDate, observer, target.ra, target.dec, 'normal');
    }
    return { azimuth: 180, altitude: 0 };
  }

  function azToDirectionJa(az) {
    const dirs = ['北', '北北東', '北東', '東北東', '東', '東南東', '南東', '南南東', '南', '南南西', '南西', '西南西', '西', '西北西', '北西', '北北西'];
    return dirs[Math.round(((az % 360) + 360) % 360 / 22.5) % 16];
  }

  // =========================================================================
  // 4. 2Dラベル投影 ＆ 方向ナビゲーション描画
  // =========================================================================
  function projectToScreen(worldPos) {
    const v = worldPos.clone().project(camera);
    const inFront = v.z < 1.0;
    const x = (v.x * 0.5 + 0.5) * window.innerWidth;
    const y = (-v.y * 0.5 + 0.5) * window.innerHeight;
    return { x, y, inFront, ndcX: v.x, ndcY: v.y };
  }

  function render2DLabelsAndNav() {
    const layer = $('label-layer');
    const frag = document.createDocumentFragment();
    const hitList = [];
    const w = window.innerWidth;
    const h = window.innerHeight;
    const foundSet = new Set(state.userData.collection.map((c) => c.target_id));

    const addLabel = (cls, text, worldPos, targetObj, hitRadius = 32) => {
      const p = projectToScreen(worldPos);
      if (!p.inFront || p.x < -60 || p.x > w + 60 || p.y < -40 || p.y > h + 40) return;

      const el = document.createElement('div');
      el.className = 'sky-label ' + cls;
      el.textContent = text;
      el.style.left = p.x + 'px';
      el.style.top = p.y + 'px';
      frag.appendChild(el);

      if (targetObj) {
        hitList.push({ x: p.x, y: p.y, radius: hitRadius, target: targetObj });
      }
    };

    celestialGroup.updateMatrixWorld();

    // 方位マーカー
    if (state.options.horizon) {
      [
        { t: 'N 北', az: 0 },
        { t: 'NE', az: 45 },
        { t: 'E 東', az: 90 },
        { t: 'SE', az: 135 },
        { t: 'S 南', az: 180 },
        { t: 'SW', az: 225 },
        { t: 'W 西', az: 270 },
        { t: 'NW', az: 315 }
      ].forEach((d) => {
        addLabel('cardinal', d.t, horToWorldVec3(d.az, 1.5, SKY_RADIUS * 0.95), null);
      });
    }

    // 88星座ラベル
    if (state.options.constLabels) {
      Object.entries(state.constCenters).forEach(([id, c]) => {
        const meta = SKY_DATA.CONSTELLATIONS[id];
        if (!meta) return;
        const worldPos = eqToLocalVec3(c.ra, c.dec, SKY_RADIUS).applyMatrix4(celestialGroup.matrixWorld);
        const isSel = state.selectedTarget && state.selectedTarget.id === id;
        const isFound = foundSet.has(id);
        let cls = 'constellation';
        if (isSel) cls += ' selected';
        if (isFound) cls += ' found';
        addLabel(cls, meta.ja, worldPos, { type: 'constellation', id, name: meta.ja }, 36);
      });
    }

    // 主要恒星ラベル
    if (state.options.starLabels) {
      SKY_DATA.BRIGHT_STARS.forEach((s) => {
        const worldPos = eqToLocalVec3(s.ra, s.dec, SKY_RADIUS).applyMatrix4(celestialGroup.matrixWorld);
        addLabel('star', s.ja, worldPos, { type: 'star', id: s.id, name: s.ja, ra: s.ra, dec: s.dec }, 28);
      });
    }

    // 太陽・月・惑星ラベル
    if (state.options.planets) {
      SKY_DATA.PLANETS.forEach((p) => {
        const posData = state.planetPositions[p.id];
        if (!posData) return;
        const worldPos = horToWorldVec3(posData.az, posData.alt, SKY_RADIUS * 0.95);
        addLabel('planet', p.ja, worldPos, { type: 'planet', id: p.id, name: p.ja }, 36);
      });
    }

    // 流星群放射点ラベル
    if (state.options.meteors) {
      const mNow = state.date.getMonth() + 1;
      const dNow = state.date.getDate();
      SKY_DATA.METEOR_SHOWERS.forEach((m) => {
        const worldPos = eqToLocalVec3(m.ra, m.dec, SKY_RADIUS * 0.97).applyMatrix4(celestialGroup.matrixWorld);
        const peak = isMeteorNearPeak(m, mNow, dNow);
        addLabel(peak ? 'meteor peak' : 'meteor', (peak ? '☄️ ' : '✧ ') + m.ja, worldPos, {
          type: 'meteor',
          id: m.id,
          name: m.ja,
          ra: m.ra,
          dec: m.dec
        }, 32);
      });
    }

    layer.innerHTML = '';
    layer.appendChild(frag);
    state.projectedTargets = hitList;

    // 方向ナビゲーション描画
    renderNavIndicator();
  }

  function renderNavIndicator() {
    const overlay = $('nav-overlay');
    const ring = $('nav-ring');
    const arrow = $('nav-arrow');

    if (!state.navTarget) {
      overlay.classList.add('hidden');
      return;
    }

    overlay.classList.remove('hidden');
    const hor = getTargetHorizontal(state.navTarget);
    const worldPos = horToWorldVec3(hor.azimuth, hor.altitude, SKY_RADIUS * 0.95);
    const p = projectToScreen(worldPos);
    const w = window.innerWidth;
    const h = window.innerHeight;
    const pad = 48;

    const isInside = p.inFront && p.x >= pad && p.x <= w - pad && p.y >= pad && p.y <= h - pad;
    if (isInside) {
      ring.classList.remove('hidden');
      arrow.classList.add('hidden');
      ring.style.left = p.x + 'px';
      ring.style.top = p.y + 'px';
    } else {
      ring.classList.add('hidden');
      arrow.classList.remove('hidden');

      // カメラ空間に変換して画面外方向ベクトルを正確に算出
      const local = worldPos.clone().applyMatrix4(camera.matrixWorldInverse);
      // カメラ座標では -Z が正面、+X が右、+Y が上
      const angle = Math.atan2(-local.y, local.x); // 画面座標系(下向き+Y)の角度
      const cx = w / 2;
      const cy = h / 2;
      const rx = cx - 54;
      const ry = cy - 92;
      const ax = cx + Math.cos(angle) * rx;
      const ay = cy + Math.sin(angle) * ry;

      arrow.style.left = ax + 'px';
      arrow.style.top = ay + 'px';
      arrow.querySelector('.nav-arrow-head').style.transform = `rotate(${angle * RAD2DEG + 90}deg)`;
      $('nav-arrow-label').textContent = `${state.navTarget.name} (${azToDirectionJa(hor.azimuth)} ${Math.round(hor.altitude)}°)`;
    }
  }

  // =========================================================================
  // 5. メインアニメーションループ
  // =========================================================================
  let lastFrameMs = performance.now();

  function animate(nowMs) {
    requestAnimationFrame(animate);
    const dt = (nowMs - lastFrameMs) / 1000;
    lastFrameMs = nowMs;

    // 時間進行（リアルタイムまたは早送り再生）
    if (state.isPlayingTime) {
      state.date = new Date(state.date.getTime() + dt * 3600 * 1000 * 1.5); // 1秒で1.5時間進行
      syncTimeControlsFromState();
    } else if (state.isRealTime) {
      state.date = new Date();
      $('display-datetime').textContent = formatDateTimeShort(state.date);
    }

    updateSkyRotation();
    updatePlanets(state.isPlayingTime);
    updateMoonSummary(state.date);

    // カメラ姿勢更新
    if (state.sensorMode && state.hasSensorData) {
      const offsetQuat = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0),
        -state.compassOffsetDeg * DEG2RAD
      );
      const finalQuat = offsetQuat.multiply(state.sensorQuat.clone());
      camera.quaternion.slerp(finalQuat, 0.25);
    } else {
      // 手動モード（スムーズ補間）
      let dAz = ((state.targetAz - state.manualAz + 540) % 360) - 180;
      state.manualAz = (state.manualAz + dAz * 0.18 + 360) % 360;
      state.manualAlt += (state.targetAlt - state.manualAlt) * 0.18;

      const lookTarget = horToWorldVec3(state.manualAz, state.manualAlt, 10);
      camera.lookAt(lookTarget);
    }

    renderer.render(scene, camera);
    render2DLabelsAndNav();
  }

  // =========================================================================
  // 6. スマホセンサー（かざすモード）＆ ARカメラ
  // =========================================================================
  async function toggleSensorMode() {
    if (state.sensorMode) {
      state.sensorMode = false;
      window.removeEventListener('deviceorientationabsolute', onDeviceOrientation, true);
      window.removeEventListener('deviceorientation', onDeviceOrientation, true);
      $('btn-sensor').classList.remove('active');
      $('btn-calib-toggle').classList.add('hidden');
      $('calib-bar').classList.add('hidden');
      showToast('手動ドラッグモードに切り替えました');
      return;
    }

    // iOS 13+ の権限リクエスト
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      try {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res !== 'granted') {
          showToast('方位センサーの許可が拒否されました');
          return;
        }
      } catch (err) {
        showToast('センサー権限の取得に失敗しました');
        return;
      }
    }

    state.sensorMode = true;
    state.hasSensorData = false;
    window.addEventListener('deviceorientationabsolute', onDeviceOrientation, true);
    window.addEventListener('deviceorientation', onDeviceOrientation, true);
    $('btn-sensor').classList.add('active');
    $('btn-calib-toggle').classList.remove('hidden');
    showToast('かざすモードON：空にスマホを向けてください');

    setTimeout(() => {
      if (state.sensorMode && !state.hasSensorData) {
        showToast('センサー信号を受信できません（PCでは手動ドラッグをご利用ください）');
      }
    }, 2500);
  }

  const zee = new THREE.Vector3(0, 0, 1);
  const q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // -90° around X

  function onDeviceOrientation(e) {
    if (!state.sensorMode) return;
    if (e.beta === null || e.gamma === null) return;

    // 方位角（北=0, 反時計回りのalpha）を iOS / Android 双方から統一取得
    let alphaDeg;
    if (typeof e.webkitCompassHeading === 'number' && !isNaN(e.webkitCompassHeading)) {
      alphaDeg = (360 - e.webkitCompassHeading) % 360;
    } else if (e.alpha !== null) {
      alphaDeg = e.alpha;
    } else {
      return;
    }

    const alpha = alphaDeg * DEG2RAD;
    const beta = e.beta * DEG2RAD;
    const gamma = e.gamma * DEG2RAD;
    const orient = ((screen.orientation && screen.orientation.angle) || window.orientation || 0) * DEG2RAD;

    const euler = new THREE.Euler(beta, alpha, -gamma, 'YXZ');
    const q = new THREE.Quaternion().setFromEuler(euler);
    q.multiply(q1);
    const q0 = new THREE.Quaternion().setFromAxisAngle(zee, -orient);
    q.multiply(q0);

    state.sensorQuat.copy(q);
    state.hasSensorData = true;
  }

  async function toggleARMode() {
    const video = $('ar-video');
    const ground = horizonGroup.getObjectByName('groundShade');

    if (state.arMode) {
      state.arMode = false;
      if (state.arStream) {
        state.arStream.getTracks().forEach((t) => t.stop());
        state.arStream = null;
      }
      video.srcObject = null;
      video.classList.add('hidden');
      renderer.setClearColor(0x040814, 1);
      if (ground) ground.visible = true;
      $('btn-ar').classList.remove('active');
      showToast('ARカメラをOFFにしました');
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast('この端末・ブラウザではARカメラを利用できません');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false
      });
      state.arStream = stream;
      video.srcObject = stream;
      await video.play();
      video.classList.remove('hidden');
      renderer.setClearColor(0x000000, 0); // 背景透過
      if (ground) ground.visible = false;
      state.arMode = true;
      $('btn-ar').classList.add('active');
      showToast('ARカメラON');

      // AR起動時はかざすモードも自動で提案・補助
      if (!state.sensorMode && /iPhone|iPad|Android/i.test(navigator.userAgent)) {
        toggleSensorMode();
      }
    } catch (err) {
      showToast('カメラの起動に失敗しました（権限を確認してください）');
    }
  }

  // =========================================================================
  // 7. キャンバス操作（ドラッグ・ピンチズーム・ホイール・タップ選択）
  // =========================================================================
  function setupCanvasInteractions() {
    const canvas = $('sky-canvas');
    let isDragging = false;
    let movedDist = 0;
    let lastX = 0;
    let lastY = 0;
    let pinchStartDist = 0;
    let pinchStartFov = state.fov;

    canvas.addEventListener('pointerdown', (e) => {
      isDragging = true;
      movedDist = 0;
      lastX = e.clientX;
      lastY = e.clientY;
    });

    window.addEventListener('pointermove', (e) => {
      if (!isDragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      movedDist += Math.hypot(dx, dy);
      lastX = e.clientX;
      lastY = e.clientY;

      if (state.sensorMode) {
        // かざすモード中の横スワイプはコンパス方位微調整として動作
        state.compassOffsetDeg = Math.max(-180, Math.min(180, Math.round(state.compassOffsetDeg - dx * 0.25)));
        $('calib-slider').value = state.compassOffsetDeg;
        $('calib-val').textContent = state.compassOffsetDeg + '°';
        return;
      }

      const sensitivity = state.fov / window.innerHeight;
      state.targetAz = (state.targetAz - dx * sensitivity * 1.15 + 360) % 360;
      state.targetAlt = Math.max(-85, Math.min(89, state.targetAlt + dy * sensitivity * 1.15));
    });

    window.addEventListener('pointerup', (e) => {
      if (!isDragging) return;
      isDragging = false;
      if (movedDist < 8 && e.target === canvas) {
        handleCanvasTap(e.clientX, e.clientY);
      }
    });

    // PCホイールズーム
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      state.fov = Math.max(20, Math.min(95, state.fov + e.deltaY * 0.04));
      camera.fov = state.fov;
      camera.updateProjectionMatrix();
    }, { passive: false });

    // スマホピンチズーム
    canvas.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) {
        isDragging = false;
        pinchStartDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        pinchStartFov = state.fov;
      }
    }, { passive: true });

    canvas.addEventListener('touchmove', (e) => {
      if (e.touches.length === 2 && pinchStartDist > 0) {
        const dist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        const ratio = pinchStartDist / Math.max(10, dist);
        state.fov = Math.max(20, Math.min(95, pinchStartFov * ratio));
        camera.fov = state.fov;
        camera.updateProjectionMatrix();
      }
    }, { passive: true });
  }

  function handleCanvasTap(x, y) {
    let best = null;
    let bestDist = Infinity;

    for (const item of state.projectedTargets) {
      const d = Math.hypot(item.x - x, item.y - y);
      if (d <= item.radius && d < bestDist) {
        bestDist = d;
        best = item.target;
      }
    }

    if (best) {
      selectTarget(best);
    } else {
      closeDetailCard();
    }
  }

  // =========================================================================
  // 8. 天体詳細カード ＆ ナビ開始
  // =========================================================================
  function selectTarget(target) {
    state.selectedTarget = target;
    updateConstellationHighlight();
    renderDetailCard(target);
    $('detail-card').classList.remove('hidden');
    $('time-bar').classList.add('hidden');
  }

  function closeDetailCard() {
    state.selectedTarget = null;
    updateConstellationHighlight();
    $('detail-card').classList.add('hidden');
    $('time-bar').classList.remove('hidden');
  }

  function renderDetailCard(target) {
    const hor = getTargetHorizontal(target);
    const dirStr = `${azToDirectionJa(hor.azimuth)} (${Math.round(hor.azimuth)}°)`;
    const altStr = hor.altitude >= 0 ? `高度 +${Math.round(hor.altitude)}°` : `地平線下 (${Math.round(hor.altitude)}°)`;

    let badge = '';
    let title = target.name;
    let sub = '';
    let desc = '';
    let metrics = [
      { label: '現在の方角', val: dirStr },
      { label: '現在の高度', val: altStr }
    ];

    if (target.type === 'constellation') {
      const m = SKY_DATA.CONSTELLATIONS[target.id];
      badge = '88星座';
      title = m.ja;
      sub = `${m.en} (${target.id})`;
      desc = m.desc;
      metrics.push({ label: '見頃の季節', val: m.season });
    } else if (target.type === 'star') {
      const s = SKY_DATA.BRIGHT_STARS.find((x) => x.id === target.id);
      badge = '主要恒星';
      title = s.ja;
      sub = s.en;
      desc = s.desc;
      metrics.push({ label: '等級 / 距離', val: `${s.mag}等 / ${s.dist}` });
    } else if (target.type === 'planet') {
      const p = SKY_DATA.PLANETS.find((x) => x.id === target.id);
      const pos = state.planetPositions[target.id] || {};
      badge = target.id === 'Moon' ? '衛星' : target.id === 'Sun' ? '恒星' : '惑星';
      title = p.ja;
      sub = p.en;
      desc = p.desc;
      if (target.id === 'Moon') {
        const mInfo = computeMoonInfoForDate(state.date);
        metrics.push({ label: '月齢 / 満ち欠け', val: `${mInfo.age.toFixed(1)} (${mInfo.pct}%)` });
        metrics.push({ label: '月の出', val: mInfo.riseStr });
        metrics.push({ label: '月の入り', val: mInfo.setStr });
      } else {
        const magText = typeof pos.mag === 'number' ? `${pos.mag.toFixed(1)}等` : '--';
        metrics.push({ label: '明るさ', val: magText });
      }
    } else if (target.type === 'meteor') {
      const m = SKY_DATA.METEOR_SHOWERS.find((x) => x.id === target.id);
      badge = '流星群放射点';
      title = m.ja;
      sub = m.en;
      desc = m.desc;
      metrics.push({ label: '極大目安', val: `${m.peakMonth}月${m.peakDay}日頃 (${m.zhr})` });
    }

    $('detail-badge').textContent = badge;
    $('detail-title').textContent = title;
    $('detail-sub').textContent = sub;
    $('detail-desc').textContent = desc;
    $('detail-metrics').innerHTML = metrics
      .map((m) => `<div class="metric-box"><div class="metric-label">${m.label}</div><div class="metric-val">${m.val}</div></div>`)
      .join('');

    // 見つけた / お気に入りボタン状態反映
    const isFound = state.userData.collection.some((c) => c.target_id === target.id);
    const isFav = state.userData.favorites.some((f) => f.target_id === target.id);
    const btnFound = $('btn-detail-found');
    const btnFav = $('btn-detail-fav');
    btnFound.classList.toggle('active-state', isFound);
    btnFound.textContent = isFound ? '✅ 見つけた済' : '✅ 見つけた';
    btnFav.classList.toggle('active-state', isFav);
    btnFav.textContent = isFav ? '⭐ お気に入り済' : '⭐ お気に入り';
  }

  function startNavigationTo(target) {
    state.navTarget = target;
    updateConstellationHighlight();
    const hor = getTargetHorizontal(target);
    if (!state.sensorMode) {
      state.targetAz = hor.azimuth;
      state.targetAlt = Math.max(-60, Math.min(85, hor.altitude));
    }
    showToast(`${target.name} の方向を案内中`);
  }

  // =========================================================================
  // 9. 日にち指定の星空ガイド（月情報＋おすすめ星座ランキング）
  // =========================================================================
  function openStarGuide(dateObj) {
    const d = dateObj || new Date(state.date);
    $('guide-date-input').value = formatYYYYMMDD(d);
    renderStarGuideForDate(d);
    openModal('modal-guide');
  }

  function renderStarGuideForDate(dateObj) {
    const info = computeMoonInfoForDate(dateObj);
    $('guide-moon-box').innerHTML = `
      <div class="moon-big-icon">${info.icon}</div>
      <div class="moon-info-lines">
        <div><strong>${info.label}</strong>（月齢 ${info.age.toFixed(1)} ／ 輝面比 ${info.pct}%）</div>
        <div>月の出：<strong>${info.riseStr}</strong> ／ 月の入り：<strong>${info.setStr}</strong></div>
        <div style="color:var(--gold);margin-top:2px;">${info.condition}</div>
      </div>
    `;

    // 指定日の21:00を基準に見やすい天体・星座を自動スコアリング
    const nightDate = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate(), 21, 0, 0);
    const observer = new Astronomy.Observer(state.lat, state.lon, 0);
    const recs = [];

    // 1) 見えている明るい惑星（月・太陽以外で高度10°以上）
    SKY_DATA.PLANETS.forEach((p) => {
      if (p.id === 'Sun' || p.id === 'Moon' || p.id === 'Uranus' || p.id === 'Neptune') return;
      const eq = Astronomy.Equator(p.id, nightDate, observer, true, true);
      const hor = Astronomy.Horizon(nightDate, observer, eq.ra, eq.dec, 'normal');
      if (hor.altitude >= 10) {
        recs.push({
          score: 120 + hor.altitude * 0.5,
          badge: '🪐 惑星',
          target: { type: 'planet', id: p.id, name: p.ja },
          az: hor.azimuth,
          alt: hor.altitude,
          note: p.desc
        });
      }
    });

    // 2) 極大期に近い流星群
    const mMon = nightDate.getMonth() + 1;
    const mDay = nightDate.getDate();
    SKY_DATA.METEOR_SHOWERS.forEach((m) => {
      if (isMeteorNearPeak(m, mMon, mDay)) {
        const hor = Astronomy.Horizon(nightDate, observer, m.ra, m.dec, 'normal');
        recs.push({
          score: 135,
          badge: '☄️ 極大期流星群',
          target: { type: 'meteor', id: m.id, name: m.ja, ra: m.ra, dec: m.dec },
          az: hor.azimuth,
          alt: hor.altitude,
          note: `${m.peakMonth}月${m.peakDay}日頃極大（${m.zhr}）`
        });
      }
    });

    // 3) 21:00に高度が高く見やすい人気星座
    Object.entries(SKY_DATA.CONSTELLATIONS).forEach(([id, meta]) => {
      const c = state.constCenters[id];
      if (!c) return;
      const hor = Astronomy.Horizon(nightDate, observer, c.ra, c.dec, 'normal');
      if (hor.altitude >= 20 && meta.popular >= 4) {
        // 高度35〜75°が見上げやすいので高評価
        const altBonus = 40 - Math.abs(hor.altitude - 55) * 0.6;
        recs.push({
          score: meta.popular * 15 + altBonus,
          badge: `✨ ${meta.season}の星座`,
          target: { type: 'constellation', id, name: meta.ja },
          az: hor.azimuth,
          alt: hor.altitude,
          note: meta.desc
        });
      }
    });

    recs.sort((a, b) => b.score - a.score);
    const top = recs.slice(0, 12);

    const listEl = $('guide-recommendations');
    if (!top.length) {
      listEl.innerHTML = '<div class="item-sub" style="padding:12px;">星表データを読み込み中です。少し待ってから再度開いてください。</div>';
      return;
    }

    listEl.innerHTML = '';
    top.forEach((r) => {
      const div = document.createElement('div');
      div.className = 'list-item';
      div.innerHTML = `
        <div>
          <div class="item-title"><span style="font-size:11px;color:var(--gold);margin-right:6px;">${r.badge}</span>${r.target.name}</div>
          <div class="item-sub">${r.note}</div>
        </div>
        <div class="item-right">
          <div>${azToDirectionJa(r.az)}の空</div>
          <div>高度 ${Math.round(r.alt)}°</div>
        </div>
      `;
      div.addEventListener('click', () => {
        // 指定日の21:00へタイムジャンプして方向ナビ＆詳細表示
        state.isRealTime = false;
        state.isPlayingTime = false;
        state.date = new Date(nightDate);
        syncTimeControlsFromState();
        updatePlanets(true);
        updateMoonSummary(state.date);
        closeAllModals();
        selectTarget(r.target);
        startNavigationTo(r.target);
      });
      listEl.appendChild(div);
    });
  }

  // =========================================================================
  // 10. 検索機能
  // =========================================================================
  let currentSearchCat = 'all';

  function renderSearchResults() {
    const q = $('search-input').value.trim().toLowerCase();
    const favSet = new Set(state.userData.favorites.map((f) => f.target_id));
    const items = [];

    // 惑星
    SKY_DATA.PLANETS.forEach((p) => {
      items.push({ cat: 'planet', id: p.id, name: p.ja, sub: p.en, target: { type: 'planet', id: p.id, name: p.ja } });
    });
    // 88星座
    Object.entries(SKY_DATA.CONSTELLATIONS).forEach(([id, m]) => {
      items.push({ cat: 'constellation', id, name: m.ja, sub: `${m.en} / ${m.season}`, target: { type: 'constellation', id, name: m.ja } });
    });
    // 主要恒星
    SKY_DATA.BRIGHT_STARS.forEach((s) => {
      items.push({ cat: 'star', id: s.id, name: s.ja, sub: `${s.en} / ${s.mag}等`, target: { type: 'star', id: s.id, name: s.ja, ra: s.ra, dec: s.dec } });
    });
    // 流星群
    SKY_DATA.METEOR_SHOWERS.forEach((m) => {
      items.push({ cat: 'meteor', id: m.id, name: m.ja, sub: `${m.peakMonth}/${m.peakDay}頃極大`, target: { type: 'meteor', id: m.id, name: m.ja, ra: m.ra, dec: m.dec } });
    });

    const filtered = items.filter((it) => {
      if (currentSearchCat === 'fav' && !favSet.has(it.id)) return false;
      if (currentSearchCat !== 'all' && currentSearchCat !== 'fav' && it.cat !== currentSearchCat) return false;
      if (q && !it.name.toLowerCase().includes(q) && !it.sub.toLowerCase().includes(q)) return false;
      return true;
    });

    const listEl = $('search-results');
    listEl.innerHTML = '';
    if (!filtered.length) {
      listEl.innerHTML = '<div class="item-sub" style="padding:12px;">該当する天体が見つかりませんでした。</div>';
      return;
    }

    filtered.slice(0, 100).forEach((it) => {
      const hor = getTargetHorizontal(it.target);
      const div = document.createElement('div');
      div.className = 'list-item';
      div.innerHTML = `
        <div>
          <div class="item-title">${favSet.has(it.id) ? '⭐ ' : ''}${it.name}</div>
          <div class="item-sub">${it.sub}</div>
        </div>
        <div class="item-right">
          <div>${azToDirectionJa(hor.azimuth)}</div>
          <div>${hor.altitude >= 0 ? '高度 ' + Math.round(hor.altitude) + '°' : '地平線下'}</div>
        </div>
      `;
      div.addEventListener('click', () => {
        closeAllModals();
        selectTarget(it.target);
        startNavigationTo(it.target);
      });
      listEl.appendChild(div);
    });
  }

  // =========================================================================
  // 11. GAS連携（簡易パスコード認証・ユーザー別データ保存・観測ノート）
  // =========================================================================
  async function callGasApi(payload) {
    if (!state.gasUrl) {
      throw new Error('設定画面からGAS WebアプリURLを登録してください。');
    }
    const res = await fetch(state.gasUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...payload, passcode: state.passcode })
    });
    const json = await res.json();
    if (!json.ok) {
      throw new Error(json.error || 'GAS通信エラー');
    }
    return json;
  }

  async function loginWithGas(url, passcode, silent = false) {
    state.gasUrl = url.trim();
    state.passcode = passcode.trim();
    try {
      const res = await callGasApi({ action: 'login' });
      state.user = res.user;
      state.userData = res.data || { logs: [], collection: [], favorites: [] };
      localStorage.setItem(LS.GAS_URL, state.gasUrl);
      localStorage.setItem(LS.PASSCODE, state.passcode);
      renderAuthUI();
      if (state.selectedTarget) renderDetailCard(state.selectedTarget);
      if (!silent) showToast(`ログイン成功：${state.user.display_name}`);
    } catch (err) {
      state.user = null;
      renderAuthUI();
      if (!silent) showToast(err.message);
    }
  }

  function logoutGas() {
    state.user = null;
    state.passcode = '';
    state.userData = { logs: [], collection: [], favorites: [] };
    localStorage.removeItem(LS.PASSCODE);
    $('input-passcode').value = '';
    renderAuthUI();
    if (state.selectedTarget) renderDetailCard(state.selectedTarget);
    showToast('ログアウトしました');
  }

  function requireLogin() {
    if (state.user) return true;
    showToast('記録にはパスコードログインが必要です');
    openModal('modal-settings');
    return false;
  }

  function renderAuthUI() {
    const box = $('auth-status-box');
    const btnOut = $('btn-logout');
    if (state.user) {
      box.innerHTML = `<span>ログイン中：<strong>${escapeHtml(state.user.display_name)}</strong> (${escapeHtml(state.user.user_id)})</span><span style="color:var(--success);">● 同期済</span>`;
      btnOut.classList.remove('hidden');
    } else {
      box.innerHTML = `<span style="color:var(--text-sub);">未ログイン（星空観察はそのまま利用できます）</span>`;
      btnOut.classList.add('hidden');
    }
  }

  let currentLogbookTab = 'logs';

  function openLogbook() {
    renderLogbook();
    openModal('modal-logbook');
  }

  function renderLogbook() {
    const userBar = $('logbook-user-bar');
    if (state.user) {
      userBar.innerHTML = `
        <span>👤 <strong>${escapeHtml(state.user.display_name)}</strong> の記録</span>
        <button id="btn-sync-now" class="mini-btn">🔄 再同期</button>
      `;
      $('btn-sync-now').addEventListener('click', () => loginWithGas(state.gasUrl, state.passcode));
    } else {
      userBar.innerHTML = `
        <span style="color:var(--text-sub);">ログインするとユーザー別の記録を表示できます</span>
        <button id="btn-go-login" class="mini-btn accent-btn">ログインへ</button>
      `;
      $('btn-go-login').addEventListener('click', () => {
        closeAllModals();
        openModal('modal-settings');
      });
    }

    const content = $('logbook-content');
    content.innerHTML = '';

    if (currentLogbookTab === 'logs') {
      if (!state.userData.logs.length) {
        content.innerHTML = '<div class="item-sub" style="padding:12px;">まだ観測ログがありません。星や星座をタップして「📝 記録する」から追加できます。</div>';
        return;
      }
      state.userData.logs.forEach((log) => {
        const card = document.createElement('div');
        card.className = 'log-card';
        card.innerHTML = `
          <div class="log-card-head">
            <div class="item-title">${escapeHtml(log.target_name)}</div>
            <button class="del-btn">削除</button>
          </div>
          <div class="item-sub">🕒 ${escapeHtml(log.observed_at)} 📍 ${escapeHtml(log.location)}</div>
          ${log.memo ? `<div class="log-memo-text">${escapeHtml(log.memo)}</div>` : ''}
        `;
        card.querySelector('.del-btn').addEventListener('click', async () => {
          if (!confirm('この観測ログを削除しますか？')) return;
          try {
            const res = await callGasApi({ action: 'deleteLog', log_id: log.log_id });
            state.userData = res.data;
            renderLogbook();
            showToast('ログを削除しました');
          } catch (err) {
            showToast(err.message);
          }
        });
        content.appendChild(card);
      });
    } else if (currentLogbookTab === 'collection') {
      const foundIds = new Set(state.userData.collection.map((c) => c.target_id));
      const allConstEntries = Object.entries(SKY_DATA.CONSTELLATIONS);
      const foundConstCount = allConstEntries.filter(([id]) => foundIds.has(id)).length;
      const pct = Math.round((foundConstCount / 88) * 100);

      const header = document.createElement('div');
      header.innerHTML = `
        <div style="display:flex;justify-content:space-between;font-size:12px;">
          <span>88星座コンプリート率</span>
          <strong>${foundConstCount} / 88 星座 (${pct}%)</strong>
        </div>
        <div class="progress-wrap"><div class="progress-fill" style="width:${pct}%"></div></div>
      `;
      content.appendChild(header);

      allConstEntries.forEach(([id, meta]) => {
        const isFound = foundIds.has(id);
        const div = document.createElement('div');
        div.className = 'list-item';
        div.innerHTML = `
          <div>
            <div class="item-title">${isFound ? '✅ ' : '⬜ '}${meta.ja}</div>
            <div class="item-sub">${meta.en}（${meta.season}）</div>
          </div>
          <div class="item-right">${isFound ? '<span style="color:var(--success)">観測済</span>' : '未観測'}</div>
        `;
        div.addEventListener('click', () => {
          closeAllModals();
          const t = { type: 'constellation', id, name: meta.ja };
          selectTarget(t);
          startNavigationTo(t);
        });
        content.appendChild(div);
      });
    } else if (currentLogbookTab === 'favorites') {
      if (!state.userData.favorites.length) {
        content.innerHTML = '<div class="item-sub" style="padding:12px;">お気に入りはまだ登録されていません。</div>';
        return;
      }
      state.userData.favorites.forEach((fav) => {
        const div = document.createElement('div');
        div.className = 'list-item';
        div.innerHTML = `
          <div>
            <div class="item-title">⭐ ${escapeHtml(fav.target_name)}</div>
            <div class="item-sub">登録日：${escapeHtml(fav.created_at)}</div>
          </div>
          <div class="item-right">ナビ →</div>
        `;
        div.addEventListener('click', () => {
          const target = findTargetById(fav.target_id);
          if (target) {
            closeAllModals();
            selectTarget(target);
            startNavigationTo(target);
          }
        });
        content.appendChild(div);
      });
    }
  }

  function findTargetById(id) {
    if (SKY_DATA.CONSTELLATIONS[id]) return { type: 'constellation', id, name: SKY_DATA.CONSTELLATIONS[id].ja };
    const p = SKY_DATA.PLANETS.find((x) => x.id === id);
    if (p) return { type: 'planet', id: p.id, name: p.ja };
    const s = SKY_DATA.BRIGHT_STARS.find((x) => x.id === id);
    if (s) return { type: 'star', id: s.id, name: s.ja, ra: s.ra, dec: s.dec };
    const m = SKY_DATA.METEOR_SHOWERS.find((x) => x.id === id);
    if (m) return { type: 'meteor', id: m.id, name: m.ja, ra: m.ra, dec: m.dec };
    return null;
  }

  // =========================================================================
  // 12. UIイベント設定
  // =========================================================================
  function setupUIEvents() {
    // モード切替
    $('btn-sensor').addEventListener('click', toggleSensorMode);
    $('btn-ar').addEventListener('click', toggleARMode);
    $('btn-calib-toggle').addEventListener('click', () => $('calib-bar').classList.toggle('hidden'));
    $('calib-slider').addEventListener('input', (e) => {
      state.compassOffsetDeg = parseInt(e.target.value, 10) || 0;
      $('calib-val').textContent = state.compassOffsetDeg + '°';
    });
    $('btn-calib-reset').addEventListener('click', () => {
      state.compassOffsetDeg = 0;
      $('calib-slider').value = 0;
      $('calib-val').textContent = '0°';
    });

    // 上部ボタン
    $('btn-search').addEventListener('click', () => {
      renderSearchResults();
      openModal('modal-search');
    });
    $('btn-guide').addEventListener('click', () => openStarGuide(state.date));
    $('btn-open-guide-quick').addEventListener('click', () => openStarGuide(state.date));
    $('display-location').addEventListener('click', () => openModal('modal-settings'));
    $('btn-logbook').addEventListener('click', openLogbook);
    $('btn-settings').addEventListener('click', () => {
      renderAuthUI();
      openModal('modal-settings');
    });

    // ナビ解除
    $('btn-cancel-nav').addEventListener('click', () => {
      state.navTarget = null;
      updateConstellationHighlight();
    });

    // 24時間スライダー＆日付操作
    $('time-slider').addEventListener('input', (e) => {
      state.isRealTime = false;
      state.isPlayingTime = false;
      updatePlayBtnLabel();
      const mins = parseInt(e.target.value, 10);
      const d = new Date(state.date);
      d.setHours(Math.floor(mins / 60), mins % 60, 0, 0);
      state.date = d;
      $('display-datetime').textContent = formatDateTimeShort(state.date);
      updatePlanets(true);
    });

    $('date-picker').addEventListener('change', (e) => {
      if (!e.target.value) return;
      const [y, m, d] = e.target.value.split('-').map(Number);
      state.isRealTime = false;
      state.date.setFullYear(y, m - 1, d);
      syncTimeControlsFromState();
      updatePlanets(true);
      updateMoonSummary(state.date);
    });

    $('btn-prev-day').addEventListener('click', () => shiftDays(-1));
    $('btn-next-day').addEventListener('click', () => shiftDays(1));
    $('btn-play-time').addEventListener('click', () => {
      state.isRealTime = false;
      state.isPlayingTime = !state.isPlayingTime;
      updatePlayBtnLabel();
    });
    $('btn-now').addEventListener('click', () => {
      state.isRealTime = true;
      state.isPlayingTime = false;
      state.date = new Date();
      updatePlayBtnLabel();
      syncTimeControlsFromState();
      updatePlanets(true);
      updateMoonSummary(state.date);
      showToast('現在時刻へ戻しました');
    });

    // 詳細カード操作
    $('btn-close-detail').addEventListener('click', closeDetailCard);
    $('btn-detail-nav').addEventListener('click', () => {
      if (state.selectedTarget) startNavigationTo(state.selectedTarget);
    });
    $('btn-detail-found').addEventListener('click', async () => {
      if (!state.selectedTarget || !requireLogin()) return;
      try {
        const res = await callGasApi({
          action: 'toggleCollection',
          target_id: state.selectedTarget.id,
          target_name: state.selectedTarget.name
        });
        state.userData = res.data;
        renderDetailCard(state.selectedTarget);
        showToast('「見つけた！」を更新しました');
      } catch (err) {
        showToast(err.message);
      }
    });
    $('btn-detail-fav').addEventListener('click', async () => {
      if (!state.selectedTarget || !requireLogin()) return;
      try {
        const res = await callGasApi({
          action: 'toggleFavorite',
          target_id: state.selectedTarget.id,
          target_name: state.selectedTarget.name
        });
        state.userData = res.data;
        renderDetailCard(state.selectedTarget);
        showToast('お気に入りを更新しました');
      } catch (err) {
        showToast(err.message);
      }
    });
    $('btn-detail-log').addEventListener('click', () => {
      if (!state.selectedTarget || !requireLogin()) return;
      $('log-target-id').value = state.selectedTarget.id;
      $('log-target-name').value = state.selectedTarget.name;
      $('log-observed-at').value = formatDateTimeFull(state.date);
      $('log-location').value = state.locName;
      $('log-memo').value = '';
      openModal('modal-add-log');
    });

    // 観測ログ送信
    $('form-add-log').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!requireLogin()) return;
      try {
        const res = await callGasApi({
          action: 'addLog',
          target_id: $('log-target-id').value,
          target_name: $('log-target-name').value,
          observed_at: $('log-observed-at').value,
          location: $('log-location').value,
          memo: $('log-memo').value
        });
        state.userData = res.data;
        closeAllModals();
        showToast('観測ログを保存しました');
      } catch (err) {
        showToast(err.message);
      }
    });

    // 検索モーダル
    $('search-input').addEventListener('input', renderSearchResults);
    $('search-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.tab-btn');
      if (!btn) return;
      $('search-tabs').querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      currentSearchCat = btn.dataset.cat;
      renderSearchResults();
    });

    // 星空ガイドモーダル日付切替
    $('guide-date-input').addEventListener('change', (e) => {
      if (!e.target.value) return;
      const [y, m, d] = e.target.value.split('-').map(Number);
      renderStarGuideForDate(new Date(y, m - 1, d, 21, 0, 0));
    });
    document.querySelectorAll('[data-quick-date]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const now = new Date();
        const type = btn.dataset.quickDate;
        if (type === 'tomorrow') now.setDate(now.getDate() + 1);
        if (type === 'weekend') {
          const day = now.getDay();
          const diff = (6 - day + 7) % 7; // 次の土曜日
          now.setDate(now.getDate() + diff);
        }
        $('guide-date-input').value = formatYYYYMMDD(now);
        renderStarGuideForDate(now);
      });
    });

    // 観測ノートタブ切替
    $('logbook-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.tab-btn');
      if (!btn) return;
      $('logbook-tabs').querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      currentLogbookTab = btn.dataset.ltab;
      renderLogbook();
    });

    // 設定：ログイン＆ログアウト
    $('btn-login').addEventListener('click', () => {
      const url = $('input-gas-url').value.trim();
      const pass = $('input-passcode').value.trim();
      if (!url || !pass) {
        showToast('GAS URLとパスコードを入力してください');
        return;
      }
      loginWithGas(url, pass);
    });
    $('btn-logout').addEventListener('click', logoutGas);

    // 設定：場所（GPS・都市・緯度経度）
    $('btn-gps').addEventListener('click', () => {
      if (!navigator.geolocation) {
        showToast('GPSに対応していません');
        return;
      }
      showToast('現在地を取得中...');
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          applyLocation(pos.coords.latitude, pos.coords.longitude, '現在地(GPS)');
          showToast('現在地を設定しました');
        },
        () => showToast('位置情報の取得が許可されませんでした'),
        { enableHighAccuracy: true, timeout: 8000 }
      );
    });
    $('select-city').addEventListener('change', (e) => {
      const idx = e.target.value;
      if (idx === '') return;
      const c = SKY_DATA.CITIES[Number(idx)];
      if (c) {
        applyLocation(c.lat, c.lon, c.name);
        showToast(`観測地を「${c.name}」に変更しました`);
      }
    });
    $('btn-apply-latlon').addEventListener('click', () => {
      const lat = parseFloat($('input-lat').value);
      const lon = parseFloat($('input-lon').value);
      if (isNaN(lat) || isNaN(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
        showToast('正しい緯度(-90〜90)・経度(-180〜180)を入力してください');
        return;
      }
      applyLocation(lat, lon, `指定地点(${lat.toFixed(1)},${lon.toFixed(1)})`);
      showToast('緯度経度を適用しました');
    });

    // 設定：表示レイヤー
    const bindOpt = (id, key) => {
      $(id).addEventListener('change', (e) => {
        state.options[key] = e.target.checked;
        localStorage.setItem(LS.OPTIONS, JSON.stringify(state.options));
        applyLayerVisibility();
      });
    };
    bindOpt('opt-const-lines', 'constLines');
    bindOpt('opt-const-labels', 'constLabels');
    bindOpt('opt-star-labels', 'starLabels');
    bindOpt('opt-planets', 'planets');
    bindOpt('opt-milkyway', 'milkyway');
    bindOpt('opt-meteors', 'meteors');
    bindOpt('opt-horizon', 'horizon');

    // モーダル閉じる処理
    document.querySelectorAll('.modal-close').forEach((btn) => btn.addEventListener('click', closeAllModals));
    document.querySelectorAll('.modal').forEach((m) => {
      m.addEventListener('click', (e) => {
        if (e.target === m) closeAllModals();
      });
    });
  }

  function applyLocation(lat, lon, name) {
    state.lat = lat;
    state.lon = lon;
    state.locName = name;
    $('input-lat').value = lat.toFixed(4);
    $('input-lon').value = lon.toFixed(4);
    $('display-location').textContent = '📍 ' + name;
    localStorage.setItem(LS.LOCATION, JSON.stringify({ lat, lon, name }));
    state.lastMoonDateKey = '';
    updatePlanets(true);
    updateMoonSummary(state.date);
  }

  function shiftDays(delta) {
    state.isRealTime = false;
    state.date = new Date(state.date.getTime() + delta * 86400000);
    syncTimeControlsFromState();
    updatePlanets(true);
    updateMoonSummary(state.date);
  }

  function syncTimeControlsFromState() {
    $('display-datetime').textContent = formatDateTimeShort(state.date);
    $('date-picker').value = formatYYYYMMDD(state.date);
    $('time-slider').value = state.date.getHours() * 60 + state.date.getMinutes();
  }

  function updatePlayBtnLabel() {
    $('btn-play-time').textContent = state.isPlayingTime ? '⏸ 停止' : '▶ 再生';
  }

  // =========================================================================
  // 13. ユーティリティ
  // =========================================================================
  function openModal(id) {
    closeAllModals();
    $(id).classList.remove('hidden');
  }

  function closeAllModals() {
    document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden'));
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }
  function formatYYYYMMDD(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }
  function formatHHMM(d) {
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  function formatDateTimeShort(d) {
    return `${d.getMonth() + 1}/${d.getDate()} ${formatHHMM(d)}`;
  }
  function formatDateTimeFull(d) {
    return `${formatYYYYMMDD(d)} ${formatHHMM(d)}`;
  }
  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (s) => ({ '&': '&', '<': '<', '>': '>', '"': '"', "'": ''' }[s]));
  }

  // 起動
  window.addEventListener('DOMContentLoaded', init);
})();
