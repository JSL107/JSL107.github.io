---
title: "CI 실패 조사와 Slack 알림의 권한 경계"
description: "gh-aw로 CI 실패를 조사할 때 에이전트의 읽기 권한과 Slack 전송 권한을 분리하는 설계를 검토한다."
pubDatetime: 2026-12-22T19:46:00+09:00
category: review
---

CI 실패 로그를 조사하는 에이전트가 저장소 토큰과 Slack 웹훅까지 쥐고 있다면 로그에 섞인 악의적인 지시가 외부 전송으로 이어질 수 있어요. 이 글은 GitHub Agentic Workflows(gh-aw)의 공식 문서와 예제를 기존 Slack 기반 멀티 에이전트에 대입한 설계 검토예요. 워크플로를 설치하거나 실제 CI 실패로 실행해 측정한 결과는 아니에요.

## 조사하는 일과 알리는 일을 다른 job에 맡긴다

빌드·린트·테스트는 입력이 같으면 기대 결과도 대체로 정해져 있어요. 반면 “왜 이 CI가 실패했는가”를 알려면 로그, 최근 변경, 관련 PR을 함께 읽고 가설을 세워야 하죠. 일반 Actions 스크립트에서 모든 실패 유형을 분기하기보다 에이전트에게 조사를 맡길 만한 일이에요. 그렇다고 lint·test·build 자체를 에이전트로 바꿀 이유는 없어요. 판정 기준이 정해진 작업은 기존 Actions에 두는 편이 결과를 재현하고 비용을 통제하기 쉬우니까요.

