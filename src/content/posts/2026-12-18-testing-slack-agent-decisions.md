---
title: "Slack 에이전트의 판단을 테스트로 확인하기"
description: "LangSmith Vitest/Jest evals로 Slack 에이전트의 의도 분류와 fallback 정책을 평가하는 방법과 도입 시 확인할 제약을 살펴본다."
pubDatetime: 2026-12-18T19:47:00+09:00
category: review
---

Slack에서 “오늘 할 일 정리해줘”라고 보냈는데 어느 날부터 엉뚱한 담당자에게 넘어간다고 해봐요. 서버는 200을 반환하고 로그에도 예외가 없지만 사용자가 원한 일은 실패한 거예요. 이 글에서는 LangSmith의 Vitest/Jest evals와 tracing 문서를 현재 TypeScript·NestJS 기반 Slack 멀티 에이전트 구조에 대입해 검토했어요. 직접 레포에 붙여 실행한 결과는 아니에요.

## 품질 회귀는 테스트 실패처럼 보여야 한다

LLM이 들어간 시스템에서는 회귀가 조용히 찾아와요. 라우터 프롬프트 한 줄을 바꿨더니 휴가 계산 요청이 일정 등록 쪽으로 가거나, 모델 fallback 정책을 손봤더니 재시도해야 할 실행을 “이미 끝난 작업”으로 판단할 수 있어요. 컴파일러나 기존 테스트로는 이런 변화를 대부분 잡아내지 못해요. 테스트는 “호출이 되었는가”를 보지만 실제 문제는 “판단이 바뀌었는가”에 있으니까요.

LangSmith Vitest/Jest evals를 쓰면 익숙한 테스트 러너 안에서 평가를 실행할 수 있어요. *.eval.ts 파일을 만들고 pnpm eval 같은 별도 명령으로 실행해요. 각 테스트 케이스는 LangSmith dataset example처럼 기록하고 로컬 assertion에 실패하면 CI도 실패할 수 있어요. 테스트 단계에서 “이번 PR이 의도 분류 품질을 흔들었는가?”를 물을 수 있는 셈이죠.

일반 단위 테스트는 보통 결정론적인 입력과 출력을 살펴봐요. eval에는 입력과 기대 출력, 실제 출력, 평가 점수, trace를 한 묶음으로 남겨요. 모델이나 프롬프트를 바꾼 뒤에도 같은 입력 묶음을 다시 실행해 비교할 수 있죠. 한 번 정답을 맞혔는지보다 같은 기준으로 계속 비교할 수 있는 재현 조건이 중요해요.

## 일반 테스트와 eval은 따로 실행한다

LangSmith 문서는 일반 테스트와 eval을 함께 실행할 수는 있지만 설정과 파일 패턴은 따로 두기를 권해요. eval은 느리고 외부 API 키가 필요하며 reporter도 달라요. 일반 pnpm test에 섞으면 모든 PR에서 LLM 호출 비용과 지연을 감수해야 해요. ls.vitest.config.ts를 따로 두고 *.eval.ts만 잡는 방식이 안전해요.

공식 Vitest 설정에서 봐야 할 부분은 다음과 같아요.

```typescript
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["**/*.eval.?(c|m)[jt]s"],
    reporters: ["langsmith/vitest/reporter"],
    setupFiles: ["dotenv/config"],
    testTimeout: 30000,
  },
});
```

include로 일반 spec과 eval을 분리하고 reporters에는 LangSmith reporter를 붙여요. setupFiles는 .env의 API 키를 읽게 해요. testTimeout: 30000은 일반 함수보다 오래 걸리는 LLM 호출을 고려한 설정이고 30000의 단위는 밀리초예요. 공식 예제 값이므로 실제 시스템에서는 CLI 호출 시간과 evaluator 수에 맞춰 늘릴 수 있어요.

실행 명령도 일반 테스트와 따로 둬요.

```json
{
  "name": "YOUR_PROJECT_NAME",
  "scripts": {
    "eval": "vitest run --config ls.vitest.config.ts"
  },
  "dependencies": {
    "..."
  },
  "devDependencies": {
    "..."
  }
}
```

vitest run은 CI에서 한 번 실행하고 결과를 남기는 흐름에 맞아요. Vitest의 기본 watch 흐름에서 LLM evaluator를 반복 실행하면 비용과 실행 시간이 달라져요.

## describe와 test가 dataset과 example이 된다

LangSmith의 Vitest/Jest 통합에서는 테스트 문법으로 평가를 정의해요. Vitest의 기본 describe 대신 langsmith/vitest의 wrapper를 쓰고, Jest라면 langsmith/jest를 써요. 공식 SQL 생성 예제를 보면 구조를 이해하기 쉬워요.

