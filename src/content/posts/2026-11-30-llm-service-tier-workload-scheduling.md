---
title: "LLM 호출의 빠른 차선은 업무 기준으로 나눈다"
description: "LLM 호출을 업무의 대기 허용 시간에 따라 나누고, 요청한 tier와 실제 처리된 tier를 함께 관측하는 방법을 살펴본다."
pubDatetime: 2026-11-30T19:47:00+09:00
category: backend
---

Slack에서 사용자가 봇을 부르면 몇 초 안에 답이 와야 해요. 밤에 돌리는 크롤링 요약이나 회고 후보 생성은 1분쯤 늦어져도 큰 문제가 없고요. 둘 다 LLM을 호출하지만 같은 차선에서 처리할 이유는 없어요.

이 글은 OpenAI Fast mode, Gemini Priority inference, Anthropic service tiers 문서와 LLM rate limit을 분산 시스템 문제로 다룬 글을 읽고 정리한 개념 글이에요. provider별 API를 직접 붙여 부하 테스트한 건 아니고, 수치와 필드 이름도 확인한 문서 범위에서만 다뤄요.

## 모델을 골라도 대기 문제는 남아요

LLM 라우터를 만들 때는 보통 모델부터 고민해요. 짧은 분류에는 싼 모델을 쓰고, 긴 코드 리뷰에는 성능 좋은 모델을 쓰고, 실패하면 다른 provider로 fallback하는 식이죠. 그런데 같은 모델을 쓰는 호출이라도 사용자가 답을 기다리는 경우가 있고 백그라운드에서 천천히 끝나도 되는 경우가 있어요.

이럴 때 필요한 게 service-tier-aware scheduling이에요. LLM 호출을 업무 등급에 따라 서로 다른 처리 차선에 태우는 설계죠. Slack에서 바로 답해야 하는 자연어 요청은 빠른 차선 후보예요. 크롤링 결과 요약이나 야간 운영 리포트 생성은 표준 차선이나 더 느린 차선으로 보내도 되고요.

429가 나면 backoff하는 전략은 이미 장애가 드러난 뒤에 쓰는 대응이에요. 더 까다로운 문제는 429가 없어도 생겨요. 우선순위가 낮은 대량 작업이 공유 quota를 계속 쓰면 중요한 요청이 오래 기다리거나, 짧고 그럴듯해 보여도 불완전한 200 응답을 받을 수 있거든요. HTTP 대시보드는 초록색인데 사용자는 “답이 중간에 끊겼다”고 느끼는 상황이에요.

그래서 이 주제는 모델 라우팅보다 queue와 worker를 어떻게 운영할지에 가까워요. 요청을 어느 queue에 넣을지, queue마다 quota를 얼마나 쓸 수 있게 할지, downgrade를 로그에 남길지, 응답이 잘렸는지 어떻게 알아낼지가 핵심이에요.

## Provider의 tier는 같은 뜻이 아니에요

Provider마다 요청 필드와 응답 필드, downgrade 방식, quota 계산법이 달라요. 애플리케이션 안에서는 `INTERACTIVE_CRITICAL`, `INTERACTIVE_NORMAL`, `BACKGROUND_DEFERRABLE`, `BATCH_EVALUATION` 같은 workload class를 쓰고, provider adapter에서만 OpenAI의 `fast`, Gemini의 `priority`, Anthropic의 `auto` 같은 값으로 바꾸는 편이 안전해요. 그래야 provider나 정책이 바뀌어도 각 업무의 의미를 유지할 수 있어요.

### OpenAI Fast mode

OpenAI Fast mode는 요청마다 `service_tier: "fast"`를 지정할 수 있어요. 기존 `priority` 값도 지원되는 모델에서는 같은 방식으로 동작해요. 문서에서는 지연 시간이 중요한 user-facing 애플리케이션을 대상으로, 표준 처리보다 빠르고 일관된 latency를 목표로 한다고 설명해요. 다만 per-token premium이 붙고, rate limit은 다른 service tier와 공유해요.

```typescript
import OpenAI from "openai";

const openai = new OpenAI();

const response = await openai.responses.create({
  model: "gpt-6.1-sol",
  input: "What does 'fit check for my napalm era' mean?",
  service_tier: "fast",
});

console.log(response.service_tier);
```

이 예시는 문서에 나온 요청 형식을 옮긴 거예요. 이 시스템에 대입하면 “Slack에서 사용자가 기다리는 직접 답변”에 해당하죠. `service_tier: "fast"`를 보낸 기록과 응답의 `service_tier`를 함께 저장해야 실제로 어느 차선에서 처리됐는지 알 수 있어요.

