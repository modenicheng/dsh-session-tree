# @modenicheng/dsh-client-ui-session-timeline

Web 客户端的时间线（PLUGIN-SPLIT T10，FR-U5、FR-L4）——按 M2 规格补充，它同时
是回退的主入口。

- **时间线标签页。** 在 对话/轨迹 旁注册一个 `conversation.view` 条目，渲染
  经框架标准 `useProjection('sessionTimeline')` 钩子读取的 `sessionTimeline`
  wire 值——客户端投影存储保存 host `session.projections` 流推送的完整值，
  客户端绝不自己折叠事件（FR-L4）。每个轮次行显示轮次号、提示词首行、工具
  结果体量（投影行开启时还有 token 估算）、压缩/分支摘要标记与本轮的检查点
  标签。
- **逐轮回退。** 每个记录了提示词的轮次行都有常显的「回退到这一轮」按钮。
  点击后打开 `@modenicheng/dsh-client-ui-session-tree` 的分支对话框，以
  `redo-turn` 边界指向该轮的 `user/message` seq；对话框负责后续内容处理与
  摘要模型选择，成功后跳转到子会话。按钮在下列情况禁用并带原因提示：会话
  正在运行该轮、已有子会话切在该轮内、该分段没有记录提示词。
- **页头回退。** `conversation.session.header.actions` 里注册一个「回退上一轮」
  条目，在最新的提示词轮次打开同一对话框。页头动作区会裁剪溢出，因此其对话
  框 portal 到 `document.body`。
- **标签。** 检查点标签渲染在所属行上；行内提供在提示词 seq 处新增标签的
  编辑器与清除按钮，均经已挂载的 `sessionTree.setLabel` Remote 完成。

## 浏览器侧依赖

`sessionTree` Remote 命名空间由同组的树面板插件挂载（本包在
`dsh.client.inject` 里声明它，因此其模块先加载）。未安装树面板时时间线以
只读方式呈现并明确说明，而不是报错。

所有用户可见文案都在本包自己的 `locale/` 命名空间（`sessionTimeline`），
中英双语。
