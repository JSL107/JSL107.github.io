---
title: "에이전트 운영 로직의 경계를 정하는 훅"
description: "LangChain v1의 lifecycle hook을 바탕으로 에이전트의 재시도, fallback, 승인 정책을 어느 실행 경계에 둘지 살펴본다."
pubDatetime: 2026-12-11T19:47:00+09:00
category: review
---

Slack에서 사용자가 “오늘 할 일을 정리해줘”라고 보내면 요청을 분류해 담당 에이전트를 고르고, 모델과 필요한 도구를 호출한 뒤 결과를 돌려줘요. 여기에 재시도, fallback, 승인, telemetry까지 붙으면 운영 정책을 실행 흐름의 어디에 둘지 정해야 해요.

LangChain v1 JavaScript 문서의 middleware, custom middleware, createMiddleware reference를 읽고 정리했어요. 코드를 가져와 실행해 보지는 않았고 예시도 공식 문서에 나온 형태만 썼어요.

## 문제는 기능이 아니라 실행 경계가 흐려지는 데 있다

에이전트 시스템에서 되풀이되는 코드가 모두 비즈니스 로직은 아니에요. 사용자의 요청을 이해하고 답을 만드는 방식은 에이전트마다 다르지만 입력 검증, 민감정보 제거, 모델 호출 횟수 제한, fallback, tool retry, human approval, 로그 저장 같은 실행 정책은 여러 에이전트에서 반복돼요. 이런 판단을 유스케이스마다 직접 넣으면 같은 정책이 서로 다른 이름과 조건으로 복제돼요.

일부는 공통 함수로 뺄 수 있어요. 하지만 재시도와 fallback은 “함수 호출 전후”만으로 다루기 어려워요. 실패한 호출을 다시 실행하려면 원래 handler를 다시 부를 수 있어야 하고 어떤 조건에서는 handler를 부르지 않은 채 중단할 수도 있어야 해요. 승인도 도구 실행 전에 멈췄다가 승인 결과를 보고 원래 호출을 계속할지 결정해야 해요.

lifecycle hook이라는 이름을 쓰면 실행 흐름의 어느 경계에 개입하는지 드러나요. “모델 호출 전에 메시지를 줄인다”와 “모델 호출 전체를 감싸 fallback을 수행한다”는 둘 다 모델 주변에서 일어나지만 하는 일이 달라요.

## LangChain v1은 에이전트 루프를 훅으로 쪼갠다

LangChain v1은 createAgent를 표준 에이전트 생성 API로 제시해요. 기본 루프에서는 모델을 호출하고 모델이 도구를 고르면 실행한 뒤 더 이상 도구 호출이 없을 때 끝나요. middleware는 이 루프의 앞뒤와 내부 호출 지점에 들어가요.

공식 예시에서는 middleware를 배열로 묶어 createAgent에 넘겨요. middleware가 별도의 런타임에서 도는 게 아니라 에이전트 실행 안에 들어간다는 점이 중요해요. prompt 조정, 요약, 승인, PII 처리 같은 정책도 agent loop의 구성 요소가 돼요.

```typescript
import {
  createAgent,
  summarizationMiddleware,
  humanInTheLoopMiddleware,
} from "langchain";

const agent = createAgent({
  model: "gpt-5.5",
  tools: [...],
  middleware: [summarizationMiddleware, humanInTheLoopMiddleware],
});
```

여러 에이전트에 같은 승인 정책과 요약 정책이 필요하다면 유스케이스마다 함수를 넣는 대신 middleware 목록에 정책을 쌓을 수 있어요. Slack 기반 시스템에서 “그날 할 일을 정리하는 쪽”과 “PR 리뷰를 만드는 쪽”이 서로 다른 프롬프트를 쓰더라도, 모델 호출 전 메시지 정리나 호출 횟수 제한은 같은 층에서 다룰 수 있어요.

### node-style hook은 순서가 중요한 작업에 맞다

custom middleware 문서는 hook을 두 종류로 나눠요. 첫 번째인 node-style hook에는 beforeAgent, beforeModel, afterModel, afterAgent가 있고 각각 정해진 시점에 순서대로 실행돼요.

node-style hook은 실행을 감싸 다시 부르기보다 상태를 확인하거나 갱신할 때 맞아요. agent 시작 전에 입력을 검증하고 model 호출 전에 메시지 길이를 확인하고 model 응답 뒤에 사용량을 기록하고 agent 종료 뒤에 결과를 저장하는 식이에요. 공식 문서의 message limit 예시는 beforeModel에서 메시지 수를 확인해 조건이 맞으면 종료 지점으로 점프해요. 모델을 부르기 전에 실행을 끝낼 수도 있는 거죠.

