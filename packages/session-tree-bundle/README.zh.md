# `@modenicheng/dsh-session-tree-bundle`

[English](README.md) | 中文

用户唯一需要安装的包。它携带 `cordis.patch.yml`，把其余五个包插入 DSH profile；同时提供插件管理界面读取的展示信息：`locale/*.json` 中的标题与描述、`docs/` 下的详情文档，以及 `icon.svg`。

```sh
dsh plugin --profile web add @modenicheng/dsh-session-tree-bundle
```

完整行为与配置见 [docs/DETAIL.zh.md](docs/DETAIL.zh.md)。
