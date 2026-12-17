---
title: "새 MCP 설계에서 Sampling을 쓰지 않기로 한 이유"
description: "MCP Sampling의 deprecation과 MRTR의 역할을 살펴보고, Slack 에이전트의 모델 판단을 서버 라우터에 두기로 한 이유를 정리한다."
pubDatetime: 2026-12-17T19:51:00+09:00
category: review
---

Slack 에이전트의 도구가 실행 도중 모델 판단을 필요로 할 때, 그 호출을 어디에 둘지가 새 설계의 갈림길이에요. 이 글은 MCP TypeScript SDK v2 문서, SEP-2577, 2026-07-28 MRTR 문서를 바탕으로 내린 설계 판단이지, 실제 MCP 서버의 부하나 장애를 측정한 결과는 아니에요.

## Sampling은 클라이언트의 모델을 빌리는 방식이었다

PR 리뷰를 만들려면 diff를 읽고 위험도를 가려야 해요. 하루 할 일을 정리할 때는 외부 작업 목록과 사용자의 문장을 함께 보고 우선순위를 잡아야 하고요. 영상 자막을 요약하거나 보고서 문장을 다듬을 때도 도구가 데이터를 가져오는 데서 끝나지 않고 중간에 한 번 더 판단해야 하는 순간이 생겨요.

MCP Sampling에서는 서버가 LLM provider를 직접 부르지 않아요. 서버의 tool handler가 sampling/createMessage 요청을 보내면 연결된 클라이언트가 자기 모델로 completion을 만들고 결과를 돌려줘요. 서버는 모델 API key를 몰라도 되고 클라이언트는 자기 정책에 따라 모델을 고를 수 있어요. TypeScript SDK v2 문서의 summarize 예시도 입력 text를 받은 handler가 중간에 ctx.mcpReq.requestSampling을 호출하는 구조예요.

