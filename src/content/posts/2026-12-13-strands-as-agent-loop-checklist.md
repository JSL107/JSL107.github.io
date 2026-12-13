---
title: "Strands는 교체 대상보다 점검표에 가깝다"
description: "Strands Agents TypeScript SDK를 현재 Slack 기반 에이전트 구조에 대입해, 유지할 책임과 비교해 볼 기능을 구분한다."
pubDatetime: 2026-12-13T19:45:00+09:00
category: review
---

Slack에서 누군가 “오늘 할 일을 정리해 줘”라고 말해요. 요청은 라우터를 거쳐 담당 기능으로 넘어가고, 모델 선택기가 LLM을 골라요. 모델이 도구 호출을 요구하면 애플리케이션이 내부 유스케이스를 실행하고 실패하면 기록을 남긴 뒤 필요에 따라 재시도해요. 여기까지 만들고 나니 질문이 생겨요. 이 코드는 우리 시스템의 업무 로직일까요, 아니면 에이전트마다 다시 만들어야 하는 뼈대일까요?

Strands Agents TypeScript SDK를 공식 문서와 공식 저장소를 기준으로 읽고, 현재 Slack 기반 멀티 에이전트 구조에 대입해 봤어요. NestJS 서비스에 직접 붙여 실행해 본 결과는 아니에요. 제 판단에는 Strands가 당장 전면 교체할 대상이라기보다, 직접 만든 모델·도구 호출 루프가 어디까지 책임져야 하는지 점검할 기준에 가까워요.

## Strands가 감싸는 것은 실행 환경이 아니라 에이전트 루프다

Strands의 빠른 시작 문서는 “library, not platform”을 앞세워요. 에이전트를 만들려고 별도의 control plane, scheduler, database를 먼저 배포할 필요는 없어요. Express, Next.js, FastAPI 같은 기존 애플리케이션 안에서 Agent 객체를 만들고 호출해요.

TypeScript 예제에서도 그 방향을 볼 수 있어요.

```typescript
import { Agent } from '@strands-agents/sdk'

import express, { type Request, type Response } from 'express'

const app = express()

app.use(express.json())

app.post('/chat', async (req: Request, res: Response) => {
    // The agent lives in this process: no scheduler or database to reach.

    const agent = new Agent()

    const result = await agent.invoke(req.body.prompt)

    res.json({ reply: result.lastMessage })
})

app.listen(3000)
```

이 예제에서 눈여겨볼 것은 Express가 아니라 경계예요. HTTP 요청을 받은 뒤 Agent를 만들고 invoke()를 호출해요. NestJS에서도 컨트롤러나 Slack 핸들러가 요청을 받고 애플리케이션 서비스가 에이전트를 호출하는 모양이 돼요. Strands를 쓴다고 Slack Bolt, BullMQ, NestJS 모듈 구조를 버릴 필요는 없어요.

현재 시스템에서 사용자의 자연어 요청을 담당 기능으로 넘기는 라우터와 실행 기록을 남기는 계층은 그대로 남아요. Strands와 겹치는 부분은 그 아래에서 모델을 부르고 도구 호출을 해석한 뒤, 실행 결과를 다시 모델에게 넘기는 반복이에요.

### 모델은 에이전트에 전달하는 객체다

Strands에서는 모델 provider를 객체로 만들어 에이전트에 전달해요. 기본 provider는 Amazon Bedrock이고 Bedrock을 쓰려면 AWS 자격 증명과 모델 접근 권한이 필요해요. TypeScript 빠른 시작에는 Anthropic, OpenAI, Google provider 예제도 있어요. OpenAI를 쓸 때는 openai 패키지를 추가로 설치하고 OPENAI_API_KEY를 설정해요.

```bash
npm install openai

export OPENAI_API_KEY=
```

```typescript
import { Agent } from '@strands-agents/sdk'

import { OpenAIModel } from '@strands-agents/sdk/models/openai'

// Reads OPENAI_API_KEY from the environment.

const model = new OpenAIModel({ modelId: 'gpt-5.4' })

const agent = new Agent({ model })

const result = await agent.invoke('What is an agent harness, in one sentence?')

console.log(result.lastMessage)
```

그렇다고 모델 선택 코드를 곧바로 없앨 수 있다는 뜻은 아니에요. 업무 종류마다 primary 모델과 fallback 규칙이 있고 CLI 기반 provider로 구독 쿼터를 활용한다면 Strands의 provider 객체 하나로 바로 대체하기는 어려워요. 현재 구조가 API key 대신 로컬 CLI 인증을 쓴다면 OpenAI provider 예제와는 전제부터 달라요.

모델 선택기가 어디까지 책임져야 하는지 살펴볼 기준은 돼요. 선택기가 프롬프트 구성, 실행 기록, fallback, 도구 루프까지 모두 알고 있다면 책임이 너무 넓어진 신호일 수 있어요. 모델 선택은 provider 선택과 실패 처리까지만 맡기고, 도구 호출 반복은 별도 agent harness로 옮길 수 있는지 확인해 볼 만해요.

