# CoverFlip-QR 部署指南（GitHub Pages 主方案 & 阿里云 ECS 自托管）

CoverFlip-QR 是**纯静态、零构建、零后端依赖**的原生 ES Module 站点，所有 $\mathbb{F}_2$ 线性求解与二维码渲染均在访客浏览器本地完成。只要能托管静态 HTML/CSS/JS 文件并正确返回 MIME 类型，即可运行全套功能。

---

## 一、GitHub Pages 零成本托管（推荐主方案）

> **明确说明**：GitHub Pages 由 GitHub **免费托管**，**完全不需要购买云服务器**，也无需配置数据库或 Node/Python 运行时。

仓库根目录已预置 `.nojekyll` 与相对路径路由；双落地页采用目录形式 `a/index.html`、`b/index.html`，访问 `/a/#<anchor>` 与 `/b/#<anchor>` 时直出 **HTTP `200`**（零 `301` 重定向，100% 保留 URL 尾部的 `#anchor` 方程密钥）。

### 路径 A：GitHub Actions 自动精简部署（最干净，推荐）

本仓库内置 [.github/workflows/pages.yml](../.github/workflows/pages.yml)，推送至 `main` 分支时仅打包线上运行所需的纯静态文件（`.nojekyll`、`index.html`、`a/`、`b/`、`assets/`），不把 `tests/`、`docs/`、`scripts/` 暴露到站点根目录。

1. Fork 或将仓库推送到你的 GitHub 账号下。
2. 进入仓库 **Settings → Pages**。
3. 在 **Build and deployment → Source** 下拉菜单选择 **GitHub Actions**。
4. 推送任意提交到 `main` 分支，或在 **Actions → Deploy GitHub Pages** 点击 **Run workflow** 手动触发。
5. 部署完成后访问：`https://<username>.github.io/coverflip-qr/`（本仓库官方线上体验站为 `https://azwosile.github.io/coverflip-qr/`）。

> **自动规格档位说明**：典型 GitHub Pages 路径如 `https://<username>.github.io/coverflip-qr/a/#`（约 `43 B`）会自动落入主力默认档 **`v4-l-4col`（`33×33`，双态各余 `3 B`）**。

### 路径 B：从分支根目录直接部署（Deploy from a branch）

若希望零工作流零配置直接发布：

1. 进入仓库 **Settings → Pages**。
2. 在 **Build and deployment → Source** 选择 **Deploy from a branch**。
3. **Branch** 选择 `main`，目录选择 `/ (root)`，点击 **Save**。
4. 等待约 1 分钟即可通过 GitHub Pages 网址访问（根目录空 `.nojekyll` 文件会自动跳过 Jekyll 处理）。

### 绑定自定义短域名（CNAME + 强制 HTTPS）

若你拥有自己的短域名（例如 `q.example.com`），前缀 `https://q.example.com/a/#` 仅 `25 B`（`<= 34 B`），站点会自动切入颗粒更大、抗噪更强的 **`v3-m-4col`（`29×29`）** 档：

1. 在你的 DNS 服务商处添加一条 `CNAME` 记录：
   - 主机记录（Name）：`q`（或其他子域名）
   - 记录值（Value）：`<username>.github.io`
2. 进入 GitHub 仓库 **Settings → Pages → Custom domain**，填入 `q.example.com` 并点击 **Save**。
3. 等待 DNS 生效与 TLS 证书自动签发后，勾选 **Enforce HTTPS**。

---

## 二、阿里云 ECS 独立自托管备用教程

### 为什么日后可以考虑迁到阿里云 ECS 自托管？

1. **国内低延迟直连**：静态资源直接由国内节点 Nginx 毫秒级下发，无需跨越公网链路访问 GitHub Pages；
2. **微信内直开体验更好**：规避 `.github.io` 域名在微信扫一扫中触发“非微信官方网页 / 需复制网址到浏览器访问”的拦截提示；
3. **用极短自有域名稳落 `v3-M` 档**：例如绑定 `https://q.example.cn/a/#`（仅 `24 B < 34 B`），加上 `8 B` 锚点总长 `32 B`，天然落入单格面积最大的 **`v3-m-4col`（`29×29`）**，无论屏幕扫还是 A4 折耳卡打印，抗噪容错都明显优于长链。

以下为完整的端到端 Linux ECS（Nginx + HTTPS）自托管步骤（示例域名使用 `q.example.cn`，请替换为你的实际域名）：

---

### 第 1 步：配置阿里云安全组