```typescript
import { createMiddleware, AIMessage } from "langchain";

const createMessageLimitMiddleware = (maxMessages: number = 50) => {
  return createMiddleware({
    name: "MessageLimitMiddleware",
    beforeModel: {
      canJumpTo: ["end"],
      hook: (state) => {
        if (state.messages.length === maxMessages) {
          return {
            messages: [new AIMessage("Conversation limit reached.")],
            jumpTo: "end",
          };
        }
        return;
      },
    },
    afterModel: (state) => {
      const lastMessage = state.messages[state.messages.length - 1];
      console.log(`Model returned: ${lastMessage.content}`);
      return;
    },
  });
};
```

Slack 시스템에서도 대화 이력이 너무 길거나 필요한 컨텍스트가 없거나 사용자가 허용되지 않은 작업을 요청했다면 모델 호출 전에 중단할 수 있어요. 이 예시를 그대로 옮기자는 뜻은 아니에요. beforeModel이라는 이름이 “모델을 부르기 전에만 할 수 있는 판단”을 따로 드러낸다는 점이 중요해요.

### wrap-style hook은 호출권을 쥐어야 하는 작업에 맞다

두 번째인 wrap-style hook에는 wrapModelCall과 wrapToolCall이 있어요. 둘 다 원래 handler를 인자로 받아 0번, 1번, 여러 번 호출할 수 있어서 retry, fallback, cache, short-circuit에 맞아요.

afterModel은 모델을 이미 한 번 호출한 뒤에 실행돼요. 실패한 모델을 다른 모델로 바꾸거나 같은 요청을 다시 시도하거나 캐시된 응답으로 대체하려면 호출 자체를 감싸야 해요. 그 자리가 wrapModelCall이고 공식 문서의 retry middleware가 이 차이를 보여 줘요.

```typescript
import { createMiddleware } from "langchain";

const createRetryMiddleware = (maxRetries: number = 3) => {
  return createMiddleware({
    name: "RetryMiddleware",
    wrapModelCall: (request, handler) => {
      for (let attempt = 0; attempt < maxRetries; attempt++) {
        try {
          return handler(request);
        } catch (e) {
          if (attempt === maxRetries - 1) {
            throw e;
          }
          console.log(`Retry ${attempt + 1}/${maxRetries} after error: ${e}`);
        }
      }
      throw new Error("Unreachable");
    },
  });
};
```

공식 예시는 모델 호출 실패를 다루지만 같은 형태로 fallback도 생각할 수 있어요. primary 모델이 실패하면 secondary 모델로 바꿔 handler를 다시 호출하는 거예요. 다만 공식 예시가 보여 주는 것은 retry 구조이지 특정 fallback 정책은 아니에요. 어떤 오류에서 fallback할지, schema output일 때 fallback을 막을지, quota 메시지를 어떻게 정규화할지는 각 시스템이 정할 일이에요.

## 상태 업데이트는 덮어쓰기가 아니라 합성이어야 한다

middleware를 넣을 때 가장 조심할 부분은 상태 변경이에요. 모델 호출 전후에 메시지나 실행 상태를 직접 덮어쓰면 재시도와 감사 로그가 어긋날 수 있어요. 한 middleware는 messages를 교체하고 다른 middleware는 token 사용량을 기록하고 또 다른 middleware는 요약을 붙인다면 실행 순서에 따라 결과가 달라질 수 있죠.

LangChain 문서에 따르면 node-style hook은 plain object를 반환하고 그 값은 graph reducer를 거쳐 state에 병합돼요. wrap-style hook에서는 Command를 반환해 상태 업데이트를 주입할 수 있어요. Command도 graph reducer를 통과하므로 메시지가 기존 state를 대체하지 않고 additive하게 적용될 수 있다는 점이 중요해요.

프레임워크 내부 구현을 떠나서도 이 부분은 설계 원칙으로 쓸 만해요. 실행 기록을 남기는 서비스라면 “현재 상태 객체를 수정한다”보다 “이런 일이 일어났다는 이벤트를 추가한다”는 방식이 재시도에 강해요. 모델 fallback이 일어났을 때도 최종 결과만 남기지 말고 첫 번째 모델 호출의 실패와 두 번째 모델 호출의 성공을 순서대로 남겨야 해요.

| 변경 방식 | 얻는 것 | 잃는 것 |
| --- | --- | --- |
| 상태 직접 덮어쓰기 | 구현이 단순하다 | 재시도, 요약, 감사 로그가 꼬일 수 있다 |
| reducer 기반 병합 | middleware를 조합하기 쉽다 | 상태 스키마와 reducer 설계가 필요하다 |
| append-only 이벤트 | 사후 분석과 replay에 강하다 | 읽기 모델을 따로 만들어야 할 수 있다 |

작은 개인용 자동화라면 상태 객체를 직접 바꾸는 편이 빨라요. 하지만 여러 에이전트가 Slack, GitHub, 외부 SaaS 호출을 함께 다루고 실패한 실행을 다시 돌려야 한다면 reducer나 append-only 모델이 더 안전해요. lifecycle hook이 이 선택을 강제하지는 않지만 상태가 어느 지점에서 바뀌는지는 드러내 줘요.

