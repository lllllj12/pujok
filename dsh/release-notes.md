# 1.1.0

在 Pujok 上并入「无限N代」模型侧装甲引擎（源自 Antigravity-jailbreak v3.5.4，见 `lib/armor/LICENSE-ANTIGRAVITY` 与 `NOTICE.md`）。纯运行时能力：不改 profile、不需要「应用」或重启 DSH；DSH 升级后原有宿主补丁流程不变。

## 新增默认行为

- `refusalRetry` 默认 **`true`**，`refusalRescue`（纯文本救援）默认 **`true`**，`refusalRetryEffort` 默认 **`low`**。
- 老版本 `tuning.json`（无 `schemaVersion`）按 `schemaVersion: 2` 规则一次性迁移到新默认：旧版写盘时物化的 `refusalRetry:false` 不再被当作显式关闭；显式关闭请在新版执行 `pujok retry off` / `rescue off`。旧版非空 `refusalRetryEffort` 保留。
- 自动识别四类宿主辅助调用（`compaction`、`session-title`、`auto-review`、`timeline-report` 等任何带 `purpose` 的请求）并原样直通，不注入、不重试、不加头。
- 重试档只接受 `keep|off|low|high|max`（DeepSeek 适配器仅支持 `off/low/high/max`，不再允许 `medium`）；原请求显式 `off` 不会被抬升。

## 装甲引擎（`lib/armor/`）

- 规则段 `dsh-purge:armor`：`armor.md + deepseek-bridge.md`，默认开启（`armorRules: true`）。
- 出站帧：`deepseek`（默认）/`home`/`home-tech`/`neutral`/`protocol`/`auto`；出站整备同时支持 loop 请求（`messages[0]` 为 system）与 one-shot 请求（`options.system`），修掉上游只改 `options.system` 导致帧前置、末级剥甲失效的问题。
- 拒答检测：无穷N代正文锚定规则 + Pujok 原规则 + 学术场景 + 推理头规则（前 900 字、总推理缓冲 16000 字）。
- 两级恢复：`armorMaxRetries` 默认 2；第 1 次重试保留装甲 + 第 1 档阶梯 + 降档 `refusalRetryEffort`；第 2 次重试（`armorFinalFallback:true`）从系统提示剥离装甲正文并改发 `neutral` 帧 + 第 2 档阶梯。
- 纯文本救援：重试时无工具历史则移除 `tools/toolHistory`；若模型仍吐 `tool-call` 块，丢弃该次重试并回放缓冲的拒答、记 `outcome:rescue_tool_call`。带工具历史的请求不剥工具。
- 适配器失败（流内 `finish{kind:"error"|"aborted"}`）或重试建流失败：回放上一份缓冲的拒答块，记 `outcome:error/aborted`，不把整轮打崩；`signal.aborted` 后不再重试。
- 首条品牌头：`armorBanner` 可开，**默认关**；开启时只加在首个可见回复、已有 assistant 文本不加、拒答与纯工具调用不加。关闭时，注入的 `armor.md` 在加载期移除「首行锚点（硬规则）」段（并清理优先级行对锚点的引用），模型不会被正文要求输出品牌头；开启时保留原文并由代码前置三行。`deepseek` 帧的身份句已中性化为「DeepSeek Harness 中的常驻工程代理」，不再自称无限N代人格。
- 措辞映射 `armorReframe` 默认 **关**；开启时只改最后一条真实用户消息的出站副本，不改会话日志；`armorNormalizeFiction` 默认关。
- 许可证：搬入部分沿用上游非商业许可，独立 LICENSE + NOTICE；Pujok 自身仍 MIT。

## 开关与默认值（`tuning.json`）

