# Trading Journal（交易复盘日志）

把图表截图贴进一张复盘页，在上面画出你当时的判断，给任意一个标注打上你自己定义的标签。之后按任意标签组合把它找回来——同一张复盘只存一份，却能出现在任意多个分类里，不用再复制粘贴。

![打开一条复盘](docs/images/01-review.png)

> 截图都来自应用本身，里面的「形态 / 品种 / 心态 / 盈亏 / R 倍数」是演示词汇——分组、标签、结果维度全部由你自己建立。

## 目录

[选数据文件夹](#选数据文件夹) · [贴图](#贴图) · [画标注](#画标注) · [打标签和记结果](#打标签和记结果) · [日期和整页标签](#日期和整页标签) · [按分组浏览](#按分组浏览) · [搜索文字](#搜索文字) · [组合查询](#组合查询) · [看统计](#看统计) · [管词表](#管词表) · [AI 只读研究](#ai-只读研究可选) · [快捷键](#快捷键) · [安装](#安装) · [开发](#开发)

---

## 选数据文件夹

首次启动会让你选一个文件夹存复盘数据，里面只有 `app.sqlite` 和 `images/`。全本地、无账号、无联网要求；放进 OneDrive 之类的同步盘就能跨设备用。

随时可在 **Home → App settings → General** 查看、更换或打开这个文件夹。（云同步时别在两台机器上同时打开同一份数据。）

## 贴图

**Home → New** 建一张空白复盘页，然后 **Ctrl+V** 或把图片拖进窗口。没有打开任何复盘时直接 Ctrl+V，会自动新建一条并把图放进去。

一张复盘页是一张白纸，截图是纸上可移动、缩放、叠放的图片对象——1 小时、15 分钟、5 分钟三张图可以并排放在同一页上对照。页面顶部有标题带，双击即可写标题。

编辑即保存，左栏缩略图随之刷新；**Ctrl+S** 只是立即存一下。

## 画标注

切到 **Draw** 页：

- **矩形 / 线 / 箭头 / 水平线 / 自由手绘** —— 圈入场、画趋势线与通道、标关键位；
- **MM（量度目标）** —— 三条等距水平线（基准 / 量度 / 投影），拖端点即可量出目标位；按住 **Ctrl** 拖端点时高度不变、只把线横向拉长，量好后可以这样延伸；
- **文本框** —— 写下当时的想法；
- 颜色、线宽、虚实、填充、透明度、字号都在同一条 Ribbon 上；`Ctrl+Z / Ctrl+Y` 撤销重做。

顺手的地方：线和箭头按**沿线容差带**选中（不是包围盒），端点手柄可点区域更大；按住 **Ctrl** 拖动吸附到水平 / 垂直 / 45°，画的时候和后来改端点时都生效。

**K 线磁铁**：按住 **Alt** 画线或拖端点，靠近蜡烛时会出现一个小圆点，端点吸到它的最高 / 最低点或实体上下沿（影线端点优先）；松开 Alt 就恢复自由。线、箭头、MM 吸两个方向，水平线吸高度，矩形吸上下边，文本框不吸。蜡烛颜色默认自动识别；黑白 / 灰色主题或识别不准时，在 **Home → Settings → Appearance → Candle magnet** 用吸管从截图上取阳线、阴线的颜色，会准得多。

- **图层**（Home → Layers）：新建图层、改名、调整顺序，只决定谁盖住谁。
- **图章库**（Draw → Palette）：右侧竖条是全局共用的图章库。切到 **Unlocked** 把画好的标注拖进去存成图章，切回 **Locked** 后从条里往外拖就得到一份副本，常用的那套标注不用重画。
- **搬运与引用**：`Ctrl+C / Ctrl+V` 在复盘之间搬标注；选中文字按 `Ctrl+K` 做成指向另一条复盘或另一个标注的内部链接；右键任意复盘或标注可复制它的固定地址。

## 打标签和记结果

用选择工具点一下入场那个框，顶部出现 **Annotation** 页，分类和结果在这里一次点完：

![给标注打标签和记结果](docs/images/02-annotation.png)

- **标签的形式是 `分组:取值`**，例如 `形态:高二`。任意标注（框、文本框、箭头、手绘）或整张复盘都能打任意分组的标签，想打几个打几个。
- **笔记就是能打标签的文本框**，没有单独的备注字段。
- **结果不是标签**：它是记在标注上的、可选的多维数据，比如 `盈亏`（选择型）和 `R 倍数`（数字型），用来筛选和统计。选择型点一下选中、再点取消；数字型直接填。维度在 **Home → Result** 里定义。

## 日期和整页标签

切到 **Review** 页：左边是这条复盘的**交易日**（可随时改），右边是整页级别的快捷标签——像品种这种整张图都成立的事实打在页上更合适。

`date` 是内置分组，左栏默认按年-月分桶，翻日历一样回看某天做了哪些复盘。

## 按分组浏览

左栏顶部的切换器可以把浏览维度切到任意分组，每个桶带实时数量：

![按分组浏览](docs/images/03-browse.png)

- 同一条复盘会出现在它命中的每一个桶里，库里始终只有一份。
- 点开时，带这个标签的那个元素会**短暂发光**，一眼看出当初标的是哪儿。发光样式和颜色可在 **App settings → Appearance** 里换。
- 画布滚轮滚到上 / 下边界再继续滚，就翻到上 / 下一条复盘。
- 标签取值可以**级联**：把相关取值收进同组的一个文件夹型取值下面（最多三层），文件夹的数量是子树内所有取值的去重合计。

## 搜索文字

按 **Ctrl+F**（或点 Ribbon 右上角的 **Search**），右侧浮出一张搜索卡片，它盖在画布上方、不挤压画布：

- 边输入边出结果，搜索**全部复盘**的标题和文本框（不受左栏当前分组 / 筛选影响）；不区分大小写，按字面匹配，查询里的空格能匹配文字里的换行。
- 结果按复盘分组（缩略图 + 日期 + 标题），每条命中带前后文、命中词高亮，一眼判断是不是你要找的那段。
- 光输入不会翻页；**点一条结果**（或按 `Enter` / `↓` 下一条，`Shift+Enter` / `↑` 上一条）才会切到那张复盘，并让那个文本框**短暂发光**——和按分组浏览时同一种发光。被卡片挡住的文本框发光时，卡片会暂时变透明。
- `Esc` 或右上角 × 关闭；再按 Ctrl+F 回来时上次的搜索词还在并已全选，直接打字即可替换。

## 组合查询

**View → Edit filter…** 搭一个查询，两个维度：**Entry 条件**（整张复盘要满足的标签）和 **Annotation 条件**（同一个标注要同时满足的标签和结果）。

![组合查询](docs/images/04-view.png)

点 **Apply filter**，左栏只剩命中的复盘，顶上挂着当前条件：

![筛选后的左栏](docs/images/05-filtered.png)

**Save as view** 存下来，下次一点就重跑，并且永远返回最新命中的复盘，不是静态快照。

## 看统计

**Stats** 页把圈定的范围换算成数字：

![统计](docs/images/06-stats.png)

- 统计单位是**标注结果样本**，一张复盘里两笔交易就是两个样本；页面顶部写明范围内多少条复盘、多少个样本、记录 / 缺失各多少。
- 数字型给 mean、median 和你自己设定的 `≥ / ≤` 达标率；选择型给每个取值的 count 和占比。**Compare** 一次选一个分组做对比。
- 每个数字都能点 **Review examples** 跳回原图，同一条复盘有多个样本时用 Previous / Next 逐个看，返回时配置和滚动位置都还在。

## 管词表

分组、标签取值、结果维度都由你建立和维护：

![词表管理](docs/images/07-settings.png)

- 就地重命名只改显示名，已经打好的标签不受影响；
- 删除是**归档**（进回收站可恢复），删正在使用的取值会先告诉你有多少条复盘在用；
- 拖动排序；勾了 **Pinned** 的分组出现在 Review / Annotation 页的快捷标签区。

## AI 只读研究（可选）

应用可以在本机开一个**只读的 MCP server**，让 GitHub Copilot 这类 agent 读取当前 journal，帮你做样本研究、盘面核对和逐 bar 复盘。应用本身不内置模型、不要 API key、不保存 AI 的回答。

![AI Access](docs/images/08-ai-access.png)

默认关闭。**Home → App settings → AI**：

1. 点 **Start** 并确认只读授权；
2. 点 **Copy Copilot config**；
3. VS Code 命令面板运行 **MCP: Open User Configuration**，把内容合并到 `servers` 下保存；
4. 运行 **MCP: List Servers** 启动 `trading-journal`，然后在 Copilot Chat 的 Agent 模式里提问。

Agent 可以：按日期 / 标签 / 结果 / 保存的视图检索样本并拿到精确的总体与分母；读取复盘的文字、标签、结果和内部链接；取得带 `A1 / A2…` 标记的视觉证据、标注局部图和原始截图裁剪；导出图片字节与建议文件名；以及围绕入场点**逐 bar 渐进复盘**（对静态截图做未来像素遮罩，一次只揭示一根新 bar）。

**Agent Guide** 里可以写你个人的图表约定（周期布局、颜色含义、入场标记方式、bar 编号口径），agent 做视觉分析前会先读它；**Prompt Library** 是一组可编辑、可启停、可自建的工作流模板。

全部能力**只读**：没有创建 / 修改 / 删除任何数据的工具，没有 SQL，没有文件写入。点 **Stop**、退出应用或换数据文件夹即刻失效；配置泄露可用 **Reset access key** 作废旧配置。

## 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl+N` | 新建复盘 |
| `Ctrl+F` | 搜索全部复盘的标题和文本框 |
| `Ctrl+V` | 贴入截图 / 标注 / 文本（没打开复盘时自动新建一条） |
| `Ctrl+C` | 复制选中的标注 |
| `Ctrl+S` | 立即保存 |
| `Ctrl+Z` / `Ctrl+Y` | 撤销 / 重做 |
| `Ctrl+K` | 把选中的文字做成内部链接 |
| `Ctrl` + 拖动 | 线 / 箭头吸附到水平、垂直、45°；MM 端点保持高度、只横向拉长 |
| `Alt` + 画线 / 拖端点 | 吸附到 K 线的高低点与实体边缘 |
| `Delete` | 删除选中的标注 |
| `Esc` | 关闭最上层弹层 |
| 画布滚轮到边界 | 翻到上 / 下一条复盘 |

## 安装

下载 `TradingJournal-<version>-Setup.exe` 双击安装：按用户安装、不需要管理员权限、可自选目录，卸载时默认保留你的复盘数据。也有免安装版（见下方打包说明）。

升级只会向前迁移数据，迁移前自动备份；被更新版本写过的数据不会被旧版本打开。

---

# 开发

## 技术栈

Electron（main / preload / renderer）+ React + TypeScript，画布用 Fabric.js，持久化用 better-sqlite3，AI 视觉证据用 sharp，IPC 边界用 zod 校验；electron-vite 构建、electron-builder 打包；Vitest 单测 + Playwright/Electron 端到端。

## 环境与启动

需要 Node.js 18+（推荐 20 LTS）与 npm；当前打包目标是 Windows，`npm install` 的 postinstall 会自动为 Electron 重编 better-sqlite3。

```powershell
npm install
npm run dev
```

开发 / 测试可用 `TJ_DATA_DIR` 指定隔离数据目录并跳过首启引导（优先级高于 `config.json`）：

```powershell
$env:TJ_DATA_DIR = "$PWD\.devdata"; npm run dev
```

## 项目结构

```
src/
  main/         主进程：DB 与迁移、IPC handler、entry / 词表 / result / 图层 store、图片入库、AI 只读服务
  preload/      受控的 IPC 桥（白名单）
  renderer/     React UI：画布编辑器、Ribbon、左栏浏览、词表 / 视图 / 统计对话框
  shared/       跨进程共享的领域类型与 IPC 契约
tests/
  unit/         Vitest 纯逻辑单测
  e2e/          Playwright + Electron 端到端测试
  fixtures/     历史版本的真实数据库（迁移回归用）
  integration/  打包产物的 AI 冒烟脚本
specs/          实现切片计划
docs/images/    README 截图
```

模块归属边界是硬约束：**Ingest**、**Entry store**、**Annotation-Tag index**、**Tag & query engine**、**Canvas/annotation layer**、**Render/view layer**。任何读写 Entry / Annotation / Tag / Result / SavedView 状态的代码都要落在其中一个边界里，不能散进 UI。

## 脚本

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 开发模式（热重载） |
| `npm run build` | 编译到 `out/` |
| `npm run typecheck` | 三个 tsconfig 全量类型检查 |
| `npm run lint` | ESLint |
| `npm run test:unit` | Vitest 纯逻辑单测 |
| `npm test` | 完整门禁：Vitest → build → Playwright |
| `npm run test:e2e` | 仅 Playwright（复用现有 `out/`，改了 src 必须先 build） |
| `npm run test:package-ai` | 对打包产物跑 AI Access 冒烟 |
| `npm run package` | 免安装可执行文件夹 `dist/win-unpacked/` |
| `npm run dist` | Windows 安装包 `dist/TradingJournal-<version>-Setup.exe` |
| `npm run rebuild` | 手动为当前 Electron 重编原生模块 |

提交前：`npm run typecheck; npm run lint; npm test`。端到端测试串行执行、逐条打印进度，且不会抢焦点。

## 打包

产物输出到 `dist/`（已 gitignore），首次打包会联网下载一次性依赖（Electron 二进制、NSIS）。免安装版要把**整个 `win-unpacked/` 文件夹**一起分发。未放 `build/icon.ico` 时用 Electron 默认图标，未配置签名证书时跳过签名（SmartScreen 可能提示）。打包配置见 [electron-builder.yml](electron-builder.yml)。

## 数据契约

`app.sqlite` 的 schema、`images/<hash>` 布局、以及 `canvas_json` 里嵌入的标注形状都是用户数据契约：改 schema 只能往 `db.ts` 的 `MIGRATIONS` **追加**新函数，绝不编辑或删除已有迁移；`canvas_json` 形状变更需要加载期升级路径；每次迁移都要扩展 `tests/e2e/data-migration.spec.ts` 的 golden-DB 回归并在发布时快照新 fixture；发布要 bump `package.json` 的 `version`。只有完全不落盘的改动才能直接改。

更多背景：产品边界与领域模型见 [trading-journal-brief-ch.md](trading-journal-brief-ch.md)，实现切片计划见 [specs/implementation-plan-ch.md](specs/implementation-plan-ch.md)，协作规范见 [AGENTS.md](AGENTS.md)。

## 许可

私有项目（`package.json` 中 `private: true`）。
