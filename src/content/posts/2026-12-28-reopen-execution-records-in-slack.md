---
title: "실행 기록을 Slack에서 다시 열려면"
description: "Slack Work Object로 실행 기록을 다시 열기 전에 필요한 URL·ID·권한 경계를 살펴봅니다."
pubDatetime: 2026-12-28T19:45:00+09:00
category: review
---

에이전트가 아침에 오늘 할 일을 Slack에 보낸 뒤 오후에 실행에 실패해 다시 시도했다면 아침 메시지만 봐서는 지금 상태를 알 수 없어요. Slack 공식 문서와 현재 시스템의 실행 기록·콘솔 코드를 살펴보며 대화에서 발견한 결과를 나중에도 같은 실행으로 다시 열 수 있는지 검토했어요. Work Objects를 붙여 실행해 보거나 갱신 시간을 측정한 것은 아니에요.

## 메시지와 실행 기록은 맡는 일이 다릅니다

일반 메시지나 Block Kit 카드는 보낼 당시의 내용을 전하기에 좋아요. 실패 알림에 상태와 재시도 버튼을 넣을 수도 있어요. 다만 카드 자체가 실행 기록을 식별해 주지는 않아요. 같은 실행을 여러 채널에 알리거나 재시도 후 상태를 보여주려면 각 메시지를 어떻게 다룰지 따로 정해야 해요.

Work Object는 외부 시스템에 이미 있는 파일이나 작업 같은 리소스를 Slack에서 미리 보고 열 수 있게 해줘요. 외부 리소스의 URL과 ID를 기준으로 대화 속 미리보기인 *언펄(unfurl)*과 클릭하면 오른쪽에 열리는 상세 패널인 *플렉스패인(flexpane)*을 제공해요. 상세 패널에는 그 리소스를 언급한 Slack 대화도 모일 수 있어요. 2025년 10월 정식 출시됐고 현재 개요 문서에는 Bolt for JavaScript 지원이 명시돼 있어요.

한 번 알리고 끝날 결과라면 메시지 한 건으로 충분해요. 누군가 같은 실행을 다시 열어 최신 상태와 맥락을 확인해야 한다면 안정적인 외부 리소스가 있는 편이 유리해요. 실행을 식별하고 다시 찾아갈 경로를 얻는 대신 URL·메타데이터·권한 검사를 운영할 책임이 생겨요.

## 공유된 URL과 원본 ID를 구분해야 합니다

링크로 Work Object를 만들려면 앱에서 기능을 켜고 링크 언펄을 설정해야 해요. 대상 도메인을 등록하고 link_shared 이벤트와 links:read, links:write 권한을 설정해요. 도메인을 추가하거나 제거했다면 앱을 다시 설치해야 해요. 기존 Socket Mode 명령 처리기를 교체하는 게 아니라 공유된 링크를 받는 경로를 추가하는 일이에요.

link_shared에는 링크와 채널·메시지 시각 같은 문맥이 오지만 메시지 본문 전체가 오지는 않아요. 이벤트에 신속히 응답하고 리소스를 조회한 뒤 chat.unfurl로 메타데이터를 보내요. 작성창에 링크를 붙일 때도 이벤트가 올 수 있고 실제 게시한 뒤 다시 올 수도 있어요. 작성창의 COMPOSER 값과 게시된 메시지의 채널·시각을 같은 것으로 취급하면 안 돼요.

공식 구현 문서의 메타데이터 예시를 보면 주소가 왜 둘인지 알 수 있어요.

```plain text
{
  "metadata": {
    "entities": [
      {
        "app_unfurl_url": "https://example.com/document/123?eid=123456&edit=abcxyz",
        "url": "https://example.com/document/123",
        "external_ref": {
          "id": "123",
          "type": "document"
        },
        "entity_type": "slack#/entities/file",
        "entity_payload": {}
      }
    ]
  }
}
```

app_unfurl_url은 link_shared에서 받은 바로 그 URL이고 url은 원본 리소스를 열 주소예요. external_ref.id는 리소스를 찾는 데 쓰는 문자열 ID이지 Slack 메시지 ID가 아니에요. 위 예시의 빈 entity_payload는 메타데이터의 뼈대를 보여줄 뿐, 표시할 내용을 다 채운 완성본은 아니에요. 실제 페이로드에는 필수 제목인 attributes.title.text 등을 채워야 해요.

실행 기록에 적용한다면 external_ref.id의 후보는 데이터베이스에 있는 실행 ID예요. 같은 실행의 링크에 쿼리 문자열이 붙더라도 무엇을 동일한 리소스로 볼지 먼저 정해야 해요.

Bolt for JavaScript 개요 문서에는 언펄 호출이 다음처럼 나와 있어요.

```javascript
await client.chat.unfurl({
  channel: event.channel,
  ts: event.message_ts,
  metadata: { entities: [entity_metadata] }
});
```

여기서 channel과 ts는 미리보기를 붙일 Slack 메시지의 위치를 가리켜요. 앞서 고른 외부 실행 ID와는 역할이 달라요. 이 시스템에서는 Slack 진입부가 공유 URL을 받고, 실행 기록 조회 쪽에서 공개할 수 있는 메타데이터를 만드는 식으로 책임을 나눌 수 있어요.