## 모든 운영 로직을 middleware로 밀어 넣으면 안 된다

middleware로 빼야 할 것은 반복되는 실행 정책이에요. “오늘 할 일 목록에서 어떤 항목을 우선순위로 둘 것인가”는 해당 에이전트가 판단할 일이에요. 에이전트마다 다른 판단 기준이나 사용자에게 보여줄 답변 구조, 도메인별 데이터 해석까지 middleware로 올리면 책임 경계가 흐려져요.

middleware가 여러 겹 쌓이면 실제 모델 요청이 어디서 바뀌었는지 추적하기 어려워져요. 특히 wrapModelCall은 handler를 여러 번 호출할 수 있으니 telemetry가 호출 시도마다 기록되는지, 최종 응답에 한 번 기록되는지 명확히 해야 해요. 이 기준이 없으면 middleware를 추가한 뒤 “모델 호출 1회”라는 지표의 뜻이 달라져요.

## 이 시스템에서는 모델 라우팅과 도구 실행 경계가 먼저 닿는다

Slack 기반 멀티 에이전트 시스템에 대입하면 먼저 모델 라우팅을 살펴볼 수 있어요. 현재 구조에서는 여러 에이전트가 모델 호출을 공통 라우터에 맡겨요. primary 모델, fallback 모델, schema output일 때 fallback 금지, quota 오류 문구 정규화 같은 정책이 개별 provider 안에만 있으면 전체 실행 정책이 한눈에 보이지 않아요.

이 정책에 middleware식 이름을 붙인다면 wrapModelRoute에 가까워요. 모델 호출을 감싼 뒤 오류 유형에 따라 같은 요청을 다른 provider로 넘길지 결정하는 자리예요. provider는 모델 하나를 호출하고 fallback chain은 그 호출 경계를 감싸는 정책이 맡아요.

다음은 도구 실행이에요. Slack에서 자연어 요청을 받아 외부 서비스를 조회하거나 쓰기 작업을 할 때는 도구 이름과 위험도에 따라 승인, rate limit, idempotency check가 필요해요. 이 자리에는 wrapToolDispatch가 어울려요. 도구 실행 전에 승인 조건을 확인하고 승인되지 않은 작업이라면 handler를 호출하지 않아요. 실패한 읽기 작업은 재시도하되 쓰기 작업은 idempotency key 없이 재시도하지 않는 정책도 여기에 둘 수 있어요.

단순한 날짜 계산이나 결정론적 조회처럼 LLM 호출도 없고 외부 쓰기 도구도 없는 기능은 middleware lifecycle hook으로 얻는 이득이 작아요. 반대로 PR 리뷰 생성, 업무 로그 작성, 영상 분석처럼 모델 호출과 외부 데이터 조회가 결합된 흐름에서는 hook이 더 유용해요.

### 네 개의 이름만 먼저 정해도 설계가 달라진다

지금 당장 전체 middleware 프레임워크를 만들 필요는 없어요. 먼저 실행 경계에 이름을 붙이면 코드 리뷰에서 정책을 어디에 둘지 논의할 수 있어요.

| 후보 이름 | 책임 |
| --- | --- |
| beforeAgentRun | 실행 시작 전 입력 검증, 컨텍스트 로딩, 실행 기록 시작 |
| wrapModelRoute | 모델 호출 retry, fallback, quota 오류 정규화, schema 조건 확인 |
| wrapToolDispatch | 도구별 승인, rate limit, idempotency, tool retry |
| afterAgentRun | 결과 저장, cleanup, telemetry 마감, Slack 응답 후처리 |

이 이름들은 LangChain의 hook 이름을 그대로 가져온 게 아니라 NestJS 백엔드의 실행 단위에 맞춰 옮긴 것에 가까워요. 이 시스템의 모델 호출에는 단일 SDK 호출뿐 아니라 provider 선택과 fallback 정책도 들어가므로 beforeModel보다 wrapModelRoute가 더 맞아요. Slack 요청에서 실제 도구 호출까지 가는 길에도 dispatcher, 승인, 외부 API client가 함께 있어서 wrapToolCall보다 wrapToolDispatch가 더 맞고요.

먼저 확인할 것은 모델 라우팅 실패 기록이에요. primary 실패와 fallback 성공을 시도 단위의 append-only 이벤트로 남길 수 있는지 살펴봐야 해요. 현재 실행 기록 구조가 이를 담지 못한다면 hook에 이름을 붙여도 실패 과정을 관측하기는 어려워요.

### 참고 문서

- https://docs.langchain.com/oss/javascript/releases/langchain-v1
- https://docs.langchain.com/oss/javascript/langchain/middleware
- https://docs.langchain.com/oss/javascript/langchain/middleware/custom
- https://reference.langchain.com/javascript/langchain/index/createMiddleware
