# Lux Bilibili Cookie 验证插件

最小可运行 VS Code 插件（纯 JS，无构建步骤），验证如何拿到 B 站 Cookie 以便传给 `lux -c "<cookie>"`。

## 运行方式

### 方式 A：开发调试
用 VS Code 打开本目录，按 `F5` 启动扩展开发宿主窗口，点击左侧活动栏下载图标会自动打开验证 Tab 页。

### 方式 B：安装 VSIX
```bash
npx @vscode/vsce package --allow-missing-repository
code --install-extension lux-bilibili-0.0.1.vsix
```
安装后重载窗口，命令面板执行 `Lux: 打开 B 站 Cookie 面板` 或点击左侧活动栏图标。

## 验证结论点
- 外部系统浏览器登录 B 站后，Cookie 在独立浏览器中，插件无法自动静默读取。
- 手动复制（F12 → Network → 任意请求 Request Headers 里的完整 Cookie，含 `SESSDATA`）粘贴进来，存到 VS Code `SecretStorage`（系统钥匙串加密）。
- 插件用该 Cookie 请求 `https://api.bilibili.com/x/web-interface/nav`：`code === 0 && data.isLogin` 即说明 Cookie 有效可用。
- `document.cookie` 拿不到 `HttpOnly` 的 `SESSDATA`（可在 B 站 Console 自行验证）。
- Webview iframe 内嵌 B 站会被 `X-Frame-Options` 拦截（面板里提供实验按钮亲测）。
