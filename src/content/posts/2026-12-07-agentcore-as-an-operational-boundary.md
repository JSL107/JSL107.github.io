---
title: "AgentCore는 대체재보다 경계선이다"
description: "Slack 멀티 에이전트 시스템에 AgentCore를 대입해 Runtime, Gateway, Observability로 넘길 책임과 직접 유지할 책임을 구분한다."
pubDatetime: 2026-12-07T19:47:00+09:00
category: review
---

Slack 요청 하나를 오래 실행하는 에이전트가 처리하려면 모델 호출만으로는 부족해요. 라우팅과 세션 격리, 도구 권한, 재시도, 실행 기록까지 운영해야 해요. 이 글은 AgentCore를 AWS 계정에 배포해 측정한 결과가 아니라, 공식 문서와 TypeScript SDK README, 공식 샘플 저장소를 TypeScript·NestJS 기반 Slack 멀티 에이전트 시스템에 대입해 살펴본 조사예요.

## 에이전트를 오래 돌리면 실행면이 복잡해진다

Slack 요청은 “오늘 할 일 정리해줘”처럼 짧을 수도 있고 “이 PR을 읽고 리뷰해줘”처럼 외부 시스템을 건드릴 수도 있어요. 요청을 맡을 기능을 고르고 실행 기록을 남겨야 하며 실패했을 때 재시도할 수 있도록 모델 CLI 프로세스도 띄워야 해요. 세션 격리와 토큰·외부 도구 권한도 다뤄야 하고요. 사용자가 기다리는 동안 일부 결과를 보내려면 streaming이 필요해요.

어느 순간부터는 “어떤 모델을 쓸까”보다 “에이전트 실행면을 어디까지 직접 가질 것인가”가 문제가 돼요.

## AgentCore가 제안하는 운영 경계

Amazon Bedrock AgentCore는 에이전트를 프로덕션에서 실행하는 데 필요한 모듈형 인프라를 중심에 둬요. Runtime, Gateway, Memory, Identity, Browser, Code Interpreter, Observability를 따로 제공해 필요한 것만 조합할 수 있어요. Runtime에는 어떤 프레임워크나 커스텀 로직도 올릴 수 있고 Bedrock 밖의 모델을 쓰는 경우도 전제해요. TypeScript SDK 역시 Strands, Vercel AI SDK, LangChain이나 직접 만든 로직을 붙일 수 있다고 설명해요. AgentCore가 맡으려는 것은 추론 자체보다 세션, 실행, 인증, 도구, 추적의 경계예요.

| 직접 운영하는 방식 | AgentCore가 제안하는 경계 |
| --- | --- |
| NestJS 핸들러가 요청을 받고 내부 유스케이스로 분기한다 | Runtime protocol을 따르는 HTTP 서버가 entrypoint가 된다 |
| BullMQ나 자체 worker가 장기 실행을 담당한다 | Runtime이 장기 세션과 session isolation을 제공한다 |
| CLI spawn 환경을 직접 격리한다 | 세션별 VM-level isolation을 전제로 한다 |
| 도구별 인증과 토큰 주입을 직접 구현한다 | Gateway와 Identity가 ingress/egress auth를 맡는다 |
| 실행 로그와 감사 기록을 DB에 남긴다 | CloudWatch·OpenTelemetry 호환 trace와 연결한다 |

지금까지 읽은 자료를 기준으로 보면 AgentCore는 기존 시스템을 당장 갈아엎을 대상이라기보다, 무엇을 계속 코드로 유지하고 무엇을 managed boundary로 넘길 수 있을지 비교하는 기준에 가까워요.

## Runtime 예제는 작지만 실행 계약은 분명하다

TypeScript SDK에서 먼저 눈에 들어오는 건 BedrockAgentCoreApp이에요. 임의의 agent logic을 AgentCore Runtime protocol에 맞는 HTTP 서버로 감싸는 클래스예요. 기본으로 GET /ping health check와 POST /invocations invocation endpoint를 제공하고 handler가 async generator를 반환하면 Server-Sent Events로 stream을 보내요.

공식 README의 빠른 시작 예제는 이런 형태예요.

```typescript
import { BedrockAgentCoreApp } from 'bedrock-agentcore/runtime'
import { Agent, BedrockModel } from '@strands-agents/sdk'
import { z } from 'zod'

const agent = new Agent({
  model: new BedrockModel({ modelId: 'global.amazon.nova-2-lite-v1:0' }),
})

const app = new BedrockAgentCoreApp({
  invocationHandler: {
    requestSchema: z.object({ prompt: z.string() }),
    process: async function* (request) {
      for await (const event of agent.stream(request.prompt)) {
        if (event.type === 'modelContentBlockDeltaEvent' && event.delta?.type === 'textDelta') {
          yield { event: 'message', data: { text: event.delta.text } }
        }
      }
    },
  },
})

app.run()
```