```typescript
import * as ls from "langsmith/vitest";
import { expect } from "vitest";
// import * as ls from "langsmith/jest";
// import { expect } from "@jest/globals";
import OpenAI from "openai";
import { traceable } from "langsmith/traceable";
import { wrapOpenAI } from "langsmith/wrappers/openai";

// Add "openai" as a dependency and set OPENAI_API_KEY as an environment variable
const tracedClient = wrapOpenAI(new OpenAI());

const generateSql = traceable(
  async (userQuery: string) => {
    const result = await tracedClient.chat.completions.create({
      model: "gpt-5.4-mini",
      messages: [
        {
          role: "system",
          content:
            "Convert the user query to a SQL query. Do not wrap in any markdown tags.",
        },
        {
          role: "user",
          content: userQuery,
        },
      ],
    });
    return result.choices[0].message.content;
  },
  { name: "generate_sql" }
);

ls.describe("generate sql demo", () => {
  ls.test(
    "generates select all",
    {
      inputs: { userQuery: "Get all users from the customers table" },
      referenceOutputs: { sql: "SELECT * FROM customers;" },
    },
    async ({ inputs, referenceOutputs }) => {
      const sql = await generateSql(inputs.userQuery);
      ls.logOutputs({ sql });
      expect(sql).toEqual(referenceOutputs?.sql);
    }
  );
});
```

ls.describe()는 평가를 묶고, ls.test() 하나가 예제 하나에 해당해요. inputs는 모델이나 애플리케이션에 넣을 입력이고 referenceOutputs는 기대값이에요. ls.logOutputs()로 실제 출력을 LangSmith에 남겨요. expect assertion은 로컬 테스트 결과에도 반영되고 LangSmith에는 pass feedback key로 기록돼요.

Slack 멀티 에이전트에 적용한다면 SQL 대신 “자연어 요청을 어느 담당자에게 넘길 것인가”를 평가해요. 사용자 메시지를 입력으로, 담당 작업 종류를 기대 출력으로, 라우터가 고른 작업 종류를 실제 출력으로 두는 거죠. “휴가가 며칠 남았는지 알려줘”는 휴가 잔여 계산 쪽으로, “이번 PR 리뷰해줘”는 PR 리뷰를 만드는 쪽으로 가야 해요. 이런 사례는 deterministic assertion으로 시작할 수 있어요.

## trace로 실패한 판단을 다시 본다

pass/fail만 남기면 라우터가 의도를 잘못 읽었는지, fallback으로 다른 모델이 답했는지, 도구 호출 전 prompt가 흔들렸는지 알기 어려워요. LangSmith tracing은 실행 흐름을 span으로 남겨요.

OpenAI SDK를 직접 쓰는 구조라면 wrapOpenAI로 chat completion 호출을 자동 추적하고 주변 애플리케이션 함수는 traceable로 감쌀 수 있어요. 공식 tracing 예제의 TypeScript 흐름은 다음과 같아요.

```typescript
import OpenAI from "openai";
import { traceable } from "langsmith/traceable";
import { wrapOpenAI } from "langsmith/wrappers";

const client = wrapOpenAI(new OpenAI());

const myTool = traceable(async (question: string) => {
  return "During this morning's meeting, we solved all world conflict.";
}, { name: "Retrieve Context", run_type: "tool" });

const chatPipeline = traceable(async (question: string) => {
  const context = await myTool(question);

  const messages = [
    {
      role: "system",
      content:
        "You are a helpful assistant. Please respond to the user's request only based on the given context.",
    },
    {
      role: "user",
      content: `Question: ${question} Context: ${context}`,
    },
  ];

  const chatCompletion = await client.chat.completions.create({
    model: "gpt-5.5",
    messages: messages,
  });

  return chatCompletion.choices[0].message.content;
}, { name: "Chat Pipeline" });

await chatPipeline("Can you summarize this morning's meetings?");
```

이 구조에서 myTool은 tool span이고 chatPipeline은 상위 pipeline이에요. Slack 멀티 에이전트에서는 “요청 분류”, “담당 작업 호출”, “모델 라우팅”, “fallback 판단”처럼 판단이 바뀌면 장애로 이어지는 지점을 span으로 잡을 수 있어요.

CLI를 spawn해서 모델을 호출한다면 자동 추적에는 한계가 있어요. OpenAI SDK 호출이 아니어서 token usage나 메시지 렌더링을 자동으로 잡지 못할 수 있어요. 대신 provider, 모델 이름, 작업 종류, trigger 종류, 실행 id, fallback 여부를 metadata로 붙이고 어떤 조건에서 흔들렸는지 필터링하는 편이 현실적이에요. LangSmith는 custom LLM wrapper를 위한 표준 metadata 키로 ls_provider, ls_model_name 등을 제공해요.

```typescript
import { traceable } from "langsmith/traceable";

const myCustomLlm = traceable(
  async (prompt: string) => {
    return callCustomApi(prompt);
  },
  {
    run_type: "llm",
    metadata: {
      ls_provider: "my_provider",
      ls_model_name: "my_custom_model"
    }
  }
);
```

이 예제의 provider와 model 이름은 공식 문서의 placeholder예요. 실제 시스템에는 CLI provider 이름과 실행 모델 식별자를 넣어야 해요. 비용을 자동 계산하려면 LangSmith pricing database나 custom pricing 설정과 맞아야 해요. CLI 구독 기반 호출처럼 외부 API usage가 SDK 응답으로 오지 않는 구조라면 토큰 비용 자동 집계보다 실행 조건 추적을 기대하는 편이 안전해요.

