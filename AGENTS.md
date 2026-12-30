# 项目约定

- 纯 JavaScript VS Code 插件，无编译步骤；前端 Webview 脚本独立放在 `webview.js`（不要写进 `getHtml` 模板字符串里，避免正则/反斜杠被模板转义吞掉）。
- **每次修改代码后，都必须执行 git commit 提交改动**（不要只改文件或只打包安装不提交）。
- 提交前运行 `node --check extension.js` 与 `node --check webview.js` 做语法检查。
- 需要安装到本机 VS Code 验证时，升级 `package.json` 的 `version` 后执行：
  `npx --yes @vscode/vsce package --allow-missing-repository` 和 `code --install-extension <生成的.vsix>`。
- 不要把 Cookie、token 或本地 cookie 文本文件提交进仓库（`.gitignore` 已拦截常见模式）。
- 历史踩坑与排障经验详见 `docs/LESSONS.md`，改代码前建议先参考。