이 예제에서는 모델 이름보다 handler의 모양을 볼 만해요. requestSchema가 entrypoint 입력을 검증하고 process가 stream 가능한 실행 함수가 돼요. 지금 Slack 기반 시스템에 대입하면 prompt 하나로는 부족해요. 요청을 담당 기능으로 라우팅한 결과와 사용자 식별자, Slack thread 정보, 실행 기록 ID, 재시도 여부, 감사 로그 correlation key까지 필요해요.

Runtime README는 context.sessionId, headers, workloadAccessToken, requestId, oauth2CallbackUrl을 설명해요. 특히 POST /invocations에는 X-Amzn-Bedrock-AgentCore-Runtime-Session-Id header가 필요하고 missing sessionId는 400 Bad Request로 처리돼요.

```plain text
POST /invocations
X-Amzn-Bedrock-AgentCore-Runtime-Session-Id: slack-thread-or-run-session-id
Content-Type: application/json

{
  "prompt": "오늘 할 일을 정리해줘"
}
```

이 HTTP 예시는 공식 문서의 endpoint와 header 계약을 바탕으로 한 최소 요청 형태예요. Slack 기반 시스템에서는 이 session id를 Slack thread, 내부 실행 기록, 장기 대화 상태 중 무엇에 맞출지 먼저 정해야 해요. session id를 잘못 잡으면 Runtime의 장기 세션이 도움이 되기는커녕 상태를 오염시켜요.

## Gateway는 도구 보안 경계에 가깝다

AgentCore Gateway는 기존 API, Lambda, HTTP 서비스, SaaS를 agent가 호출할 수 있는 tool target으로 만들어요. 공식 문서는 Gateway를 agentic traffic의 single secure entry point라고 설명해요. agent가 도구·다른 agent·모델로 나가는 통로를 한곳에서 인증하고 통제하는 역할에 가까워요.

PR 리뷰를 만드는 기능은 GitHub API를 읽고, 업무 로그를 만드는 기능은 Slack 대화와 작업 기록을 봐요. 일정 등록 기능은 자연어 날짜를 해석해 저장해요. 지금은 각 기능이 필요한 인증과 호출 방식을 제각기 갖고 있어요. Gateway를 도입한다면 이 도구들을 “에이전트가 부를 수 있는 target”으로 등록하고 ingress와 egress auth를 중앙에서 다루게 돼요.

Gateway를 만들 때는 inbound authorization과 invocable target을 설정해야 해요. target에는 Lambda, REST API 같은 도구의 위치와 인증 요구사항, 요청 변환 규칙이 들어가요. 생성할 때 semantic search를 켤 수 있지만 문서에 따르면 gateway를 만든 뒤에는 이 설정을 바꿀 수 없어요. 권한 모델에는 IAM과 workload identity가 들어가고, 경우에 따라 Cedar policy engine도 쓰여요.

작은 개인 시스템에서 도구 호출 코드 몇 줄을 줄이려고 Gateway부터 붙이는 건 좋은 출발점이 아니에요. 도구가 늘어나고 agent마다 같은 API 인증을 반복하거나, 어떤 agent가 어떤 도구를 호출하는지 중앙에서 막고 감사해야 할 때 의미가 생겨요. 지금은 GitHub·Slack·일정 저장소를 바로 옮기기보다 인증이 복잡하고 재사용이 많은 tool 하나를 골라 비교 실험하는 편이 맞아요.

## Observability는 기존 감사 로그 옆에 붙는다

AgentCore Observability는 CloudWatch를 중심으로 해요. 기본 metrics는 Runtime, Memory, Gateway, built-in tools, Identity resource에서 볼 수 있어요. custom span·trace·metric을 남기려면 ADOT, 즉 AWS Distro for OpenTelemetry SDK를 agent code에 넣어야 해요. CloudWatch Transaction Search와 X-Ray trace destination도 설정해야 해요.

자체 실행 기록은 사용자가 “왜 이 답이 나왔는지”, “어떤 입력으로 실패했는지”, “재실행 가능한지” 확인하는 업무 감사 로그예요. OpenTelemetry span은 latency, dependency, error propagation, session correlation을 살피는 운영 telemetry에 가까워요. 그래서 CloudWatch trace만으로 내부 실행 기록 DB를 대체하기는 어려워요.

Runtime context의 requestId와 sessionId를 내부 실행 기록에 correlation key로 넣으면 Slack 요청 하나가 라우터와 담당 기능, 모델 호출, 외부 도구 호출을 거쳐 최종 응답에 이르기까지의 흐름을 내부 DB와 CloudWatch trace 양쪽에서 따라갈 수 있어요.

```typescript
const handler = async (request, context) => {
  return {
    sessionId: context.sessionId,
    requestId: context.requestId,
  }
}
```

