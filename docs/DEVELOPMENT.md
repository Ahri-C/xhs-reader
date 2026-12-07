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
npm run package
# 如需单独复查，传入生成的 VSIX 路径，例如：
npm run package:check -- dist/xhs-reader-0.2.0.vsix
```

构建策略：

1. `.vscodeignore` 默认排除全部，仅放行逐文件清单；策略同时记录在 `scripts/package-policy.js`。
2. 构建前核对两份清单与 `vsce ls` 实际结果，只接受正常文件，检查常见个人目录、邮箱、凭据字面量和私钥。
3. 在 `dist/` 生成安装包，不覆盖同版本已有文件。
4. 不落地解压，检查归档路径、最终完整清单和内容；检查失败删除本次新生成产物。

新增运行文件时必须同步更新两份白名单。不要将 `.env`、Cookie JSON、日志、截图、真实响应或个人配置放进发布文件，即使扫描器暂未命中。自动扫描属于防误打包护栏，不能识别所有形式的个人信息。

Cookie 来自 VS Code SecretStorage，扫码和阅读数据位于运行时内存；构建脚本不访问密钥库或 VS Code 用户数据。第三方作者归属与 MIT 声明属于合法授权内容，必须保留，不当作个人调试信息删除。

安装使用扩展面板的 **从 VSIX 安装…**。构建、安装与市场发布互相独立；脚本不执行安装或发布。

## 本地打包与安装

1. 修改 `package.json` 的 `version`，例如 `0.2.0`。打包读取当前工作区，不需要先提交或打标签。
2. 执行 `npm run package`。脚本运行检查和测试，生成并审查 `dist/xhs-reader-版本号.vsix`。
3. 在 VS Code 扩展面板选择 **⋯ → 从 VSIX 安装…**，选择新安装包并重载。用 [验收清单](TESTING.md) 检查侧栏、搜索和阅读流程。

## GitHub Release（可选）

1. 在 [更新日志](../CHANGELOG.md) 中添加本次发布的版本与变更说明，确保源码版本、标签和 VSIX 版本一致。
2. 从准备发布的提交构建并安装验收。在 GitHub 为该提交创建 `v版本号` 标签与 Release，将对应 VSIX 上传到 **Assets**；无需提交 `dist/` 或发布到 VS Code Marketplace。
3. 发布后从 **Assets** 下载 VSIX，确认版本和文件正确。

## 验证范围

`npm run check` 检查语法、入口和必需文件；`npm test` 覆盖核心阅读、媒体按需加载、凭据隔离、请求取消、RPC/URL 安全边界和打包策略。表驱动保持边界覆盖，删除重复场景和已停用命令测试。

真实页面、媒体播放、最低 VS Code 版本、多窗口 SecretStorage 和宿主冷启动仍需按 [TESTING.md](TESTING.md) 验收。不要将 mock、CSS 字符串断言或成功生成 VSIX 当成已通过真实安装验收。
