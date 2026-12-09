# CoverFlip-QR

**同一张纯黑白标准 QR 码，遮白左侧 4 列触发 Reed-Solomon 纠错球切换，无需定制解码器即可跳转到另一网址。**

[**在线体验**](https://azwosile.github.io/coverflip-qr/) · [**GitHub Releases**](https://github.com/azwosile/coverflip-qr/releases) · [**技术白皮书**](docs/ARCHITECTURE.md) · [**部署指南（Pages / ECS）**](docs/DEPLOY.md) · [**更新日志**](CHANGELOG.md) · [**MIT License**](LICENSE)

---

CoverFlip-QR 是一个纯静态、零构建、零第三方运行依赖的浏览器端编码学互动实验室。它完全遵循 **ISO/IEC 18004** 标准，不使用彩色滤镜、光栅或专用 App：所有 $\mathbb{F}_2$ 线性方程求解、Reed-Solomon 编解码与矩阵渲染均在浏览器内毫秒级实时完成，手机原生相机与微信扫一扫均可直接识别。

> **冷静定位**：这是一个面向编码理论演示与极客彩蛋的交互标本馆，**并非**替代普通二维码的生产级工具。双态必须平分同一枚单块 Reed-Solomon 纠错预算，抗噪余量天生仅余 `2–3 B`（详见下文「技术档位」与「物理边界」）。

---

## 界面预览

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/stage-light-state-a.png" alt="CoverFlip-QR 印坊亮色主题 · 通道 A 原态" width="100%" />
      <br />
      <sub><b>通道 A（未遮挡原态）</b> · <code>d(W, C₁) = 7 B ≤ t=10</code>，落入 <code>/a/#...</code></sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/stage-light-state-b.png" alt="CoverFlip-QR 印坊亮色主题 · 通道 B 盖白 4 列翻面态" width="100%" />
      <br />
      <sub><b>通道 B（左缘盖白 4 列）</b> · <code>d(W′, C₂) = 7 B ≤ t=10</code>，翻转至 <code>/b/#...</code></sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/images/stage-dark-theme.png" alt="CoverFlip-QR 暗房深色主题 · QR 光学画布强制纯白" width="88%" />
  <br />
  <sub><b>暗房主题（Darkroom）</b> · 界面切换为深墨色，但 QR 光学底板与静区始终锁死纯白 <code>#FFFFFF</code> 与纯黑 <code>#000000</code> 整数像素渲染。</sub>
</p>

---

## 核心玩法与实验室模块

1. **网页虚拟白条一键翻面（首屏互动标本台）**
   - 按 `Space` 或点击「一键盖白翻面（A ⇄ B）」瞬时切换纯白虚拟遮挡条，零中间过渡帧，规避微信/支付宝半程抢扫；
   - 提供 `0 → 7` 列分档吸附滑块（`0` 原态 A、`1..3` 过渡死区、`4` 标准 B、`5..6` `+2` 列过遮免疫 B、`7` `c=6` 定时线冲突），底部内置独立 **Berlekamp-Massey + Chien + Forney** 硬判决 RS 译码舱实时核验。
2. **局域网 Wi-Fi 真机扫屏**
   - 在本机启动 HTTP 静态服务后填入电脑局域网 IP（支持 IPv4 / IPv6，自动拦截 `localhost` / `127.0.0.1` 回环地址），生成的短前缀（如 `http://192.168.1.100:8080/a/#`，`29 B`）自动落入单格面积最大的 **`v3-M`（`29×29`）** 档。
3. **离线纯文本彩蛋**
   - 内置 `COVERFLIP-QR | STATE: A | #...` / `STATE: B` 纯文本预设，无服务器、零网络延迟，用**微信扫一扫**即可直接弹窗验证双态翻转。
4. **A4 实体折耳彩蛋卡（漫反射纸面实操）**
   - 内置 `80–100 mm`（默认 `90 mm`）精确毫米矢量 SVG 模板与 `@media print` 排版；左侧纯白折耳从物理结构上避开上下定位块与 `r=8` 格式区中心线，合盖覆盖 `c=0..4.8`（吃满 `+2` 列过遮免疫带）。
5. **码字解剖台、自制工坊与双落地页**
   - **编码解剖**：动态双汉明球落点画布 + 共享区 / 固定 A 组（含 `forced_A` 过遮加固） / 固定 B 组 / 触发区闭环计数 + X-Ray 透视联动；
   - **自制工坊**：支持任意等长 ASCII 双链接/双文本、三类 1 字节差分实时校验与一键配对修复、`0° / 90° / 180° / 270°` 四方向遮挡边旋转、可选跨界锁黑（`forceCrossBorderDark`）及 PNG / SVG 导出；
   - **极简独立落地页（`a/index.html`、`b/index.html`）**：单文件 `< 5 KB`、零外部请求、HTTP `200` 直出无 `301` 跳转，安全解析并展示 URL 尾部 `#anchor` 方程密钥。

---

## 三档技术规格与诚实对比

单块 QR 码的 Reed-Solomon 纠错预算决定了**容量、单格面积、抗噪余量**的不可能三角。本项目提供以下 3 档精确核算规格，并**明确淘汰 `v5-L 2-col`**（仅余 `1 B` 容错，且 `50 mm` 打印时遮挡条仅宽 `2.70 mm`，物理与抗噪均不可用）：

| 档位 ID | 定位 | 矩阵 / RS 参数 | 切分 `a / b / r`（双态余量） | 净容量 / 前缀上限（最小锚点 `L`） | 覆盖区 / 下缘缓冲 | 触发区 `T` / `c=0..5` 加固区 `forced_A` | 均匀单格误判存活率 (`p = 0.2% / 0.5% / 1.0%`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`v3-m-4col`** | 主推首选（短链 / 局域网 / 纯文本） | `29×29` / `RS(70,44)`（`t=13, d_min=27`） | `11 / 11 / 5`（各余 `2 B`） | `42 B` / `<= 34 B`（`L >= 8`） | `c=0..3, r=9..20`（`r=21` 1 行缓冲） | `CW[65..69]` / `CW[61..64]`（`4 <= 11`） | `93.2% / 58.9% / 15.6%` |
| **`v4-l-4col`** | 主推中长链（GitHub Pages 默认） | `33×33` / `RS(100,80)`（`t=10, d_min=21`） | `7 / 7 / 7`（各余 `3 B`） | `78 B` / `<= 67 B`（`L >= 11`） | `c=0..3, r=9..24`（`r=25` 1 行缓冲） | `CW[93..99]` / `CW[88..92]`（`5 <= 7`） | `93.9% / 50.1% / 6.5%` |
| **`v5-l-4col`** | 高级折叠档（`> 67 B` 超长链） | `37×37` / `RS(134,108)`（`t=13, d_min=27`） | `10 / 10 / 7`（各余 `3 B`） | `106 B` / `<= 95 B`（`L >= 11`） | `c=0..3, r=9..28`（`r=29` 1 行缓冲） | `CW[127..133]` / `CW[119..126]`（`8 <= 10`） | `86.4% / 27.8% / 1.2%` |

> **为什么 `v5-l-4col` 默认折叠为高级档**：虽然它提供最高的 `95 B` 前缀容量与 `3 B` 余量，但其覆盖区为 `r=9..28`，下缘距底定位块（`r=30`）与前两档同样仅余 `1` 行缓冲（`r=29`，A4 折耳下缘净余 `0.65` 格）；同时单格面积比 `v3-M` 缩水 `38.6%`，未损坏暴露字节多达 `124 B`（为 `v3-M` `59 B` 的 `2.1` 倍），弱光或抖动噪声下的解析存活率显著低于 `v3-M` 与 `v4-L`。完整数学推导见 [技术白皮书](docs/ARCHITECTURE.md)。

---

## 诚实的物理边界与适用性说明

### 1. 为什么实用价值有限，但作为科普演示稀缺？

普通二维码独享全部 RS 纠错预算，而双态码必须把同一枚单块的最小码距 $d_{\min} = 2t+1$ 拆给固定 A 组、固定 B 组与触发区，每个状态仅剩 `2–3 B` 真实容错余量——任何反光、折痕或阴影都可能耗尽预算。也正因如此，它在**零改动协议、零专用解码器**的前提下，将抽象的有限域 MDS 码距、汉明球半径、$\mathbb{F}_2$ 线性方程组与 QR 物理排布变成了肉眼可见、手机可验的教具。

### 2. 为什么不能拿名片或便利贴直接贴在电脑屏幕上遮挡？

- **背光屏光学二律背反**：室内常见照度（`100–300 lux`）下漫反射纸面亮度仅约 `27–81 cd/m²`，远低于显示器白屏（`200–350 cd/m²`）。手机相机向亮屏自动曝光后，**厚纸 / 名片**会落入 `sRGB 70–130/255` 深灰区，被 `HybridBinarizer` / 自适应阈值直接判成黑色模块导致解码失败；**薄纸 / 便利贴**则被背光穿透形成透印，解码器会“看穿白纸”回退解出 A 态。
- **定位块几何死区与 1 行底界**：三角定位块刚性不可遮挡，触碰顶定位块（`r=6`）或底定位块（`r=22 / 26 / 30`）哪怕 1 行即 100% 失效；三档底缘均仅留 `1` 行缓冲，标准名片与便利贴难以徒手精准对位。
- **阴影与过渡死区抢扫**：斜向灯光在纸缘 `c=3` 投下 `>= 0.5` 格阴影即可击穿 `2–3 B` 余量；半程推入 `c=1..3` 处于双态过渡死区，而手机扫码器在 `50–200 ms` 内即会单帧锁死旧态。

**可靠玩法彻底解耦**：**屏幕演示**用网页纯白虚拟白条（`#FFFFFF`）一键翻面；**实体把玩**用 A4 哑光漫反射折耳卡（`80–100 mm`），均匀漫射光下坚持 **先完全展开或合盖静止，再举机扫码**。

### 3. 微信扫一扫 vs iOS 原生相机差异

| 扫码器 | 网址模式（在线双落地页 / 局域网 Wi-Fi） | 离线纯文本预设 | 实操注意 |
| :--- | :--- | :--- | :--- |
| **微信扫一扫** | 支持（`.github.io` 在微信内可能触发外部链接复制页，国内直连见 [ECS 部署指南](docs/DEPLOY.md)） | **直接弹窗显示**，零网络延迟 | 对焦极快（`50–200 ms`），务必先切好状态再举手机 |
| **iOS 原生相机** | **原生支持**，顶部弹出可点击横幅直跳浏览器 | 不弹出可点击跳转横幅（仅识别标准 URI） | 演示请使用「在线双落地页」或「局域网 Wi-Fi」预设 |

---

## 快速开始与部署

### 方式一：本地启动与手机局域网真机扫屏

仓库零构建、零 `npm install`。在根目录运行：

```bash
python -m http.server 8080 --bind 0.0.0.0
```

> **为何不能直接双击 `index.html`（`file://`）或扫码 `localhost`？**
> 1. 核心代码使用原生 ES Module（`<script type="module">`），浏览器在 `file://` 下会因 CORS 策略拦截加载（此时页面顶部也会弹出本地起服提示横幅）；
> 2. 手机扫到 `http://localhost:8080/...` 会访问**手机自身**而非电脑。请确保电脑与手机连在同一 Wi-Fi，查看电脑局域网 IP（如 `192.168.1.100`），通过 `http://192.168.1.100:8080/` 访问或在演示台「局域网 Wi-Fi」预设中填入该 IP。

### 方式二：GitHub Pages 零成本托管（推荐）

本项目为纯静态站点，无需云服务器即可由 GitHub 免费托管（支持 `.github/workflows/pages.yml` 自动仅发布静态运行文件，或直接通过 Settings → Pages 从 `main` 分支部署）。详见 [部署指南 · 第一部分：GitHub Pages](docs/DEPLOY.md#一github-pages-零成本托管推荐主方案)。

### 方式三：下载 Release 离线包自托管（阿里云 ECS / Nginx）

若需要国内低延迟访问、规避 `.github.io` 在微信内的链接提示，或绑定极短自有域名（如 `https://q.example.cn/a/#`，前缀 `< 34 B` 稳落颗粒更大的 `v3-M` 档），可从 [GitHub Releases](https://github.com/azwosile/coverflip-qr/releases) 下载 `coverflip-qr-v1.0.0.tar.gz`（含 `.sha256` 校验文件与 `.zip` 包）解压至任意静态 Web 服务器。端到端安全组、Nginx、HTTPS 证书配置与升级命令见 [部署指南 · 第二部分：阿里云 ECS 自托管](docs/DEPLOY.md#二阿里云-ecs-独立自托管备用教程)。

---

## 自动化测试与非自证验真

本项目坚持**拒绝自证**：除纯数学与协议单测外，端到端套件会启动临时本地 HTTP 服务与无头 Chromium（`DPR=2`），截取真实渲染的 `#stage-qr-frame` 像素图送入两套独立 OpenCV 第三方解码器（`cv2.QRCodeDetector` 与 `cv2.QRCodeDetectorAruco`）逐帧交叉验收。

### 1. 纯 JS 核心数学与协议单测（Node.js `>= 20`，推荐 `22+`）

```bash
npm run test:core
```

验收基准：**`23/23` PASS**（覆盖 `GF(256)`、`F₂` 多右端 RREF、`RS` 编解码、`BCH(15,5)` 高危 Mask 审计、7-bit Remainder Mask XOR、三档几何与 `+2` 列过遮不变量、全偏移满秩扫描、大 `nullDim` 防卡死、性能门控 `< 10 ms` 及 A4 折耳卡 SVG 样式作用域隔离）。

### 2. 端到端浏览器 + OpenCV 双解码器验真（Python + `pytest` + `playwright` + `opencv-python`）

```bash
python -B -m pytest -v -p no:cacheprovider tests/test_e2e_verify.py
```

验收基准：**`9/9` PASSED**（覆盖 0 外链/0 报错门控、三档全预设 `0 / 4 / 5 / 6` 列与过渡死区双解码真图闭环、工坊四向旋转双解码、亮/暗主题纯黑白像素纯度、A4 折耳卡 `getBBox()` 零溢出与双落地页 XSS 防护）。

> 默认执行不写入任何截图文件，不污染仓库目录；如需导出视口截图，将环境变量 `COVERFLIP_SCREENSHOT_DIR` 指向仓库外部目录即可。

### 3. 本地构建 Release 静态部署包

```bash
npm run pack:release
```

在 `dist/` 生成干净的静态可部署压缩包（`tar.gz` / `zip` 及 `.sha256` 校验文件，排除 `tests/`、`docs/`、`scripts/`）。

---

## 目录结构

```text
coverflip-qr/
├── .github/
│   └── workflows/
│       ├── ci.yml                 # Push / PR 核心单测与 Release 打包校验
│       ├── pages.yml              # GitHub Pages 精简静态站点自动部署
│       └── release.yml            # SemVer Tag 触发 Release 产物构建与发布
├── .gitignore                     # 过滤 dist/、Python/Node 缓存与临时文件
├── .nojekyll                      # GitHub Pages 零构建直发标记
├── CHANGELOG.md                   # 版本变更记录（Keep a Changelog）
├── LICENSE                        # MIT 开源许可证
├── README.md                      # 项目总览、演示与测试指南
├── index.html                     # 双态光学编码主实验室（标本台 / 解剖台 / 工坊 / 折耳打印）
├── package.json                   # ESM 声明与 test:core / pack:release 脚本（零依赖）
├── a/index.html                   # 通道 A · 未遮挡态独立落地页（< 5 KB，零外部请求）
├── b/index.html                   # 通道 B · 盖白翻面态独立落地页（< 5 KB，零外部请求）
├── assets/
│   ├── css/
│   │   ├── style.css              # 印坊亮色 / 暗房深色双主题与响应式样式
│   │   └── print.css              # A4 折耳卡片精确毫米 @media print 样式
│   └── js/
│       ├── core/                  # 零 DOM 依赖纯数学求解与光学渲染内核（Node / 浏览器共用）
│       │   ├── gf256.js           # GF(256) 域运算与 F₂ 位打包多右端 Gauss-Jordan RREF
│       │   ├── rs.js              # Reed-Solomon 系统编码与 Berlekamp-Massey 硬判决译码
│       │   ├── qr-spec.js         # ISO/IEC 18004 排布、BCH 格式码、Mask/Remainder 与 Penalty
│       │   ├── solver.js          # 3 档双汉明球求解、+2 列过遮加固与实时遮挡评估
│       │   ├── qr-render.js       # Canvas 整数像素渲染、X-Ray 透视与 A4 折耳卡 SVG 生成
│       │   └── index.js           # 核心内核统一导出入口
│       └── ui/                    # 前端交互控制、汉明球可视化与状态管理
│           ├── state.js           # 全局状态、场景预设、严格 LAN 校验与安全 DOM/SVG 挂载
│           ├── stage-view.js      # 首屏标本台、0..7 滑块与本地 RS 译码舱
│           ├── hamming-viz.js     # 双汉明球动态画布与码字归属 X-Ray 联动
│           ├── workshop-view.js   # 自由制作工坊、三类差分校验、四向旋转与导出
│           ├── print-view.js      # A4 折耳卡实时预览、打印与 300 DPI PNG/SVG 导出
│           └── app.js             # 页面装配、昼夜主题持久化与快捷键控制
├── docs/
│   ├── ARCHITECTURE.md            # 完整数学原理、协议修正与物理光学边界白皮书
│   ├── DEPLOY.md                  # GitHub Pages 与阿里云 ECS / Nginx 自托管部署教程
│   └── images/                    # README 展示用实拍渲染截图（仅文档引用，线上零外链）
│       ├── stage-light-state-a.png
│       ├── stage-light-state-b.png
│       └── stage-dark-theme.png
├── scripts/
│   └── pack-release.mjs           # 零依赖跨平台静态部署包构建与 SHA-256 生成脚本
└── tests/
    ├── test_core.mjs              # Node 原生核心单测（23/23）
    └── test_e2e_verify.py         # Playwright + OpenCV 双解码器端到端验真套件（9/9）
```

---

## 开源许可

本项目基于 [MIT License](LICENSE) 开源。
