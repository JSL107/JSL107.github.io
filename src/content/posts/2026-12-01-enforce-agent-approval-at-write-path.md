---
title: "에이전트 승인은 서버의 쓰기 경로에서 강제한다"
description: "Pushary를 Slack 멀티 에이전트에 붙일 때 MCP 연결과 서버 쓰기 경로의 승인 게이트가 어떻게 다른지 살펴본다."
pubDatetime: 2026-12-01T19:46:00+09:00
category: backend
---

Slack에서 돌아가는 에이전트라면 PR을 읽고 업무 로그 초안을 만드는 일부터 시작하기 쉬워요. 이 글은 Pushary 문서와 예제를 바탕으로, TypeScript·NestJS 기반 Slack 멀티 에이전트 시스템에서 위험한 쓰기 작업을 어떻게 승인받을지 살펴본 조사 글이에요. 제품 서버에 직접 붙여 운영한 후기는 아니에요.

## 읽기 작업이 쓰기 작업으로 넘어갈 때

오늘 할 일이나 유튜브 내용을 요약한 결과가 틀리면 사람이 버릴 수 있어요. 하지만 에이전트가 외부로 메시지를 보내거나 배포를 실행하거나 데이터를 삭제하면 실제 시스템 상태가 바뀌고 다른 사람도 영향을 받아요. Slack 문서도 이메일 전송이나 레코드 갱신처럼 실제 세계에 영향을 주는 작업에는 사람의 명시적인 확인이 필요하다고 설명해요.

Slack 버튼과 DB 상태머신을 직접 만들기 전에, 위험한 쓰기 작업 앞에 외부 승인 레이어를 넣을 수 있을까요? Pushary가 한 가지 후보예요. 다만 MCP로 연결하는 것과 승인 없이는 제품 서버가 쓰기 함수를 호출하지 못하게 하는 것은 별개예요.

## Pushary가 맡을 수 있는 결정

Pushary에서는 에이전트가 푸시 알림으로 질문을 보내고 사용자가 휴대폰이나 브라우저에서 Approve 또는 Deny를 눌러요. 개인 개발 환경이라면 빌드 완료 알림을 받거나 위험한 shell 명령을 실행하기 전에 확인받는 데 쓸 수 있어요.

TypeScript 제품 서버에서는 Partner 또는 embedded approval 흐름을 살펴볼 만해요. 사용자를 `externalId`로 연결해 두고 위험 작업 직전에 서버가 승인 질문을 보내면, 답이 없을 때 작업을 실행하지 않는 구조를 만들 수 있어요.

Slack Block Kit 버튼으로도 승인을 받을 수 있어요. 승인자가 현재 스레드를 보고 있고 빠르게 답할 수 있다면 버튼의 payload를 받아 DB에 상태를 저장하고 원래 메시지를 업데이트하는 흐름이 자연스러워요. 장기 작업, 크론 작업, 운영 작업처럼 승인자가 Slack 스레드를 계속 보고 있으리라 기대하기 어렵다면 Pushary가 선택지가 돼요.

Partner 설명에 따르면 고객은 Pushary 계정이나 API key, 별도 과금 없이 앱 또는 브라우저를 연결해 이후 질문을 받을 수 있어요. 승인자가 Slack 워크스페이스 사용자일 수도 있지만 제품 관점에서는 그 작업의 책임자나 고객에 더 가까워요.

스레드에서 바로 확인할 결정은 Slack 버튼으로 받고, 자리를 비운 사용자에게도 닿아야 할 결정은 Pushary로 보내는 구성이 가능해요.

## 서버에 연결하고 쓰기 함수 앞에서 묻기

Pushary의 서버 내장형 빠른 시작은 패키지를 설치하고 사용자를 연결한 뒤 위험 작업 전에 질문을 보내는 세 단계로 이뤄져 있어요.

```bash
npm i @pushary/server
export PUSHARY_API_KEY=pk_xxx.sk_xxx
```

이 예시는 제품 서버에 Pushary 서버 SDK를 넣을 때 출발점이 돼요. NestJS에서는 `process.env`를 직접 읽기보다 기존 설정 계층을 통해 API key를 주입해야 해요. API key는 서버가 승인 질문을 보내는 데 쓰는 secret이므로 클라이언트나 에이전트 프롬프트에 넣으면 안 돼요.

