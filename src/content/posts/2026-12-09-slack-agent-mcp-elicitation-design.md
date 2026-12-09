---
title: "Slack 에이전트의 되묻기를 MCP Elicitation으로 설계하기"
description: "Slack 에이전트가 실행 중 사용자에게 추가 입력을 요청하는 흐름을 MCP Elicitation과 MRTR로 설계하는 방법을 살펴봅니다."
pubDatetime: 2026-12-09T19:47:00+09:00
category: review
---

## 실행 중에 멈춰 물어볼 길이 필요해요

Slack에서 에이전트를 운영하다 보면 “이거 다시 돌려줘”, “운영 쪽도 반영해줘”처럼 짧은 요청을 받아요. 하지만 서버가 대상 환경, 재시도 가능 여부, 되돌리기 어려운 작업인지까지 확인하지 않고 바로 실행하기는 어렵습니다.

지금까지는 Slack 핸들러가 버튼과 modal을 만들고 callback id로 응답을 받아 원래 요청을 찾아 실행했어요. 재시도와 승인, 위험 작업 확인이 늘어날수록 기능마다 질문하는 방식도 달라집니다.

이 글은 MCP Elicitation을 실제 시스템에 붙여 운영한 경험담은 아니에요. 2025-11-25 Elicitation 스펙, 2026-07-28 클라이언트 개념 문서와 MRTR 흐름, WorkOS 해설 글을 Slack 기반 LLM 에이전트 시스템에 대입해 본 설계 검토예요.

## 필요한 값은 실행 중에 드러나요

사용자가 명령을 보낼 때 모든 파라미터를 채우게 하면 UX가 무거워져요. 빠진 값 때문에 실패한 뒤 명령을 다시 보내게 하면 실행 컨텍스트가 끊기고요. 에이전트가 왜 멈췄는지, 어떤 값만 더 필요한지, 사용자가 거절하면 어떤 상태로 남길지를 기능마다 처리해야 합니다.

MCP Elicitation은 도구를 실행하던 서버에 추가 입력이 필요할 때 elicitation/create 요청을 만들고, 클라이언트가 사용자에게 보여 줄 UI를 맡도록 하는 프로토콜 기능이에요. 서버는 필요한 입력과 그 형태를 선언하고 클라이언트는 사용자에게 보여주고 응답을 받아요. Slack 앱에 대입하면 MCP 서버는 업무 도구나 에이전트 실행 서버에, MCP 클라이언트는 Slack modal·버튼·외부 링크를 보여주는 쪽에 가까워요.

Form mode의 elicitation/create에는 사람이 읽을 message와 JSON Schema 기반의 requestedSchema가 들어가요. 클라이언트는 이 스키마로 폼을 만들고 사용자가 값을 검토하거나 수정하거나 거절할 수 있게 해야 해요. 초기화할 때는 자신이 지원하는 elicitation 모드도 선언해요.

```json
{
  "capabilities": {
    "elicitation": {
      "form": {},
      "url": {}
    }
  }
}
```

Slack 클라이언트가 modal만 만들 수 있다면 url을 선언하면 안 돼요. 서버도 클라이언트가 지원하지 않는 모드의 elicitation을 보내면 안 되고요. 이 경계를 두면 “운영 DB 변경 전 확인”, “재시도 전 실패 원인 확인”, “여러 PR 중 하나 선택”을 기능마다 별도의 Slack callback으로 처리하지 않고 같은 입력 요청 경로에서 다룰 수 있어요.

## 폼으로 받을 값과 URL로 보낼 값을 나눠야 해요

