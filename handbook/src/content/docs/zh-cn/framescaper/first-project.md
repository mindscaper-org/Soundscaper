---
title: "你的第一个Framescaper项目"
description: "导入视频，进行时间线编辑，并准备序列以供导出。"
sidebar:
  order: 2
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"aya-expanse:32b","modelDigest":"1603440383bd5504dc7afd01c0407b425b988dde650a8dc1a737433baa3cd432"},"factPacketSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","targetLocale":"zh-CN"} -->

## 1. 导入视频

选择 **文件 → 导入** 并选择一个支持的视频。导入的视频及其提取的音频进入项目库作为一个媒体项目，通常放置在相邻的链接轨道上。

原始视频作为项目媒体存储。海报和胶片条缩略图是可丢弃的预览，可以重新生成。

在桌面版中，选择 **文件 > 将 CineForm 导入为 MP4**，即可编辑 CineForm MOV。此操作需要兼容的外部 FFmpeg 安装，并在 **编辑 > 首选项 > 常规** 中进行配置。项目会保存 SDR H.264 副本，并在存在首个音轨时包含 AAC。所选 MOV 文件仍保留在磁盘上。

## 2. 查看源和序列

使用源监控器检查材料，然后放置或调整它。使用视频预览检查组合序列。

链接的图片和音频编辑一起移动、分割、修剪和拉伸，除非您明确取消链接。在每个编辑上播放以验证图片和声音。

## 3. 安排和完成

使用时间线编辑命令进行普通的修剪和移动。Framescaper还暴露了视频效果、几何、合成、嵌套序列和多摄像头命令，当当前选择支持它们时。

保存本地项目，然后继续[视频导出](/framescaper/video-export/)。