위 예제는 Runtime README의 context 필드를 최소한으로 드러낸 형태예요. 실제 시스템에서는 이 값을 실행 기록을 만들 때 저장하고 모델 호출 span이나 도구 호출 span의 attribute에도 반복해서 넣어야 해요. 그러려면 어떤 id로 두 기록을 연결할지 먼저 정해야 해요.

## 지금 구조에서 바꿀 곳과 남길 곳

Slack 멀티 에이전트 시스템에서 AgentCore Runtime과 가장 직접 맞닿는 곳은 자연어 요청을 담당 기능으로 넘기는 라우터, 모든 실행의 시작·종료·실패를 기록하는 계층, 모델 CLI를 고르고 호출하는 계층, 장기 작업과 세션을 다루는 worker·local session 계층이에요.

Runtime으로 옮겨볼 만한 것은 worker와 session boundary예요. 지금은 요청을 받은 서버가 내부 큐나 프로세스 실행을 조율해요. AgentCore Runtime을 쓴다면 각 담당 기능을 Runtime handler로 감싸고 sessionId를 기준으로 장기 세션을 유지하는 구조를 실험할 수 있어요. streaming은 사용자가 긴 리뷰나 보고서를 기다리는 동안 부분 결과를 받아보는 Slack 응답 UX와도 맞물려요.

“어떤 요청이 어떤 담당 기능으로 가야 하는가”는 이 시스템의 제품 로직이에요. 사용자가 보는 업무 감사 로그와 재시도 근거, 실패 사유 요약도 CloudWatch trace만으로는 대체할 수 없어요. CLI 구독 쿼터와 fallback 정책, 특정 출력 schema에서 fallback을 막는 규칙 역시 자체 모델 라우팅 계층의 운영 정책이에요.

단순한 휴가 잔여 계산이나 자연어 날짜를 규칙으로 해석해 저장하는 기능은 AgentCore Runtime으로 옮겨도 얻는 게 적어요. 모델 호출이 핵심이 아니고 장기 세션이나 도구 인증도 복잡하지 않거든요. 이런 기능까지 managed runtime에 올리면 배포·IAM·관측성 설정 비용만 늘어나요.

## 도입 판단과 다음 실험

공식 TypeScript SDK와 샘플에는 BedrockAgentCoreApp, requestSchema, SSE streaming, A2A protocol support, Code Interpreter와 Browser tool 예제가 있어요. SDK README는 Node.js 20+, AWS credentials, AgentCore access를 전제로 해요. Runtime README에는 protocol endpoint와 required session header, error handling, health check, async task tracking까지 정리돼 있어요.

그런데 같은 README의 feature 목록에는 Gateway와 Observability가 “coming soon”으로 표시된 부분도 있어요. 반면 AWS Developer Guide에는 Gateway와 Observability 문서가 따로 있어요. 서비스 기능과 TypeScript SDK의 편의 wrapper가 같은 속도로 성숙하지 않을 수 있다는 뜻이에요. “공식 문서에 있다”와 “내 TypeScript 코드에서 자연스럽게 쓴다”는 구분해야 해요.

AWS 계정·IAM·리전·CloudWatch 운영이 아직 시스템의 기본 전제가 아니라면 AgentCore는 시스템을 단순하게 만들기보다 플랫폼 의존성을 먼저 가져와요. 작은 규모에서 이미 NestJS와 queue, DB 감사 로그만으로 충분히 관측할 수 있다면 더 그렇고요. 반대로 여러 agent가 같은 도구 인증을 반복하고 코드 실행이나 브라우저 자동화처럼 격리가 중요한 작업이 늘어나며 장기 세션의 상태 오염이 실제 위험이 된다면 검토할 가치가 커져요.

첫 실험은 기존 모델 라우팅 결과를 BedrockAgentCoreApp handler 안에서 호출하는 얇은 adapter를 설계하는 정도면 충분해요. 입력 DTO에는 최소한 사용자 prompt와 담당 기능 식별값, 내부 실행 기록 ID, Slack thread key가 필요해요. Runtime의 context.sessionId를 내부 session key와 일치시킬지, 별도 correlation key로 둘지도 정해야 해요.

다음으로는 내부 실행 기록에 requestId와 sessionId를 저장하도록 schema를 바꿀지 검토해야 해요. 이 값이 있어야 나중에 ADOT custom span과 CloudWatch trace를 자체 감사 로그에 연결할 수 있어요. 연결할 id가 없으면 trace를 켜도 운영자가 보는 화면에서 두 기록이 따로 놀아요.

### 참고한 출처

- https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/what-is-bedrock-agentcore.html
- https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/gateway.html
- https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/gateway-create.html
- https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/observability-configure.html
- https://github.com/aws/bedrock-agentcore-sdk-typescript
- https://github.com/aws/bedrock-agentcore-sdk-typescript/blob/main/src/runtime/README.md
- https://github.com/awslabs/bedrock-agentcore-samples-typescript