## 평가 대상에 따라 기준을 고른다

LLM-as-judge를 쓰면 답이 같은 문자열인지보다 의도가 맞는지, 근거가 충분한지를 평가할 수 있어요. 다만 평가 자체에도 비결정성이 있어서 temperature를 낮추고 rubric을 고정해도 일반 함수처럼 되지는 않아요.

라우터 의도 분류, fallback 여부, 재시도 가능 여부처럼 기대 출력이 비교적 분명한 지점은 expect(actual).toEqual(reference)로 시작할 수 있어요. 업무 로그 초안의 충실도나 PR 리뷰 코멘트의 유용성처럼 정답 문자열을 하나로 고정하기 어려운 영역에는 그다음에 evaluator를 붙이는 편이 나아요.

| 접근 | 얻는 것 | 내주는 것 |
| --- | --- | --- |
| 일반 단위 테스트 | 빠르고 결정론적이다 | 모델 판단 품질을 거의 못 본다 |
| Vitest/Jest eval assertion | CI에 붙이기 쉽고 회귀가 명확하다 | 정답이 고정되는 문제에 더 잘 맞는다 |
| LLM-as-judge evaluator | 자유형 출력 품질을 볼 수 있다 | 비용과 비결정성이 생긴다 |
| LangSmith UI 중심 실험 | 비교와 분석이 편하다 | 개발자의 PR 루틴과 분리될 수 있다 |

trace payload는 LangSmith로 전송되므로 평가를 설계할 때도 이 점을 고려해야 해요. 회사명, 학교명, 사내 시스템 이름, 업무 데이터가 prompt나 output에 포함되면 그대로 SaaS로 나갈 수 있어요. 특히 Slack 메시지에는 사용자 원문이 들어가기 쉬우니, 운영 데이터를 그대로 복사하기보다 익명화된 입력으로 작은 eval dataset을 만들어야 해요.

Vitest/Jest 설정에서는 JSDom을 지원하지 않아요. 문서는 environment를 생략하거나 node로 두도록 안내해요. 프론트엔드 컴포넌트 테스트처럼 JSDom이 필요한 테스트와 설정을 분리해야 하는 이유예요.

## Slack 멀티 에이전트에는 라우터와 fallback부터

현재 구조에서 첫 평가 대상은 자연어 요청을 담당 작업으로 넘기는 라우터예요. 사용자 메시지를 읽고 그날 할 일 정리, 업무 로그 작성, PR 리뷰 작성, 휴가 잔여 계산 같은 작업 중 하나를 골라요. 여기서 틀리면 뒤의 구현이 정확해도 사용자는 엉뚱한 답을 받아요.

두 번째는 모델 라우팅과 fallback 판단이에요. 어떤 작업은 primary 모델로 먼저 보내고, 실패하면 다른 모델로 한 번 넘겨요. 하지만 출력 schema가 걸린 요청이나 best-effort 후처리처럼 fallback이 전제를 깨는 경우도 있어요. 중요한 건 예외가 났느냐뿐 아니라 어떤 조건에서 어떤 정책을 적용했느냐예요. eval의 inputs, referenceOutputs, metadata와 잘 맞는 문제예요.

일정 등록처럼 LLM을 쓰지 않고 자연어 날짜 해석도 결정론적으로 처리하는 흐름에는 일반 단위 테스트가 더 적합해요. 휴가 잔여 계산에서 LLM이 파라미터 추출에만 관여한다면 전체 계산 결과보다 추출 단계만 작은 dataset으로 묶는 편이 나아요.

router-intent.eval.ts 파일 하나와 10개 안팎의 익명화된 문장으로 시작하면 돼요. reference output은 담당 작업 종류로 둬요. metadata에는 작업 종류, Slack 명령인지 자연어 멘션인지 나타내는 trigger 종류, 재현용 실행 id를 넣어요. 이 값으로 실패한 평가를 운영 trace와 연결해 볼 수 있어요. 다만 traceable options의 정적 metadata와 달리 테스트 케이스별 동적 metadata 주입은 도입 전에 현재 SDK API에서 확인해야 해요.

첫 평가 문장에는 “오늘 할 일”, “업무 로그”, “PR 리뷰”, “휴가 잔여”, “지원 기록 조회”처럼 서로 헷갈릴 수 있는 요청을 넣어요. pnpm eval은 일반 테스트와 분리해 로컬에서 한 번, CI에서 선택적으로 한 번 실행해요. 이어서 primary 실패, fallback 성공, fallback 금지 조건을 각각 하나씩 시험해요. 기대 출력은 최종 모델의 응답 내용보다 fallback 정책이 맞게 적용됐는가에 둬요.

도입 여부를 가르려면 마지막으로 payload를 확인해야 해요. LangSmith에 어떤 입력과 출력이 남는지, Slack 원문이 그대로 들어가는지, 실행 id만으로 내부 로그와 연결할 수 있는지 먼저 살펴봐야 해요.
