# UniUni Dispatch Helper

这是一个 Chrome Manifest V3 扩展，用来：

- 仅在 `https://dispatch.uniuni.ca/*` 页面加载；
- 打开面板时主动请求 `https://dispatch-api.uniuni.ca/auth/users/profile` 验证登录状态；
- 当 Profile 接口成功且 JSON 响应的 `status` 为 `SUCCESS` 时保存并展示 `data`；
- 每次操作时临时读取当前 `auth_token`，不持久化保存认证 Token；
- 在 Dispatch 页面的 MAIN world 中发出 API 请求，使 Origin、Referer 和 Cookie 与页面请求保持一致；
- 点击扩展图标或按 `Ctrl + .`（macOS 为 `Control + .`）打开/关闭页面浮层。
- 按所选日期分页查询 Incident，筛选 `status === 1 && incident_type === 2`，并匹配 `DELIVERED`、`TRANSSHIPMENT_COMPLETE`，以及不在仓库 16 的 `GATEWAY_TRANSIT_OUT` / `GATEWAY_TRANSIT` 记录；
- 按 `pathInfo` 对 Incident 分组调用生产环境批量处理接口，再关闭处理成功的 Incident，并显示每个 ID、Tracking No.、`pathInfo` 和处理结果。
- 在批量处理下方按面单号查询电话、邮编和收件人，并可按电话或收件人继续查询关联面单；邮编可作为可选筛选条件。
- 关联面单结果中的地址和电话可在确认后写回最初查询的面单。
- 面单详情会显示由纬度、经度组成的 Pin，并可将 Google Maps 复制的坐标写回最初查询的面单。
- 面单详情支持粘贴重量图片、输入最多三位小数的重量并选择 KGS/LBS；更新时分别显示 Dispatch、Google Drive 和 Google Sheets 三个步骤的结果。
- Dispatch 重量更新成功后会写入 `EDIT_ORDER_WEIGHT` 操作日志；日志的 `operator` 始终取自已验证 Profile 的 `username`。更新失败时不会写日志，也不会继续 Google 步骤。
- 重量原图按面单号上传到 Google Drive 的半月日期目录中；表格 A 列写入当天日期，B 列留空，C 至 E 列记录面单号、原重量和新重量。
- 新增“错区/超范围登记”：当当前 `shipping_staff_id` 不是 `150091` 时，按面单号转派到司机 `150091` 并写入转派日志；若 `segment` 以 `YWG` 开头且 `latest_status` 为 `202`、`231` 或 `232`，会先使用 Dispatch 页面保存的 RSA 私钥、当前时间和 `user_city` 动态生成 Delivery `Sig-token`，通过 Cookie 鉴权提交 Secure FormData，成功后写入 211 日志再转派，业务码失败时提供“重新登录”按钮用于清除当前 `auth_token` 并刷新页面；写入登记表前检查 E7，若是 `YWG` 则插入一行后写入，若不是 `YWG` 则先插入一个空白行、再插入新行并写入；当 `segment` 不以 `YWG` 开头时，额外写入错分城市表、更新为 219 并登记异常 `11018`。

## 安装与测试

1. 安装 Node.js 和 pnpm，在项目目录运行 `pnpm install` 和 `pnpm build`。
2. 在 Chrome 打开 `chrome://extensions/`。
3. 打开右上角的“开发者模式”。
4. 点击“加载已解压的扩展程序”。
5. 选择本项目目录 `dispatch`。
6. 打开或刷新 `https://dispatch.uniuni.ca/`，并正常登录。
7. 点击扩展图标，或按 `Ctrl + .`（macOS 为 `Control + .`）。扩展会主动调用 Profile 接口并在面板中显示登录状态。
8. 选择起止日期，点击 `Batch process Incident`。扩展会先完成只读查询，并在发送生产环境批量更新与关闭请求前显示包含匹配数量的确认框。

开发时使用以下命令：

```text
pnpm typecheck  # TypeScript 严格类型检查
pnpm build      # 编译 src/ 到 dist/
pnpm test       # 构建后执行业务和架构测试
pnpm verify     # 类型检查、构建和全部测试
```

## 代码结构

后台采用 TypeScript、ES Modules 和显式组合入口：

- `src/shared/` 定义跨执行环境共用的消息协议和错误类型；
- `src/background/features/` 中的业务模块只暴露各自的 `index.ts` 公共 API；
- `src/background/ports.ts` 定义 Dispatch、Google、认证、存储和时间边界；
- `src/background/infrastructure/` 实现 Chrome、Dispatch 和 Google 适配器；
- `src/background/application/` 负责跨模块装配、用例协调和消息路由；
- `src/background/service-worker.ts` 仅作为 Chrome 后台入口；
- `src/content/panel-bootstrap.ts` 提供类型化的消息客户端和面板状态初始化，DOM 渲染仍由现有内容脚本负责；
- `dist/` 是 Chrome 实际加载的编译结果，不应直接修改。

根目录中的旧后台 JavaScript 文件仅作为迁移期间的行为基线保留，Manifest 不再加载它们；新增和修改后台功能应以 `src/background/` 为准。

新增模块时，应通过公共 API 或 application 层调用其他模块，不直接导入其他模块的内部文件。Chrome API、`fetch` 和时间等副作用通过 port 注入，纯校验和 payload 构造函数保持普通函数。

重量归档首次使用时，Chrome 会请求 Google OAuth 授权。部署前需要在 OAuth Client 所属的 Google Cloud 项目中启用 Google Drive API 和 Google Sheets API，并将 OAuth consent screen 配置为组织内部应用。扩展 ID 固定为 `pnkmncobllpcelnbakbadpfppinfnegn`。

如果快捷键被系统或其他扩展占用，可在 `chrome://extensions/shortcuts` 中重新绑定。

## 隐私说明

扩展不会持久化保存 `Authorization` 或 `auth_token`。普通 Dispatch API 操作通过 Chrome Cookies API 临时读取当前 `auth_token`，仅在内存中构造 Bearer Header；Delivery API 则沿用 Dispatch 页面的 Cookie，并在页面内使用已有的 `rsa_privacy_key` 和 `user_city` 生成一次性 `Sig-token`，私钥不会传回扩展后台。Profile 仅保存在 `chrome.storage.session` 中，扩展重新加载、更新或浏览器重启后会清除。

批处理开始前会执行只读的 Profile 验证，PUT 前还会再次确认 Token 没有发生变化。Cookie 缺失、即将过期、权限不足或验证失败时会安全停止，不会进入生产 PUT。只读请求遇到 Token 轮换时最多重试一次；生产 PUT 永不自动重试。

请求体会在扩展后台完整序列化为最终 JSON 字符串后再交给页面发送。批量处理 payload 中要求为 `null` 的字段会保留字段名和值，不会被省略。相同处理参数的 Incident 会合并到同一个 `incident_ids` 数组中；关闭接口只接收 progress 返回成功的 ID。

查询阶段仅发送 POST 搜索请求，不修改 Incident。真正的数据修改只发生在确认框之后的 PUT 请求。

Google OAuth access token 由 `chrome.identity` 管理，扩展不会自行持久化保存该 Token。
