---
title: "將已儲存專案當作連結音訊重複使用"
description: "將已儲存專案插入其他編排，並隨時取得後續編輯。"
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"zh-TW"} -->

將已儲存專案插入其他編排，並隨時取得後續編輯。

## 開始之前

在桌面版上，將子專案儲存為 `.sscape` 檔案。在瀏覽器中，將其儲存在相同的本地專案庫中。先完成混合。在背景子專案渲染器使用之前，將主動原生外掛程式處理渲染並提交到音訊。

## 步驟

1. 開啟母專案。在桌面版上，選擇 **檔案 > Insert subproject** 並選擇子專案檔案。在瀏覽器中，選擇 **檔案 > Subprojects**，在 **Project to insert or relink** 下方選擇子專案，然後選擇 **Insert subproject**。
2. 發佈的混合物會出現在新的音軌上。開啟 **檔案 > Subprojects** 以管理連結。
3. 選取 **Linked subprojects** 下的連結，再選擇 **Open subproject** 編輯子專案。儲存後回到父專案聆聽更新的音訊。
4. 選擇 **Pin current audio** 保留此版本，或選擇 **Make independent audio** 停止跟隨子專案。

## 檢查結果

子專案更新時，父專案的放置位置會保持不變。更新後播放並檢查開頭與結尾。較短的子專案混音會在原本的發佈範圍內補上靜音。

## 限制與復原

發佈的時長和通道配置保持固定；若要使用不同的範圍，請插入另一個位置。可攜式母專案檔案包含安裝的音訊，但不包含可編輯的子專案。分開傳輸子專案。在桌面版上選擇 **Relink to project file** 或在瀏覽器中選擇 **Relink to selected project**。迴圈連結是被拒絕的。