OpenAI 문서의 ramp rate 내용도 운영 설계에 영향을 줘요. 트래픽이 너무 빠르게 늘면 일부 Fast 요청이 standard 속도로 downgrade될 수 있고 이때 응답에 `service_tier: "default"`가 들어갈 수 있어요. 문서가 제시한 경험칙은 입력 토큰이 분당 100만 TPM에 도달한 뒤 15분 안에 50%를 넘게 올리지 말라는 식이에요. 이 값은 모델과 트래픽 조건에 따라 달라질 수 있으니 ramp-up 알람과 대시보드의 기준으로 봐야 해요.

### Gemini Priority inference

Gemini Priority inference는 business-critical workflow를 위한 premium tier예요. priority 요청은 high-criticality compute queue로 가서 standard와 flex traffic보다 먼저 처리되는 방향으로 설명돼요. priority에는 별도 rate limit도 있는데 기본 한도는 model/tier 기준 standard rate limit의 0.3배예요. 사용량은 전체 interactive traffic rate limit에도 포함돼요.

```bash
curl -X POST "https://generativelanguage.googleapis.com/v1beta/interactions" \
  -H "Content-Type: application/json" \
  -H "x-goog-api-key: $GEMINI_API_KEY" \
  -d '{
    "model": "gemini-3.8-flash",
    "input": "Triage this critical customer support ticket immediately.",
    "service_tier": "priority"
  }'
```

이 요청 예시에는 “긴급 고객 문의 분류”가 나오지만 이 시스템에서는 “사용자의 Slack 요청을 담당 작업자로 분류하고 바로 다음 행동을 정하는 호출”에 더 가까워요. 분류가 늦어지면 뒤따르는 작업도 모두 늦어지니까요.

Gemini에서 특히 눈여겨볼 부분은 graceful downgrade예요. priority limit을 넘으면 overflow 요청이 503이나 429로 실패하는 대신 standard 처리로 자동 downgrade될 수 있어요. 이때는 priority premium이 아닌 standard rate로 과금돼요. 클라이언트는 `x-gemini-service-tier` 같은 응답 신호를 확인해 실제 처리 tier를 기록해야 해요.

### Anthropic service tiers

Anthropic은 요청의 `service_tier` 값으로 `auto`와 `standard_only`를 제공해요. `auto`는 가능하면 Priority Tier를 쓰고, 그렇지 않으면 standard로 fallback한다는 뜻이에요. 실제 배정된 tier는 응답의 `usage.service_tier`에 들어가요.

```python
import anthropic

client = anthropic.Anthropic()

message = client.messages.create(
    model="claude-opus-4-8",
    max_tokens=1024,
    messages=[{"role": "user", "content": "Hello, Claude!"}],
    service_tier="auto",
)

print(message.usage.service_tier)
```

`auto`를 보냈다면 priority를 써도 된다고 허용한 거예요. 실제로 무엇을 썼는지는 `usage.service_tier`를 봐야 알 수 있어요. Anthropic 문서에는 priority 관련 응답 헤더도 나오는데 limit, remaining, reset 시각으로 priority capacity 상태를 살펴볼 수 있어요.

Anthropic 문서에 따르면 Priority Tier capacity commitments는 더 이상 새로 구매할 수 없고 기존 commitment가 있는 조직만 계약 종료일까지 계속 사용할 수 있어요. 그래서 신규 시스템을 설계하면서 Anthropic priority를 당장 쓸 수 있다고 전제하기는 위험해요. `auto`와 `standard_only`를 추상화에 넣을 수는 있지만 실제 capacity 구매 가능성은 따로 확인해야 해요.

## Scheduler는 workload를 먼저 분류해요

Service-tier-aware scheduling은 모델 호출 직전에 자리해요. 일반적인 라우터가 “이 요청에는 어떤 모델과 provider가 맞을까”를 고른다면 scheduler는 그보다 앞서 “이 요청은 얼마나 빨라야 하고 실패하면 어느 정도의 degradation을 허용할까”를 정해요.

내부 타입은 이런 모양으로 만들 수 있어요. 아래 코드는 특정 provider 문서에서 가져온 예제가 아니라, 문서에서 확인한 tier 필드를 시스템 내부의 업무 의미로 감싸 본 설계 예시예요.