## 도구에는 입력 계약과 별도의 권한 정책이 필요하다

에이전트 도구 호출에서 위험한 순간은 모델이 무엇을 실행할지 정할 때예요. 함수 이름이 틀리거나 인자가 빠질 수 있고 실행해서는 안 되는 권한을 요청할 수도 있어요. Strands의 TypeScript 도구는 tool() 함수, 입력 schema, callback으로 호출점을 묶어요.

공식 custom tools 문서에는 이런 TypeScript 예제가 있어요.

```typescript
const weatherTool = tool({
  name: 'weather_forecast',
  description: 'Get weather forecast for a city',
  inputSchema: z.object({
    city: z.string().describe('The name of the city'),
    days: z.number().default(3).describe('Number of days for the forecast'),
  }),
  callback: (input) => {
    return `Weather forecast for ${input.city} for the next ${input.days} days...`
  },
})
```

Zod를 쓰면 런타임 입력 검증과 TypeScript 타입 추론을 함께 얻어요. 같은 문서는 JSON Schema 방식도 제공하지만 이 경우 callback 입력이 unknown으로 들어와 직접 캐스팅해야 해요. 도구 이름은 ^[a-zA-Z0-9_-]+$를 만족해야 하고 길이는 1~64자여야 해요. 이름이 잘못되면 모델에 보내기 전에 INVALID_TOOL_NAME으로 대체해요.

이 규칙은 내부 유스케이스를 도구로 노출할 때 바로 적용돼요. 예를 들어 PR 리뷰 기능을 Strands 도구로 감싼다면 입력에는 owner, repo, pullRequestNumber 같은 필드를 명시해야 해요. Slack 메시지 원문을 그대로 callback에 넘기는 방식은 도구 계약으로 보기 어려워요.

다만 schema가 검증하는 것은 입력 모양뿐이에요. 사용자가 그 저장소의 PR을 읽어도 되는지, 도구 호출을 감사 로그에 남겼는지, 재시도해도 부작용이 없는지는 별개의 문제예요. 현재 시스템의 권한 확인과 감사 기록은 callback 바깥의 정책 레이어에서 처리하고 도구는 내부 port나 usecase를 호출해야 해요. Strands의 tool 추상화는 도구를 모델에게 설명하고 호출하는 방법을 제공하지만 누구에게 허용할지는 정해 주지 않아요.

## 구조화 출력과 스트리밍은 접착 코드를 줄일 후보이다

LLM 기능을 업무 시스템에 붙이면 자유 텍스트를 객체로 바꿔야 할 때가 있어요. 오늘 할 일 목록, 주간 보고 초안, 이력서용 성과 요약, 리뷰 수용 여부 같은 결과는 사람이 읽을 문장이면서도 애플리케이션이 저장할 필드를 가져야 해요.

Strands는 TypeScript에서 Zod schema를 structuredOutputSchema로 넘기고, 결과를 result.structuredOutput에서 읽는 방식을 제공해요.

```typescript
import { Agent } from '@strands-agents/sdk'

import { z } from 'zod'

const PersonSchema = z.object({

name: z.string().describe('Name of the person'),

age: z.number().describe('Age of the person'),

occupation: z.string().describe('Occupation of the person'),

})

type Person = z.infer<typeof PersonSchema>

const agent = new Agent({

structuredOutputSchema: PersonSchema,

})

const result = await agent.invoke('John Smith is a 30 year-old software engineer')

const person = result.structuredOutput as Person

console.log(JSON.stringify(person, null, 2))
```

문서에 따르면 Strands는 schema를 tool specification으로 바꾸고 모델 응답을 검증한 뒤 validated object로 내놓아요. 검증 실패는 StructuredOutputError로 처리해요. 기능마다 JSON 파싱, 필드 누락 처리, fallback 문구를 따로 구현했다면 현재의 output parser들과 비교해 볼 가치가 있어요. 다만 provider별로 “schema를 건 요청은 fallback하지 않는다” 같은 안전 규칙이 있다면 실제로 어떻게 실패하는지와 언제 재시도할 수 있는지 확인해야 운영 정책을 정할 수 있어요.

Strands TypeScript 1.0 소개 글에는 agent.stream()이 async iterator를 반환하고 이벤트 타입에 따라 chunk를 처리하는 예제가 있어요.

```typescript
import { Agent } from '@strands-agents/sdk'

for await (const event of agent.stream('Tell me a story')) {
  if (event.type === 'modelStreamUpdateEvent') {
    // Handle each chunk as it arrives
  }
}
```

Slack 봇에서 스트리밍은 토큰을 그대로 보여 주기보다 실행 상태를 어디까지 관측할 수 있느냐와 관련돼요. Slack 응답은 즉시 ack를 보내고, 이후 메시지를 갱신하거나 새 메시지를 붙이는 방식으로 UX를 만들어요. 긴 작업에서는 실행 기록, 큐 상태, 실패 사유가 중요해요.