登录阿里云 ECS 控制台 → 实例 → **安全组 → 配置规则 → 入方向**：

| 方向 | 协议类型 | 端口范围 | 授权对象 | 用途 |
| :--- | :--- | :--- | :--- | :--- |
| 入方向 | TCP | `80/80` | `0.0.0.0/0` | HTTP 跳转 HTTPS 及 Let's Encrypt ACME 验证 |
| 入方向 | TCP | `443/443` | `0.0.0.0/0` | HTTPS 站点访问 |
| 入方向 | TCP | `22/22` | `<你的本机公网IP>/32` | SSH 管理（**切勿**对 `0.0.0.0/0` 长期裸露） |

---

### 第 2 步：安装并启动 Nginx

根据你的 ECS 操作系统选择对应命令：

**Ubuntu / Debian：**

```bash
sudo apt update
sudo apt install -y nginx curl tar
sudo systemctl enable --now nginx
```

**Alibaba Cloud Linux 3 / CentOS / Rocky Linux：**

```bash
sudo dnf install -y nginx curl tar
sudo systemctl enable --now nginx
```

---

### 第 3 步：下载 GitHub Release 离线包并校核 SHA-256

推荐直接下载 [GitHub Releases](https://github.com/azwosile/coverflip-qr/releases) 发布的纯净静态运行包（仅含 `index.html`、`a/`、`b/`、`assets/`、`LICENSE`、`README.md`、`CHANGELOG.md`，不含 `tests/` 与开发脚本）：

```bash
VER="v1.0.0"
BASE_URL="https://github.com/azwosile/coverflip-qr/releases/download/${VER}"

mkdir -p /tmp/coverflip-release
cd /tmp/coverflip-release

# 下载压缩包与 SHA-256 校验文件
curl -fLO "${BASE_URL}/coverflip-qr-${VER}.tar.gz"
curl -fLO "${BASE_URL}/coverflip-qr-${VER}.tar.gz.sha256"

# 核对完整性（必须输出 OK）
sha256sum -c "coverflip-qr-${VER}.tar.gz.sha256"

# 解压至静态站点根目录
sudo mkdir -p /var/www/coverflip-qr
sudo tar -xzf "coverflip-qr-${VER}.tar.gz" --strip-components=1 -C /var/www/coverflip-qr
sudo chown -R root:root /var/www/coverflip-qr
sudo chmod -R a+rX /var/www/coverflip-qr
```

> **备选方式（源码克隆）**：若习惯直接同步仓库，也可执行 `git clone --depth 1 https://github.com/azwosile/coverflip-qr.git /var/www/coverflip-qr`，但务必在 Nginx 中屏蔽 `/.git`、`/tests`、`/docs`、`/scripts` 路径（下文配置已内置隐藏文件屏蔽）。

---

### 第 4 步：编写 Nginx 站点配置

新建配置文件 `/etc/nginx/conf.d/coverflip-qr.conf`（Ubuntu 若使用 `sites-available`，亦可放于 `/etc/nginx/conf.d/`，默认会被主配置 `include`）：

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name q.example.cn;

    root /var/www/coverflip-qr;
    index index.html;
    charset utf-8;
    absolute_redirect off;

    # 确保原生 ES Module (.js / .mjs) 严格返回 application/javascript
    types {
        text/html                             html htm;
        text/css                              css;
        application/javascript                js mjs;
        application/json                      json;
        image/svg+xml                         svg svgz;
        image/png                             png;
        image/x-icon                          ico;
        text/plain                            txt md;
    }

    # 安全响应头（置于 server 层；下方 location 仅使用 expires 避免覆盖 server 层 add_header 继承）
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header Referrer-Policy "no-referrer" always;
    add_header Content-Security-Policy "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; object-src 'none'; base-uri 'self';" always;

    # 屏蔽隐藏文件（如 .nojekyll、.git 等），同时放行 /.well-known/ 用于 Let's Encrypt ACME 校验
    location ~ /\.(?!well-known/) {
        return 404;
    }

    # 双态独立落地页：/a/ 与 /b/ 直出 HTTP 200，零 301 重定向，100% 保留 #anchor
    location = /a/ {
        expires -1;
        try_files /a/index.html =404;
    }

    location = /b/ {
        expires -1;
        try_files /b/index.html =404;
    }

    # 静态 JS / CSS 资源缓存 7 天
    location ^~ /assets/ {
        expires 7d;
        try_files $uri =404;
    }

    # 首页与常规静态路径
    location / {
        expires -1;
        try_files $uri $uri/ =404;
    }
}
```

> **提示**：上述 `script-src 'self' 'unsafe-inline'` 是为了放行 `index.html`、`a/index.html`、`b/index.html` 中的防闪烁主题初始化与 `#anchor` 读取内联脚本，同时通过 `connect-src 'none'` 严格维持零外部网络请求。

