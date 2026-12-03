---
title: "Soundscaper 对比"
description: "比较 Soundscaper Web 和 Desktop 与 Audacity 4、Adobe Audition 在录音、编辑、混音、交付和交换方面的差异。"
sidebar:
  order: 3
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"qwen3.8:latest","modelDigest":"22130167c4c20e20c7b71454612966ca8e8171e9b3cc8ab6ce8aa6cbfec79643"},"factPacketSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","targetLocale":"zh-CN"} -->

Soundscaper 在 Web 上重新实现了 Audacity 4，并在此基础上增加了制作功能层。Adobe Audition 是通常用来对比这两款产品的商业后期制作工具。本页比较 Soundscaper Web、Soundscaper Desktop、Audacity 4 和 Audition，帮助你判断哪个版本已能完成所需工作。

## 如何阅读本页

每个单元格先显示一个颜色标记，后面跟着对其适用范围的说明：

- <span class="verdict verdict--yes" role="img" aria-label="Supported">+</span> — 支持或适用
- <span class="verdict verdict--partial" role="img" aria-label="Limited">~</span> — 范围有限、取决于平台，或需要变通方法
- <span class="verdict verdict--no" role="img" aria-label="Unavailable">/</span> — 不可用或不适用

请结合标记阅读备注。安装可选插件、模型或编解码器本身不会让桌面版已支持的功能变成受限功能；备注会说明需要安装什么。Web 和 Desktop 使用不同列，因此浏览器限制不会降低 Desktop 的评级。

行描述的是功能，而非菜单命令。有关确切的命令清单，请参阅 [Commands and shortcuts](/reference/generated/commands/)；有关每个产品启用的功能，请参阅
[Product capabilities](/reference/generated/product-capabilities/)。

### 这些声明的来源

- **Soundscaper** 各行依据本仓库内容：产品功能配置、运行时操作清单、导出格式注册表，以及浏览器和桌面编解码器能力检查。
  桌面原生目标负载由仓库 CI 或目标平台打包生成。只有在暂存并验证完全匹配的构建结果后，软件包才会启用相应功能；这些行会注明何时仍需要目标负载。
