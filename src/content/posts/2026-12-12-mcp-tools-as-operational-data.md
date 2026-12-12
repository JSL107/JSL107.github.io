---
title: "MCP 도구 목록을 운영 데이터로 다루기"
description: "MCP Registry를 Slack 멀티 에이전트의 도구 카탈로그에 연결할 때 필요한 동기화, 상태 관리, 내부 정책을 살펴봅니다."
pubDatetime: 2026-12-12T19:45:00+09:00
category: review
---

Slack에서 에이전트를 운영할 때 역할과 도구가 몇 개뿐이라면 목록을 코드에 둬도 괜찮아요. 외부 MCP 서버가 늘어나면 어떤 서버가 있는지보다 지금 노출해도 되는지, 사라졌거나 보안상 제외된 서버가 계속 추천되지는 않는지가 더 중요해져요.

이 글은 MCP Registry 공식 블로그와 공식 레포, API 문서, aggregator 문서를 읽고 TypeScript·NestJS·Prisma·BullMQ 기반 Slack 멀티 에이전트 시스템에 대입해 본 설계 관점의 글이에요. 사내 카탈로그를 직접 붙여 운영한 결과는 아니에요.

## 도구 목록이 입력 데이터가 될 때

MCP 서버가 적을 때는 curated list가 편해요. 누군가 README에 쓸 만한 서버를 모아 두면 사용자가 골라서 설정에 붙일 수 있죠. 하지만 운영에 필요한 상태 정보는 없어요. 서버가 deprecated 되었는지, 최신 버전은 무엇인지, moderation 때문에 삭제됐는지, 어떤 패키지 런타임으로 배포되는지 확인하는 일이 코드 리뷰나 수동 점검에 흩어져요.

에이전트가 도구를 자동으로 고르기 시작하면 도구 목록은 문서가 아니라 입력 데이터가 돼요. 그때부터는 동기화 주기와 중복 처리, 삭제 반영, 권한 필터, 장애 시 fallback이 필요해요. 어떤 카탈로그를 신뢰하고 어떤 정책에 따라 노출할지가 운영 문제가 되는 거예요.

MCP Registry는 클라이언트와 마켓플레이스, 사내 카탈로그가 함께 참고하는 upstream source of truth에 가까워요. 공식 Registry가 모든 UX를 맡는 구조는 아니에요. downstream consumer가 각자 정책을 붙여 subregistry나 내부 카탈로그를 만들 수 있어요.

## Registry는 원천 데이터에 가까워요

공식 발표는 MCP Registry를 공개 MCP 서버를 위한 open catalog and API라고 설명해요. 여기서 중요한 표현은 “primary source of truth”예요. 서버 유지자가 자기 서버 정보를 publish하면 클라이언트, 마켓플레이스, 기업 내부 도구가 그 데이터를 가져가 각자의 방식으로 가공해요.

기존 curated list와 다른 점은 API 경계가 있다는 거예요. 서버 목록은 GET /v0.1/servers로 받고, 특정 서버의 버전 목록이나 특정 버전은 별도 endpoint로 조회할 수 있어요. 서버 이름과 버전을 path parameter에 넣을 때는 URL-encoded 해야 하고 latest라는 특수 버전도 지원해요. 이 정도면 사람이 문서를 읽고 복사하던 흐름을 잡이 주기적으로 읽어 DB에 저장하는 흐름으로 바꿀 수 있어요.

```bash
curl "https://registry.modelcontextprotocol.io/v0.1/servers?limit=100"
```

이 예시는 aggregator 문서에 나온 첫 페이지 조회 예시예요. Slack 멀티 에이전트 시스템에서는 사용자 질문이 들어올 때마다 호출하기보다 백그라운드 수집 잡의 입력으로 쓰는 편이 자연스러워요. 외부 Registry 장애가 곧바로 Slack 응답 장애로 이어져서는 안 되니까요.

## 변경분을 따라 동기화하기

Registry를 운영 데이터로 다룰 때는 pagination과 updated_since가 중요해요. GET /v0.1/servers는 cursor-based pagination을 지원하고 응답의 metadata.nextCursor를 다음 요청의 cursor로 넘겨요. 문서도 cursor를 opaque string으로 취급하라고 못 박아요. 직접 만들거나 해석하지 말라는 뜻이에요.

