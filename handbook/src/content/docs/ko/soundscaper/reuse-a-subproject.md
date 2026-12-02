---
title: "저장한 프로젝트를 연결된 오디오로 재사용"
description: "저장한 프로젝트를 다른 편곡에 삽입하고 이후 편집 내용도 반영합니다."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"ko"} -->

저장한 프로젝트를 다른 편곡에 삽입하고 이후 편집 내용도 반영합니다.

## 시작하기 전에

데스크톱에서는 자식 프로젝트를 `.sscape` 파일로 저장합니다. 브라우저에서는 동일한 로컬 프로젝트 라이브러리에 저장합니다. 먼저 믹싱을 완료합니다. 배경 서브프로젝트 렌더러를 사용하기 전에 활성 네이티브 플러그인 처리를 오디오로 렌더링하고 커밋합니다.

## 단계

1. 부모 프로젝트를 엽니다. 데스크톱에서는 **파일 > Insert subproject**을 선택하고 자식 프로젝트 파일을 선택합니다. 브라우저에서는 **파일 > Subprojects**를 선택하고 **Project to insert or relink**에서 자식을 선택한 다음 **Insert subproject**을 선택합니다.
2. 게시된 믹스가 새 트랙에 나타납니다. 링크를 관리하려면 **파일 > Subprojects**를 엽니다.
3. **Linked subprojects**에서 링크를 선택하고 **Open subproject**를 선택해 자식 프로젝트를 편집합니다. 저장한 다음 부모 프로젝트로 돌아와 갱신된 오디오를 들어봅니다.
4. 이 버전을 유지하려면 **Pin current audio**를 선택하고, 자식 프로젝트 변경을 더는 반영하지 않으려면 **Make independent audio**를 선택합니다.

## 결과 확인

자식 프로젝트가 갱신되어도 부모 프로젝트의 배치 위치는 그대로 유지됩니다. 갱신 후 재생해 시작과 끝을 확인합니다. 자식 믹스가 더 짧으면 원래 게시 범위 안에 무음이 채워집니다.

## 제한 및 복구

게시된 기간과 채널 레이아웃은 고정되어 있습니다. 다른 범위를 위해 다른 위치를 삽입합니다. 휴대용 부모 파일에는 설치된 오디오가 포함되지만 편집 가능한 자식 프로젝트는 포함되지 않습니다. 자식을 별도로 전송합니다. 데스크톱에서는 **Relink to project file**을 선택하고 브라우저에서는 **Relink to selected project**을 선택합니다. 순환 링크는 거부됩니다.
