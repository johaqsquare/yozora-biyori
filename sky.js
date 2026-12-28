/**
 * 星空の描画（Canvas 2D）
 * 座標は「東・北・天頂」の単位ベクトルで統一する。
 */
const Sky = (() => {
  const RAD = Math.PI / 180;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const eqVec = (raDeg, decDeg) => {
    const c = Math.cos(decDeg * RAD);
    return [c * Math.cos(raDeg * RAD), c * Math.sin(raDeg * RAD), Math.sin(decDeg * RAD)];
  };
  const horVec = (azDeg, altDeg) => {
    const c = Math.cos(altDeg * RAD);
    return [c * Math.sin(azDeg * RAD), c * Math.cos(azDeg * RAD), Math.sin(altDeg * RAD)];
  };
  const azAlt = (v) => ({ az: (Math.atan2(v[0], v[1]) / RAD + 360) % 360, alt: Math.asin(Math.max(-1, Math.min(1, v[2]))) / RAD });

  /** J2000赤道座標 → 東・北・天頂 への回転 */
  function makeRotation(date, observer) {
    const rot = Astronomy.Rotation_EQJ_HOR(date, observer);
    const t = Astronomy.MakeTime(date);
    const cols = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((b) => {
      const h = Astronomy.RotateVector(rot, new Astronomy.Vector(b[0], b[1], b[2], t));
      return [-h.y, h.x, h.z]; // HOR は x=北, y=西, z=天頂
    });
    return (v) => [
      cols[0][0] * v[0] + cols[1][0] * v[1] + cols[2][0] * v[2],
      cols[0][1] * v[0] + cols[1][1] * v[1] + cols[2][1] * v[2],
      cols[0][2] * v[0] + cols[1][2] * v[1] + cols[2][2] * v[2]
    ];
  }

  // ---- データの下ごしらえ ----
  const starColor = (bv) => (bv < 0 ? '#a9c8ff' : bv < 0.35 ? '#d8e6ff' : bv < 0.65 ? '#ffffff' : bv < 1.0 ? '#fff0b8' : bv < 1.4 ? '#ffd29a' : '#ffab8f');
  const stars = STAR_DATA.stars.map(([ra, dec, mag, bv], i) => ({ v: eqVec(ra, dec), mag, color: starColor(bv), seed: (i * 137.5) % 6.283 }));
  const lines = Object.entries(STAR_DATA.lines).map(([id, paths]) => ({ id, paths: paths.map((p) => p.map(([ra, dec]) => eqVec(ra, dec))) }));
  const centers = [];
  Object.entries(STAR_DATA.centers).forEach(([key, list]) => {
    const id = key.replace(/\d+$/, '');
    list.forEach(([ra, dec]) => centers.push({ id, v: eqVec(ra, dec) }));
  });

  // 天の川: 濃淡地図(MW_GRID)の濃い所に、やわらかい光の粒を置く（起動時に1回だけ作る）
  const MW_ALPHA = [0, 0.05, 0.075, 0.1, 0.14, 0.18];
  const milky = (() => {
    let s = 11;
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const out = [];
    MW_GRID.forEach((row, r) => {
      for (let c = 0; c < row.length; c++) {
        const lv = row.charCodeAt(c) - 48;
        if (!lv) continue;
        out.push({
          v: eqVec((c + rnd()) * 2, 90 - (r + rnd()) * 2),
          size: 3.2 + rnd() * 1.4,
          alpha: MW_ALPHA[lv],
          tone: lv >= 4 ? 2 : lv >= 3 ? 1 : 0
        });
      }
    });
    return out;
  })();

  // 天の川の中心（銀河座標 l=0, b=0）。検索・案内の目印にする
  const galCenter = (() => {
    const e = Astronomy.RotateVector(Astronomy.Rotation_GAL_EQJ(), new Astronomy.Vector(1, 0, 0, Astronomy.MakeTime(new Date(Date.UTC(2000, 0, 1, 12)))));
    return [e.x, e.y, e.z];
  })();

  function glowSprite(color, inner = 0.16) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, color);
    grad.addColorStop(inner, color);
    grad.addColorStop(inner + 0.12, color + '66');
    grad.addColorStop(1, color + '00');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    return c;
  }
  const sprites = new Map();
  const spriteFor = (color, inner) => {
    const key = color + inner;
    if (!sprites.has(key)) sprites.set(key, glowSprite(color, inner));
    return sprites.get(key);
  };
  let mwCanvas = null;
  const mwLayer = (cw, ch) => {
    if (!mwCanvas) mwCanvas = document.createElement('canvas');
    if (mwCanvas.width !== cw || mwCanvas.height !== ch) { mwCanvas.width = cw; mwCanvas.height = ch; }
    return mwCanvas;
  };
  const milkySprites = [glowSprite('#9fb4ff', 0), glowSprite('#e6b3ff', 0), glowSprite('#ffe0c4', 0)];

  function sparkle(g, x, y, r, color) {
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(x, y - r);
    g.quadraticCurveTo(x, y, x + r, y);
    g.quadraticCurveTo(x, y, x, y + r);
    g.quadraticCurveTo(x, y, x - r, y);
    g.quadraticCurveTo(x, y, x, y - r);
    g.fill();
  }

  function drawFace(g, x, y, r) {
    g.fillStyle = '#4a3a6e';
    [-1, 1].forEach((k) => {
      g.beginPath();
      g.arc(x + k * r * 0.32, y - r * 0.05, r * 0.09, 0, 7);
      g.fill();
    });
    g.strokeStyle = '#4a3a6e';
    g.lineWidth = Math.max(1, r * 0.08);
    g.beginPath();
    g.arc(x, y + r * 0.12, r * 0.18, 0.2 * Math.PI, 0.8 * Math.PI);
    g.stroke();
    g.fillStyle = 'rgba(255,130,160,.55)';
    [-1, 1].forEach((k) => {
      g.beginPath();
      g.ellipse(x + k * r * 0.55, y + r * 0.2, r * 0.15, r * 0.09, 0, 0, 7);
      g.fill();
    });
  }

  /** 月（満ち欠けつき）。lit: 輝面比, sunAngle: 画面上で太陽がある向き */
  function drawMoon(g, x, y, r, lit, sunAngle) {
    g.save();
    g.translate(x, y);
    g.drawImage(spriteFor('#fff2b0', 0.2), -r * 2.6, -r * 2.6, r * 5.2, r * 5.2);
    g.fillStyle = '#5b5690';
    g.beginPath();
    g.arc(0, 0, r, 0, 7);
    g.fill();
    g.rotate(sunAngle);
    g.fillStyle = '#ffef9f';
    g.beginPath();
    g.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);
    const k = 1 - 2 * lit;
    g.ellipse(0, 0, Math.abs(k) * r, r, 0, Math.PI / 2, -Math.PI / 2, k > 0);
    g.fill();
    g.restore();
  }

  const planetStyle = {
    Sun: '#ffd54a', Mercury: '#d9cfc4', Venus: '#fff0a8', Mars: '#ff8a6b',
    Jupiter: '#ffd3a1', Saturn: '#f7dc8c', Uranus: '#9ff0ee', Neptune: '#8fb0ff'
  };

  const mix = (a, b, t) => a.map((x, i) => Math.round(x + (b[i] - x) * t));
  const rgb = (c) => `rgb(${c.join(',')})`;
  function skyColors(sunAlt) {
    const keys = [
      [-18, [13, 11, 48], [38, 30, 92], [82, 60, 130]],
      [-8, [22, 24, 82], [72, 58, 140], [190, 108, 158]],
      [0, [60, 76, 160], [156, 120, 190], [255, 172, 132]],
      [10, [74, 142, 224], [130, 188, 242], [206, 232, 255]]
    ];
    if (sunAlt <= keys[0][0]) return keys[0].slice(1);
    for (let i = 1; i < keys.length; i++) {
      if (sunAlt <= keys[i][0]) {
        const t = (sunAlt - keys[i - 1][0]) / (keys[i][0] - keys[i - 1][0]);
        return [1, 2, 3].map((j) => mix(keys[i - 1][j], keys[i][j], t));
      }
    }
    return keys[keys.length - 1].slice(1);
  }

  const hill = (az) => 2.2 + 1.3 * Math.sin(az * RAD * 5) + 0.8 * Math.sin(az * RAD * 13 + 2) + 0.4 * Math.sin(az * RAD * 31);

  /**
   * view: { cam:{r,u,f}, fov, w, h, time, options, arMode, rotate, bodies, meteors, selected }
   * 戻り値: タップ判定と案内に使う画面上の天体
   */
  function render(g, view) {
    const { cam, w, h, options: o } = view;
    if (!w || !h) return { targets: [], project: () => null };
    const F = (Math.max(w, h) / 2) / Math.tan(view.fov * RAD / 2);
    const project = (v) => {
      const z = dot(v, cam.f);
      if (z < 0.2) return null;
      return [w / 2 + F * dot(v, cam.r) / z, h / 2 - F * dot(v, cam.u) / z];
    };
    const onScreen = (p, m = 40) => p && p[0] > -m && p[0] < w + m && p[1] > -m && p[1] < h + m;
    const sun = view.bodies.find((b) => b.id === 'Sun');
    const sunAlt = azAlt(sun.v).alt;
    const night = Math.max(0.25, Math.min(1, (4 - sunAlt) / 14));

    // 空のグラデーション（地平線の傾きに合わせる）
    g.clearRect(0, 0, w, h);
    const upX = cam.r[2], upY = -cam.u[2];
    const len = Math.hypot(upX, upY);
    const ux = len > 1e-3 ? upX / len : 0, uy = len > 1e-3 ? upY / len : -1;
    // 画面中心から地平線までの距離
    const toHorizon = len > 1e-3 ? Math.max(-4 * h, Math.min(4 * h, F * cam.f[2] / len)) : (cam.f[2] > 0 ? 4 * h : -4 * h);
    const hx = w / 2 - ux * toHorizon, hy = h / 2 - uy * toHorizon;
    if (!view.arMode) {
      const [top, mid, low] = skyColors(sunAlt);
      const grad = g.createLinearGradient(hx, hy, hx + ux * F * 1.4, hy + uy * F * 1.4);
      grad.addColorStop(0, rgb(low));
      grad.addColorStop(0.3, rgb(mid));
      grad.addColorStop(1, rgb(top));
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);
    }

    // 天の川: 小さめの別キャンバスに描いてから重ねる（やわらかい表現なので解像度は低くてよく、とても軽い）
    if (o.milkyway) {
      const k = 0.3;
      const mw = mwLayer(Math.max(1, Math.ceil(w * k)), Math.max(1, Math.ceil(h * k)));
      const m2 = mw.getContext('2d');
      m2.clearRect(0, 0, mw.width, mw.height);
      m2.globalCompositeOperation = 'lighter';
      milky.forEach((m) => {
        const p = project(view.rotate(m.v));
        if (!p) return;
        const s = m.size * F * RAD * 2 * k, x = p[0] * k, y = p[1] * k;
        if (x < -s || x > mw.width + s || y < -s || y > mw.height + s) return;
        m2.globalAlpha = m.alpha;
        m2.drawImage(milkySprites[m.tone], x - s / 2, y - s / 2, s, s);
      });
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = Math.min(1, night * night * 1.15);
      g.imageSmoothingEnabled = true;
      g.drawImage(mw, 0, 0, w, h);
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = 1;
    }

    // 星座線
    const picked = view.selected;
    if (o.lines) {
      g.lineCap = 'round';
      lines.forEach((c) => {
        const on = picked === c.id;
        g.strokeStyle = on ? 'rgba(255,226,122,.95)' : `rgba(170,196,255,${0.42 * night})`;
        g.lineWidth = on ? 2.6 : 1.3;
        g.beginPath();
        c.paths.forEach((path) => {
          const pts = path.map((v) => project(view.rotate(v)));
          for (let i = 1; i < pts.length; i++) {
            const a = pts[i - 1], b = pts[i];
            if (!a || !b || (!onScreen(a, 200) && !onScreen(b, 200))) continue;
            // 星と線の間にすき間をあけて、やわらかい印象にする
            const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
            if (d < 16) continue;
            const gx = (b[0] - a[0]) / d * 7, gy = (b[1] - a[1]) / d * 7;
            g.moveTo(a[0] + gx, a[1] + gy);
            g.lineTo(b[0] - gx, b[1] - gy);
          }
        });
        g.stroke();
      });
    }

    // 恒星
    const zoom = Math.sqrt(75 / view.fov);
    const limit = view.fov < 50 ? 6 : 5.6;
    for (const s of stars) {
      if (s.mag > limit) break;
      const hv = view.rotate(s.v);
      const p = project(hv);
      if (!onScreen(p)) continue;
      const r = Math.max(0.85, (6.2 - s.mag) * 0.62) * zoom;
      const twinkle = 0.86 + 0.14 * Math.sin(view.time / 520 + s.seed);
      g.globalAlpha = night * twinkle * Math.min(1, 0.35 + (6 - s.mag) / 4) * (hv[2] < 0 ? 0.35 : 1);
      if (s.mag < 3.6) {
        const d = r * 6;
        g.drawImage(spriteFor(s.color, 0.14), p[0] - d / 2, p[1] - d / 2, d, d);
        if (s.mag < 1.7) sparkle(g, p[0], p[1], r * 3.4 * twinkle, s.color);
      } else {
        g.fillStyle = s.color;
        g.beginPath();
        g.arc(p[0], p[1], r * 0.8, 0, 7);
        g.fill();
      }
    }
    g.globalAlpha = 1;

    const targets = [];
    const labels = [];
    const addTarget = (id, v, name, color, priority, dy, radius) => {
      const p = project(v);
      if (!onScreen(p, 0)) return null;
      targets.push({ id, x: p[0], y: p[1], radius });
      if (name) labels.push({ text: name, x: p[0], y: p[1] + dy, color, priority, below: v[2] < 0 });
      return p;
    };

    // 太陽・月・惑星
    if (o.planets) {
      view.bodies.forEach((b) => {
        const p = project(b.v);
        if (!onScreen(p, 80)) return;
        if (b.id === 'Moon') {
          const q = project([b.v[0] + sun.v[0] * 0.02, b.v[1] + sun.v[1] * 0.02, b.v[2] + sun.v[2] * 0.02].map((x, _, a) => x / Math.hypot(...a)));
          const ang = q ? Math.atan2(q[1] - p[1], q[0] - p[0]) : 0;
          drawMoon(g, p[0], p[1], 19 * zoom, b.illum, ang);
        } else if (b.id === 'Sun') {
          g.drawImage(spriteFor('#ffd54a', 0.28), p[0] - 50, p[1] - 50, 100, 100);
          drawFace(g, p[0], p[1], 20);
        } else {
          const r = b.info.size * 1.15 * zoom;
          g.drawImage(spriteFor(planetStyle[b.id], 0.3), p[0] - r * 2, p[1] - r * 2, r * 4, r * 4);
          if (b.id === 'Saturn') {
            g.strokeStyle = '#ffe9ad';
            g.lineWidth = 2;
            g.beginPath();
            g.ellipse(p[0], p[1], r * 1.7, r * 0.5, -0.35, 0, 7);
            g.stroke();
          }
          if (b.id === 'Jupiter' || b.id === 'Saturn') drawFace(g, p[0], p[1], r);
        }
        addTarget(b.id, b.v, b.info.ja, '#ffe27a', 0, b.id === 'Moon' || b.id === 'Sun' ? 36 : 24, 34);
      });
    }

    // 主要恒星
    SKY_DATA.BRIGHT_STARS.forEach((s) => {
      addTarget(s.id, view.rotate(eqVec(s.ra * 15, s.dec)), o.starNames ? s.ja : null, '#fff6d8', 2, 17, 22);
    });

    // 流星群の放射点（極大の前後2週間だけ表示）
    view.meteors.forEach((m) => {
      const p = addTarget(m.id, view.rotate(eqVec(m.ra * 15, m.dec)), m.ja, '#8ff0d0', 1, 24, 30);
      if (!p) return;
      g.strokeStyle = 'rgba(143,240,208,.9)';
      g.lineWidth = 2;
      for (let i = 0; i < 8; i++) {
        const a = i * Math.PI / 4 + 0.2;
        const from = 7, to = 13 + 4 * Math.sin(view.time / 300 + i * 2);
        g.beginPath();
        g.moveTo(p[0] + Math.cos(a) * from, p[1] + Math.sin(a) * from);
        g.lineTo(p[0] + Math.cos(a) * to, p[1] + Math.sin(a) * to);
        g.stroke();
      }
    });

    // 天の川の中心
    if (o.milkyway) addTarget('MilkyWay', view.rotate(galCenter), '天の川の中心', '#f0c8ff', 1, 34, 70);

    // 星座名
    centers.forEach((c) => {
      const info = SKY_DATA.CONSTELLATIONS[c.id];
      if (!info) return;
      const on = picked === c.id;
      addTarget(c.id, view.rotate(c.v), o.constNames || on ? info.ja : null, on ? '#ffe27a' : '#c9d4ff', on ? -1 : 8 - info.popular, 0, 44);
    });

    // 地面と丘のシルエット
    if (!view.arMode) {
      // 地平線より下は半平面になるので、画面の四角形を切り取って塗る
      const below = (p) => -((p[0] - hx) * ux + (p[1] - hy) * uy);
      const rect = [[0, 0], [w, 0], [w, h], [0, h]];
      const poly = [];
      rect.forEach((a, i) => {
        const b = rect[(i + 1) % 4], da = below(a), db = below(b);
        if (da >= 0) poly.push(a);
        if (da * db < 0) poly.push([a[0] + (b[0] - a[0]) * da / (da - db), a[1] + (b[1] - a[1]) * da / (da - db)]);
      });
      if (poly.length > 2) {
        g.fillStyle = 'rgba(27,33,80,.92)';
        g.beginPath();
        poly.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
        g.fill();
      }
    }
    if (o.horizon) {
      for (let az = 0; az < 360; az += 3) {
        const q = [horVec(az, hill(az)), horVec(az + 3, hill(az + 3)), horVec(az + 3, -2), horVec(az, -2)].map(project);
        if (q.some((p) => !p) || !q.some((p) => onScreen(p, 100))) continue;
        g.fillStyle = view.arMode ? 'rgba(30,28,80,.35)' : '#1b2150';
        g.strokeStyle = g.fillStyle;
        g.lineWidth = 1;
        g.beginPath();
        q.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
        g.closePath();
        g.fill();
        if (!view.arMode) g.stroke();
      }
      ['北', '北東', '東', '南東', '南', '南西', '西', '北西'].forEach((name, i) => {
        const p = project(horVec(i * 45, 0));
        if (!onScreen(p, 0)) return;
        const big = i % 2 === 0;
        g.fillStyle = big ? '#ffe27a' : 'rgba(255,255,255,.85)';
        g.beginPath();
        g.arc(p[0], p[1], big ? 17 : 15, 0, 7);
        g.fill();
        g.fillStyle = '#1d1a4d';
        g.font = `900 ${big ? 15 : 11}px "Zen Maru Gothic", sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(name, p[0], p[1] + 1);
      });
    }

    // ラベル（重なるものは優先度の低いほうを省く）
    const used = [];
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    labels.sort((a, b) => a.priority - b.priority).forEach((l) => {
      g.font = `${l.priority <= 0 ? 900 : 700} ${l.priority <= 0 ? 14 : 12}px "Zen Maru Gothic", sans-serif`;
      const tw = g.measureText(l.text).width;
      const box = [l.x - tw / 2 - 3, l.y - 9, l.x + tw / 2 + 3, l.y + 9];
      if (used.some((u) => box[0] < u[2] && box[2] > u[0] && box[1] < u[3] && box[3] > u[1])) return;
      used.push(box);
      g.globalAlpha = l.below ? 0.45 : 1;
      g.strokeStyle = 'rgba(20,14,60,.8)';
      g.lineWidth = 3.5;
      g.strokeText(l.text, l.x, l.y);
      g.fillStyle = l.color;
      g.fillText(l.text, l.x, l.y);
    });
    g.globalAlpha = 1;

    return { targets, project };
  }

  /** ずれ調整用の「透かし」: 記憶した向きの空を、画面に固定した線画で描く。昼の空・夜の空どちらでも見えるよう、濃い縁取りを付ける */
  function renderGhost(g, view) {
    const { cam, w, h } = view;
    if (!w || !h) return;
    const F = (Math.max(w, h) / 2) / Math.tan(view.fov * RAD / 2);
    const project = (v) => {
      const z = dot(v, cam.f);
      if (z < 0.2) return null;
      return [w / 2 + F * dot(v, cam.r) / z, h / 2 - F * dot(v, cam.u) / z];
    };
    const inside = (p, m = 40) => p && p[0] > -m && p[0] < w + m && p[1] > -m && p[1] < h + m;
    const MINT = '#5ff7e8', HALO = 'rgba(12,10,50,.6)';
    // 縁取り → 本線の順に2回描く
    const twice = (lw, fn) => {
      g.strokeStyle = HALO; g.lineWidth = lw + 3.5; fn(true);
      g.strokeStyle = MINT; g.lineWidth = lw; fn(false);
    };
    g.save();
    g.lineCap = 'round';
    g.setLineDash([9, 7]);
    lines.forEach((c) => {
      const segs = [];
      c.paths.forEach((path) => {
        const pts = path.map((v) => project(view.rotate(v)));
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1], b = pts[i];
          if (!a || !b || (!inside(a, 200) && !inside(b, 200))) continue;
          segs.push([a, b]);
        }
      });
      if (!segs.length) return;
      twice(2.2, () => { g.beginPath(); segs.forEach(([a, b]) => { g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); }); g.stroke(); });
    });
    g.setLineDash([]);
    const ring = (p, r, lw) => twice(lw, () => { g.beginPath(); g.arc(p[0], p[1], r, 0, 7); g.stroke(); });
    for (const s of stars) {
      if (s.mag > 3.4) break;
      const p = project(view.rotate(s.v));
      if (inside(p)) ring(p, 6 + (3.4 - s.mag) * 2.4, 2.4);
    }
    const label = (text, x, y) => {
      g.font = '900 13px "Zen Maru Gothic", sans-serif';
      g.textAlign = 'center';
      g.lineJoin = 'round';
      g.strokeStyle = HALO; g.lineWidth = 4.5; g.strokeText(text, x, y);
      g.fillStyle = MINT; g.fillText(text, x, y);
    };
    (SKY_DATA.BRIGHT_STARS || []).forEach((s) => {
      if (s.mag > 2.2) return;
      const p = project(view.rotate(eqVec(s.ra * 15, s.dec)));
      if (inside(p, 0)) label(String(s.ja).replace(/（.*?）/, ''), p[0], p[1] + 26);
    });
    // 昼は太陽と月しか見えないので、大きな輪で目立たせる
    view.bodies.forEach((b) => {
      if (!['Sun', 'Moon', 'Venus', 'Jupiter', 'Saturn', 'Mars'].includes(b.id)) return;
      const p = project(b.v);
      if (!inside(p, 80)) return;
      const big = b.id === 'Sun' || b.id === 'Moon';
      const r = big ? 34 : 16;
      g.fillStyle = 'rgba(95,247,232,.16)';
      if (big) { g.beginPath(); g.arc(p[0], p[1], r, 0, 7); g.fill(); }
      ring(p, r, big ? 3.2 : 2.6);
      label(b.info.ja, p[0], p[1] + r + 18);
    });
    // 画面の中心
    const cx = w / 2, cy = h / 2;
    twice(2, () => { g.beginPath(); g.moveTo(cx - 12, cy); g.lineTo(cx + 12, cy); g.moveTo(cx, cy - 12); g.lineTo(cx, cy + 12); g.stroke(); });
    g.restore();
  }

  return { render, renderGhost, makeRotation, eqVec, horVec, azAlt, dot, centers, galCenter };
})();
