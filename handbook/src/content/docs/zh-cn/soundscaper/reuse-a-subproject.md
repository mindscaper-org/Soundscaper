---
title: "将已保存项目作为链接音频重复使用"
description: "将已保存项目插入其他编排，并跟随其后续编辑。"
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"zh-CN"} -->

将已保存项目插入其他编排，并跟随其后续编辑。

## 开始之前

在桌面端，将子项目保存为 `.sscape` 文件。在浏览器端，将其保存在相同的本地项目库中。先完成其混合。在使用背景子项目渲染器之前，将活动原生插件处理渲染并提交到音频。

## 步骤

1. 打开父项目。在桌面端，选择 **文件 > Insert subproject** 并选择子项目文件。在浏览器端，选择 **文件 > Subprojects**，在 **Project to insert or relink** 下选择子项目，然后选择 **Insert subproject**。
2. 已发布的混合音效将出现在新的音轨上。打开 **文件 > Subprojects** 以管理链接。
3. 选择 **Linked subprojects** 下的链接，再选择 **Open subproject** 编辑子项目。保存后返回父项目以试听更新的音频。
4. 选择 **Pin current audio** 保留此版本，或选择 **Make independent audio** 停止跟随子项目。

## 检查结果

子项目更新时，父项目中的放置位置保持不变。刷新后播放并检查开头和结尾。较短的子项目混音会在原始发布范围内补上静音。

## 限制和恢复

已发布的持续时间和声道布局保持固定；插入另一个放置位置以获得不同的范围。可移植的父文件包含已安装的音频，但不包括可编辑的子项目。单独传输子项目。在桌面端选择 **Relink to project file** 或在浏览器端选择 **Relink to selected project**。