```typescript
server.registerTool(
  'summarize',
  {
    description: 'Summarize text using the client LLM',
    inputSchema: z.object({ text: z.string() })
  },
  async ({ text }, ctx) => {
    const response = await ctx.mcpReq.requestSampling({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Summarize in one sentence:\n\n${text}`
          }
        }
      ],
      maxTokens: 500
    });

    return {
      content: [
        {
          type: 'text',
          text: `Model (${response.model}): ${JSON.stringify(response.content)}`
        }
      ]
    };
  }
);
```

내 시스템에 대입하면 PR 리뷰를 만드는 쪽이 diff를 읽다가 중간 요약을 외부 호스트 모델에 맡기는 상황과 닮았어요. 다만 그 순간부터 서버의 중요한 결정은 클라이언트 capability에 달려요. 클라이언트가 sampling capability를 선언하지 않았거나 sampling/createMessage handler를 등록하지 않았다면 호출은 실패해요.

SDK 문서에 따르면 enforceStrictCapabilities: true를 켰을 때 선언되지 않은 capability를 호출하면 handler 안에서 보통의 error tool result로 돌아와요. 안전하게 실패하더라도 Slack 백엔드의 도구가 작동하는지가 사용자가 연결한 MCP 클라이언트마다 달라진다는 점은 제품 설계에 부담이에요.

## Deprecation은 모델 호출의 책임을 다시 묻게 한다

Sampling이 deprecated 된 것을 기능 자체의 실패로 볼 필요는 없어요. SEP-2577에 따르면 MCP는 프로토콜 표면을 최소한으로 유지하려고 하고 채택률이 낮으면서 구현 부담이 큰 기능은 제거 후보에 올려요. Sampling이 그 조건에 해당했어요.

클라이언트가 맡아야 할 일은 human-in-the-loop 승인부터 모델 선택, 보안 검토, tool loop 지원까지 이어져요. 서버가 모델 호출을 요청하면 클라이언트는 그 요청을 사용자에게 보여 줄지, 어떤 모델에 보낼지, 모델이 다시 도구를 부르면 어떻게 처리할지 결정해야 해요.

2026-07-28에서 Sampling은 deprecated registry에 올라 있고 migration path는 “LLM provider API와 직접 통합”이에요. earliest removal은 2027-07-28 이후 첫 revision으로 표시돼 있어요. 기존 연결이 당장 끊긴다는 뜻은 아니지만 새 기능을 Sampling 위에 쌓지 않기로 판단한 근거예요.

| 선택지 | 얻는 것 | 내주는 것 |
| --- | --- | --- |
| 클라이언트 Sampling | 서버가 모델 key를 보관하지 않아도 된다. 클라이언트의 모델 정책을 활용한다. | 클라이언트별 지원 편차, 승인 UI, 모델 선택, tool loop 처리가 설계 변수로 들어온다. |
| 서버 직접 호출 | 라우팅, fallback, quota, 감사 로그를 서버 한곳에서 관리한다. | 서버가 provider 인증과 비용, 모델 정책을 직접 책임져야 한다. |
| 사용자 입력 재요청 | 승인과 추가 정보를 명시적으로 받는다. Slack 같은 비동기 UI와 맞는다. | handler가 재진입 가능해야 하고 중간 상태를 신뢰하지 않도록 설계해야 한다. |

사용자의 승인이나 추가 정보가 필요한 경우는 모델 호출과 구분해야 해요. MRTR은 그런 입력 흐름을 다뤄요.

## MRTR은 필요한 입력을 받고 요청을 다시 실행한다

2026-07-28 MCP에서는 서버에 추가 입력이 필요하면 input_required 결과를 반환해요. 클라이언트가 그 안의 요청을 처리하고 원래 요청을 다시 보내는 흐름을 Multi Round-Trip Requests, 줄여서 MRTR이라고 불러요.

MRTR 예시에서는 서로 다른 입력 요청이 한 결과 안에 담겨요. 하나는 사용자에게 GitHub username을 묻는 elicitation/create이고 다른 하나는 클라이언트 모델에게 프랑스 수도를 묻는 sampling/createMessage예요.

```json
{
  "github_login": {
    "method": "elicitation/create",
    "params": {
      "mode": "form",
      "message": "Please provide your GitHub username",
      "requestedSchema": {
        "type": "object",
        "properties": {
          "name": { "type": "string" }
        },
        "required": ["name"]
      }
    }
  },
  "capital_of_france": {
    "method": "sampling/createMessage",
    "params": {
      "messages": [
        {
          "role": "user",
          "content": {
            "type": "text",
            "text": "What is the capital of France?"
          }
        }
      ],
      "systemPrompt": "You are a helpful assistant.",
      "maxTokens": 100
    }
  }
}
```

이 예시를 그대로 제품에 넣을 필요는 없어요. 사용자에게 승인을 받거나 누락된 값을 묻는 일은 Slack의 “즉시 응답 후 업데이트” UX와 맞아요. 반면 서버에 이미 모델 라우터가 있다면 중간 판단을 클라이언트 Sampling으로 보낼 이유는 약해요.

MRTR에서는 재시도 방식을 잘 설계해야 해요. 서버는 requestState라는 opaque string에 필요한 맥락을 담을 수 있지만 클라이언트가 이를 해석하거나 수정해서는 안 돼요. 서버도 재진입 때 받은 requestState와 inputResponses를 공격자가 만든 입력처럼 검증해야 해요. handler는 한 번 실행한 자리에서 이어 가는 방식이 아니라, 답변이 추가된 요청을 처음부터 다시 실행하는 방식으로 짜야 해요.

## Slack 에이전트의 모델 판단은 서버 라우터에 둔다

내 Slack 기반 멀티 에이전트 백엔드에서는 Sampling보다 서버가 직접 호출하는 편이 자연스러워요. 이미 모델 라우터가 요청 유형에 따른 provider 선택, fallback, 실패 기록, quota 안내를 맡고 있거든요. 도구 서버에서 중간 판단이 필요하다면 그 판단도 같은 라우터를 거쳐야 운영자가 나중에 답이 나온 이유를 추적할 수 있어요.

PR 리뷰는 diff에서 위험한 변경을 골라야 하고 업무 로그는 여러 실행 기록을 합쳐 요약해야 해요. 영상 자막과 화면 프레임 분석에도 중간 요약이 필요해요. 이런 판단을 라우터에 두면 모델 교체, fallback, 감사 로그가 흩어지지 않아요.

휴가 잔여일 계산이나 일정 등록처럼 결정론적 계산이 중심인 기능은 Sampling이나 서버 모델 호출과 거리가 있어요. 자연어에서 날짜나 파라미터를 뽑을 때는 LLM을 쓸 수 있어도, 잔여일 계산 자체를 모델에 맡겨서는 안 돼요.

배포 확인, 외부 전송, 민감한 기록 수정처럼 명시적 동의가 필요한 흐름은 MRTR식으로 생각할 만해요. Slack에서는 처음 요청을 받으면 즉시 ack하고 버튼이나 모달로 추가 입력을 받은 뒤 같은 작업을 재시도하는 식이에요. 이때 임시 상태를 어떻게 저장하든 중복 실행과 만료를 검증해야 해요.

새 기능의 tool handler에 LLM 판단이 필요하면 기본값은 서버 모델 라우터 직접 호출로 둬요. 클라이언트 Sampling은 호스트 모델을 반드시 써야 한다는 제품 요구가 있고 capability 차이를 감당할 UI와 fallback도 있을 때만 검토해요. MRTR은 우선 사용자 승인이나 누락된 파라미터를 다시 받는 흐름에 적용해요. 재시도된 요청이 같은 작업을 두 번 실행하지 않도록 idempotency key나 실행 기록을 설계하는 일은 남아 있어요.

먼저 현재 에이전트에서 도구 실행 중 LLM 판단이 숨어 있는 곳을 목록으로 만들어요. PR 리뷰, 업무 로그, 영상 분석은 넣을 후보이고 일정 등록과 휴가 계산은 제외할 후보예요.

## 출처

- https://ts.sdk.modelcontextprotocol.io/v2/servers/sampling.html
- https://ts.sdk.modelcontextprotocol.io/v2/servers/input-required.html
- https://modelcontextprotocol.io/seps/2577-deprecate-roots-sampling-and-logging
- https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr
- https://modelcontextprotocol.io/specification/2026-07-28/deprecated