```typescript
type WorkloadClass =
  | "INTERACTIVE_CRITICAL"
  | "INTERACTIVE_NORMAL"
  | "BACKGROUND_DEFERRABLE"
  | "BATCH_EVALUATION";

type RequestedTier = {
  provider: "openai" | "gemini" | "anthropic";
  requestValue: "fast" | "priority" | "auto" | "standard_only" | "default";
};

function mapWorkloadToTier(
  provider: RequestedTier["provider"],
  workloadClass: WorkloadClass,
): RequestedTier {
  if (workloadClass === "INTERACTIVE_CRITICAL") {
    if (provider === "openai") {
      return { provider, requestValue: "fast" };
    }

    if (provider === "gemini") {
      return { provider, requestValue: "priority" };
    }

    return { provider, requestValue: "auto" };
  }

  if (provider === "anthropic") {
    return { provider, requestValue: "standard_only" };
  }

  return { provider, requestValue: "default" };
}
```

Slack 답변을 생성하는 쪽에서 OpenAI의 `fast` 값을 직접 알 필요는 없어요. “사용자가 기다리는 critical workload”라는 정보만 넘기면 provider adapter가 실제 필드로 번역하면 돼요.

사용자가 기다리는 Slack 자연어 요청의 첫 응답, 작업자 분류, PR 리뷰 요청의 본문 생성, 업무 로그를 즉시 다시 생성하는 흐름, 사용자가 “지금 상태 알려줘”라고 물었을 때의 상태 요약은 critical 후보가 될 수 있어요. 크롤링 후처리, 야간 운영 품질 분석, 주간 선호 학습, 오래된 메모 정리, 영상 분석의 후속 요약은 느린 차선으로 보내는 편이 자연스러워요.

## Downgrade를 관측하지 않으면 성공처럼 보여요

기존 HTTP 중심 대시보드에서는 429, 5xx, 평균 latency를 보지만 LLM scheduling에서는 queue wait와 effective tier도 살펴봐야 해요.

| 관측 항목 | 왜 필요한가 |
| --- | --- |
| workload class | 어떤 업무가 비싼 차선을 쓰는지 확인하기 위해 |
| requested tier | 애플리케이션이 무엇을 의도했는지 남기기 위해 |
| effective tier | provider가 실제로 어떤 tier에서 처리했는지 확인하기 위해 |
| downgrade 여부 | priority 요청이 standard로 처리된 비율을 보기 위해 |
| queue wait | provider 호출 전 내부 병목을 분리하기 위해 |
| estimated/actual token | quota 압박이 어디서 생기는지 보기 위해 |
| truncation signal | 200 응답이지만 내용이 불완전한 경우를 잡기 위해 |

Requested tier와 effective tier를 따로 기록하면 OpenAI에 Fast를 요청했는데 `default`로 돌아온 경우나, Gemini에 priority를 요청했는데 standard로 처리된 경우를 확인할 수 있어요. Anthropic도 `auto`를 요청했다는 기록만으로는 실제 배정을 알 수 없어요.

Provider latency만 보면 “LLM이 느리다”고 오해할 수 있어요. 실제로는 내부 BullMQ나 worker queue에서 이미 오래 기다렸을지도 몰라요. user-facing 요청과 batch 요청을 같은 FIFO queue에 넣으면 긴 batch가 앞을 막는 head-of-line blocking이 생기고, 그 뒤에 provider를 `fast`로 호출해도 사용자는 여전히 느리다고 느껴요.

## 빠른 차선은 예산을 나눠 써야 해요

모든 요청에 `fast`나 `priority`를 붙이면 비용이 늘어요. 일부 provider에서는 공유 rate limit 때문에 중요한 요청이 다시 밀릴 수도 있어요. OpenAI Fast mode도 다른 tier와 rate limit을 공유하므로 앱 안에서 quota partition을 하지 않으면 백그라운드 작업이 `fast`를 쓰지 않아도 전체 한도를 압박할 수 있어요.

다른 방법도 있어요. 백그라운드 worker의 동시 실행 수를 줄이면 구현은 쉽지만 workload별 중요도를 세밀하게 반영하기는 어렵죠. 한 provider가 막힐 때 다른 provider로 넘길 수도 있지만 provider마다 output 품질과 schema 강제 방식, 가격, 데이터 정책이 달라서 모든 호출에 안전한 방법은 아니에요. Batch API나 비동기 처리는 지연을 허용하는 작업에 좋지만 사용자가 기다리는 요청에는 맞지 않아요.

