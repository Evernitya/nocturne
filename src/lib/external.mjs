// 免 key 外部工具：天气（Open-Meteo）与热榜（百度/微博/B站）

const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

function timeoutSignal(ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return { signal: ctrl.signal, clear: () => clearTimeout(timer) };
}

const WMO = {
  0: '晴', 1: '晴间多云', 2: '多云', 3: '阴',
  45: '雾', 48: '雾凇',
  51: '小毛毛雨', 53: '毛毛雨', 55: '大毛毛雨', 56: '冻毛毛雨', 57: '冻毛毛雨',
  61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
  80: '阵雨', 81: '阵雨', 82: '强阵雨', 85: '阵雪', 86: '强阵雪',
  95: '雷阵雨', 96: '雷暴伴冰雹', 99: '强雷暴伴冰雹',
};

export function weatherCodeText(code) {
  return WMO[Number(code)] || `天气代码 ${code}`;
}

export async function getWeather(env, city) {
  const name = String(city || '').trim().slice(0, 40);
  if (!name) throw new Error('城市名为空');
  const { signal, clear } = timeoutSignal(10000);
  try {
    const gurl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&language=zh&format=json`;
    const gr = await fetch(gurl, { headers: { 'User-Agent': UA }, signal });
    if (!gr.ok) throw new Error(`定位城市失败 ${gr.status}`);
    const g = await gr.json();
    const loc = g?.results?.[0];
    if (!loc) throw new Error(`没找到城市「${name}」`);
    const furl =
      `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}` +
      `&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
      `&timezone=auto&forecast_days=3`;
    const fr = await fetch(furl, { headers: { 'User-Agent': UA }, signal });
    if (!fr.ok) throw new Error(`天气接口 ${fr.status}`);
    const f = await fr.json();
    const cur = f.current || {};
    const d = f.daily || {};
    const daily = [];
    for (let i = 0; i < Math.min(3, (d.time || []).length); i++) {
      daily.push({
        date: d.time[i],
        weather: weatherCodeText(d.weather_code?.[i]),
        max: d.temperature_2m_max?.[i],
        min: d.temperature_2m_min?.[i],
        rain_prob: d.precipitation_probability_max?.[i] ?? null,
      });
    }
    return {
      city: `${loc.name}${loc.admin1 && !String(loc.name).includes(loc.admin1) ? `（${loc.admin1}）` : ''}`,
      current: {
        temp: cur.temperature_2m,
        feels_like: cur.apparent_temperature,
        humidity: cur.relative_humidity_2m,
        wind: cur.wind_speed_10m,
        weather: weatherCodeText(cur.weather_code),
        time: cur.time,
      },
      daily,
    };
  } finally {
    clear();
  }
}

export function normalizeHotSource(src) {
  const s = String(src || '').trim().toLowerCase();
  if (['weibo', 'wb', '微博'].includes(s)) return 'weibo';
  if (['baidu', 'bd', '百度'].includes(s)) return 'baidu';
  if (['bilibili', 'bili', 'b站', '哔哩哔哩', '哔哩'].includes(s)) return 'bilibili';
  return '';
}

export async function getHotlist(env, source) {
  const src = normalizeHotSource(source) || 'weibo';
  const { signal, clear } = timeoutSignal(9000);
  try {
    let r;
    if (src === 'weibo') {
      r = await fetch('https://weibo.com/ajax/side/hotSearch', {
        headers: { 'User-Agent': UA, Referer: 'https://weibo.com/' },
        signal,
      });
      if (!r.ok) throw new Error(`微博热榜 ${r.status}`);
      const d = await r.json();
      const list = d?.data?.realtime || [];
      return {
        source: '微博',
        items: list.slice(0, 10).map((x, i) => ({
          rank: i + 1,
          title: String(x.word || x.note || ''),
          heat: x.num ?? null,
          label: x.label_name || '',
        })),
      };
    }
    if (src === 'baidu') {
      r = await fetch('https://top.baidu.com/api/board?platform=wise&tab=realtime', {
        headers: { 'User-Agent': UA },
        signal,
      });
      if (!r.ok) throw new Error(`百度热榜 ${r.status}`);
      const d = await r.json();
      const arr = d?.data?.cards?.[0]?.content?.[0]?.content || [];
      const items = arr
        .filter((x) => x && x.word)
        .slice(0, 10)
        .map((x, i) => ({ rank: i + 1, title: String(x.word), url: x.url || '', heat: x.hotScore || null }));
      return { source: '百度', items };
    }
    r = await fetch('https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all', {
      headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' },
      signal,
    });
    if (!r.ok) throw new Error(`B站热门 ${r.status}`);
    const d = await r.json();
    const list = d?.data?.list || [];
    return {
      source: 'B站',
      items: list.slice(0, 10).map((x, i) => ({
        rank: i + 1,
        title: String(x.title || ''),
        url: x.bvid ? `https://www.bilibili.com/video/${x.bvid}` : '',
        up: x.owner?.name || '',
      })),
    };
  } finally {
    clear();
  }
}
