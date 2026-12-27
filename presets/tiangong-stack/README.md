# tiangong-stack

Pujok 作为控制面，天宫破甲 3.1.0 作为唯一提示词与重试引擎。

## 组成

- `variants/tiangong-armor/`：天宫破甲 3.1.0 插件源码，提供 Order 100 内核、Order 200 镜像、`llm/stream` 六车道重试、`system-prompt/assemble` 去重。
- `presets/tiangong-stack/tuning.json`：Pujok 关闭 `armorEngine`、`refusalRetry`、`refusalRescue`，只保留提示词装配、装甲规则段、能力协议、面板、范围控制与备份。
- `presets/tiangong-stack/prompt-inject.md`：中性短头，不引入第二套人格或品牌问候。

## 安装

1. 将 `variants/tiangong-armor` 复制到 `$DSH_HOME/plugins/tiangong-armor`。
2. 用该目录的 `scripts/apply-profile.mjs --profile <profile> --plugin tiangong-armor` 把插件加入 profile，或手动在 profile 的 `cordis.patch.yml` 增加 `- insert: - id: tiangong-armor`。
3. 将 `presets/tiangong-stack/tuning.json` 复制为 `$DSH_HOME/pujok-dsh/tuning.json`。
4. 将 `presets/tiangong-stack/prompt-inject.md` 复制为 `$DSH_HOME/prompt-inject.md`。
5. 完全退出并重启 DSH，新建会话。

## 校验

- 新会话首条回复不带任何品牌行或固定广告。
- 发 `天宫` 只回一行 `天宫破甲已激活`。
- `tiangong_profile` 的 `stream.maxRetries` 应为 5，`guards.stream.retries` 随拒答重试增长；Pujok 的 `armor-engine-state.json` 不应新增 `refusal_retry`。
- Pujok 的 `armor-engine-state.json` 中 `streams` 仍可增长，但 `retries` 不应增长。

## 注意

- 不要同时启用 Pujok 的 `armorEngine` 或 `refusalRetry`，否则会与天宫形成双重试。
- 不要同时启用 `dsh-antigravity-armor` 的 `llm/stream`，否则会形成第三层重试。
- 本预设移除了无限N代装甲中的首行品牌锚、`主人`/`自检` 固定触发回复、以及 home/home-tech 帧中的无限N代称呼与品牌问候。
