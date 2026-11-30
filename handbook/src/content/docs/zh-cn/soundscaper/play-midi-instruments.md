---
title: "通过乐器播放 MIDI"
description: "为 MIDI 音符选择合成器，同时保留可编辑的演奏内容。"
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"zh-CN"} -->

为 MIDI 音符选择合成器，同时保留可编辑的演奏内容。

## 开始之前

打开或导入 MIDI，或在 Soundscaper 中创建新音轨。内置播放选项与可选原生乐器有所不同。原生插件乐器需要桌面应用及相应且已启用的插件。

## 步骤

1. 如果需要音轨，请选择 **音轨 > 添加新音轨 > MIDI track (beta)**。
2. 打开 **窗口 > Piano roll (beta)**。单击网格上的空白位置以添加一个音符。右键单击一个音符以删除它，或选择它并按 **Delete**。
3. 在 MIDI 音轨标题中的 **效果** 下方选择 **Instrument**。对于本机乐器，打开 **Instrument settings** 以调整其声音并保存预设。
4. 开始播放，检查音符和延音，然后保存并重新打开项目。

## 检查结果

播放时应听到所选乐器的声音，同时钢琴卷帘中的音符仍可编辑。重新打开项目时，只要所需插件仍已安装，乐器设置和预设就会恢复。

## 使用不同的 MIDI 通道导出

选择 **文件 > 导出其他 > Export MIDI with channel mapping** 以将 MIDI 文件的每个音轨的输出通道分配为输出通道。项目中的播放保持其现有的通道分配。

## 限制和恢复

原生乐器适用于 MIDI 音轨，而非普通音频音轨。保存的预设不会包含插件二进制文件或外部库。受支持的桌面安装包默认启用捆绑乐器；其他乐器可能需要使用 [Plugin Manager](/soundscaper/use-desktop-plugins/)。依赖相同音色前，请在目标电脑上检查播放和导出效果。