사용자 연결은 `enroll()`로 시작해요.

```typescript
import { createPusharyServer } from '@pushary/server'

const pushary = createPusharyServer({
  apiKey: process.env.PUSHARY_API_KEY!,
})

const { universalLink } = await pushary.enroll(user.id)

// Show universalLink to this user as a button or a QR code.
```

여기서 `user.id`가 문서에서 말하는 `externalId`예요. 사용자는 휴대폰에서 링크를 한 번 열어 Pushary 앱이나 브라우저 알림을 연결해요. 문서상 링크는 한 번 쓰면 만료되므로 서버에는 링크 자체보다 사용자의 연결 상태를 저장해야 해요. 에이전트를 실행할 때마다 반복할 단계가 아니라 사용자 온보딩이나 설정 화면에 넣을 흐름이에요. 제 시스템에서는 Slack 사용자와 내부 사용자 레코드를 매핑하는 설정에 가까워요.

승인 질문은 `decisions.ask()`로 보내요. 문서의 예시는 환불 직전에 질문을 보내는 흐름이에요.

```typescript
const decision = await pushary.decisions.ask({
  externalId: user.id,
  question: 'Refund $480 to order #4471?',
})

if (decision.approved) {
  await issueRefund()
}
```

`approved === true`일 때만 `issueRefund()`를 호출한다는 게 핵심이에요. 문서에 따르면 `ask`는 답을 최대 55초 기다리고, Deny나 만료 또는 무응답이면 모두 `approved: false`가 돼요. 답이 없을 때 작업을 허용하지 않는 fail-closed 구조예요.

이 게이트는 Slack 핸들러나 라우터 앞단보다 application-layer의 consequential write 경로에서, 실제 위험 함수 바로 앞에 두는 편이 맞아요. 외부 메시지를 보내는 유스케이스라면 LLM이 만든 문장을 검토하고 수신자와 본문을 확정한 뒤 실제 `postMessage`나 외부 API를 호출하기 직전에 `ask()`를 두는 거예요. 승인 도구를 호출할지 에이전트가 판단하게 하면 안전 경계도 모델의 판단에 달리니까요.

## MCP 연결과 서버 승인의 강제력

Pushary는 hosted MCP 서버도 제공해요. MCP 클라이언트가 HTTP transport를 지원하면 다음처럼 연결할 수 있어요.

```json
{
  "pushary": {
    "url": "https://pushary.com/api/mcp/mcp",
    "headers": {
      "Authorization": "Bearer pk_xxx.sk_xxx"
    }
  }
}
```

stdio만 지원하는 클라이언트를 위한 `mcp-remote` 연결 예시도 문서에 있어요.

```json
{
  "pushary": {
    "command": "npx",
    "args": [
      "-y",
      "mcp-remote",
      "https://pushary.com/api/mcp/mcp",
      "--header",
      "Authorization:Bearer pk_xxx.sk_xxx"
    ]
  }
}
```

MCP 연결은 코딩 에이전트를 오래 실행하면서 빌드 실패 알림을 받거나 휴대폰에서 간단한 선택을 할 때 유용해요. 그렇다고 제품 서버의 쓰기 작업을 강제로 막아 주는 것은 아니에요. Pushary의 supported agents 문서는 `enforced`와 `cooperative`를 구분해요. Claude Code, Codex, Cursor, Hermes처럼 hook이나 plugin이 있는 환경에서는 shell 실행, 파일 쓰기, edit 같은 특정 행위를 멈출 수 있어요. 일반 MCP 클라이언트에서는 에이전트가 스스로 도구를 호출해야 하므로 모델이 묻지 않으면 승인 흐름도 시작되지 않아요.

제품 동작에 강제 승인이 필요하다면 서버 코드의 쓰기 경로에 `decisions.ask()`를 직접 넣어야 해요. MCP 연결에는 알림과 보조 질문을 맡길 수 있어요.

## 외부 승인 레이어의 비용과 적용 범위