Form mode가 만능 설정 화면은 아니에요. requestedSchema는 JSON Schema의 제한된 부분집합을 써요. flat object 아래에 primitive property를 두고 string·number·integer·boolean, enum 또는 enum 성격의 multi-select 정도를 생각해야 해요. 복잡한 중첩 구조나 객체 배열, 고급 JSON Schema 기능을 한꺼번에 넣는 용도는 아니에요. 공식 연락처 정보 예시도 object 아래에 primitive 필드만 둬요.

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "elicitation/create",
  "params": {
    "mode": "form",
    "message": "Please provide your contact information",
    "requestedSchema": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string",
          "description": "Your full name"
        },
        "email": {
          "type": "string",
          "format": "email",
          "description": "Your email address"
        },
        "age": {
          "type": "number",
          "minimum": 18,
          "description": "Your age"
        }
      },
      "required": ["name", "email"]
    }
  }
}
```

업무 시스템에서는 confirm 같은 boolean과 environment 같은 enum으로 작업 실행 전에 확인을 받기 좋아요. 반면 여러 단계의 배포 정책, 권한 범위, 결제 정보, 토큰 입력을 한 modal에 담으려 하면 form mode의 의도를 벗어나요.

URL mode는 form mode의 확장이라기보다 민감한 입력을 다루는 경계선이에요. 비밀번호, API key, access token, 결제 자격 증명처럼 접근 권한을 주거나 거래를 승인하는 값은 form mode로 요청하면 안 돼요. 이런 값은 MCP 클라이언트와 모델 컨텍스트를 지나지 않아야 해요. URL mode에서는 클라이언트가 외부 URL의 대상 host를 명확히 보여주고 이동 동의를 받으며 민감한 입력은 외부 페이지에서 처리해요.

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "elicitation/create",
  "params": {
    "mode": "url",
    "elicitationId": "550e8400-e29b-41d4-a716-446655440000",
    "url": "https://mcp.example.com/ui/set_api_key",
    "message": "Please provide your API key to continue."
  }
}
```

Slack 앱에서는 “이 도메인으로 이동해야 계속할 수 있다”는 안내 메시지와 버튼에 가까워요. `action: "accept"`는 외부 작업이 끝났다는 뜻이 아니라 URL 이동에 동의했다는 뜻이에요. 실제 완료 여부는 서버가 따로 추적해요. 스펙에는 URL mode 완료를 알리는 notifications/elicitation/complete도 있지만 알림이 오지 않으면 사용자가 수동으로 재시도하거나 취소할 수 있어야 해요.

## MRTR은 입력 요청을 중간 결과로 돌려줘요

2026-07-28 문서의 MRTR, 즉 Multi Round-Trip Requests에서는 서버가 처리 중에 클라이언트로 별도 요청을 밀어 넣는 대신 InputRequiredResult를 반환해요. 클라이언트는 사용자 입력을 모아 원래 요청을 새 JSON-RPC 요청으로 다시 보내요. 문서는 이 변화를 breaking change라고 설명해요.

