# 开发与打包

## 目录

- `src/`：扩展宿主、接口适配、登录与凭据管理；`src/vendor/` 为签名适配。
- `media/`：侧栏 HTML/CSS/JavaScript、活动栏图标；`media/vendor/` 为本地二维码生成器。
- `test/`：离线核心与安全回归。全部使用假凭据、模拟网络和临时目录，不访问真实账号。
- `scripts/`：语法检查、逐文件打包策略、构建入口与最终 VSIX 检查。
- `.vscode/`：F5 配置及仅本工作区的调试设置，不打包。
- `docs/`：维护与验收文档，不打包。
- `dist/`：生成的 VSIX，不作为源文件或再次打包。

## 本地开发

无需安装运行依赖或编译。打开项目，选择 **xhs reader** 调试配置，按 F5。在开发宿主点击活动栏“阅”图标或执行打开阅读面板命令。修改后停止调试再 F5。

工作区关闭了实验性的 `debug.javascript.enableNetworkView`。这是针对开发宿主 Node/Electron inspector 网络追踪崩溃的可逆规避，不影响插件业务请求，不修改全局设置。首次 F5 与正常安装后的冷启动需分别验收；离线测试不能证明原生宿主不崩溃。

## 构建与隐私检查

使用 Node.js 22+；构建工具固定为 `@vscode/vsce@4.1.0`，通过 `npx` 使用，不加入运行依赖。首次下载可能需要联网。

```sh
npm run check
npm test
npm run package:files
npm run package
npm run package:check -- dist/xhs-reader-<版本>.vsix
```

构建策略：

1. `.vscodeignore` 默认排除全部，仅放行逐文件清单；策略同时记录在 `scripts/package-policy.js`。
2. 构建前核对两份清单与 `vsce ls` 实际结果，只接受正常文件，检查常见个人目录、邮箱、凭据字面量和私钥。
3. 在 `dist/` 生成安装包，不覆盖同版本已有文件。
4. 不落地解压，检查归档路径、最终完整清单和内容；检查失败删除本次新生成产物。

新增运行文件时必须同步更新两份白名单。不要将 `.env`、Cookie JSON、日志、截图、真实响应或个人配置放进发布文件，即使扫描器暂未命中。自动扫描属于防误打包护栏，不能识别所有形式的个人信息。

Cookie 来自 VS Code SecretStorage，扫码和阅读数据位于运行时内存；构建脚本不访问密钥库或 VS Code 用户数据。第三方作者归属与 MIT 声明属于合法授权内容，必须保留，不当作个人调试信息删除。

安装使用扩展面板的 **从 VSIX 安装…**。构建、安装与市场发布互相独立；脚本不执行安装或发布。

## GitHub Release

1. 核实 [第三方授权和版权声明](../THIRD_PARTY_NOTICES.md)。确认可公开分发后，再推送源码或上传 VSIX。
2. 用 `package.json` 中的版本从待发布源码运行 `npm run package`。依照 [验收清单](TESTING.md) 安装生成的 VSIX、重载并验证扩展；不要上传旧版本的构建产物。
3. 推送源码后，在 GitHub 创建与同一提交对应的 `v<版本>` Release，上传 `dist/xhs-reader-<版本>.vsix` 为附件。`dist/` 不提交到 Git，也无需发布到 VS Code Marketplace。
4. 发布后，用未登录 GitHub 的浏览器确认 README 中的 Releases 链接能打开，且可从该版本的 **Assets** 下载 `.vsix`。

## 验证范围

`npm run check` 检查语法、入口和必需文件；`npm test` 覆盖核心阅读、媒体按需加载、凭据隔离、请求取消、RPC/URL 安全边界和打包策略。表驱动保持边界覆盖，删除重复场景和已停用命令测试。

真实页面、媒体播放、最低 VS Code 版本、多窗口 SecretStorage 和宿主冷启动仍需按 [TESTING.md](TESTING.md) 验收。不要将 mock、CSS 字符串断言或成功生成 VSIX 当成已通过真实安装验收。