| 선택지 | 얻는 것 | 내주는 것 |
| --- | --- | --- |
| 단순 retry/backoff | 구현이 쉽다 | 이미 밀린 뒤에야 반응한다 |
| worker concurrency 제한 | 내부 폭주를 줄인다 | 호출 중요도를 표현하기 어렵다 |
| provider fallback | 장애 회피 경로가 생긴다 | 출력 일관성과 비용 예측이 어려워진다 |
| service-tier-aware scheduling | 업무 중요도별 차선을 만든다 | 관측, 비용 정책, downgrade 처리가 필요하다 |

호출량이 적고 user-facing 요청과 batch 요청이 섞이지 않으며 429나 latency가 아직 운영 문제가 아니라면 단순한 concurrency limit과 timeout부터 정하는 편이 나아요. Tier-aware 설계는 queue, quota, observability가 어느 정도 갖춰진 뒤에 효과가 커져요.

## 이대리에 적용한다면

이대리는 Slack 기반 LLM 멀티 에이전트 시스템이에요. 이미 요청 분류, 작업 실행 기록, 모델 라우팅, 크롤링, 보고서 생성 같은 흐름을 갖고 있어요. LLM을 직접 쓰지 않는 일정 등록이나 결정론적 상태 조회는 tier scheduling 대상이 아니에요.

먼저 손댈 곳은 모델 호출을 한곳에 모으는 라우터예요. 라우터 입력에 `workloadClass`를 추가하면 호출자가 provider tier를 직접 고르지 않아도 돼요. Slack에서 사용자가 기다리는 답변, 자연어 요청을 담당 작업자로 넘기는 분류, PR 리뷰 생성, 업무 로그 재생성은 `INTERACTIVE_CRITICAL` 또는 `INTERACTIVE_NORMAL` 후보예요.

크롤링 후 요약, 야간 운영 품질 분석, 회고 후보 생성, 오래된 기억 정리, 선호 학습은 실패해도 재시도할 수 있고 사용자가 화면 앞에서 기다리지도 않아요. 이런 작업은 `BACKGROUND_DEFERRABLE`이나 `BATCH_EVALUATION`으로 분리해 별도 queue와 낮은 concurrency를 주는 편이 맞아요.

작업 실행 기록에는 실행마다 requested tier, effective tier, queue wait, provider latency, token estimate, actual token, truncation 여부를 evidence로 남길 수 있어요. 그래야 “왜 오늘 Slack 답변이 느렸는지” 추적할 수 있죠. LLM provider의 5xx가 없었다는 이유만으로 정상이라고 볼 수는 없으니까요.

## 다음 실험

첫 번째 실험은 코드를 바꾸기 전에 분류표를 만드는 거예요. 현재 LLM 호출 중 사용자가 기다리는 것 5개와 기다리지 않는 것 5개를 적고, 호출마다 최대 허용 대기 시간을 정해요. 이 시간은 provider 문서에서 가져올 숫자가 아니라 제품의 UX 기준이에요. “Slack 첫 응답은 몇 초 안이어야 하는가”, “야간 요약은 몇 분 늦어져도 되는가”부터 정해야 해요.

두 번째 실험은 로그 스키마를 만드는 거예요. Fast나 Priority를 아직 켜지 않아도 `workloadClass`, `requestedTier`, `effectiveTier`, `queueWaitMs` 필드를 먼저 저장할 수 있어요. effective tier가 없는 provider나 CLI 경로에서는 `unknown`으로 남기면 돼요. 나중에 tier를 켰을 때 비교할 baseline을 마련하는 거죠.

마지막으로 provider별 downgrade를 알람으로 살펴봐야 해요. OpenAI의 `fast` 요청이 `default`로 돌아오거나 Gemini의 `priority` 요청이 standard로 처리되는 비율이 높아지면, 장애는 아니어도 품질이 떨어지기 시작했다는 신호예요. 이 신호를 HTTP 에러율보다 먼저 볼 수 있는지 확인하려고 해요.

### 참고 문서

- OpenAI Fast mode: https://developers.openai.com/api/docs/guides/fast-mode
- Gemini Priority inference: https://ai.google.dev/gemini-api/docs/priority-inference
- Anthropic Service tiers: https://docs.anthropic.com/en/api/service-tiers
- LLM Rate Limits Are a Distributed Systems Problem: https://tianpan.co/blog/2026/04/17/llm-rate-limits-distributed-systems-starvation
