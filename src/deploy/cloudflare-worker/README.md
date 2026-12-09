# 天地图瓦片代理（Cloudflare Worker）

目的：把天地图 tk **只保存在 Cloudflare 服务端**，前端页面（GitHub Pages / 离线页 / 服务版）
不再含任何 key。浏览器请求 `https://<worker>.workers.dev/tdt/...`，Worker 在服务端拼 tk
回源天地图并做边缘缓存（7 天）。

## 文件

| 文件 | 说明 |
|---|---|
| `worker.js` | Worker 代码（ES Module，`export default { fetch }`） |
| `wrangler.toml` | wrangler 部署配置（name = `campus-bus-tdt`） |
| `README.md` | 本文件 |

## 部署方式一：wrangler CLI（推荐，可在本机执行）

前置：Node.js 18+、Cloudflare 账号（免费即可）。

```powershell
cd deploy\cloudflare-worker
npx wrangler login        # 浏览器弹出授权页 → 登录后点 Allow
npx wrangler deploy       # 输出形如 https://campus-bus-tdt.<子域>.workers.dev
npx wrangler secret put TDT_TK   # 粘贴天地图 tk（输入不回显），回车
```

部署后自检：

```powershell
curl.exe -sS https://campus-bus-tdt.<子域>.workers.dev/health
curl.exe -sS -o test.png -w "%{http_code} %{size_download}`n" https://campus-bus-tdt.<子域>.workers.dev/tdt/vec/16/53847/27318.png
```

`/health` 返回 `{"ok":true,"keyConfigured":true,...}` 即配置完成。

## 部署方式二：Cloudflare 控制台（不想装 CLI）

1. 打开 <https://dash.cloudflare.com/> 登录 → 左侧 **Workers & Pages** → **Create** → **Worker**；
2. 名字填 `campus-bus-tdt` → Deploy；
3. 点 **Edit code**，把 `worker.js` 全文粘贴覆盖，右上角 **Deploy**；
4. 回到 Worker → **Settings** → **Variables and Secrets** → **Add**：
   - 类型 `Secret`，名称 `TDT_TK`，值填天地图 tk；
5. 保存后访问 `https://campus-bus-tdt.<子域>.workers.dev/health` 验证。

## 部署完成后的收尾（在项目里做）

1. `web/app.js` 顶部：`const TDT_PROXY = 'https://campus-bus-tdt.<子域>.workers.dev';`
2. `web/coord-picker.html` 同样填 `TDT_PROXY`；
3. `node tools\build-offline.cjs` 重建离线页；
4. 跑 `node tests\verify-offline.cjs` 与六层回归；
5. 更新 `releases/github-pages/index.html` 并提交推送 → GitHub Pages 生效；
6. 同步 `C:\CampusBusServer` 部署目录。

## 安全说明

- **tk 只存在 Worker 的 Secret 环境变量**里，不在 `worker.js`、`wrangler.toml`、前端 JS 中；
- 仓库里只提交 `worker.js` / `wrangler.toml` / 本 README，**不要提交** `.dev.vars`、`.wrangler/`、任何含 tk 的文件；
- 天地图控制台把应用白名单留空（Worker 回源请求不带 Referer；白名单绑域名反而会挡掉 Worker）；
- 旧 tk 已经公开过，建议在天地图控制台删除旧应用并新建一个，拿新 tk 填进 Worker Secret，旧 key 立即失效；
- 免费额度：Workers 每天 10 万次请求；瓦片有边缘缓存 + `Cache-Control: immutable`，日常演示足够；
- 想换命名为自己的域名：Workers → Settings → Domains & Routes 绑定自定义域（可选）。

## 成本

Cloudflare **Workers Free** 计划即可（无需付款方式）：10 万请求/天、CPU 时间 10ms/请求。
本代理每个请求只做一次 fetch 转发，远低于限制。