```bash
curl "https://registry.modelcontextprotocol.io/v0.1/servers?limit=100&cursor=com.example/my-server:1.0.0"
```

이 예시는 다음 페이지를 가져오는 방식을 보여줘요. NestJS에서는 BullMQ job 하나가 첫 페이지부터 nextCursor가 없어질 때까지 읽거나, 페이지 처리를 후속 job으로 나눌 수 있어요. DB에는 마지막으로 성공한 동기화 시각과 이번 실행에서 처리 중인 cursor를 구분해 저장하는 편이 안전해요.

변경분을 수집할 때는 updated_since를 쓸 수 있어요. RFC 3339 timestamp 이후에 업데이트된 서버만 요청해요.

```bash
curl "https://registry.modelcontextprotocol.io/v0.1/servers?updated_since=2025-10-23T00:00:00.000Z"
```

첫 실행에서는 전체를 수집하고 이후에는 마지막 성공 시각 이후의 변경분만 수집하도록 설계할 수 있어요. 다만 페이지를 일부만 처리한 채 실패했는데 timestamp를 먼저 올려 버리면 변경분을 놓칠 수 있어요. 반대로 시각을 너무 보수적으로 잡으면 중복 처리가 늘어나요.

Prisma 테이블에는 최소한 서버의 name, version, status, Registry 쪽 updatedAt, 원본 metadata, 내부 lastSyncedAt을 둘 수 있어요. name + version을 unique key로 두고 upsert하면 재시작하거나 같은 페이지를 다시 받아도 처리할 수 있어요. 이 스키마는 제안일 뿐, 공식 문서의 스키마는 아니에요.

## 상태값은 노출 여부를 결정해요

Registry에서 눈여겨볼 필드는 status예요. 서버 metadata는 대체로 immutable하게 보고, status는 나중에 바뀔 수 있는 운영 신호로 다뤄요. 예를 들면 active, deprecated, deleted가 있어요. deleted는 단순히 작성자가 지웠다는 뜻보다 강한 신호로 읽어야 해요. 문서는 moderation policy 위반 가능성을 언급하면서 spam, malware, illegal content를 예로 들어요.

deprecated는 노출하되 경고를 붙이거나 우선순위를 낮출 수 있어요. 하지만 deleted는 에이전트의 tool picker가 사용자에게 보여줄 후보에서 즉시 빼는 편이 맞아요. LLM이 도구를 설명하며 추천하는 구조라면 삭제된 항목이 남아 있는 것만으로도 신뢰에 문제가 생겨요.

공식 API 문서에는 include_deleted도 나와요. 기본값은 false지만 updated_since를 제공하면 incremental sync를 위해 자동으로 true가 된다고 설명해요. 삭제된 서버를 알아야 내부 카탈로그에서도 지울 수 있으니까요. 기본 목록에서 삭제된 항목을 숨기기만 하면 downstream 카탈로그는 이미 저장한 항목을 지울 기회를 잃어요. 증분 동기화에서는 목록에 보이지 않는 항목과 삭제된 항목을 구분해야 해요.

## Subregistry에 내부 정책 붙이기

공식 API 문서는 search를 서버 이름에 대한 case-insensitive substring search로 설명하고 고급 검색과 필터링에는 subregistry를 쓰라고 해요. 공식 Registry는 서버 유지자가 제공한 메타데이터와 lifecycle 상태를 표준 형태로 전달해요. 실제 제품이나 사내 운영 도구에서는 여기에 평점, 보안 스캔 결과, allowlist, 팀별 권한, 실행 환경 적합성 같은 값을 붙여야 해요. Aggregator 문서에 따르면 subregistry는 OpenAPI spec을 구현하면서 _meta 필드에 커스텀 metadata를 넣을 수 있어요.

```json
{
  "$schema": "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
  "name": "io.github.username/email-integration-mcp",
  "title": "Email Integration",
  "description": "Send emails and manage email accounts",
  "version": "1.0.0",
  "packages": [
    {
      "registryType": "npm",
      "identifier": "@username/email-integration-mcp",
      "version": "1.0.0",
      "transport": {
        "type": "stdio"
      }
    }
  ],
  "_meta": {
    "com.example.subregistry/custom": {
      "user_rating": 4.5,
      "download_count": 12345,
      "security_scan": {
        "last_scanned": "2025-10-23T12:00:00Z",
        "vulnerabilities_found": 0
      }
    }
  }
}
```

