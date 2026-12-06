/**
 * 観測環境（夜空日和スコア）
 * 暗さ（太陽の高さ）× 雲 × 雨 × 月明かり で 0〜100 点にする。街明かりは含まない。
 */
const Conditions = (() => {
  const HOUR = 3600e3;
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));

  function observerOf(loc) {
    return new Astronomy.Observer(loc.lat, loc.lon, 0);
  }

  function bodyHorizon(body, date, observer) {
    const eq = Astronomy.Equator(body, date, observer, true, true);
    return Astronomy.Horizon(date, observer, eq.ra, eq.dec, 'normal');
  }

  /** 「その夜」の日付。朝7時までは前日の夜として扱う */
  function nightOf(date) {
    const d = new Date(date.getTime() - 7 * HOUR);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }

  function addDays(date, n) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
  }

  async function fetchWeather(loc) {
    const url = 'https://api.open-meteo.com/v1/forecast'
      + `?latitude=${loc.lat.toFixed(3)}&longitude=${loc.lon.toFixed(3)}`
      + '&hourly=cloud_cover,precipitation_probability,temperature_2m'
      + '&timeformat=unixtime&past_days=1&forecast_days=9';
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    try {
      const res = await fetch(url, { signal: ctl.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const h = (await res.json()).hourly;
      const map = new Map();
      h.time.forEach((t, i) => map.set(t * 1000, {
        cloud: h.cloud_cover[i],
        rain: h.precipitation_probability[i],
        temp: h.temperature_2m[i]
      }));
      return map;
    } finally {
      clearTimeout(timer);
    }
  }

  function hourScore(date, observer, weather) {
    const sunAlt = bodyHorizon('Sun', date, observer).altitude;
    const moonAlt = bodyHorizon('Moon', date, observer).altitude;
    const illum = Astronomy.Illumination('Moon', date).phase_fraction;
    const w = weather ? weather.get(Math.floor(date.getTime() / HOUR) * HOUR) : null;
    const cloud = w && w.cloud != null ? w.cloud : null;
    const rain = w && w.rain != null ? w.rain : null;

    const dark = clamp((-sunAlt - 4) / 11);
    const moonGlare = moonAlt > -1 ? Math.pow(illum, 1.3) * clamp(0.35 + moonAlt / 45) : 0;
    const sky = cloud === null ? 1 : 1 - 0.95 * cloud / 100;
    const dry = rain === null ? 1 : 1 - 0.6 * clamp((rain - 20) / 80);
    const score = Math.round(100 * dark * sky * dry * (1 - 0.65 * moonGlare));
    return { date, score, dark, moonGlare, moonAlt, cloud, rain, temp: w ? w.temp : null };
  }

  /** night: その夜の日付(0時)。18時〜翌5時を1時間ごとに評価し、いちばん良い2時間を選ぶ */
  function evaluate(night, loc, weather, now = new Date()) {
    const observer = observerOf(loc);
    const hours = [];
    for (let h = 18; h <= 29; h++) {
      const date = new Date(night.getFullYear(), night.getMonth(), night.getDate(), h);
      hours.push(hourScore(date, observer, weather));
    }
    let candidates = hours.filter((x) => x.date.getTime() > now.getTime() - HOUR);
    if (!candidates.length) candidates = hours;
    let best = null;
    candidates.forEach((x, i) => {
      const next = candidates[i + 1] || x;
      const score = Math.round((x.score + next.score) / 2);
      if (!best || score > best.score) best = { score, start: x, end: next };
    });
    const peak = best.start.score >= best.end.score ? best.start : best.end;
    const hasWeather = hours.every((x) => x.cloud !== null);
    return { night, hours, best, peak, score: best.score, hasWeather, ...describe(best.score, peak) };
  }

  function describe(score, p) {
    let title;
    if (score >= 80) title = '最高の夜空日和！';
    else if (score >= 60) title = 'いい夜空日和';
    else if (score >= 40) title = 'まずまずの夜空';
    else if (score >= 20) title = 'ちょっと見えにくいかも';
    else title = '今夜は星もおやすみ';

    // 雲の情報がないときは「晴れ」と受け取られない言い方にする
    if (p.cloud === null && score >= 60) title = '月と暗さは好条件';

    let reason;
    if (p.rain !== null && p.rain >= 60) reason = '雨が降りそうです';
    else if (p.cloud !== null && p.cloud >= 70) reason = '雲が多めです';
    else if (p.moonGlare >= 0.45) reason = '月が明るく、暗い星はかくれがちです';
    else if (p.cloud !== null && p.cloud >= 35) reason = '雲の切れ間をねらいましょう';
    else if (p.moonGlare >= 0.15) reason = '月明かりが少しあります';
    else reason = p.cloud === null ? '月明かりのじゃまはほとんどありません' : '雲も月明かりも少なめです';
    return { title, reason };
  }

  function moonInfo(night, loc) {
    const observer = observerOf(loc);
    const ref = new Date(night.getFullYear(), night.getMonth(), night.getDate(), 21);
    const noon = new Date(night.getFullYear(), night.getMonth(), night.getDate(), 12);
    const newMoon = Astronomy.SearchMoonPhase(0, ref, -31);
    const age = newMoon ? (ref - newMoon.date) / 86400e3 : null;
    const phase = Astronomy.MoonPhase(ref);
    const illum = Astronomy.Illumination('Moon', ref).phase_fraction;
    const rise = Astronomy.SearchRiseSet('Moon', observer, +1, noon, 1);
    const set = Astronomy.SearchRiseSet('Moon', observer, -1, noon, 1);
    const names = ['新月', '三日月ごろ', '上弦の月ごろ', '十三夜ごろ', '満月ごろ', '寝待月ごろ', '下弦の月ごろ', '有明の月ごろ'];
    return {
      age, phase, illum,
      name: names[Math.round(phase / 45) % 8],
      rise: rise ? rise.date : null,
      set: set ? set.date : null
    };
  }

  function meteorDistance(m, night) {
    const diffs = [-1, 0, 1].map((k) => Math.round((new Date(night.getFullYear() + k, m.peakMonth - 1, m.peakDay) - night) / 86400e3));
    return diffs.reduce((a, b) => (Math.abs(a) <= Math.abs(b) ? a : b));
  }

  return { evaluate, moonInfo, nightOf, addDays, fetchWeather, bodyHorizon, observerOf, meteorDistance };
})();