- **Audacity 4** 各行以本仓库固定的上游清单为基础：`4.0.0`（提交 `4c177d43`），并纳入至官方 [`4.0.1` 版本](https://github.com/audacity/audacity/blob/Audacity-4.0.1/CHANGELOG.txt)（提交 `d82386ce`）期间用户可见的变更。对于上游已注册但禁用或从菜单中注释掉的功能，我们会如实注明；如果审查的清单和版本说明中均没有注册记录，则说明该功能在这些资料中未出现，而不声称它永远不存在。采样绘制、片段增益包络和旧版项目导入也记录在官方 [4.0 变更日志](https://www.audacityteam.org/changelog/)和[片段增益手册](https://www.audacityteam.org/manual/clips/clip-gain/)中。
- **Audition** 的行数据来自 Adobe 针对当前版本发布的文档。它们未针对运行中的构建进行验证。

## 平台和术语

| 功能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| 许可证 | + — AGPL-3.0-only | + — AGPL-3.0-only | + — GPL，开源 | / — 专有且封闭 |
| 成本 | + — 免费 | + — 免费 | + — 免费 | / — Creative Cloud 订阅 |
| 在浏览器中运行 | + — Chromium、Firefox 和 WebKit | / — 打包版应用程序 | / — 仅限桌面 | / — 仅限桌面 |
| 桌面构建 | / — 使用浏览器版 | + — x64 和 ARM64 上的 Windows 和 Linux，ARM64 上的 macOS | + — Windows（安装版或便携版）、macOS、Linux | ~ — Windows 和 macOS，无 Linux |
| 无需账户即可使用 | + — 不存在账户 | + — 不存在账户 | + — 仅 audio.com 需要登录 | / — 需要已登录的订阅 |
| 云项目存储 | / — 本地优先设计将其排除在外 | / — 本地优先设计将其排除在外 | + — 通过 audio.com 保存和共享 | ~ — Creative Cloud 文件，会话不同步 |
| 系统要求 | + — 在任何当前浏览器可运行的地方均可运行 | + — 在受支持的桌面架构上运行 Windows、Linux 或 macOS | ~ — 相比 Audacity 3 有实质性提高 | ~ — 专业工作站级别 |

## 项目和会话模型

| 功能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| 原生项目格式 | + — `.sscape`，一种无损便携式归档 | + — `.sscape`，一种无损便携式归档 | + — `.aup4` | + — `.sesx` |
| 打开 Audacity 项目 | + — 可导入 AUP、AUP3 和 AUP4；可导出 AUP3 和 AUP4 | + — 可导入 AUP、AUP3 和 AUP4；可导出 AUP3 和 AUP4 | + — 可导入 AUP、AUP3 和 AUP4；可导出 AUP4，不支持导出 AUP3 | / |
| 非破坏性剪辑时间轴 | + | + | + | + — 多轨编辑器 |
| 专用单文件编辑器 | + — “片段属性”中的源波形编辑器 | + — “片段属性”中的源波形编辑器 | ~ — 编辑直接在时间轴中应用 | + — 波形编辑器 |
| 单轨上的单声道和立体声内容 | + — 轨道仅持有其中一种 | + — 轨道仅持有其中一种 | / — 轨道为单声道或立体声 | / — 通道格式按轨道固定 |
| 嵌套轨道文件夹 | + — 任意深度，可撤销，支持路由 | + — 任意深度，可撤销，支持路由 | / | ~ — 仅限子混音总线，无文件夹轨道 |
| 项目箱 | + — 组织文件并兼作剪贴板 | + — 组织文件并兼作剪贴板 | / | ~ — 文件面板列出打开的文件 |
| 自动保存和崩溃恢复 | + — 自动保存、锁定和恢复信封 | + — 自动保存、锁定和恢复信封 | + | + |
| 标记器和命名区域 | + — 一等公民，支持导航和涟漪行为 | + — 一等公民，支持导航和涟漪行为 | ~ — 标签轨道 | + — 标记器和范围 |
| 速度和拍号映射 | + — 按顺序解析的映射，采样精确 | + — 按顺序解析的映射，采样精确 | ~ — 一个项目速度和拍号 | ~ — 一个会话速度 |

## 录音

| 功能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| 多轨录音 | + — 同时录制多个源 | + — 同时录制多个源 | ~ — 一次一个输入设备 | + — 多输入和多通道接口 |
| 麦克风和桌面音频同时录制 | ~ — 当浏览器和操作系统提供屏幕音频捕获时内置支持 | + — 麦克风加 Windows 桌面回环；其他系统使用回环输入 | / | ~ — 需要操作系统回环设备 |
| 定时录音 | + | + | + | / |
| 声音触发录音 | + — 具有可设置阈值 | + — 具有可设置阈值 | + — 具有可设置阈值 | / |
| 录音前的倒数 | + — 感知速度映射，处理复拍 | + — 感知速度映射，处理复拍 | ~ — 前导录音 | ~ — 作为 punch and roll 的一部分的前滚 |
| Punch 录音 | + — 一个事务，默认和路由捕获 | + — 一个事务，默认和路由捕获 | / | + — punch and roll |
| 循环录音到 takes | + — 每次通过一个通道，附加到同一组 | + — 每次通过一个通道，附加到同一组 | / | ~ — 一个剪辑上的 takes，从列表中选择 |
| Take 合成 | + — 试听、提升、编辑合成区域、作为一个可撤销编辑展平 | + — 试听、提升、编辑合成区域、作为一个可撤销编辑展平 | / | / — 无合成编辑器 |
| 输入监听和电平表 | + | + | + | + |

## 时间轴编辑

| 功能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| 涟漪编辑变体 | + — 针对剪辑、轨道以及所有轨道，在剪切和删除时生效 | + — 针对剪辑、轨道以及所有轨道，在剪切和删除时生效 | + — 相同的三种情况，在剪切和删除时生效 | ~ — 对选区或间隙进行涟漪删除 |
| 拆分、合并及在静音处拆分 | + | + | + | ~ — 拆分和修剪，无剪辑合并 |
| 剪辑组 | + | + | + | + |
| 剪辑增益 | + | + | + | + |
| 单剪辑音高和速度 | + — 调整、渲染或重置 | + — 调整、渲染或重置 | + — 调整、渲染或重置 | ~ — 拉伸保持可编辑，音高为效果 |
| 跟随速度变化 | + — 当速度图移动时剪辑会拉伸 | + — 当速度图移动时剪辑会拉伸 | + | / |
| 节拍感知量化和律动 | + — 具有可调整律动强度的变形图 | + — 具有可调整律动强度的变形图 | / | / |
| 吸附到零交叉点 | + | + | + | + |
| 采样级绘制 | + | + | + — 放大到单个采样点时可用 | + — 在波形编辑器中 |
| 仅键盘编辑 | + — 每个编辑原语都有导航操作 | + — 每个编辑原语都有导航操作 | + — 编辑操作、时间轴和轨道垂直标尺均可通过键盘导航 | ~ — 大量快捷键，某些面板需要鼠标 |

## 频谱处理和修复

| 功能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| 频谱图视图 | + — 带有每轨道设置 | + — 带有每轨道设置 | + — 带有每轨道设置 | + — 频率和音高显示 |
| 频率界限选择 | + | + | + | + — 套索和套索工具 |
| 频谱画笔 | + | + | + | + — 画笔和局部修复 |
| 删除或增强频谱区域 | + — 两者均为直接操作 | + — 两者均为直接操作 | + — 两者均为直接操作 | ~ — 对选区应用效果 |
| 修复短损伤 | + — 修复 | + — 修复 | + — 修复 | + — 自动修复和局部修复画笔 |
| 宽带降噪 | + — 带有捕获的配置文件 | + — 带有捕获的配置文件 | + — 带有捕获的配置文件 | + — 降噪、自适应降噪、DeNoise |
| 去混响 | / — 仅支持桌面辅助处理 | + — “减少混响”，需安装可选模型和引擎 | / | + — DeReverb |
| 咔哒声、嗡嗡声和齿音工具 | ~ — 咔哒声消除和齿音消除；没有专用的嗡声消除器 | ~ — 咔哒声消除和齿音消除；没有专用的嗡声消除器 | ~ — 仅咔哒声移除 | + — DeClicker、DeHummer、DeEsser、Click/Pop Eliminator |
| 诊断面板 | ~ — 查找削波作为分析器 | ~ — 查找削波作为分析器 | ~ — 查找削波作为分析器 | + — 带有按问题修复的诊断 |

## 效果和插件

| 功能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| 内置效果套件 | + — 源自 Audacity 的效果、随附的 Nyquist 插件，以及 Bitcrusher 和齿音消除等自有功能 | + — 源自 Audacity 的效果、随附的 Nyquist 插件，以及 Bitcrusher 和齿音消除等自有功能 | + — 固定版本中内置 30 种效果 | + — 约五十种，包括多频段动态处理 |
| 每轨道实时效果机架 | + — 比上游更广泛的实时效果集 | + — 比上游更广泛的实时效果集 | + | + — 每个剪辑、轨道和主输出有十六个插槽 |
| 参数均衡器 | + — 新的参数均衡器，频段可自动化 | + — 新的参数均衡器，频段可自动化 | ~ — 滤波器曲线和图形均衡器 | + — 参数、图形和 FFT 滤波器 |
| 效果预设 | + — 应用、保存、导入、导出 | + — 应用、保存、导入、导出 | + — 应用、保存、导入、导出 | + |
| 宏和批处理链 | + — 带有模板的已保存宏库 | + — 带有模板的已保存宏库 | / — 固定版本注释掉了宏菜单 | + — 收藏夹和批处理 |
| 第三方插件格式 | / — 原生插件需要桌面版 | + — VST3、CLAP、AU、LV2、Linux LADSPA 和 Vamp；因平台而异，并需用户同意及隔离运行 | + — VST3、AU、LV2 和 Nyquist，带有插件管理器 | ~ — VST3，macOS 上支持 AU，不支持 CLAP 或 LV2 |
| Nyquist 脚本 | + — 捆绑插件和 Nyquist 提示符 | + — 捆绑插件和 Nyquist 提示符 | + — 捆绑插件和 Nyquist 提示符 | / |
| 沙盒效果包 | ~ — 经过审查的 WebAssembly 包，一个已发布，外部包被隔离 | ~ — 经过审查的 WebAssembly 包，一个已发布，外部包被隔离 | / | / |
| 虚拟乐器 | / | / | / | / |

## 混音、路由和自动化

| 功能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| 带通道条的混音器 | + | + | ~ — 轨道控制和主轨道 | + |
| 总线和子混音 | + — 嵌套，带有循环验证 | + — 嵌套，带有循环验证 | / | + — 总线轨道 |
| 发送 | + — 推子前和推子后，多个分配 | + — 推子前和推子后，多个分配 | / | + — 推子前和推子后 |
| VCA 组 | + | + | / | / |
| 侧链输入 | + | + | / | + — 通过发送 |
| 提示和控制室混音 | + | + | / | / |
| 插件延迟补偿 | + — 播放、监听、总线、侧链、渲染和冻结 | + — 播放、监听、总线、侧链、渲染和冻结 | ~ — 未在固定源代码中公开 | + |
| 自动化通道 | + — 增益、声像、静音、发送、总线和插件参数 | + — 增益、声像、静音、发送、总线和插件参数 | ~ — 片段增益包络；没有轨道或效果自动化通道 | + — 音量、声像和效果参数 |
| 自动化模式 | + — 读取、修剪、触摸、锁存和写入 | + — 读取、修剪、触摸、锁存和写入 | / | ~ — 读取、写入、锁存和触摸，无修剪 |
| 曲线形状 | + — 直线、保持和曲线 | + — 直线、保持和曲线 | ~ — 仅支持片段增益包络 | + — 线性样条和样条 |
| 轨道冻结 | + — 冻结、解冻和提交而不丢失状态 | + — 冻结、解冻和提交而不丢失状态 | / | ~ — 弹回新轨道 |

## 计量和分析

| 功能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| 响度计 | + — EBU R 128 风格，带历史记录 | + — EBU R 128 风格，带历史记录 | / — 有响度标准化效果，但无计表 | + — 符合 ITU-R BS.1770 的响度雷达 |
| 相位和相关性计表 | + | + | / | + — 相位计表和分析 |
| 环绕声计量 | + | + | / | ~ — 最高支持 5.1 |
| 频谱图 | + — 绘制频谱 | + — 绘制频谱 | ~ — 已注册，但在固定版本的“分析”菜单中被注释掉 | + — 频率分析 |
| 波形中的削波和 RMS | + — 项目级开关，并可按轨道覆盖 RMS 显示 | + — 项目级开关，并可按轨道覆盖 RMS 显示 | + — 两者皆有，可按项目切换 | ~ — 削波指示器，RMS 在幅度统计中 |
| 语音清晰度对比 | + — 对比度分析器 | + — 对比度分析器 | ~ — 已注册，但在固定版本的“分析”菜单中被注释掉 | / |

在 Soundscaper 中，打开轨道的 **音轨可视化** 菜单，可切换 **半波** 或 **在波形中显示方均根**。默认视图、三段分频频率和频谱图设置位于 **编辑 → 首选项 → 音轨显示**。

## 声道与沉浸式音频

| 功能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| 每文件声道数 | + — PCM 格式最高支持 32 声道 | + — PCM 格式最高支持 32 声道 | ~ — 单声道和立体声轨道 | + — 波形编辑器中最高支持 32 声道 |
| 环绕声混音 | + — 床信号最高支持 7.1.4 | + — 床信号最高支持 7.1.4 | / | ~ — 最高支持 5.1 |
| 基于对象的音频 | + — 对象与床信号并存 | + — 对象与床信号并存 | / | / |
| ADM 创作和直通 | + — 带一致性检查的 BW64/ADM | + — 带一致性检查的 BW64/ADM | / | / |
| 双耳渲染 | + — 具名的双耳模型 | + — 具名的双耳模型 | / | ~ — 用于 Ambisonics 的双耳化器 |
| Ambisonics | / | / | / | + — 一阶，带 VR 声像器 |

## 文件格式支持 {#file-format-support}

`+` 表示导入和导出。`~` 表示仅导入或仅导出。悬停可查看方向、编解码器限制以及所需的其他软件。
`/` 表示在已审查的工作流程中不可用。`?` 表示尚未确认具体的编解码器或容器。

| 格式 | Soundscaper<br>Web | Soundscaper<br>Desktop | Audacity<br>4.0.2 | Audition<br>27.0 | Ardour<br>9.10 | REAPER<br>7.86 | Hindenburg<br>Pro 2 | Pro Tools<br>Studio 2026.11.1 | SoundCraft<br>0.20.1 | FL Studio<br>2026 | Ableton Live<br>13 Suite (beta 26) | Bitwig Studio<br>6.1 | Apple Logic Pro<br>13.0 for Mac | Cubase Pro<br>16.0.5 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| WAV | + | + | + | + | + | + | + | + | + | + | + | + | + | + |
| AIFF | + | + | + | + | + | + | + | + | + | ~ — Edison | + | ~ — 导入 | + | + |
| Sound Designer II (SD2) | / | / | / | ~ — 导入 | ~ — 在 macOS 上导入 | + — :: 读取和写入取决于平台和文件元数据。 | / | ~ — 在 macOS 上导入 | / | / | ~ — 在 macOS 上导入 | / | ? — SD2 | / |
| BWF | + | + | ~ — 导入 :: 可读取 BWF 音频。通用 WAV 导出不会写入广播元数据。 | + | + — :: 官方二进制版本可读取 BWF，并可在 WAV 导出中写入广播元数据。 | + | + | + | + — :: WAV 混音导出包含 Broadcast Wave 时间参考。 | / | + — :: 可导入和导出 Broadcast Wave，包括大型音频文件。 | / | + | + |
| RF64 | + | + | + — :: 可通过“其他未压缩文件”使用。 | + | ~ — 导入 :: 已审查的音频导出注册表提供 WAV 和 W64。Ardour 也可录制为 RF64。 | + | / | + | + | / | + — :: 可导入和导出超过 4 GB 的音频文件，包括 RF64。 | / | / — :: CAF / ADM 替代方案。普通 PCM 混音导出未注明支持通用 RF64 输出。 | + |
| BW64 | + | + | ~ — FFmpeg :: 仅支持导入。 需要可选的 FFmpeg 库。 | / | / | + | / | ~ — 导入 :: 支持通用 BW64 输入。ADM BWF 单独列出。 | ~ — 导入 :: 大型文件输出使用 RF64。 | / | / | / | / — :: ADM BWF 另行介绍。 | / — :: ADM BWF 另行介绍。 |
| ADM BWF | + | + | / | / | / | / — 外部插件 | / | + — :: Dolby Atmos ADM 母版导入和导出。 | / | / | / | / | + — ADM BWF64 | + — ADM export |
| FLAC | + | + | + | + | + | + | + | / | + | + | + | + | ~ — 导入 | + |
| WavPack | + | + | + | / | / | + | / | / | / | + — Edison :: FL Studio 可读取 WavPack，并可通过附带的 Edison 编辑器导出。 | / | / | / | / |
| MP2 | + | + | + | + | / | ~ — 导入 :: 已审查的格式列表注明支持读取 MP2。 | + | / | ~ — 导入 | / | / | / | / | ~ — 导入 |
| MP3 | + | + | + | + | + — :: 官方二进制版本包含编码支持；源代码/发行版构建取决于其 libsndfile 或 FFmpeg 配置。 | + | + | + | ~ — 导入 | + | + — 320 kbps CBR | + | + | + |
| Opus | + | + | + | / | + — :: 官方二进制版本启用了 Ogg Opus 导出；其他构建需要合适版本的 libsndfile。 | + | + | / | ~ — 导入 | / | / | ~ — 导出 :: Bitwig 文档列出了 Opus 输出。其导入列表未包含 Opus。 | / | + — SpectraLayers Go |
| Ogg Vorbis | + | + | + | + | + | + | / | / | ~ — 导入 | + | ~ — 导入 | + | / | + |
| Musepack (MPC) | / | / | ~ — FFmpeg :: 仅支持导入。 需要可选的 FFmpeg 库。 | ? — MPC :: Adobe 将 MPC 列入列表。其较早的格式指南将此扩展名与 libsndfile 关联，后者可读取 Akai MPC 采样器音频。 | ~ — FFmpeg :: 仅支持导入。 从文件管理器中拖动文件，将其复制到项目中。此方式使用 FFmpeg。 | / | / | / | / | / | / | / | / | / |
| AAC (M4A) | + | + | + — FFmpeg :: 需要可选的 FFmpeg 库。 | ~ — 导入 :: 独立导出需要单独交由 Adobe Media Encoder 处理。 | ~ — FFmpeg :: 仅支持导入。 | + — :: 操作系统 / FFmpeg 编码器。可用编码器和容器取决于平台以及配置的视频/FFmpeg 后端。 | + | + — Mac :: 文档说明 macOS 支持 M4A 导出；MOV 文件中的 AAC 是单独的视频导出选项。 | ~ — 导入 | + | ~ — 在 macOS 上导入 :: 导出视频中的 AAC 音频属于单独的工作流程。 | ~ — 导入 | + | ~ — 导入 :: Cubase 可读取 M4A。附带的 SpectraLayers Go 扩展提供 AAC 导出功能。 |
| AAC-LC (ADTS) | + | + | + — FFmpeg | ~ — 导入 | ~ — FFmpeg :: 仅支持导入。 从文件管理器中拖动文件，将其复制到项目中。此方式使用 FFmpeg。 | ~ — 导入 | ? — ADTS | ~ — 导入 | ~ — 导入 | / | / | ? — ADTS | ? — ADTS | ? — ADTS |
| HE-AAC v1 (M4A) | ~ — 导入 :: 取决于浏览器的 AAC 解码器。 | + | ~ — FFmpeg :: 仅支持导入。 需要可选的 FFmpeg 库。 | ~ — 导入 | ~ — FFmpeg :: 仅支持导入。 | ~ — FFmpeg :: 仅支持导入。 | ~ — 导出 | ? — HE-AAC | ~ — 导入 · AAC-LC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ~ — 导入 |
| AC-3 | + | + | + — FFmpeg | ~ — 导入 | ~ — FFmpeg :: 仅支持导入。 从文件管理器中拖动文件，将其复制到项目中。此方式使用 FFmpeg。 | ~ — FFmpeg :: 仅支持导入。 支持的容器格式包括 MP4 / Matroska。 | / | / | ~ — 导入 | / | / | / | / | + — SpectraLayers Go |
| E-AC-3 (Dolby Digital Plus) | + | + | + — FFmpeg | ~ — 导入 | ~ — FFmpeg :: 仅支持导入。 从文件管理器中拖动文件，将其复制到项目中。此方式使用 FFmpeg。 | ~ — FFmpeg :: 仅支持导入。 支持的容器格式包括 MP4 / Matroska。 | / | / | ~ — 导入 · 5.1 | / | / | / | ~ — 导出 · Atmos MP4 | / |
| Dolby AC-4 L4 (MP4) | / | / | / | / | / | / | / | / | / | / | / | / | ~ — 导出 :: 导出空间音频混音以检查播放效果。 | / |
| DTS 核心 | + | + | + — FFmpeg | / | ~ — FFmpeg :: 仅支持导入。 从文件管理器中拖动文件，将其复制到项目中。此方式使用 FFmpeg。 | ~ — FFmpeg :: 仅支持导入。 支持的容器格式包括 MP4 / Matroska。 | / | / | / | / | / | / | / | / |
| DTS-HD | / | ~ — FFmpeg :: 仅支持导入。 需要兼容的外部 FFmpeg 安装。 | ~ — FFmpeg :: 仅支持导入。 需要可选的 FFmpeg 库。 | / | ~ — FFmpeg :: 仅支持导入。 支持的容器格式包括 MP4。 从文件管理器中拖动文件，将其复制到项目中。此方式使用 FFmpeg。 | ~ — FFmpeg :: 仅支持导入。 支持的容器格式包括 MP4 / Matroska。 | / | / | / | / | / | / | / | / |
| Meridian Lossless Packing (MLP) | + | + | + — FFmpeg | / | / | ~ — FFmpeg :: 仅支持导入。 支持的容器格式包括 Matroska。 | / | / | / | / | / | / | / | / |
| Dolby TrueHD | + | + | + — FFmpeg | / | ~ — FFmpeg :: 仅支持导入。 支持的容器格式包括 MP4。 从文件管理器中拖动文件，将其复制到项目中。此方式使用 FFmpeg。 | ~ — FFmpeg :: 仅支持导入。 支持的容器格式包括 MP4 / Matroska。 | / | / | / | / | / | / | / | / |
| WMA Standard | + | + | + — FFmpeg | ~ — 在 Windows 上导入 | ~ — FFmpeg :: 仅支持导入。 从文件管理器中拖动文件，将其复制到项目中。此方式使用 FFmpeg。 | ~ — 导入 | / | / | / | / | / | ~ — 导入 | / | ~ — 在 Windows 上导入 |
| WMA 无损 / 语音 / 专业版 | ~ — 导入 :: 仅限未受保护的文件。 | ~ — 导入 :: 仅限未受保护的文件。 | ~ — FFmpeg :: 仅支持导入。 需要可选的 FFmpeg 库。 | ? — Windows DLMS | ~ — FFmpeg :: 仅支持导入。 从文件管理器中拖动文件，将其复制到项目中。此方式使用 FFmpeg。 | ~ — FFmpeg :: 仅支持导入。 | / | / | / | / | / | ? — WMA | / | ~ — 在 Windows 上导入 · WMA Pro |
| AMR-NB / AMR-WB | + | + | + — FFmpeg :: 可用模式取决于 FFmpeg 构建版本。 | / | ~ — FFmpeg :: 仅支持导入。 从文件管理器中拖动文件，将其复制到项目中。此方式使用 FFmpeg。 | ~ — FFmpeg :: 仅支持导入。 支持的容器格式包括 MOV。 | / | / | / | / | / | / | / | / |
| AMR-WB+ | / | ~ — 导入 :: 可选的桌面开发解码器支持原始 `.wb+` 单声道核心音频。 | / | / | / | / | / | / | / | / | / | / | / | / |
| aptX Classic / aptX HD | + | + | + — FFmpeg | / | / | / | / | / | / | / | / | / | / | / |
| G.711 A-law / μ-law (WAV) | + | + | + — :: 可通过“其他未压缩文件”使用。 | ~ — 导入 · libsndfile | ~ — 导入 · libsndfile | ~ — 导入 · μ-law WAV | ? — G.711 | / | ~ — 导入 | + — Windows ACM | / | ? — G.711 | / | / |
| Dialogic VOX | / | / | ~ — 导出 :: 导出时，请在“其他未压缩文件”下选择 RAW 和 VOX ADPCM。 | ~ — 导入 | / | / | / | / | / | / | / | / | / | / |
| G.722 / G.723.1 | + | + | + — FFmpeg | / | ~ — FFmpeg :: 仅支持导入。 支持的容器格式包括 WAV。 从文件管理器中拖动文件，将其复制到项目中。此方式使用 FFmpeg。 | ~ — FFmpeg :: 仅支持导入。 支持的容器格式包括 Matroska。 | / | / | / | / | / | / | / | / |
| G.726 | + | + | ~ — FFmpeg :: 仅支持导出。 需要可选的 FFmpeg 库。 | / | ~ — FFmpeg :: 仅支持导入。 支持的容器格式包括 WAV。 从文件管理器中拖动文件，将其复制到项目中。此方式使用 FFmpeg。 | ~ — FFmpeg :: 仅支持导入。 支持的容器格式包括 Matroska。 | / | / | / | / | / | / | / | / |
| G.729 | ~ — 导入 | ~ — 导入 | ~ — FFmpeg :: 仅支持导入。 需要可选的 FFmpeg 库。 | / | ~ — FFmpeg :: 仅支持导入。 支持的容器格式包括 WAV。 从文件管理器中拖动文件，将其复制到项目中。此方式使用 FFmpeg。 | ~ — FFmpeg :: 仅支持导入。 支持的容器格式包括 Matroska。 | / | / | / | / | / | / | / | / |
| ATRAC | ~ — 导入 :: AEA 中的 ATRAC1，以及 WAV 和 OMA 中的 ATRAC3 或 ATRAC3plus。 | ~ — 导入 :: AEA 中的 ATRAC1，以及 WAV 和 OMA 中的 ATRAC3 或 ATRAC3plus。 | ~ — FFmpeg :: 仅支持导入。 需要可选的 FFmpeg 库。 | / | ~ — FFmpeg :: 仅支持导入。 从文件管理器中拖动文件，将其复制到项目中。此方式使用 FFmpeg。 | ~ — FFmpeg :: 导入 AVI 中的 ATRAC3。 | / | / | / | / | / | / | / | / |
| Matroska 音频 | ~ — 导入 :: 独立 `.mka` 取决于浏览器可用的解码器。 | ~ — FFmpeg :: 仅支持导入。 独立 `.mka` 需要兼容的外部 FFmpeg。 | + — FFmpeg | / | / | ~ — FFmpeg :: 导入独立的 `.mka` 文件。 | / | / | ~ — 导入 | / | / | / | / | / |
| REX / REX2 | ~ — 导入 :: 导入单声道或立体声循环（`.rex`, `.rcy`, `.rx2`, `.rex2`）时，会保留源速度。**源监视器**会在片段波形上显示只读的切片参考线。 | ~ — 导入 :: 导入单声道或立体声循环（`.rex`, `.rcy`, `.rx2`, `.rex2`）时，会保留源速度。**源监视器**会在片段波形上显示只读的切片参考线。 | / | / | / | ~ — 导入 | / | ~ — 导入 | / | ~ — 导入 | ~ — 导入 | / | ? — REX :: 较早版本的 Logic 文档记载了 ReCycle 导入功能。Logic Pro 13 是否支持仍未核实。 | ~ — 导入 :: 需要 REX 共享库。 |

**Soundscaper Web (M4A).** AAC-LC 编码需要浏览器支持 WebCodecs。

请参阅[导出格式参考](/reference/generated/formats/)了解编解码器和容器限制。

格式来源包括 [Audacity 的 FFmpeg 指南](https://www.audacityteam.org/manual/installing-ffmpeg/)、[Audition 的导入参考](https://helpx.adobe.com/ca/audition/using/supported-file-formats.html)、[REAPER 的可读写格式](https://www.reaper.fm/about.php)和 [Bitwig 的功能列表](https://www.bitwig.com/feature-list/)。
[FFmpeg](https://ffmpeg.org/general.html#Supported-File-Formats_002c-Codecs-or-Features) · [libavformat](https://ffmpeg.org/ffmpeg-formats.html#Raw-muxers)
[Audition](https://helpx.adobe.com/audition/desktop/importing-recording-and-playing/supported-file-formats.html) · [libsndfile](https://libsndfile.github.io/libsndfile/formats.html) · [Logic Pro](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=315) · [Logic Pro Atmos MP4](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=1019)
[Pro Tools](https://kb.avid.com/pkb/articles/en_US/Knowledge/Pro-Tools-Audio-File-Type-and-Session-Support) · [Cubase Pro](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_supported_compressed_audio_file_formats_r.html?contentId=IMaiM7RTON49ptS5MG3nXQ) · [SpectraLayers Go](https://download.steinberg.net/downloads_software/SpectraLayers_13/help/Go/_spectralayers_editions_comparison.html)
[SoundCraft](https://github.com/storytold/soundcraft/blob/v0.20.1/docs/file-format-parity.md) · [Hindenburg PRO](https://hindenburg.com/academy/guides/guides-hindenburg-pro/) · [Hindenburg PRO 2.05 AAC / BWF](https://www.amazona.de/test-hindenburg-pro-daw-fuer-sprachproduktionen/#export-und-publizieren)
[FL Studio WAV](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/fformats_sample_wav.htm) · [Edison](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/plugins/Edison_3.htm) · [Windows ACM](https://learn.microsoft.com/en-us/windows/win32/multimedia/microsoft-corporation-product-identifiers) · [Ableton Live](https://help.ableton.com/hc/en-us/articles/211427589-Supported-Audio-File-Formats) · [Bitwig Studio](https://www.bitwig.com/userguide/latest/exporting_audio/)
[Ardour 9.10 FFmpeg](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfileimportable.cc#L53-L101) · [Ardour 9.10 M4A](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfilesource.cc#L74-L92) · [REAPER 7.x](https://www.reaper.fm/download-old.php?ver=7x) · [REAPER 7.86](https://dlx.reaper.fm/userguide/html/)
[Audacity 4.0.2 Raw Data](https://github.com/audacity/audacity/blob/7472497768314bcd4c641ef6dc91e366d92b2fcc/src/appshell/qml/Audacity/AppShell/appmenumodel.cpp#L941-L956) · [Audacity VOX export](https://manual.audacityteam.org/man/other_uncompressed_files_export_options.html) · [Audition CS5.5 formats](https://helpx.adobe.com/jp/audition/kb/cpsid_90374.html) · [libsndfile MPC](https://github.com/libsndfile/libsndfile/blob/1.2.2/src/command.c)
[FL Studio REX](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/fformats_sample_rex.htm) · [Ableton Live REX](https://help.ableton.com/hc/en-us/articles/115001134410-Supported-sample-formats) · [Cubase Pro REX](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_importing_recycle_files_t.html) · [Logic Pro 10.1 ReCycle](https://help.apple.com/logicpro/mac/10.1/en.lproj/lgcpa4f450b1.html)
[Ardour 9.10 SD2](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/audiofilesource.cc#L340-L350) · [Pro Tools SD2](https://apps.avid.com/ProToolsHelp/versioncurrent/enu/Content/Pro%20Tools%20Reference%20Guide/Part3_Sessions_Projects_Tracks/Audio_Conversion_on_Import.htm) · [Logic Pro SDII](https://support.apple.com/en-ie/111899)


## 导出与交付

| 功能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| 自定义编码器设置 | ~ — 按格式提供控制项；不支持自定义 FFmpeg 参数 | ~ — 按格式提供控制项；不支持自定义 FFmpeg 参数 | + — 自定义 FFmpeg 目标 | + — 按格式选项 |
| 导出队列 | + — 暂停、取消、重试和重新排序 | + — 暂停、取消、重试和重新排序 | / — “导出多个”是一次顺序操作，不是任务队列 | ~ — 批处理，无队列控制 |
| 一次通过中的分轨和备选 | + — 与混音一起排队 | + — 与混音一起排队 | ~ — “导出多个”会分别写出各轨道，但不会将混音和其他渲染一并排入队列 | ~ — 每个分轨一次混音 |
| 按区域交付 | + — 带按区域元数据、间隙和淡入淡出的母带序列 | + — 带按区域元数据、间隙和淡入淡出的母带序列 | + — “导出多个”会将每个已标记区域写入单独文件 | + — 导出标记到单独文件 |
| 导出时响度标准化 | + — 交付计划的一部分 | + — 交付计划的一部分 | ~ — 先运行效果 | + — 匹配响度 |
| 抖动和声道映射 | + — 显式控制 | + — 显式控制 | ~ — 首选项中的抖动 | + — 显式控制 |
| 交付报告 | + — 按任务逐项列出 | + — 按任务逐项列出 | / | / |
| 渲染队列在重启后保留 | / — 持久化渲染恢复需要桌面版 | + — 从第 0 字节重新开始，并记录崩溃日志 | / | / |

Soundscaper Desktop 可使用已配置的 FFmpeg 处理其支持的导出格式；当前编辑器不提供任意 FFmpeg 参数，也不支持 FFmpeg 的所有编码器。请参阅[导出格式](/reference/generated/formats/)了解已注册的输出目标。Audacity 可通过安装可选 FFmpeg 扩展格式，参见其[导出流程](https://www.audacityteam.org/manual/getting-started/export-your-audio/)。Audition 提供固定的一组文件写入器，并可[交接给 Adobe Media Encoder](https://helpx.adobe.com/uk/audition/desktop/saving-and-exporting/saving-exporting-files1.html)。

## 与其他工具的互操作

| 功能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Audacity 项目 | + — 可导入 AUP、AUP3 和 AUP4；可导出 AUP3 和 AUP4，并附带兼容性报告 | + — 可导入 AUP、AUP3 和 AUP4；可导出 AUP3 和 AUP4，并附带兼容性报告 | + — 可导入 AUP、AUP3 和 AUP4；可导出 AUP4，不支持导出 AUP3 | / |
| Audition 会话 | / — SESX 导入需要桌面版 | ~ — 导入 `.sesx` 音频并生成省略项报告；不支持导出 | / — 固定版本不支持导入 SESX | + — 原生 |
| EDL | ~ — CMX3600 级别导出，不支持导入 | ~ — CMX3600 级别导出，不支持导入 | / | / |
| OpenTimelineIO | ~ — 仅导出 | ~ — 仅导出 | / | / |
| FCPXML | ~ — 仅导出 | ~ — 仅导出 | / | + — 导入和导出 |
| DAWproject | + — 导入和导出，附带交换报告 | + — 导入和导出，附带交换报告 | / | / |
| OMF | / | / | / | ~ — 导入和导出 |
| 与视频编辑器的往返 | ~ — 将相同项目交给 Framescaper，无需复制媒体 | ~ — 将相同项目交给 Framescaper，无需复制媒体 | / | + — 与 Premiere Pro 动态链接 |
| 标签和标记交换 | + — 导入和导出 | + — 导入和导出 | + — 导入和导出 | + — 标记列表 |

如需导入 Audition 的 `.sesx` 文件，请参阅[项目文件](/projects-and-data/project-files/)，了解哪些音频设置会转入 Soundscaper，以及报告会将哪些内容标记为已省略。

## 视频

| 功能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| 导入视频作为参考 | + — 在时间轴上，附带链接音频 | + — 在时间轴上，附带链接音频 | / | ~ — 一个视频轨道，仅预览 |
| 视频时间轴编辑 | ~ — 基本编辑，完整功能在 Framescaper 中 | ~ — 基本编辑，完整功能在 Framescaper 中 | / | / |
| 视频导出 | ~ — 当浏览器 WebCodecs 支持所需编解码器时可导出 MP4 和 WebM | + — 通过已验证的桌面编解码器提供程序导出 MP4 和 WebM | / | / — 仅音频 |
| 合成、调色和特效 | ~ — 在 Framescaper 中，针对同一项目 | ~ — 在 Framescaper 中，针对同一项目 | / | / |

## 机器辅助

安装可选模型权重和匹配的原生引擎后，可使用桌面辅助处理；Web 版不提供这些工作流。模型管理器会安装两者。请参阅[本地辅助处理](/reference/generated/local-assistance/)，了解可用工作流和模型。

| 功能 | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| 语音增强 | / — 仅支持桌面辅助处理 | + — 需安装可选模型和引擎 | / | + — 增强语音 |
| 转录和说话人分离 | / — 仅支持桌面辅助处理 | + — 需安装可选模型和引擎 | / | / — 转录本位于 Premiere Pro 中 |
| 源分离为声部 | / — 仅支持桌面辅助处理 | + — 需安装可选模型和引擎 | / | / |
| 自动闪避 | + — 自动闪避效果 | + — 自动闪避效果 | + — 自动闪避效果 | + — 基本声音闪避 |
| 节拍和镜头检测 | / — 节拍检测需要桌面版；镜头检测由 Framescaper 提供 | ~ — 使用可选模型进行节拍检测；镜头检测由 Framescaper 提供 | / | ~ — Remix 自动重新定时音乐 |
| 完全在您的机器上运行 | + — 在浏览器本地处理；不进行模型推理 | + — 安装模型后可本地处理并离线推理 | + — 完全无推理 | ~ — 某些功能在 Adobe 云端处理 |
| 模型可选且可移除 | / — Web 版不支持安装模型 | + — 单独下载，摘要固定，可删除 | + — 无需安装 | / — 与应用捆绑 |

## 差异的总和

Audacity 4 是单通道编辑器。固定版本中没有总线、发送、轨道或效果自动化通道，也没有宏。它通过片段增益包络在片段内部自动调整音量。Soundscaper 保留这种编辑模式，并在此基础上增加轨道和效果自动化、混音与交付，以及 Audacity 未涉及的录音、视频和交换功能。

Audition 在修复能力深度、与 Premiere Pro 的往返工作流以及 Ambisonics 方面仍然领先。Soundscaper 的优势在于沉浸式交付、项目管理，以及可在其他两款产品不支持的硬件上的浏览器中运行。

如果你已在使用 Audacity，请参阅[项目文件和 Audacity 交换](/projects-and-data/project-files/)，了解如何迁移项目。
