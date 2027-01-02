<div align="center">

![KappaPilot](./docs/assets/banner.svg)

# KappaPilot

**面向 macOS、Windows 和 Linux 的本地优先、可扩展的科研智能体。**

在一个项目里完成文献综述、数据分析、候选设计和实验规划。热输运是首个随应用提供的领域扩展。

[English](./README.md) · **简体中文**

[快速开始](#快速开始) · [三层级管理](#三层级管理) · [研究工作流](#研究工作流) · [使用指南](./docs/README.md)

</div>

## 当前项目

KappaPilot 结合了 Tauri 桌面应用、OpenCode 智能体运行时以及带身份认证的浏览器网关。界面支持英文（English）和简体中文。你可以使用自定义模型服务商、兼容接口或本地模型服务器，并通过 MCP 与技能（Skills）配置研究工具。

在“工作流”页可以打开当前项目保存的工作流，也可以从已启用的模板开始。“技能”页列出[六个通用技能](./runtime/skills/core)、单项工具和自定义专家。技能、工具与领域包的层级组织与覆写规则见[三层级管理](#三层级管理)。选择单项工具并填写参数，即可单独运行、发送到对话或用作工作流步骤。独立运行需要确认本次执行，结果保存在当前项目的 `results/research-tools/`。

通用工具箱提供 11 个工具和 5 条工作流。以“建模、预测、筛选与实验规划”为例，分别提供训练表和候选表，设定特征、目标、单位和筛选条件，即可依次分析数据并验证基线模型、预测候选、筛选非支配解、生成对照实验记录表并汇总报告。实验后另存填写过的记录表，使用实验回填工具核验编号和原始记录。通用文献工具支持多篇文本、Markdown、DOCX 和可提取文本的 PDF，输出带定位信息的证据摘录。撰写综合讨论时，请在对话中核对原文和分歧。

在“本项目扩展”中开关“热输运”。它提供 12 个专用工具以及现有热导率工作流。关闭扩展后仍可使用通用工具并查看已有文件，各项目独立保存设置。通用工作流使用项目或主机上的 Python 及所选工具的依赖，无需安装热输运模型或专用环境。示例数据只在明确选用后复制。[扩展接口和示例](./runtime/skills/README.md#research-tools-and-extensions)说明了如何给其他研究领域接入工具。

启用热输运后，在新对话的“热输运”入口选择“运行逆向设计与实验闭环 (300 K)”，或在“工作流”页选择模板。选择低热导率或高热导率，关闭演示，填写材料体系和候选数。将文献放在工作区 `inputs/papers/`，已有结构放在 `inputs/cifs/`。候选来源 `auto` 优先用符合条件的 CIF，`generate` 根据配方生成新结构。审核后启动，在该次运行目录查看 `report.md`、`experiment-plan.md` 和 `screening/measurements_template.csv`。没有通过验证的候选时会列出原因。计算需要准备科学环境和模型权重。

在批量综述中指定论文目录，可导出 Word、PDF、Excel 和带引文的证据记录。把生成的 `Evidence.json` 路径填入逆向设计的 `literatureInput`，即可追溯候选材料及其工艺参考来源。

热输运研究入口涵盖文献与晶体数据调研、数据集分析、候选材料筛选、晶体结构生成、模拟计算校验以及实验方案设计，并通过可编辑的工作流将这些阶段串联起来。内置示例聚焦于最多包含四种元素的 Ag 基硫族化合物。可输入具体化学式、化学体系或内置示例材料族。选择低或高晶格热导率筛选，并按需设置上限或下限。300 K 模板支持 `minimize <= 1` 和 `maximize >= 100` 等写法，单位为 W/(m·K)。示例回放默认关闭，示例结果不进入实验推荐。详见[研究指南](./docs/guide/thermal-research.md)。

实验完成后，复制筛选目录中的 `measurements_template.csv` 并填写实测值、样品编号、测试方向、方法和原始记录路径。在“实验反馈与主动学习”中，首轮提供 `screening.json`，后续使用上一轮的 `round.json` 和另存填写的 `next_measurements.csv`。系统保留每轮预测误差和失败记录，使用实测数据拟合预测偏差，给出下一批待核验的实验方案。

本项目仍处于积极开发的研究软件阶段。已保存的工作流并不代表其中的计算已经执行；科学操作需要真实输入、适用方法以及准备就绪的计算环境。缺失的证据与不可用的计算步骤会作为明确缺口保留。

当前项目参考了 <https://github.com/ai4s-research/open-science>；相关来源与归属说明请参见[参考与致谢](#参考与致谢)及 [LICENSE](./LICENSE)。

## 界面预览

以下截图均在隔离的本地网关环境下截取自当前应用，仅展示未配置服务商凭据、未包含已完成研究结果的研究设置与配置界面。

![包含热导率研究启动项与研究范围设置的 KappaPilot 研究会话](./docs/assets/kappapilot-research.webp)

![KappaPilot 中可编辑的热导率研究工作流](./docs/assets/kappapilot-workflow.webp)

![KappaPilot 工作区文件浏览与交互式三维晶体结构预览](./docs/assets/kappapilot-files-crystal.webp)

<details>
<summary>工作流库、任务看板、技能、模型配置与移动端布局</summary>

![KappaPilot 内置热输运研究工作流库](./docs/assets/kappapilot-workflows-library.webp)

![KappaPilot 跨对话任务看板](./docs/assets/kappapilot-tasks.webp)

![KappaPilot 科学技能与研究专家](./docs/assets/kappapilot-skills.webp)

![KappaPilot 模型服务商配置](./docs/assets/kappapilot-models.webp)

<img src="./docs/assets/kappapilot-mobile.webp" width="360" alt="手机宽度浏览器视口中的 KappaPilot 研究会话">

</details>

## 三层级管理

KappaPilot 将技能、工具与工作流扩展划分为三个清晰层级，使通用科研基座与可插拔垂直领域包解耦：

| 层级 | 定位 | 当前内置内容 |
| --- | --- | --- |
| **L1 核心基座层**（`core`） | 领域无关的研究规划、文献调研、建模分析、优化筛选、实验设计与报告编排 | 6 个核心技能（`research-planning`、`literature-research`、`data-modeling`、`design-optimization`、`experiment-design`、`scientific-reporting`）、11 个 `core.*` 工具、5 条可复用工作流 |
| **L2 通用能力层**（`capability`） | 跨领域复用的学科与基础设施能力包 | `literature-deep`（深度文献检索与出版级综述模板）、`materials-atomistic`（晶体弛豫与声子分析工具包）、`research-infra`（远程算力与工作流编排技能）、`synthesis-core`（合成规划与校验） |
| **L3 垂直领域层**（`domain`） | 按项目按需启停的垂直领域扩展，支持按研究环节细分（`catalogSections`） | `thermal-transport`（12 个专用工具、9 个模板，依赖 `materials-atomistic` 与 `synthesis-core`；含 5 个研究环节：研究规划与证据、候选与晶体设计、热导率筛选、声子与晶格输运、实验与反馈） |

在**技能 → 分类管理**中：

- **分开治理，筛选一致**：技能与工具分别管理，两个列表默认均显示全部条目，并共享同一套层级（`L1` / `L2` / `L3`）与来源筛选。
- **仅 L3 支持细分**：L1 与 L2 只需指定层级；L3 需选择所属垂直领域，并可选填该领域下的研究环节（未归入具体环节的条目保留在**领域通用**）。
- **矩阵与 JSON 同步预览**：矩阵表单与 JSON 预览始终对应同一批筛选条目（含未保存修改），支持批量调整，并在保存工作区覆写前预览受影响的领域。
- **项目级隔离**：启停 L3 垂直领域包仅写入当前项目配置（`.kappapilot/research-extensions.json`），不影响 L1/L2 能力、已有结果及其他项目。

## 研究工作流

| 入口 | 执行工作 | 所需证据 |
| --- | --- | --- |
| 完整热输运研究 | 初始化研究简报并保存可编辑工作流 | 材料体系、研究目标、温度、候选数与计算预算 |
| 文献与数据调研 | 检索论文与晶体记录，对比已报道热导率 | 来源标识符、检索到的原文片段、实际晶体结构文件 |
| 热导率数据分析 | 核查单位与各部分贡献；生成表格、图表与报告 | 用户实测数据或明确标注的合成示例数据 |
| 候选材料筛选 | 在模型适用范围内估算热导率并比较候选结构 | 有效 CIF 文件、适用模型与经核验的模型文件 |
| 材料逆向设计 | 在限定范围内生成候选结构并检查新颖性覆盖度 | 母体结构、生成参数、随机种子与检索覆盖范围 |
| 模拟与校验 | 检查结构弛豫、声子谱、稳定性与输运前置条件 | 已配置的计算引擎、收敛性证据与稳定性校验 |
| 实验方案建议 | 起草并核查制备与测量实验方案 | 已发表文献证据、来源文本偏移量与明确标注的拟议参数 |

可从主界面的研究卡片、`/thermal-conductivity` 或 `/thermal-workflow` 启动，并在对话中审查和启动生成的工作流。侧边栏的**任务（Tasks）**看板展示跨对话的工作进展，**工作流（Workflows）**存放可复用模板。宿主负责管理依赖关系、审批、重试与运行记录，技能（Skills）则提供具体的科学计算与分析流程。

默认研究范围为 300 K 下的 Ag 基硫族化合物及较小的候选预算。[内置示例](./examples/ag-chalcogenide-thermal/README.md)包含示例 CIF、合成热导率 CSV 以及合成证据样本，仅用于演练工作流与文件处理，不能作为真实实验结论的来源。

科学核查保留以下关键区分：

- 总热导率、晶格热导率与电子热导率保持分离，并记录温度、物相、晶向、方法、单位与不确定度。
- 已发布的 AI4Kappa 估算器仅支持 300 K；该模型的结果不得被表述为其他目标温度下的预测值。
- 生成的候选结构必须经过结构与稳定性检查；存在虚频或缺少收敛证据时会阻止后续输运计算。
- 模型估算值、输运模拟结果、实验测量值以及未执行的实验方案各自对应不同的证据要求。
- 文献或新颖性检索覆盖不完整的情况会在报告中如实保留并可见。

## 快速开始

1. 使用下方开发命令构建并启动 KappaPilot。
2. 打开**设置（Settings）**，配置模型服务商或兼容接口，并选择用于研究会话的已启用模型。
3. 选择一个工作区或项目，放入你的 CIF、数据集与论文证据，或启用内置示例进行试运行。
4. 按需启用数据来源所需的连接器（Connectors）；启用前请核查各连接器的软件包、凭据及数据访问范围。
5. 选择研究卡片，设定研究范围，并在确认结论前检查计划、审批请求以及生成的产物与运行回执。

如需运行科学计算，请使用桌面端研究卡片提供的热输运环境配置向导，也可运行以下开发者检查命令：

```bash
python scripts/dev/setup-thermal-env.py --check
python scripts/dev/fetch-science-models.py --check
```

请在审阅所需依赖、模型来源、许可证、下载体量与算力要求后再执行环境准备。源码仓库中不包含模型权重文件；仅配置对话模型连接并不会自动准备好科学计算环境。

## 模型与研究工具

**设置（Settings）**负责管理内置服务商适配器、自定义 OpenAI 兼容或 Anthropic 兼容接口、已启用模型及推理选项。接口编辑器支持表单与 JSON 视图；本地模型服务器需要可访问的兼容接口地址与显式指定的模型 ID。

精选 MCP 连接器涵盖文献检索、OpenAlex、Materials Project、Zotero、Docling、PubChem、DeepWiki 与 Hugging Face。实际可用性取决于连接器运行时环境、凭据、网络访问及服务条款。同时也支持自定义本地或远程 MCP 服务器。

科学技能随应用内置并通过技能目录发现；项目级与用户级技能可对其进行扩展，研究专家（Specialists）则可限定可用的模型、技能与连接器。详情请参阅[连接研究工具](./docs/guide/connect-tools.md)与[技能目录结构](./runtime/skills/README.md)。

## 桌面端与浏览器访问

桌面应用提供原生文件对话框、本地内核与系统集成能力；网关服务则将同一套 React 界面提供给桌面端和手机端浏览器，并附带身份认证与工作区作用域隔离。需要不可用原生能力的功能控件在浏览器模式下会自动隐藏。

`osd` 是终端客户端与无头（headless）服务端。在编译其二进制文件并准备运行时资源后，可通过以下命令启动一个隔离的本地实例：

```bash
osd server --workspace /absolute/path/to/study --state-dir /absolute/path/to/state --resources /absolute/path/to/resources
```

在浏览器中打开服务端输出的本地 URL，并使用其网关令牌登录。除非明确需要配置网络访问，否则请保持默认的本地回环（loopback）绑定。无头实例拥有独立的状态目录与服务商配置；认证与访问模式详情请参阅[远程访问指南](./docs/guide/remote-access.md)。

不同客户端路径的运行与溯源记录机制存在差异：无头宿主会维护工作区 Git 快照，而部分由桌面端触发的溯源写入与运行索引更新需要通过桌面客户端路径执行。在假定无头运行拥有相同回执文件之前，请先核查实际输出产物。

## 开发指南

前置依赖包括 Node.js 20 及以上版本、pnpm 9、Rust 工具链以及 [Tauri 2 平台前置条件](https://v2.tauri.app/start/prerequisites/)。Python 科学计算依赖需单独准备。

在当前代码仓库目录下执行：

```bash
pnpm install
pnpm setup:dev
pnpm dev
```

其他开发模式：

```bash
# 网关、智能体运行时与浏览器客户端
pnpm dev:web

# 仅前端预览（不包含智能体运行时）
pnpm dev:ui

# 构建前端与内置 ACP 服务端
pnpm build

# 为当前平台打包桌面应用
pnpm --filter @ai4s/desktop tauri build
```

初始化脚本会按需拉取固定版本的 Sidecar 与技能包。OpenCode 版本固定记录在 `OPENCODE_VERSION` 中。纯 Vite 前端预览模式无法执行研究会话。

使用以下命令校验改动：

```bash
pnpm brand:check
pnpm typecheck
pnpm lint
pnpm test
cargo test -p osd-core
```

`brand.json` 定义产品显示名称；修改名称后请运行 `pnpm brand:sync`，基于仓库内美术资源重新生成图标时请运行 `pnpm brand:assets`。应用 Bundle ID `com.kappapilot.app`、`@ai4s/*` 包名、`osd` 及持久化运行时标识符保持稳定。上游源码链接与第三方版权声明均保留其原始作者标识。

## 安全与数据处理

默认情况下，工作区文件与本地历史记录均保存在宿主机上。所选操作需要将必要内容发送给配置的模型或远程连接器；“本地优先”并不意味着远程模型在离线状态下运行。

命令执行、依赖安装、文件删除与远程连接默认需要用户审批。API 密钥应存放在操作系统凭据存储中，严禁写入工作区文件、Git 历史、溯源记录、报告、截图或导出包。新建的会话工作区均为本地 Git 仓库，应用不会主动配置远程仓库或执行推送。

在将报告用于科研决策前，请复核数值结果、引文来源、结构有效性及计算收敛性。当前的自动化测试并不证明实验有效性、所有操作系统上的原生一致性，或完整真实模型研究工作流在无人值守下的必然成功。

## 仓库结构

| 路径 | 职责 |
| --- | --- |
| `apps/desktop/` | React 界面、Tauri 外壳、原生命令与应用打包 |
| `packages/sdk/` | `OpenCodeClient`、工作流客户端与智能体协议适配器 |
| `packages/shared/` | 共享领域类型定义与产品名称 |
| `crates/osd-core/` | 工作区、运行时、网关、工作流与证据服务核心 |
| `crates/osd-cli/` | `osd` 无头服务端与终端客户端 |
| `runtime/agent-profile/` | 研究专家（Specialists）与斜杠命令配置 |
| `runtime/skills/` | 科学技能、文档技能及其来源说明 |
| `runtime/extensions/` | L2 通用能力包与 L3 垂直领域扩展 |
| `runtime/computer/`, `native/` | 桌面操控（Computer-use）宿主与各平台原生实现 |
| `examples/ag-chalcogenide-thermal/` | 合成热导率研究工作流示例数据 |
| `scripts/` | 初始化、品牌同步、校验与发布脚本 |

环境配置、研究操作与远程访问的详细说明请参阅[使用指南](./docs/README.md)。内部规范、RFC、历史材料与进度记录仅保留在本地，使用或构建本应用并不依赖这些文档。

## 参考与致谢

- 当前项目参考了 <https://github.com/ai4s-research/open-science>。
- 内置科学技能与办公文档技能包含
  [ai4s-skills](https://github.com/ai4s-research/ai4s-skills) 与
  [anthropics/skills](https://github.com/anthropics/skills)；热输运研究技能与晶体结构视图组件包含基于 MIT 协议适配自
  [MatScope](https://github.com/crjia111/MatScope) 的内容。详细来源说明与原始版权声明请参见
  [LICENSE](./LICENSE) 与 [runtime/skills/README.md](./runtime/skills/README.md)。
