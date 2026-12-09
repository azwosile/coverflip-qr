# Changelog

All notable changes to **CoverFlip-QR** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-09

CoverFlip-QR 首次公开发布：纯静态、零构建、零第三方运行依赖的 ISO/IEC 18004 双态光学编码互动实验室。

### Added

- **纯前端数学与协议内核（`assets/js/core/`，Node / 浏览器共用）**
  - `GF(256)`（`0x11D`）域运算、`Uint32Array` 位打包 $\mathbb{F}_2$ 多右端共享 RREF 线性求解器（`solveF2MultiRhs`）与完整系统 Reed-Solomon 编码 / Berlekamp-Massey + Chien + Forney 硬判决译码器。
  - 三档单块规格矩阵（淘汰 `v5-L 2-col`）：
    - **`v3-m-4col`**（`29×29`，`RS(70,44)`，`t=13`，`11/11/5` 余 `2 B`，前缀 `<= 34 B`，最小锚点 `L >= 8`）：短链 / 局域网 / 纯文本首选；
    - **`v4-l-4col`**（`33×33`，`RS(100,80)`，`t=10`，`7/7/7` 余 `3 B`，前缀 `<= 67 B`，最小锚点 `L >= 11`）：GitHub Pages 默认主力档；
    - **`v5-l-4col`**（`37×37`，`RS(134,108)`，`t=13`，`10/10/7` 余 `3 B`，前缀 `<= 95 B`，最小锚点 `L >= 11`）：高级折叠超长链档（覆盖区 `r=9..28`，下缘保留 `r=29` 1 行缓冲）。
  - 动态导出 `forced_A = CW_in_rect(c=0..5, r=r0..r1) \ T` 实现零数据误伤、零余量损耗的 **`+2` 列过遮免疫**（`c=0..5` 稳定译出 B 态，`c=6` 精确识别定时线冲突）。
  - 完整 ISO/IEC 18004 协议修正：7-bit Remainder 强制参与 Mask XOR（§7.8.2）、`BCH(15, 5)` 高危格式码黑名单过滤（`M:6 → Q:5`、`L:4 → H:7`、`L:6 → H:5`）、双态 N1–N4 Penalty 联合优选、三类 1 字节差分判定（同高 4 位 / 同低 4 位 / 相邻双字符半字节对齐）、`LOW_TRIGGER_WEIGHT` 预警、可选跨界锁黑（`forceCrossBorderDark`）以及大零空间维度防卡死搜索。
- **四区互动实验界面与极简双落地页**
  - **首屏互动标本台（`index.html`）**：印坊亮色 / 暗房深色双主题（QR 光学底板始终锁死 `#FFFFFF` / `#000000` 整数像素渲染）、一键盖白翻面（`Space`）、`0 → 7` 列分档吸附滑块、在线双落地页 / 局域网 Wi-Fi（严苛 IPv4 / IPv6 / 主机名校验）/ 离线纯文本预设、本地实时 RS 硬判决译码舱与 `file://` 协议本地起服提示横幅。
  - **RS 汉明球与码字解剖台**：双汉明球动态落点画布、共享区 / 固定 A 组 / 固定 B 组 / 触发区闭环统计与 X-Ray 透视联动。
  - **自由制作工坊**：实时差分校验与一键配对修复、`0° / 90° / 180° / 270°` 四向旋转、高清 PNG 与纯矢量 SVG 导出。
  - **A4 折耳彩蛋卡**：`80–100 mm`（默认 `90 mm`）精确毫米矢量 SVG 模板与 `@media print` 样式，折耳避开上下定位块与 `r=8` 格式区中心线并覆盖 `c=0..4.8`，内联样式采用 `svg[data-card="a4-fold"] .cf-a4-*` 严格作用域隔离。
  - **双态独立落地页（`a/index.html`、`b/index.html`）**：单文件 `< 5 KB`、零外部请求、HTTP `200` 直出并安全展示 URL `#anchor` 求解密钥（零 `innerHTML` 注入风险）。
- **开源工程基础设施与完整文档**
  - MIT License、`.gitignore`、`package.json` 元数据、GitHub Actions 工作流（`ci.yml` / `pages.yml` / `release.yml`）与跨平台零依赖静态包构建脚本（`scripts/pack-release.mjs`）。
  - 旗舰 `README.md`、技术白皮书 `docs/ARCHITECTURE.md`、GitHub Pages 与阿里云 ECS / Nginx 部署指南 `docs/DEPLOY.md` 及 3 张终验展示截图。

### Verified

- **核心数学与协议单测（`npm run test:core`）**：`23/23` PASS（含全偏移满秩扫描、BCH 高危 Mask 审计、7-bit Remainder XOR、性能门控与 SVG 样式隔离回归）。
- **端到端 Playwright + OpenCV 双解码器验真（`python -B -m pytest -v -p no:cacheprovider tests/test_e2e_verify.py`）**：`9/9` PASSED（`cv2.QRCodeDetector` 与 `cv2.QRCodeDetectorAruco` 独立交叉验收全三档/全预设/四向旋转真图解码、0 外部请求、0 控制台/页面报错与桌面/移动端零横向溢出）。
- **前端安全与清洁度审计**：全站 Web 文件 `0` 处 `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `document.write` / `eval` / `new Function`，`0` 外部 CDN 请求。

[1.0.0]: https://github.com/azwosile/coverflip-qr/releases/tag/v1.0.0
