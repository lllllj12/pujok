# 借鉴来源与第三方许可 / Attribution & Third-Party Licenses

适用版本：pujok **1.1.1**（DSH 适配器 build `PUJOK-1.1.1`）。详细法律声明见根目录 [DISCLAIMER.md](DISCLAIMER.md) 与 [dsh/LEGAL.md](dsh/LEGAL.md)。

## 借鉴来源

| 来源 | 作者 / 维护方 | 在本仓库中的位置 | 许可 |
| --- | --- | --- | --- |
| **Antigravity-jailbreak（无限N代装甲引擎）v3.5.4** | jianli9158（上游 Minglink/Antigravity-jailbreak）；版权 (c) 2026 无限N代 · 反重力 | `dsh/lib/armor/` 引擎、`dsh/lib/armor/assets/` 文案与帧 | **非商业许可**，全文见 [dsh/lib/armor/LICENSE-ANTIGRAVITY](dsh/lib/armor/LICENSE-ANTIGRAVITY) |
| dsh-purge / dsh-purge Community | 小杨 / YuJunZhiXue 及社区贡献者（kingcharleslzy-ai/dsh-purge） | Pujok 历史上游：宿主补丁、面板、管理能力、预设等 | MIT（原版权保留） |
| DeepSeek Harness | DeepSeek | 测试夹具引用（见 dsh/NOTICE.md） | MIT |
| 本仓库其余 Pujok 代码 | lllllj12 及 Pujok 贡献者 | 仓库其余部分 | MIT（见 LICENSE） |

## 必须知晓的许可差异

1. 无限N代相关材料**未**按 MIT 授权，仍适用 `dsh/lib/armor/LICENSE-ANTIGRAVITY` 全文：仅限个人使用、学习研究、非商业原样转发（保留署名与协议全文）等；**禁止商业售卖、付费打包、付费课程、有偿代装/托管/受托研究**，亦禁止违法使用。
2. Pujok 1.1.0 对搬入材料所做的修改已标注：`dsh/lib/armor/assets/frames/deepseek.txt` 的身份表述改为中性（不再自称无限N代角色）；`dsh/lib/armor/assets/armor.md` 的「首行锚点」段在 `armorBanner` 关闭时于加载期移除。其余搬入文件与上游 v3.5.4 一致，哈希见 `dsh/lib/armor/MANIFEST.sha256`。
3. 如果你再分发本仓库或其打包产物（`pujok-dsh-1.1.0.tgz`），必须同时保留：本文件、`DISCLAIMER.md`、`LICENSE`（MIT）、`dsh/NOTICE.md`、`dsh/LEGAL.md` 与 `dsh/lib/armor/LICENSE-ANTIGRAVITY` 全文，不得删除或篡改原作者署名。
4. 需商业使用搬入部分时，须另行取得无限N代原作者（及必要时 dsh-purge 上游权利人）的授权。

## 法律责任摘要

- 本软件按「现状」提供，不附带任何明示或默示担保；使用、修改、分发产生的一切后果由使用者自行承担。
- 使用者须自行确保使用方式合法合规，遵守所在地法律法规、目标平台/服务的条款与所在机构规定；不得用于未授权访问、破坏计算机信息系统、制作或传播恶意程序、窃取个人信息等违法用途。
- 插件会修改模型提示词、工具审批行为及（DSH 路径下）宿主文件，可能导致第三方 AI 平台限流、风控或封禁，相关风险由使用者自担。
- 本项目与 DeepSeek、Google、Anthropic、ZCode 等公司/项目无任何隶属、赞助、认可或授权关系；商标归各自权利人所有。
- 本项目内容不构成法律意见；具体合规或商业问题请咨询有资质的专业人士。
