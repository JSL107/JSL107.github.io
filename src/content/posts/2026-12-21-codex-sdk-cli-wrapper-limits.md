---
title: "Codex SDK가 CLI 래퍼를 바로 대체하지 못하는 이유"
description: "Codex SDK는 결과와 진행 이벤트 처리를 줄여 주지만, 기존 CLI 래퍼의 일회성 실행과 격리 정책을 그대로 옮길 수 있는지는 확인이 필요하다."
pubDatetime: 2026-12-21T19:45:00+09:00
category: review
---

Slack에서 PR 리뷰를 요청했는데 봇이 오래 응답하지 않으면 코드를 읽는 중인지, 도구 호출에서 막혔는지, 이미 실패했는지 알기 어려워요. 공식 TypeScript SDK 문서와 구현을 현재 CLI 래퍼 코드와 대조하면서 SDK가 진행 상태와 결과 처리에 어떤 이점이 있는지, 기존 격리 정책도 옮길 수 있는지 살펴봤어요. SDK로 같은 요청을 실행하거나 성능을 측정한 결과는 아니에요.

## 결과 해석과 진행 이벤트는 단순해진다

현재 래퍼는 CLI에 --output-last-message와 출력 파일 경로를 넘기고, 프로세스가 끝나면 그 파일을 읽어요. 표준 출력에는 진행 로그가 섞일 수 있거든요. 파일이 비어 있으면 별도 오류로 처리하고 종료 코드와 표준 오류도 확인해요. 단순히 spawn()을 한 번 호출하는 코드가 아니라, 무엇을 결과로 볼지 판별하는 코드예요.

SDK의 thread.run()은 턴이 끝나면 finalResponse, items, usage를 반환해요. 공식 README에 나온 가장 작은 예시는 다음과 같아요.

```typescript
import { Codex } from "@openai/codex-sdk";

const codex = new Codex();
const thread = codex.startThread();
const turn = await thread.run("Diagnose the test failure and propose a fix");

console.log(turn.finalResponse);
console.log(turn.items);
```

예시의 테스트 실패 진단 요청은 이 시스템에서라면 PR 변경 사항을 읽고 리뷰 문장을 만드는 호출에 해당해요. SDK를 쓰면 출력 파일을 직접 만들고 읽는 코드는 줄일 수 있어요. 다만 finalResponse가 언제나 유효한 리뷰인 것은 아니에요. SDK 구현은 완료된 agent_message 가운데 마지막 텍스트를 여기에 담고, 그런 메시지가 없으면 빈 문자열을 반환해요. 기존 래퍼의 빈 응답 검사와 상위 단계의 응답 검증은 계속 필요해요.

오래 걸리는 요청에는 runStreamed()가 더 눈에 띄어요. run()은 턴이 끝날 때까지 이벤트를 모으지만 이 메서드는 이벤트 생성기를 돌려줘요. README에서는 다음처럼 항목의 완료와 턴의 종료를 구분해요.

```typescript
const { events } = await thread.runStreamed("Diagnose the test failure and propose a fix");

for await (const event of events) {
  switch (event.type) {
    case "item.completed":
      console.log("item", event.item);
      break;
    case "turn.completed":
      console.log("usage", event.usage);
      break;
  }
}
```

PR 리뷰를 만드는 쪽에서는 item.completed를 진행 표시의 입력으로 쓸 수 있어요. 그렇다고 이벤트가 올 때마다 Slack에 보내면 안 돼요. 어떤 항목을 사용자에게 보여 줄지, 메시지를 얼마나 자주 갱신할지, 실패한 턴은 어떻게 표시할지는 애플리케이션이 정해야 해요. SDK는 이벤트를 받아 해석하는 일을 맡을 뿐, Slack에 전달하는 방식까지 정해 주지는 않아요.

## 타입 뒤에서도 실행 주체는 CLI다

