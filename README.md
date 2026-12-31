# VideoStash 视频下载

在 VS Code 中获取登录 Cookie，并调用本地视频下载工具（Lux）保存视频的插件。纯原生 ESM（ES Modules），无构建步骤。

## 安装到本机 VS Code

```bash
npx @vscode/vsce package --allow-missing-repository
code --install-extension video-stash-0.15.4.vsix
```

安装或升级后请在 VS Code 中执行 `Developer: Reload Window`（重载窗口）。可通过左侧活动栏 VideoStash 图标、命令面板 `VideoStash: 打开下载页` 或编辑器右键菜单打开面板（未配置快捷键）。

## 开发与测试

见 `AGENTS.md` 与 `docs/LESSONS.md`。