校验并重载 Nginx：

```bash
sudo nginx -t
sudo systemctl reload nginx

# 验证 /a/ 与 /b/ 均直出 HTTP 200（无 301 跳转）
curl -I http://127.0.0.1/a/ -H "Host: q.example.cn"
curl -I http://127.0.0.1/b/ -H "Host: q.example.cn"
```

---

### 第 5 步：域名解析与免费 HTTPS 证书（Let's Encrypt）

1. **配置 DNS A 记录**：在域名 DNS 控制台添加一条 `A` 记录，将 `q.example.cn` 指向 `<你的ECS公网IP>`，等待生效（可用 `dig +short q.example.cn` 确认）。
2. **中国内地节点 ICP 备案提醒**：若你的 ECS 位于中国内地地域（如华东 1 杭州、华北 2 北京、华南 1 深圳等），根据法规，绑定域名对外开放 `80`/`443` 端口前必须先完成 **域名 ICP 备案**（未备案会被阿里云拦截）；中国香港及海外地域节点无此限制。
3. **为什么必须启用 HTTPS**：
   - iOS 原生相机与微信扫一扫均优先信任 HTTPS 链接，HTTP 明文站点易被提示“不安全”或降级展示；
   - 浏览器剪贴板 API（`navigator.clipboard.writeText`）等现代 Web 能力仅在安全上下文（HTTPS）下完整开放。
4. **使用 Certbot 自动签发并配置 HTTPS 续期**：

**Ubuntu / Debian：**

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d q.example.cn --redirect
```

**Alibaba Cloud Linux 3 / CentOS / Rocky Linux：**

```bash
sudo dnf install -y epel-release
sudo dnf install -y certbot python3-certbot-nginx
sudo certbot --nginx -d q.example.cn --redirect
```

验证自动续期定时器是否正常：

```bash
sudo certbot renew --dry-run
```

完成后访问 `https://q.example.cn/`，首页演示台会自动识别当前域名并生成 `https://q.example.cn/a/#<anchor>` 与 `/b/#<anchor>`（`24 B` 前缀自动匹配 `v3-m-4col` 档）。

---

### 第 6 步：日后一键升级到新 Release（5 行命令）

当仓库发布新版本（例如 `v1.1.0`）时，在 ECS 上执行以下 5 行命令即可完成校验与快速切换（全程以 `&&` 衔接，`sha256sum -c` 失败即自动中止）：

```bash
VER="v1.1.0" && cd /tmp && curl -fLO "https://github.com/azwosile/coverflip-qr/releases/download/${VER}/coverflip-qr-${VER}.tar.gz" && curl -fLO "https://github.com/azwosile/coverflip-qr/releases/download/${VER}/coverflip-qr-${VER}.tar.gz.sha256" && \
sha256sum -c "coverflip-qr-${VER}.tar.gz.sha256" && \
sudo rm -rf /var/www/coverflip-qr.new && sudo mkdir -p /var/www/coverflip-qr.new && sudo tar -xzf "coverflip-qr-${VER}.tar.gz" --strip-components=1 -C /var/www/coverflip-qr.new && \
sudo chown -R root:root /var/www/coverflip-qr.new && sudo chmod -R a+rX /var/www/coverflip-qr.new && \
sudo rm -rf /var/www/coverflip-qr.bak && sudo mv /var/www/coverflip-qr /var/www/coverflip-qr.bak && sudo mv /var/www/coverflip-qr.new /var/www/coverflip-qr
```

---

### 备选参考：若只想用 ECS 反向代理 GitHub Pages

如果你不想在 ECS 本地管理静态文件，也可以让 Nginx 反向代理 GitHub Pages（**但一般仍优先推荐上面的本地静态包托管**：本地磁盘零跨国回源抖动、零上游限流、可用性远高于反代）：

```nginx
location / {
    proxy_pass https://azwosile.github.io/coverflip-qr/;
    proxy_ssl_server_name on;
    proxy_set_header Host azwosile.github.io;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_redirect https://azwosile.github.io/coverflip-qr/ /;
}
```

> 若采用反代模式，请将此 `location /` 替换第 4 步中的静态文件 `location` 块并保留 Certbot 生成的 `443 ssl` 监听段。