클라이언트가 tools/call 같은 요청을 보냈는데 서버에 추가 입력이 필요하면 서버는 최종 결과 대신 `resultType: "input_required"`와 inputRequests를 돌려줘요. 클라이언트는 응답을 inputResponses에 담고 서버가 requestState를 주었다면 그대로 되돌려줘요. 공식 MRTR 예시에서는 하나의 중간 결과에 elicitation과 sampling 요청이 함께 들어갈 수도 있어요.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "resultType": "input_required",
    "inputRequests": {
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
      }
    },
    "requestState": "AEAD-protected blob"
  }
}
```

Slack 시스템에서는 requestState가 중요해요. 사용자가 modal을 열고 값을 입력하는 사이 서버 인스턴스가 바뀌거나 큐 작업이 재시작될 수 있고 Slack callback도 원래 요청과는 다른 HTTP 이벤트로 들어오니까요. 클라이언트는 requestState를 해석하지 않고 보관했다가 그대로 돌려줘야 해요. 그래야 클라이언트가 실행 상태를 추측하지 않아도 돼요.

MRTR의 inputResponses는 inputRequests의 key와 대응해요. 서버가 github_login이라는 키로 요청했다면 클라이언트도 같은 키 아래에 결과를 담아요.

```json
{
  "github_login": {
    "action": "accept",
    "content": {
      "name": "octocat"
    }
  }
}
```

Slack modal callback의 callback id는 UI 구현 세부사항이고 github_login 같은 key는 원래 MCP 요청에 필요한 입력을 가리켜요. 거절이나 취소도 그 입력 요구에 대한 결과로 다룰 수 있어요.

그렇다고 모든 Slack 질문에 Elicitation이 맞는 것은 아니에요. 명령 사용법을 안내하거나 분류 실패처럼 서버가 이미 실패를 확정한 상황이라면 일반 오류나 안내 응답이 나아요. Elicitation은 특정 입력을 더 받으면 원래 요청을 이어서 처리할 수 있을 때 잘 맞아요.

## 이대리에 넣는다면 세 경계가 닿아요

Slack 입구는 클릭·modal 제출·취소를 받고, 어느 서버가 왜 묻는지도 보여줘야 해요. MCP 스펙도 클라이언트가 요청 주체를 명확히 보여주도록 요구해요. Slack 메시지에서는 내부 워커 이름보다 “PR 리뷰를 만드는 쪽이 추가 입력을 요청했습니다”처럼 사용자가 이해할 수 있는 이름이 적절해요.

실행 기록에는 “사용자 입력 대기” 상태가 필요해요. 성공·실패·진행 중만 있으면 재시도 버튼을 눌렀을 때 새 실행인지, 기존 실행의 MRTR 재요청인지 구분하기 어려워요. 공통 응답 형식도 final result와 error뿐 아니라 `resultType: "input_required"`를 정식 결과로 받아야 해요. NestJS 타입 이름으로는 ElicitationRequest, RequestedSchema, InputRequiredResult 같은 경계가 자연스럽지만 타입만으로는 부족해요. Slack callback이 원래 요청을 새 id로 다시 보내는 경로까지 있어야 해요.

가장 잘 맞는 후보는 운영 데이터 변경, 실패한 작업 재실행, 외부 시스템에 영향을 주는 알림 발송처럼 실행 직전에 마지막 확인이 필요한 흐름이에요. confirm boolean과 environment enum은 flat schema와 Slack modal에 모두 맞아요. 여러 PR 중 하나를 고르는 일도 enum 선택으로 다룰 수 있어요.

주간 보고 초안처럼 긴 서술이 필요한 질문은 Slack 스레드에서 대화하는 편이 나을 수 있어요. PR diff를 해석하는 중 모델에 추가 추론이 필요한 경우까지 elicitation으로 빼면 도구 실행과 모델 대화의 경계가 흐려져요. 사용자에게 물어야 할 결정과 모델이 내부적으로 판단해야 할 분석을 구분해야 해요.

## 표준 경로에도 애플리케이션 정책은 남아요

MCP Elicitation은 서버가 실행 중에 사용자 입력을 요청할 경로를 제공해요. 어떤 작업을 위험 작업으로 볼지, 어떤 값을 form으로 받아도 되는지, 거절을 실패로 남길지 취소로 남길지는 애플리케이션이 정해야 해요.

커스텀 Slack 핸들러는 빠르게 만들 수 있고 Slack 기능도 폭넓게 쓸 수 있어요. MCP Elicitation을 도입하면 제한된 스키마와 MRTR 재요청 구조에 맞춰야 하고 기존 실행 상태 모델도 바뀌어요. 그 대신 여러 에이전트가 같은 계약에 따라 사용자에게 묻고 거절·취소·재시도를 처리할 수 있어요.

URL mode는 2025-11-25 스펙에서 새 기능으로 소개됐고 미래 revision에서 설계가 바뀔 수 있다고 명시돼 있어요. 도입한다면 기준 스펙 버전을 고정하고 업그레이드할 때 InputRequiredResult와 URL 완료 알림 처리 방식을 확인해야 해요.

첫 실험은 Slack modal로 처리할 수 있는 form mode 요청 하나면 돼요. “운영성 작업 전 확인”에서 confirm boolean과 environment enum을 받고 서버는 InputRequiredResult를 반환해요. Slack 쪽에서는 modal 제출 결과를 inputResponses로 바꿔 원래 요청을 다시 보내요. accept·reject·cancel이 실행 기록에서 구분되는지, requestState를 그대로 되돌렸을 때 재시작·중복 제출·타임아웃 상황에서도 안전한지 확인한 뒤 URL mode로 범위를 넓힐 수 있어요.

## 참고한 출처

- https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation
- https://modelcontextprotocol.io/docs/2026-07-28/learn/client-concepts
- https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/basic/patterns/mrtr.mdx
- https://workos.com/blog/mcp-elicitation
- https://workos.com/blog/mcp-url-mode-elicitation
