---
title: "通过转录文本剪切语音"
description: "选择带时间信息的转录词语，以定位并编辑对应音频。"
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-6-luna","modelProvider":"codex-subagent"},"factPacketSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","targetLocale":"zh-CN"} -->

选择带时间信息的转录词语，以定位并编辑对应音频。

## 开始之前

打开包含语音的项目。生成新转录需要使用桌面应用、已安装且兼容的本地模型，并明确征得你的同意。已有带时间信息的转录可以直接使用，无需重新生成。

## 步骤

1. 打开 **编辑 > Transcript-based editing**。
2. 如果有 **Generate transcript** 选项，请选择它并按照模型和权限提示操作。等待音轨处理完成。
3. 单击一个词以跳转到对应音频。双击该词以选中它，然后检查时间线上高亮的范围。
4. 焦点位于转录面板时，按 **Backspace** 或 **删除** 删除所选词语及其关联音频。试听剪辑连接处，必要时使用 **撤销**。

## 检查结果

转录和音频会一起编辑，选中片段会显示出来，但缩放级别不会改变。保存、关闭并重新打开面板，即可继续处理保留的转录。

## 按说话人拆分录音

1. 在桌面应用中选择已转录的录音。打开 **分析 > 语音 > 识别说话人**，分析录音，然后在结果审阅界面应用 **带说话人归属的转录文本**。
2. 选择音频片段或所在音轨，然后选择 **编辑 > Split by Speaker**。每个识别到的说话人都会获得一条可编辑的音轨，片段保留在时间轴上的原始位置。
3. 取消想要试听的说话人音轨的静音。若要只听拆分结果，请将原始音轨静音。使用 **撤销** 可一次移除所有新增音轨。

如果录音已有标注说话人的转录文本，网页版编辑器也可以拆分该录音。每个片段都保留对应区段原有的声音，包括同时说话的声音。

## 渲染音频时保留转录文本 {#render-audio-with-its-transcript}

选择 **音轨 > 混音与渲染**，将现有的转录文本保留在渲染后的音轨中。渲染后的片段会在 **编辑 > Transcript-based editing** 中显示带时间信息的文本，包括混音中重叠的发言。保存并重新打开项目后，转录文本仍与渲染后的片段关联。

## 限制和恢复

语音识别和词语时间可能有误：删除前先试听。Web 编辑器会说明转录生成仅限桌面端，而不会下载或运行模型。转录只是编辑辅助工具，不保证逐字准确。大量剪切对白前请保存[快照](/soundscaper/save-session-snapshots/)。
