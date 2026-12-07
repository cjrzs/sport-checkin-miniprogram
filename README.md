# 律动打卡 - 微信小程序（Python + PostgreSQL 自建后端版）

基于 **微信小程序原生框架 + Python (FastAPI) + PostgreSQL 16 + Docker Compose** 构建，完全使用自建服务器，不依赖微信云开发。

## 核心功能

1. **首页着重展示「连续打卡记录与日期」**
   - 移除「微信运动」与「今日计划进度」，顶部主视觉卡片聚焦展示 **超大连续打卡天数**、**连续起止日期区间**、**历史最长连续 / 累计打卡天数**。
   - 内置 **近 7 天打卡日期条** 与可展开的 **完整月份打卡日历**。
2. **方案 1：微信群动态消息卡片（`UpdatableMessage`）自动同步**
   - 每天任意一人发 **1 次**「今日群动态卡片」到微信群；
   - 之后自己或群友在小程序打卡时，自建 Python 后端自动写入 PostgreSQL，并调用微信官方 `setUpdatableMsg` 接口 **静默刷新群聊里的卡片人数**。
3. **双模式打卡 + 8 大运动分类周期计划**
   - 支持「一键完成」「记录实况」「临时加练」及按周/按月循环计划。

---

## 一、本地快速调试

1. 复制 `.env.example` 为 `.env`，填入你的 `WECHAT_APP_SECRET`（在微信公众平台 → 开发管理 → 开发设置中获取）。
2. 启动 PostgreSQL + Python 后端：
   ```powershell
   docker compose up --build -d
   ```
   检查健康状态：`http://127.0.0.1:8010/api/health`
3. 在 **微信开发者工具** 中打开本目录：
   - 右上角 **「详情 → 本地设置」** 勾选 **「不校验合法域名、web-view、TLS 版本以及 HTTPS 证书」**；
   - 即可与本地 `http://127.0.0.1:8010` 直接联调。

---

## 二、部署到你的服务器（与「落点之间」同机）

你在「落点之间（`between-points`）」使用的是同一台服务器：
- **SSH 别名**：`paperwhisperer`（`root@43.129.232.134`）
- **现有主域名**：`whisperer.top`（落点之间用的是 `https://weight.whisperer.top`）

上线步骤：
1. 在域名 DNS 解析中新增一条 A 记录：`sport.whisperer.top` → `43.129.232.134`；
2. 将本项目上传到服务器（如 `/opt/sport-checkin`），配置 `.env` 后执行：
   ```bash
   docker compose up --build -d
   ```
   *(后端绑定在 `127.0.0.1:8010`，不会与落点之间的 `4173` / `8000` 端口冲突。)*
3. 参考 `deploy/nginx-sport.conf` 配置 Nginx 反向代理与 HTTPS 证书；
4. 在微信公众平台 → **开发管理 → 开发设置 → 服务器域名** 中，将 `https://sport.whisperer.top` 加入 **request 合法域名**；
5. 将 `miniprogram/app.js` 中的 `apiBaseUrl` 改为 `'https://sport.whisperer.top'`，即可真机预览与发布上线。

---

## 目录结构

```text
d:\APP\运动打卡小程序\
├── project.config.json          # 小程序工程配置（AppID: wx5824b11944edf972）
├── docker-compose.yml           # PostgreSQL 16 + Python FastAPI 后端（端口 8010）
├── .env.example                 # 环境变量模板
├── deploy/
│   └── nginx-sport.conf         # Nginx HTTPS 反代示例
├── backend/
│   ├── Dockerfile
│   ├── requirements.txt         # fastapi, uvicorn, psycopg[binary], httpx
│   ├── config.py                # 配置加载
│   ├── db.py                    # PostgreSQL 连接与自动建表
│   ├── wechat.py                # code2Session / access_token 缓存 / createActivityId / setUpdatableMsg
│   └── main.py                  # FastAPI 接口入口
└── miniprogram/
    ├── app.js                   # 自建后端地址配置 & 群动态卡片入口绑定
    ├── utils/api.js             # wx.request 封装（对接 FastAPI 后端）
    ├── utils/storage.js         # 本地持久层 + 自建后端动态卡片同步
    ├── utils/date.js            # 连续打卡天数、起止日期、近 7 天条与月历
    └── pages/                   # today / plans / group 三个页面
```