Pushary를 쓰면 NestJS와 BullMQ 안에 승인 UI, 만료 처리, 감사 상태를 처음부터 직접 만들지 않고도 흐름을 검증할 수 있어요. Partner 페이지에는 결정 기록과 규칙 기반 `allow`/`deny`/`require approval`도 나와 있어요. 작은 환불은 자동으로 허용하고 큰 환불은 사람에게 묻되 너무 큰 환불은 차단하는 정책 모델이에요.

대신 hosted 서비스에 의존하게 되고 승인 질문의 내용도 외부로 나가요. “삭제할 데이터 이천여 건”, “고객에게 보낼 메시지”, “배포할 릴리즈” 같은 문구에는 개인정보나 업무 데이터가 담길 수 있으므로 질문에 넣을 필드와 조직의 외부 전송 정책을 확인해야 해요. 질문에는 “선택한 수신자에게 초안 메시지를 보낼까요?”처럼 최소한의 정보만 담고, 상세 내용은 내부 Slack 스레드나 제품 화면에서 확인하게 할 수도 있어요.

승인을 기다리는 시간에도 경계가 있어요. 빠른 시작의 `ask()`는 최대 55초를 기다려요. HTTP 요청 안에서 끝나는 짧은 승인에는 간단하지만 몇 시간 뒤 승인된 작업을 이어서 실행하려면 callback과 resume 흐름이 필요해요. 문서는 이런 경우 full Partner guide를 안내하지만 이 글에서는 그 흐름까지 확인하지 않았어요.

승인자가 이미 Slack 스레드에 있고 승인 상태가 제품 DB의 도메인 이벤트와 강하게 묶여 있거나 승인 문구를 외부 서비스로 보낼 수 없다면 직접 구현하는 편이 더 맞을 수 있어요. 반대로 승인 UI를 아직 만들지 않았고 답이 없으면 작업을 막는 작은 쓰기 게이트를 검증하려는 경우라면 Pushary로 실험할 수 있어요.

## Slack 멀티 에이전트에서 먼저 적용할 곳

제 시스템에서 PR 리뷰 초안, 일일 계획, 업무 로그처럼 사람이 최종 발행 전에 고칠 수 있는 작업에는 승인을 붙일 이유가 약해요. 승인 대상으로 생각하는 기능은 외부 채널로 메시지를 보내거나, 지원 기록과 일정의 DB 상태를 바꾸거나, 운영 작업을 제안에서 실행으로 넘기는 기능이에요.

첫 후보는 에이전트가 판단한 뒤 Slack 밖으로 메시지를 보내는 흐름이에요. LLM이 문장을 만들고 서버가 수신자와 본문을 확정한 다음, 실제 전송 함수 직전에 Pushary로 묻는 형태예요. 다음 예시는 문서의 승인 방식을 제 시스템의 유스케이스 위치에 옮긴 거예요.

```typescript
const decision = await pushary.decisions.ask({
  externalId: user.id,
  question: 'Send this message to the selected recipient?',
})

if (!decision.approved) {
  return { status: 'blocked_by_approval' }
}

await sendMessage()
```

읽기 중심 작업까지 승인을 받게 하면 승인 피로가 커지고 중요한 질문도 습관적으로 누를 수 있어요. 적용 지점은 되돌리기 어려운 쓰기 함수로 좁혀요.

다음에는 규칙 기반 승인 모델이 서버 SDK에서 어떻게 노출되는지, 55초보다 오래 걸리는 승인을 callback과 resume으로 어떻게 이어갈지 확인해야 해요. BullMQ 작업을 멈춰 둘지, 별도 `pending` 상태로 저장했다가 webhook에서 재개할지도 정해야 해요. 첫 실험에서는 외부 메시지를 보내는 함수 하나 앞에 `ask()`를 넣고 Deny, timeout, no answer가 모두 전송하지 않는 결과로 끝나는지 확인할게요.

## 참고한 출처

- https://pushary.com/docs/agents
- https://pushary.com/docs/agents/how-it-works
- https://pushary.com/docs/agents/build/quickstart
- https://pushary.com/docs/agents/supported-agents
- https://pushary.com/partners
- https://docs.slack.dev/ai/agents
