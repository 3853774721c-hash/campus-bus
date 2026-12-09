/**
 * Cloudflare Worker：天地图瓦片代理
 * ------------------------------------------------------------
 * 作用：浏览器只请求本 Worker 的地址，Worker 在服务端拼上天地图 tk
 *       去上游取瓦片。tk 存在 Worker 的环境变量 TDT_TK 里，前端页面
 *       和源码里都没有 key，别人查看源代码 / 网络请求也看不到。
 *
 * 路由：
 *   GET /tdt/{layer}/{z}/{x}/{y}.png   layer ∈ vec|cva|img|cia
 *   GET /health                        健康检查，返回 {"ok":true,...}
 *
 * 例：
 *   https://<worker>.workers.dev/tdt/vec/16/53847/27318.png
 *   https://<worker>.workers.dev/tdt/img/16/53847/27318.png
 *
 * 部署见同目录 README.md。
 */

const LAYERS = new Set(['vec', 'cva', 'img', 'cia']);

// 天地图 WMTS 瓦片地址模板（subdomain 在 0-7 轮询）
const upstreamUrl = (tk, layer, z, x, y) => {
  const sub = '01234567'[Math.floor(Math.random() * 8)];
  return `https://t${sub}.tianditu.gov.cn/${layer}_w/wmts`
    + `?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0`
    + `&LAYER=${layer}&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles`
    + `&TILECOL=${x}&TILEROW=${y}&TILEMATRIX=${z}&tk=${tk}`;
};

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,HEAD,OPTIONS',
  'Access-Control-Allow-Headers': '*',
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    // 健康检查：不暴露 key，只说明配置是否就绪
    if (url.pathname === '/health') {
      return new Response(JSON.stringify({
        ok: Boolean(env.TDT_TK),
        service: 'campus-bus-tdt-proxy',
        keyConfigured: Boolean(env.TDT_TK),
        layers: [...LAYERS],
      }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors },
      });
    }

    // /tdt/{layer}/{z}/{x}/{y}.png
    const m = url.pathname.match(/^\/tdt\/([a-z]+)\/(\d{1,2})\/(\d+)\/(\d+)\.(png|jpe?g)$/);
    if (!m) {
      return new Response('Not Found: use /tdt/{layer}/{z}/{x}/{y}.png', { status: 404, headers: cors });
    }
    const [, layer, z, x, y] = m;
    if (!LAYERS.has(layer)) {
      return new Response('Bad layer: ' + layer, { status: 400, headers: cors });
    }
    if (!env.TDT_TK) {
      return new Response('Server misconfigured: TDT_TK is missing', { status: 500, headers: cors });
    }

    // 边缘缓存：同一块瓦片 7 天内不重复回源（省天地图配额、加速）
    const cache = caches.default;
    const cacheKey = new Request(`https://campus-bus-tdt-cache.local/${layer}/${z}/${x}/${y}`);
    const hit = await cache.match(cacheKey);
    if (hit) return hit;

    const up = await fetch(upstreamUrl(env.TDT_TK, layer, z, x, y));
    if (!up.ok) {
      return new Response(`Upstream ${up.status}`, { status: 502, headers: cors });
    }
    const body = await up.arrayBuffer();
    const resp = new Response(body, {
      headers: {
        'Content-Type': up.headers.get('content-type') || (layer === 'img' || layer === 'cia' ? 'image/jpeg' : 'image/png'),
        'Cache-Control': 'public, max-age=604800, immutable',
        ...cors,
      },
    });
    ctx.waitUntil(cache.put(cacheKey, resp.clone()));
    return resp;
  },
};