TypeScript SDK는 내부에서 codex exec --experimental-json을 실행하고 프롬프트를 자식 프로세스의 stdin에 써요. stdout에 나온 JSONL은 줄마다 이벤트로 파싱해요. 프롬프트를 명령줄 인자로 넘기지 않는 방식은 현재 래퍼의 보안 요구와 맞아요.

exec.ts의 spawn() 옵션에는 환경변수와 중단용 signal이 있지만 현재 래퍼가 쓰는 명시적 프로세스 cwd나 프로세스 그룹 분리 설정은 없어요. SDK의 workingDirectory는 CLI에 --cd 옵션으로 전달돼요. ‘Codex가 어느 디렉터리에서 작업하는가’와 ‘Node가 어느 cwd에서 자식 프로세스를 생성하는가’는 별개라서 각각 검증해야 해요.

SDK에는 턴 옵션으로 signal이 있고 실행 생성기는 정리할 때 자식 프로세스의 종료를 시도해요. 현재 래퍼는 시간 초과가 나면 그 자식이 띄운 프로세스까지 프로세스 그룹 단위로 종료해요. SDK의 중단 동작이 이 정책과 같다고 말할 근거는 아직 없어요. 손자 프로세스가 남는지 확인하기 전에는 교체 조건을 충족했다고 볼 수 없어요.

이 시스템은 Slack 입력과 업무 자료를 프롬프트에 넣어요. 모델이 만든 명령이 실행될 가능성을 고려해 CLI 자식에게 전달할 환경변수를 제한하는 이유예요. 현재 래퍼는 임시 HOME과 작업 디렉터리를 만들고, 구독 인증에 필요한 CODEX_HOME만 따로 보존해요.

SDK는 new Codex()에 env를 주지 않으면 Node 프로세스의 환경을 상속해요. README에 나온 환경 지정 형식은 다음과 같아요.

```typescript
const codex = new Codex({
  env: {
    PATH: "/usr/local/bin",
  },
});
```

이 예시는 전달 형식을 보여 줄 뿐, 이 시스템에 필요한 환경변수 목록을 제시하는 것은 아니에요. 여기에 적용하려면 먼저 기존 방식으로 안전하게 구성한 자식 환경을 env로 넘겨 봐야 해요. SDK가 필요한 변수를 추가할 수 있다는 점도 고려해 실제 자식 환경을 확인해야 해요. 이벤트에 타입이 있다고 해서 비밀값 격리를 대신할 수는 없어요.

## 일회성 실행과 사용자 설정은 별도의 교체 조건이다

SDK의 스레드는 한 턴이 끝난 뒤 같은 대화를 이어 가거나 ID로 다시 불러올 때 적합해요. 하지만 이 시스템의 리뷰·보고서 요청은 각각 독립적이라 이전 요청의 문맥이 다음 결과에 섞이면 안 돼요. SDK README는 스레드가 ~/.codex/sessions에 저장된다고 명시해요. 기본 동작을 그대로 쓰면 현재의 일회성 실행 정책과 충돌해요.

현재 CLI 래퍼는 --ephemeral을 명시해요. 확인한 SDK의 공개 CodexOptions, ThreadOptions, TurnOptions와 exec.ts의 인자 구성에서는 이에 대응하는 옵션이 보이지 않아요. resumeThread()를 호출하지 않는 것만으로 저장을 막을 수는 없어요. 임시 HOME을 쓰더라도 인증을 위해 실제 CODEX_HOME을 전달한다면 세션 저장 위치와 인증 동작을 함께 확인해야 해요. 대응 방법을 입증할 때까지는 교체를 보류하는 편이 안전해요.

현재 래퍼는 --ignore-user-config로 개인 설정을 읽지 않게 하고 필요한 모델 설정을 다시 지정해요. 개인 설정에 연결된 도구나 시작 과정이 업무 봇 호출에 딸려오는 일을 막기 위해서예요.