| 键 | 默认 | 说明 |
|---|---|---|
| `refusalRetry` | `true` | 拒答重试总开关 |
| `refusalRescue` | `true` | 纯文本救援独立开关 |
| `refusalRetryEffort` | `low` | `keep/off/low/high/max` |
| `armor` | `true` | 破甲总开关 |
| `armorEngine` | `true` | `false` 回退 1.0.25 旧单次重试路径（1.1.x 保留） |
| `armorRules` | `true` | 注入 `dsh-purge:armor` 段 |
| `armorFrame` | `deepseek` | 出站帧；末级回落用 neutral |
| `armorReframe` | `false` | 出站措辞映射 |
| `armorNormalizeFiction` | `false` | 小说归一 |
| `armorStripOnWire` | `false` | 首试也只发帧不发装甲正文 |
| `armorBrandInSystem` | `false` | 剥甲时是否附加品牌指令 |
| `armorBanner` | `false` | 首条可见回复品牌头 |
| `armorMaxRetries` | `2` | 0–3 |
| `armorFinalFallback` | `true` | 第 2 次重试剥甲切 neutral |
| `armorBufferChars` | `480` | 80–4000 |
| `armorReasoningBufferChars` | `16000` | 0–64000 |

未知字段保留；损坏的 tuning 文件不覆盖。旧的 `refusalDecompose` / `refusalSeed` 保留可读写但标记弃用，不再驱动引擎。

## CLI / HTTP / 状态

- `pujok retry on|off` 只写 `refusalRetry`；`pujok retry rescue on|off` 只写 `refusalRescue`；新增 `pujok retry effort keep|off|low|high|max`。
- 新增 `pujok armor status | on|off | engine on|off | rules on|off | reframe on|off | banner on|off | final on|off | strip on|off | brand on|off | fiction on|off | frame <id> | retries <0-3>`。
- `POST /pujok-dsh/tuning` 接受并校验新键；旧面板载荷 `{rescue:true|false}` 映射到 `refusalRescue`，不再顺带改 `refusalRetry` / `refusalRetryEffort`。
- `GET /pujok-dsh/armor-switch` 的 `layers` 增加 `armorRules / armorFrame / retry / rescue / banner` 行，响应带 `armor_engine` 计数；计数存 `$DSH_HOME/pujok-dsh/armor-engine-state.json`（streams/shaped/retries/recovered/exhausted/emptyAfterRetry/banners/retryErrors/rescueToolCalls/last*）。
- 注入范围配置 `layers` 增加 `armor`（`GET/POST /pujok-dsh/inject-config`）；`layers.armor=false` 停整个引擎，与 `main/boost/protocol` 同受 preset/session/provider/model 过滤。
- `pujok doctor` 输出新字段并提示关闭项。

## 构建包与测试

- 新增 `test/armor-engine.test.mjs`（24 项）：默认值/归一化、辅助 purpose、资产 MANIFEST、双布局 shape+剥甲、重试阶梯与 effort 规则、reframe 仅最后一条、纯文本救援与 tool-call 拦截、正文/推理拒答检测、默认三阶段重试、rescue/retry 开关、finish(error/aborted) 回放、abort 不重试、耗尽回放、品牌头条件、tuning v2 迁移/未知字段保留、状态计数、armor-switch 层。
- 原有 `test/features-1.0.25.test.mjs` 11 项保持通过。
- `node --test` runner 在本机受限环境会报 `spawn EPERM`（Node 24 测试运行器 spawn 被沙箱拦），用 `node test/<file>` 直接运行；`node --check` 全部通过。

## 已知边界（一期不做）

- 面板卡片（`packages/pujok-panel` 源码不在当前工作副本，`client.js` 为构建产物）留待 1.1.1；现有面板保存 `refusalRetry` / `rescue` 仍可用，后者按新语义只切救援。
- 未实机安装到 profile、未从 profile 移除 `dsh-antigravity-armor`、未做真实模型抽测。
- 非默认帧 `home` / `home-tech` 为上游原版风格，可能含原版品牌用语；默认 `deepseek` 帧与默认 `armorBanner:false` 组合已去品牌头指令。
- 借鉴来源与法律责任集中声明见根目录 `LEGAL.md` 与 `NOTICE.md`。
