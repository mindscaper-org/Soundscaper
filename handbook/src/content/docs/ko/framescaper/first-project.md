---
title: "첫 프레임스케이퍼 프로젝트"
description: "비디오를 가져오고, 타임라인 편집을 하고, 시퀀스를 내보내기 위해 준비합니다."
sidebar:
  order: 2
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"aya-expanse:32b","modelDigest":"1603440383bd5504dc7afd01c0407b425b988dde650a8dc1a737433baa3cd432"},"factPacketSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","targetLocale":"ko"} -->

## 1. 비디오 가져오기

**파일 → 가져오기**를 선택하고 지원되는 비디오를 선택하세요. 가져온 비디오와 추출된 오디오는 프로젝트 빈에 하나의 미디어 항목으로 들어오며 일반적으로 인접한 연결된 레인에 배치됩니다.

원본 비디오는 프로젝트 미디어로 저장됩니다. 포스터와 필름스트립 섬네일은 일회용 미리 보기이며 다시 생성할 수 있습니다.

데스크톱에서 CineForm MOV를 편집하려면 **파일 > CineForm을 MP4로 가져오기**를 선택하세요. **편집 > 환경설정 > 일반**에서 설정한 호환 외부 FFmpeg 설치가 필요합니다. 프로젝트는 SDR H.264 사본을 저장하고, 첫 번째 오디오 트랙이 있으면 해당 트랙의 AAC 오디오를 포함합니다. 선택한 MOV는 디스크에 그대로 남습니다.

## 2. 소스 및 시퀀스 검토

소스 모니터를 사용하여 재료의 상태를 확인하거나 조정하기 전에 사용하세요. 비디오 미리 보기를 사용하여 구성된 시퀀스를 확인하세요.

연결된 사진 및 오디오 편집은 함께 이동, 분할, 잘라내기 및 늘어나지 않도록 명시적으로 연결 해제할 수 있습니다. 각 편집을 재생하여 사진과 사운드 모두 확인하세요.

## 3. 구성 및 마무리

일반적인 잘라내기 및 이동을 위해 타임라인 편집 명령을 사용하세요. Framescaper는 현재 선택 항목이 지원하는 경우 비디오 효과, 기하학, 합성, 중첩 시퀀스 및 멀티 카메라 명령도 노출합니다.

지역 프로젝트를 저장한 후 [비디오 내보내기](/framescaper/video-export/)로 계속 진행하세요.
