# 律动打卡小程序 · 项目开发与同步规范

## 核心硬性约束：本地 / 服务器 / Git 三端始终保持同步

本项目涉及三端代码：
- **本地工作区**：`d:\APP\运动打卡小程序`（含 `miniprogram/`、`backend/`、`tests/`、`docker-compose.yml`）
- **生产服务器**：SSH 别名 `paperwhisperer`，部署目录 `/opt/sport-checkin`（含 `backend/`、`tests/`、`docker-compose.yml`，域名 `https://sport.whisperer.top`）
- **Git 远程仓库**：`origin/master`（`https://github.com/cjrzs/sport-checkin-miniprogram.git`）

所有代码改动与部署必须严格遵守以下流程：

1. **改动前先检查三端差异（防覆盖）**
   - 修改代码前，先运行 `git fetch origin` 与 `git status`，并检查服务器 `/opt/sport-checkin` 下的 `backend/`、`tests/`、`docker-compose.yml` 是否有比本地更新的改动。
   - 若服务器或 Git 远程存在本地没有的更新，必须**先同步回本地并提交/对齐基线**，再开始新改动，严禁直接覆盖服务器线上文件。

2. **改动后完成三端闭环同步**
   - **后端 / 测试 / 部署配置有改动时**：运行单元测试（`python -m unittest discover -s tests -v`），同步改动文件至 `paperwhisperer:/opt/sport-checkin`，执行 `docker compose up -d --build backend` 并验证线上接口健康（`https://sport.whisperer.top/api/health` 及对应新接口）。
   - **提交并推送 Git**：将本地已验证的改动 commit 并 push 到 `origin/master`，确保工作区干净。
   - **小程序前端有改动时**：本地改完并推送到 Git 后，明确提醒用户在微信开发者工具中编译预览并上传新版本。

3. **安全红线**
   - 严禁将 `.env`、`WECHAT_APP_SECRET` 或服务器凭据提交到 Git。