SDK는 config와 configOverrides로 CLI 설정값을 넘길 수 있어요. 하지만 README는 이 값들이 설정 파일을 수정하지 않는다고 설명하고 구현에서는 --config 인자로 추가해요. 이것만으로 사용자 설정을 읽지 않게 되지는 않아요. 확인한 SDK 인자 구성에도 --ignore-user-config를 전달하는 경로가 보이지 않아요. 특정 설정값을 덮어써서 결과가 비슷해지는 것과 애초에 개인 설정을 불러오지 않는 것은 서로 다른 보안 경계예요.

## 실험 범위는 Codex 호출 경계다

SDK를 쓰면 JSONL을 줄마다 파싱하고 완료된 항목을 모으고, 출력 스키마용 임시 파일 일부를 관리하는 코드를 직접 구현할 필요가 줄어요. outputSchema도 턴 옵션으로 전달할 수 있어요. 다만 이는 Codex 쪽에 출력 형식을 요청하는 기능이에요. 지금처럼 주 모델이 실패하면 다른 CLI 모델로 폴백하는 라우터에서는 폴백에도 같은 스키마 계약이 적용된다고 가정할 수 없어요.

CLI를 직접 쓰면 출력 파일과 종료 상태를 다루는 코드는 남아요. 대신 --ephemeral, --ignore-user-config, 자식의 cwd, 시간 초과 시 프로세스 그룹 정리 같은 정책을 명시적으로 통제할 수 있어요. 지금 이 시스템에서는 후자가 더 중요한 조건이에요.

SDK가 실패를 어떻게 처리하는지도 비교해야 해요. run()은 turn.failed를 받으면 오류를 던지지만 완료된 메시지가 없어 빈 응답이 돌아왔는지는 호출자가 검사해야 해요. runStreamed()를 쓴다면 소비자가 실패 이벤트와 스트림 도중 발생하는 예외를 모두 처리해야 해요. 기존 래퍼가 구분하는 인증 의심, 쿼터 소진, 빈 응답, 시간 초과를 SDK 오류만으로 같은 수준까지 분류할 수 있는지는 아직 검증하지 않았어요.

시험할 곳은 모델 호출을 한곳으로 모으는 라우터와 오래 걸리는 PR 리뷰의 진행 표시예요. 라우터에서는 같은 요청의 최종 텍스트와 실패 분류를 비교하고 리뷰 쪽에서는 이벤트를 사용자에게 의미 있는 진행 단계로 바꿀 수 있는지 확인하면 돼요. 작업 기록을 남기는 쪽은 중단·재시도 결과를 관찰할 곳이지, SDK를 직접 붙일 곳은 아니에요. 날짜를 해석해 일정을 등록하는 기능처럼 모델 CLI를 쓰지 않는 경로에는 SDK로 줄일 래퍼도 없어요.

첫 실험에서는 별도 작업 공간에서 동일한 입력을 CLI와 SDK에 보내고, 세션 파일 생성 여부와 자식 환경, 실제 작업 디렉터리를 대조해요. 그다음 빈 응답과 중단을 재현해 오류 분류와 프로세스가 남는지 확인해야 해요.

출처

- [OpenAI Codex SDK 공식 문서](https://developers.openai.com/codex/sdk)
- [Codex TypeScript SDK README](https://github.com/openai/codex/blob/main/sdk/typescript/README.md)
- [TypeScript SDK exec.ts](https://github.com/openai/codex/blob/main/sdk/typescript/src/exec.ts)
- [TypeScript SDK thread.ts](https://github.com/openai/codex/blob/main/sdk/typescript/src/thread.ts)
- [TypeScript SDK threadOptions.ts](https://github.com/openai/codex/blob/main/sdk/typescript/src/threadOptions.ts)
- [TypeScript SDK codexOptions.ts](https://github.com/openai/codex/blob/main/sdk/typescript/src/codexOptions.ts)
