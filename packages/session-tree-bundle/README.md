# `@modenicheng/dsh-session-tree-bundle`

English | [中文](README.zh.md)

The only package a user installs. It carries `cordis.patch.yml`, which inserts
the other five packages into a DSH profile, plus the display metadata the Plugin
Manager reads: the title and description in `locale/*.json`, the detail document
under `docs/`, and `icon.svg`.

```sh
dsh plugin --profile web add @modenicheng/dsh-session-tree-bundle
```

Full behavior and configuration: [docs/DETAIL.md](docs/DETAIL.md).
