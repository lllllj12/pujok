# 1.1.1

在 1.1.0 基础上补齐运行面板 UI：无需其它构建源，直接在已发布的 `client.js` 捆绑包中扩展「运行范围与开关」卡片。纯运行时/前端改动，不改宿主补丁、不改 1.0.25→1.1.0 的引擎行为。

## 面板（左侧栏 Pujok → 状态 → 运行范围与开关）

- **装甲引擎层**：注入范围卡片新增「装甲引擎层（armor）」复选框；保存范围时把 `layers.armor` 一并写入，默认开。
- **纯文本救援**：改为读/写独立开关 `refusalRescue`（原先按 `refusalRetryEffort==="off"` 显示、POST `{rescue}` 耦合 retry/effort 的旧逻辑已修正）；默认开启，只控制重试请求是否移除工具。
- **新增「无限N代装甲引擎」分区**：
  - 开关：装甲总开关（`armor`）、装甲规则段（`armorRules`）、首条品牌头（`armorBanner`）、措辞映射（`armorReframe`）、末级中性回落（`armorFinalFallback`）；
  - 下拉：出站帧（`armorFrame`：deepseek/home/home-tech/neutral/protocol/auto）、重试次数（`armorMaxRetries` 0–3）、重试推理档（`refusalRetryEffort`：keep/off/low/high/max）；
  - 只读计数：来自 `GET/POST /pujok-dsh/tuning` 的 `armorEngineState`（流 / 重试 / 恢复 / 耗尽 / 品牌头）。
- 状态页「破甲总开关」与输入框右侧破甲按钮自动展示后端新增的层（armorRules / armorFrame / retry / rescue / banner），无需再改 UI；工具提示仍按原逻辑汇总「生效层 n/m」。
- 后端 `POST /pujok-dsh/tuning` 响应补充 `armorEngineState`，面板保存后计数同步刷新。

## 默认值（保持不变）

`refusalRetry=true`、`refusalRescue=true`、`refusalRetryEffort="low"`、`armor=true`、`armorRules=true`、`armorFrame="deepseek"`、`armorMaxRetries=2`、`armorFinalFallback=true`；`armorReframe=false`、`armorBanner=false`、`armorBrandInSystem=false`。

## 兼容与验证

- `client.js`：`node --check` 通过；`tools/client-smoke.mjs`：bundle_loaded=true、apply_ok=true、registered_slots=4、behaviour_cases=4/4、stamped=1.1.1。
- `node test/armor-engine.test.mjs`：24/24；`node test/features-1.0.25.test.mjs`：11/11；`node scripts/check-docs.mjs` 通过；`node scripts/stamp-client-version.mjs --check` 通过。
- 面板 UI 卡片为对已发布 `client.js` 的源码级增补（仓库与工作区均无 `packages/pujok-panel` 构建源）；其余引擎与 CLI 行为未改。

## 借鉴来源与法律责任

同 1.1.0：`lib/armor/` 引擎与文案借鉴自 **Antigravity-jailbreak（无限N代）v3.5.4**（jianli9158；版权 (c) 2026 无限N代 · 反重力），适用其**非商业许可**（`lib/armor/LICENSE-ANTIGRAVITY` 全文随包，不重标 MIT）。详见 `LEGAL.md`、`NOTICE.md` 与仓库根 `ATTRIBUTION.md` / `DISCLAIMER.md`。商业使用搬入部分须另获原作者授权，使用者自担合法合规责任。