상태가 바뀐다고 카드가 실시간 화면처럼 바뀌는 건 아니에요. entity_payload.attributes.metadata_last_modified에는 정수형 UNIX 타임스탬프를 넣어요. Slack은 저장된 값보다 새 값이 클 때 갱신된 메타데이터를 요청하고 이 값을 생략하면 fields.date_updated를 사용해요. 재시도나 상태 변경을 어떤 수정 시각에 반영할지 정해야 하는 이유예요. 사람이 언펄에서 새로고침을 누르면 link_shared가 다시 오지만 자동 갱신과 수동 갱신은 각각의 이벤트 흐름으로 확인해야 해요.

## 공개 카드와 상세 패널의 권한 경계

언펄은 대화 참여자 모두에게 보여요. 실행 기록의 입력 스냅샷이나 결과를 그대로 넣으면 프롬프트, 실패 원인, 외부 저장소의 비공개 정보가 퍼질 수 있어요. 처음에는 실행 종류·공개해도 되는 상태·완료 시각 정도를 후보로 삼되, 이 세 필드조차 그 채널에 보여도 되는지 따로 판단해야 해요. 카드에서 감춘 정보가 링크 주소나 제목에 남아 있어도 실패예요.

상세 패널에서는 사용자별로 접근 여부를 판단할 수 있어요. 사용자가 언펄을 열거나 새로고침하면 entity_details_requested가 오고, 앱은 이벤트의 user와 요청 리소스를 확인한 뒤 entity.presentDetails로 내용을 제공해요. 필요하면 외부 인증을 요구할 수도 있어요. external_ref가 이벤트에 항상 들어오는 것은 아니므로 없을 때 요청 URL로 리소스를 찾는 경로도 고려해야 해요. 요청한 Slack 사용자를 내부 사용자와 연결하고 그 사람에게 해당 실행 기록을 볼 권한이 있는지 조회해야 해요.

권한이 없다면 상세 내용 대신 제한된 응답을 주는 편이 맞아요. 패널에만 접근 제어를 걸어 놓고 카드에는 민감한 제목을 노출하면 앞뒤가 맞지 않아요. Slack 채널 멤버라는 이유만으로 내부 운영 기록 전체를 볼 수 있다고 가정해서도 안 돼요.

이미 열었던 상세 패널을 다시 열면 갱신 요청 없이 캐시된 내용을 보여줄 수 있어요. 문서에 명시된 갱신 TTL은 열린 뒤 10분이고 사용자가 직접 새로고침할 수도 있어요. 이 수치를 ‘상태가 바뀐 뒤 10분 안에 반드시 보인다’는 보장으로 받아들이면 곤란해요. 실시간 진행률이나 실패 즉시 탐지, 재시도 접수 여부 확인에는 기존 운영 화면이나 알림 경로가 더 적합해요. Work Object는 그 화면으로 돌아갈 수 있게 문맥을 붙여 주는 입구에 가까워요. 상세 패널을 쓰려면 언펄을 먼저 구현해야 하고 상세 응답이 없으면 언펄 내용이 패널에 임시로 표시돼요.

## 이 시스템에서는 실행 한 건부터 살펴봅니다

현재 시스템에는 실행마다 데이터베이스 ID와 상태·시작 시각·종료 시각이 있고 콘솔에는 실행 목록과 실패한 실행을 재시도하는 경로가 있어요. 하루 계획을 만드는 기능도 실행 기록과 연결돼요. 다만 계획 메시지는 여러 할 일을 한꺼번에 담으므로 어느 항목을 같은 리소스로 다시 열지부터 정해야 해요. 실행 한 건은 내부 ID가 분명해서 첫 대상으로 삼기에 범위가 좁아요.

확인한 콘솔 코드에서 실행 목록 조회와 재시도 API는 찾았지만 Slack에 공유할 수 있는 실행별 웹 상세 URL은 확인하지 못했어요. 사용 중인 운영 화면에 별도 링크가 있더라도 다른 사용자가 열 수 있는지, 인증 후에도 같은 실행을 가리키는지는 따로 확인해야 해요. URL이 없다면 Work Object를 붙이기 전에 읽기 전용 상세 리소스와 접근 조건부터 설계해야 해요.

알림이 목적이라면 Work Object 메타데이터를 담아 chat.postMessage로 보낼 수도 있어요. 이때는 공유된 링크가 없으므로 app_unfurl_url이 필요 없어요. 어느 경로를 택하든 원본 리소스의 ID와 열어 볼 주소, 공개 범위는 분명해야 해요. 첫 검증은 권한 경계가 분명한 테스트 실행 한 건의 URL을 내부 ID와 대응시키는 일부터 시작할 수 있어요.

## 참고한 공식 문서

- [Introducing Work Objects](https://docs.slack.dev/changelog/2025/10/22/work-objects)
- [Work Objects overview](https://docs.slack.dev/messaging/work-objects-overview)
- [Implementing Work Objects](https://docs.slack.dev/messaging/work-objects-implementation)
- [Unfurling links in Slack messages](https://docs.slack.dev/messaging/unfurling-links-in-messages/)