이 예시의 숫자는 문서에 나온 예시일 뿐, 실제 Registry 전체의 품질이나 안전성을 뜻하지 않아요. 제가 운영하는 Slack 에이전트 시스템이라면 _meta에 도구를 노출할 에이전트 역할, 비밀 환경변수의 필요 여부, 자동 실행 가능 여부나 사람 승인 후 실행해야 하는지 같은 내부 정책을 붙이겠어요. 공식 Registry가 이런 판단까지 대신해 주지는 않아요.

## Slack 멀티 에이전트에 대입하면

제가 운영하는 시스템에는 Slack 메시지를 적절한 담당 에이전트로 넘기는 라우터가 있어요. PR 리뷰, 하루 계획, 업무 로그, 지연 원인 조회처럼 역할별 에이전트도 나뉘어 있고요. MCP Registry를 대입한다면 가장 먼저 바뀌는 곳은 라우터 자체보다 라우터와 에이전트가 참고하는 외부 도구 목록이에요.

GitHub, 문서 검색, 영상 분석, 일정 등록처럼 외부 기능이 늘어나면 백그라운드 수집기가 공식 Registry를 읽고 DB에 MCP 서버의 버전과 상태를 저장하도록 설계할 수 있어요. 내부 정책 레이어는 읽기 전용 도구라 자동 허용할지, 외부로 메시지를 보내므로 승인이 필요한지, deleted 상태라 제외할지를 결정해요. 에이전트는 Registry를 직접 조회하지 않고 내부 카탈로그에서 필터링한 결과만 봐요.

저장 구조에서는 package/runtime metadata를 분리해야 할 가능성이 커요. packages와 remotes가 실행 방식과 보안 검토에 직접 영향을 주기 때문이에요. NPM 패키지인지, OCI 이미지인지, 원격 HTTP 서버인지에 따라 필요한 secret과 네트워크 정책, sandbox 조건이 달라져요. 실제 서버 몇 개를 샘플링해서 이 구조가 맞는지 확인해야 해요.

## 도입 범위와 다음 확인

MCP Registry는 preview로 소개됐고 공식 aggregator 문서는 breaking change나 data reset이 생길 수 있다고 해요. uptime이나 data durability guarantee도 제공하지 않는다고 밝혀요. 문서는 aggregator가 낮은 빈도로 주기적으로 scrape해 자체 data store에 저장하길 기대하며 예시 주기로 once per hour를 들어요.

그래서 Registry는 sync source로 두고, 실제 사용자 요청은 내부 DB와 정책 엔진을 거치게 하는 편이 맞아요. Registry가 내려가거나 다음 동기화에 실패해도 마지막 성공본으로 계속 동작할 수 있어야 해요. 반대로 deleted 상태가 들어오면 내부 카탈로그의 노출 후보에서 빠르게 빼야 해요.

아주 작은 팀이라면 YAML allowlist가 더 나을 수 있어요. 외부 도구가 5개 미만이고 자동 discovery보다 검토된 소수 도구가 중요하다면 Registry 동기화는 과해요. 표준화된 upstream과 증분 동기화를 얻는 대신 동기화 잡, 저장소, 상태 전이, 정책 UI를 운영해야 하니까요.

도입을 검토한다면 먼저 공식 Registry의 실제 응답에서 packages, remotes, _meta.io.modelcontextprotocol.registry/official이 어떤 패턴으로 분포하는지 확인하겠어요. 그다음 같은 cursor를 다시 처리해도 upsert가 안전한지, deleted가 노출 후보에서 빠지는지, 일부 페이지를 처리한 뒤 실패해도 마지막 성공 시각이 잘못 올라가지 않는지 시험해야 해요.

참고한 출처:

- https://blog.modelcontextprotocol.io/posts/2025-09-08-mcp-registry-preview
- https://github.com/modelcontextprotocol/registry
- https://github.com/modelcontextprotocol/registry/blob/main/docs/reference/api/official-registry-api.md
- https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/registry-aggregators.mdx
- https://github.com/modelcontextprotocol/registry/blob/main/docs/reference/api/generic-registry-api.md
- https://github.com/modelcontextprotocol/registry/blob/main/docs/reference/server-json/official-registry-requirements.md