gh-aw는 이런 판단 업무를 Markdown으로 정의해 GitHub Actions 워크플로로 컴파일해요. .github/workflows/*.md의 YAML frontmatter에는 실행 조건인 on, 권한인 permissions, 노출할 tools 등을 두고 본문에는 자연어 작업 지시를 적어요. 컴파일 결과인 .lock.yml도 함께 관리해야 저장소에 실행 정의가 반영돼요. 자연어만 넣으면 알아서 안전하게 실행되는 서비스라기보다는 Actions 위에서 에이전트 실행과 권한 경계를 구성하는 도구에 가까워요.

조사 job은 읽기 중심으로 두고 게시 행위는 별도 job으로 넘기는 게 핵심이에요. safe-outputs를 설정하면 에이전트는 이슈나 댓글을 직접 쓰는 대신 구조화된 요청을 남겨요. 이후 별도 권한을 가진 job이 그 요청을 검증해 집행하죠. 출력 종류별로 대상이나 횟수도 제한할 수 있어요. 예를 들어 이슈를 만드는 job에만 issues: write가 필요하다면 조사 job에까지 그 권한을 줄 이유는 없어요.

여기서 “읽기 전용”은 전체 워크플로가 아무것도 쓰지 않는다는 말이 아니라, 누가 언제 쓰는지를 분리한다는 뜻이에요. 더구나 기본 동작이 무조건 무출력이라고 가정해서도 안 돼요. 별도 safe-outputs 선언이 없거나 시스템 출력 유형만 선언하면 제한된 create-issue가 자동으로 활성화될 수 있거든요. 실제 허용 행위는 작성한 Markdown과 컴파일된 워크플로를 함께 봐야 판단할 수 있어요.

## Slack 웹훅은 전송 job이 갖는다

Slack으로 결과를 보내려면 커스텀 safe-outputs.jobs를 쓸 수 있어요. 공식 예제에서는 slack-notify라는 도구에 message 문자열 입력을 정의하고 전송 단계에서 웹훅 시크릿을 받아요. 아래는 그 예제에서 권한 경계가 드러나는 부분이에요.

```yaml
safe-outputs:
  jobs:
    slack-notify:
      description: "Send a message to Slack"
      runs-on: ubuntu-latest
      inputs:
        message:
          description: "The message to send"
          required: true
          type: string
      steps:
        - name: Send Slack message
          env:
            SLACK_WEBHOOK: "${{ secrets.SLACK_WEBHOOK }}"
```

기존 시스템에 대입하면 CI 실패 원인을 읽고 요약하는 쪽은 message를 요청하고 실제 알림을 보내는 쪽만 웹훅을 가져요. 이는 Slack 멀티 에이전트를 gh-aw로 교체하는 설계가 아니에요. GitHub 이벤트가 발생했을 때 조사를 시작해 검토할 결과를 현재 알림 흐름에 전달하는 보조 실행 경로예요.

커스텀 job은 한 번의 워크플로 실행에서 같은 유형의 호출을 모아 처리해요. GH_AW_AGENT_OUTPUT은 메시지 본문이 아니라 결과 JSON 파일의 경로예요. 파일의 .items[]에서 type이 slack_notify인 항목을 골라야 하고 이름에 들어간 하이픈은 출력에서 밑줄로 바뀌어요. 그러니 “도구를 한 번 호출했으니 job도 한 번 전송한다”는 가정으로 작성하면 안 돼요. 선택된 항목 수와 필수 입력을 검사하고 JSON 전송 본문은 에이전트 문자열을 셸에 직접 끼워 넣지 말고 JSON 인코더로 만들어야 해요.

내장 이슈·댓글·PR 쓰기에는 safe-outputs.staged: true를 켜면 제안된 내용을 Actions 요약에서 미리 볼 수 있어요. 하지만 커스텀 Slack job은 자동으로 중단되지 않아요. 공식 Staged Mode 예제가 요구하는 분기는 다음과 같아요.

```javascript
if (process.env.GH_AW_SAFE_OUTPUTS_STAGED === 'true') {
  core.info(' Staged mode: would send Slack notification');
  await core.summary
    .addHeading(' Staged Mode: Slack Notification Preview', 2)
    .addRaw(`**Would send**: ${process.env.MESSAGE}`)
    .write();
  return;
}

// Production path — actually send the notification
await sendSlackMessage(process.env.MESSAGE);
```

이 예제의 MESSAGE는 실제 전송 job에서 선택하고 검증한 알림 문구를 가리켜요. 중요한 건 웹훅을 호출하기 전에 return하는 줄이에요. 이 분기가 없으면 GitHub 이슈 생성은 미리 보면서도 Slack 채널에는 실제 장애 알림이 나갈 수 있어요. 외부 MCP 서버, 커스텀 스크립트와 자격 증명도 따로 점검해야 해요.

## 분리했어도 출력의 내용은 믿지 않는다

safe-outputs를 구성하면 위협 탐지는 읽기 전용 에이전트 job 뒤, 쓰기 가능한 출력 job 앞에서 실행돼요. 프롬프트 인젝션, 시크릿 노출, 악의적인 패치가 검사 대상이에요. 그렇다고 “탐지가 있으니 유해한 출력은 반드시 차단된다”고 볼 수는 없어요. 위협 탐지 문서에는 탐지 시 차단을 설명하는 부분과, 기본 continue-on-error: true에서 경고나 탐지 실패를 차단 대신 주의 알림으로 처리한다는 설정 설명이 함께 있어요. 적용할 정책을 명시하고 컴파일된 결과에서 job 간 의존 관계와 실패 동작을 확인해야 하는 이유예요.

별도 웹훅 job에서도 내용을 검증해야 해요. 에이전트가 만든 메시지가 엉뚱한 채널에 도착하거나 로그 속 비밀값을 그대로 인용한다면 쓰기 권한을 분리했어도 피해가 사라지지는 않아요. 알림 대상은 job 설정으로 고정하고 길이·필수 필드·민감정보 처리 기준을 전송 전에 검사하는 편이 맞아요. 이 검사는 공식 도구가 대신 보장하는 기능이 아니라, 이 사용 사례에 추가해야 할 운영 규칙이에요.

## 현재 시스템에는 CI 실패 조사 입구만 검토한다

같은 흐름은 일반 Actions와 별도 조사 스크립트로도 만들 수 있어요. 이미 모델 호출, 입력 제한, 결과 검증을 직접 관리하고 있다면 그 편이 단순할 수 있죠. gh-aw를 고르면 Markdown 정의, 컴파일, 구조화된 safe output과 분리된 실행 job을 활용할 수 있지만 새 도구의 동작을 익히고 생성된 워크플로를 검토해야 해요. Actions 실행 비용과 모델 사용 비용도 들어요.

현재 gh-aw는 공개 프리뷰예요. 공식 Quickstart 예제의 설치 예상 시간은 10분이지만 기존 시스템의 웹훅 연결과 보안 검토까지 포함한 도입 시간으로 받아들여서는 안 돼요. 특히 OpenAI Codex 엔진을 Actions에서 쓰려면 CODEX_API_KEY 또는 OPENAI_API_KEY가 필요해요. 로컬 CLI의 구독 로그인만으로 현재 모델 호출 경로를 그대로 옮길 수는 없고 인증·비용 조건이 맞지 않으면 도입하지 않는 것도 타당해요.

현재 Slack 기반 시스템에는 PR 코드를 읽고 리뷰를 만드는 기능과 실행 기록을 남기는 기능이 있어요. GitHub 정보도 읽어 와요. 따라서 gh-aw가 새로 제공할 만한 것은 또 하나의 범용 리뷰어가 아니라, 실패한 Actions 실행을 계기로 조사를 시작하는 입구예요. CI 결과와 관련 PR을 조사한 뒤 근거가 있는 요약만 알림으로 넘긴다면 역할이 겹치지 않아요. 기존 Slack 쪽은 대화와 후속 요청을 계속 담당하면 돼요.

반대로 내부 실행 기록이나 Slack 대화의 맥락을 함께 읽어야만 원인을 판단할 수 있는 장애라면 전제가 달라져요. GitHub 저장소에 있는 정보만 읽는 에이전트로는 충분하지 않죠. 그 자료를 읽기 도구로 안전하게 제공하는 작업까지 늘리느니 기존 조사 경로를 유지하는 편이 나을 수 있어요. PR 리뷰도 현재 경로가 이미 담당하고 있으므로 이벤트가 같다는 이유만으로 이중 실행할 근거는 없어요.

첫 검토에서는 문서의 ‘Workflow structure’와 ‘Security model’을 바탕으로 CI 실패 조사에 필요한 읽기 권한만 표시하고 컴파일된 워크플로에서 쓰기 권한이 어느 job에 놓였는지 대조해요. 이어 Staged Mode의 ‘Custom safe output jobs need explicit handling’을 기준으로 웹훅 job이 staged에서 전송을 건너뛰는지 확인해요.

참고 자료:

- [How GitHub Agentic Workflows Work](https://github.github.com/gh-aw/introduction/how-they-work/)
- [Safe Outputs](https://github.github.com/gh-aw/reference/safe-outputs/)
- [Custom Safe Outputs](https://github.github.com/gh-aw/reference/custom-safe-outputs/)
- [Staged Mode](https://github.github.com/gh-aw/reference/staged-mode/)
- [Threat Detection](https://github.github.com/gh-aw/reference/threat-detection/)
- [Quickstart](https://github.github.com/gh-aw/setup/quick-start/)
- [GitHub Changelog: Public Preview](https://github.blog/changelog/2026-06-11-github-agentic-workflows-is-now-in-public-preview)