TypeScript 1.0 글은 plugin이 invocation, model call, tool execution 등 15개 이상의 lifecycle event에 hook을 걸 수 있다고 소개해요. 모델 호출과 도구 실행 전후의 기록을 이 이벤트로 옮길 수 있을지는 실제 hook payload에 현재 감사 로그가 필요로 하는 필드가 담기는지에 달려 있어요.

## TypeScript v1의 전제도 함께 봐야 한다

Strands TypeScript SDK는 1.0으로 소개됐고 공식 저장소는 Python과 TypeScript SDK를 함께 담은 monorepo로 정리돼 있어요. 저장소에는 lifecycle controls, tools, structured output, MCP, memory, sessions, tracing, evals 같은 항목이 나와요. 그렇다고 TypeScript 쪽이 Python만큼 성숙했다고 가정할 수는 없어요. 공식 quickstart는 Python quickstart를 “full feature access”로 구분해요. TypeScript 문서에서도 Node.js 요구 버전이 본문에는 22+, 코딩 에이전트용 프롬프트 부분에는 20+로 다르게 나와요. 운영에 도입하기 전 최소 실행 환경과 CI 기준부터 고정해야 해요.

provider가 요구하는 조건도 비용과 연결돼요. Bedrock 기본값을 쓰려면 AWS 계정, 자격 증명, 모델 접근 권한이 필요하고 OpenAI를 쓰려면 optional dependency와 API key가 필요해요. 현재 로컬 CLI provider로 ChatGPT나 Claude 구독 환경을 호출한다면 Strands provider로 바꾸는 순간 비용 모델과 인증 모델이 달라져요.

Strands를 LangGraph 같은 외부 워크플로우 실행 구조와 비교할 때도 역할을 구분해야 해요. Strands는 앱 안에서 쓰는 harness에 가까워요. 상태 머신, 장기 실행 워크플로우, 운영용 control plane을 강하게 가져오는 선택은 아니에요.

| 선택지 | 얻는 것 | 내주는 것 |
| --- | --- | --- |
| 직접 구현한 루프 유지 | 인증·감사·재시도 정책을 완전히 통제한다 | provider/tool/streaming 접착 코드가 계속 늘어난다 |
| Strands 부분 도입 | Agent, provider, tool, structured output 경계를 비교적 표준화한다 | SDK 성숙도와 provider 전제에 맞춰야 한다 |
| 외부 워크플로우 플랫폼 도입 | 복잡한 상태 전이와 관측을 플랫폼에 맡길 수 있다 | 기존 NestJS·Slack·큐 구조와 실행 주도권이 흔들릴 수 있다 |

## 첫 실험은 작은 도구 루프에서 시작한다

현재 시스템은 Slack 요청을 담당 기능으로 넘기는 라우팅, 실행의 시작·성공·실패·근거를 남기는 기록, 모델과 도구를 업무 기능에 연결하는 부분으로 이뤄져 있어요. Strands가 직접 맞닿는 곳은 세 번째예요. 결정론적인 계산이나 조회 기능은 Strands 도구로 노출할 수 있지만 기능 자체를 Strands 안으로 옮길 필요는 없어요. 라우팅 실패 기록, 실패한 실행의 재시도, 큐를 통한 비동기 작업도 기존 구조가 맡아요.

첫 실험은 읽기 전용 도구 하나를 가진 agent를 별도 NestJS provider로 감싸는 편이 맞아요. PR 정보를 읽어 요약하는 도구라면 부작용이 작고 실패 후 재시도할지 판단하기도 비교적 쉬워요. 도구 schema와 callback으로 감쌌을 때 기존 usecase/port 구조가 더 명확해지는지, Strands의 invoke/stream 결과와 lifecycle hook만으로 현재 실행 기록에 필요한 근거를 남길 수 있는지 확인할 수 있어요. 답이 애매하면 도입 범위를 넓히지 않는 편이 맞아요.

구조화 출력은 별도로 비교할 수 있어요. 보고서 초안처럼 자유 텍스트가 중요한 기능보다 리뷰 답변 수용 여부나 자연어 파라미터 추출처럼 결과 schema가 작은 기능부터 보는 게 좋아요. 작은 Zod schema에서 실패와 재시도 양상을 현재 parser와 나란히 본 뒤 확장 여부를 판단하면 돼요.

Strands를 붙였을 때 살필 것은 코드 양만이 아니에요. 도구 호출과 출력 검증의 책임 경계가 지금보다 선명해지는지가 이 실험의 판단 기준이에요.

## 참고한 출처

- https://strandsagents.com/docs/user-guide/sdk/quickstart/overview
- https://strandsagents.com/docs/user-guide/sdk/quickstart/typescript
- https://strandsagents.com/docs/user-guide/sdk/model-providers/openai
- https://strandsagents.com/docs/user-guide/sdk/tools/custom-tools
- https://strandsagents.com/docs/user-guide/sdk/agents/structured-output
- https://strandsagents.com/blog/strands-agents-typescript-v1
- https://github.com/strands-agents/harness-sdk
