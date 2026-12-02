---
title: "Slack 에이전트에 운영 콘솔이 필요해지는 순간"
description: "Slack 에이전트의 실행 검토 화면에 ChatKit을 적용할 수 있는 범위와 서버에서 직접 책임져야 할 경계를 살펴본다."
pubDatetime: 2026-12-02T19:46:00+09:00
category: backend
---

## Slack 답장만으로는 운영이 끝나지 않는다

Slack 에이전트는 질문에 답하고 결과를 돌려주는 데서 출발해요. 실행이 실패하거나 결과가 애매해지거나 사람의 승인을 기다려야 할 때는 운영자가 긴 스레드를 오가며 “이 실행이 왜 이렇게 됐을까요?”라는 답을 찾아야 해요.

이 글은 OpenAI ChatKit 문서와 공식 advanced samples 저장소를 읽고 정리한 검토 글이에요. 아직 실제 시스템에 붙여 돌려보지는 않았어요. 그래서 Slack 기반 멀티 에이전트 시스템에 ChatKit이 어디까지 맞고, 어디부터 직접 구현해야 하는지 살펴봐요.

## ChatKit의 대화 단위는 실행 검토 화면에 맞는다

Slack에도 메시지, 스레드, 버튼, 파일이 있어요. ChatKit에서 눈여겨볼 점은 대화를 `thread item` 단위로 다뤄 메시지뿐 아니라 위젯, 파일, 액션, 피드백, 숨겨진 컨텍스트까지 하나의 흐름에 담을 수 있다는 거예요.

ChatKit의 핵심 단위는 `session`, `thread`, `thread item`이에요. 사용자가 보는 대화가 `thread`이고 그 안에 사용자 메시지, 어시스턴트 메시지, 위젯, 파일, 숨겨진 컨텍스트 같은 항목이 쌓여요. PR 리뷰 에이전트라면 Slack에는 최종 리뷰 요약을 남기고, 콘솔에서는 입력 PR과 모델 응답, 재시도 버튼, “승인 후 댓글 작성” 액션, 피드백을 같은 실행의 `thread`에서 볼 수 있어요.

Slack 스레드는 알림과 협업에 쓰고 ChatKit `thread`는 운영자가 실행을 검토하는 화면으로 쓰는 편이 자연스러워요. 그러려면 Slack 스레드 식별자나 내부 실행 ID를 ChatKit `thread ID`와 연결해야 해요. 그래야 Slack의 “콘솔에서 보기” 링크로 같은 실행을 열 수 있어요.

### 자체 서버를 쓰는 경로

ChatKit 문서에는 `hosted workflow`와 `advanced integration`이 함께 나와요. OpenAI 문서는 Agent Builder가 2026년 11월 30일 종료 예정이라고 안내하며 새 ChatKit 앱에는 자체 `server-side agent implementation`을 쓰는 `advanced integration`을 권해요.

`hosted workflow`에서는 서버가 ChatKit `session`을 만들고, 프런트엔드는 `client_secret`을 받아 ChatKit을 열어요. 공식 문서의 세션 생성 요청은 이런 모양이에요.

```plain text
POST https://api.openai.com/v1/chatkit/sessions
Authorization: Bearer <OPENAI_API_KEY>
Content-Type: application/json
OpenAI-Beta: chatkit_beta=v1

{
  "workflow": { "id": "wf_123" },
  "user": "unique_user_id"
}
```

이 예시를 보면 보안 경계가 드러나요. 브라우저에 API key를 주는 대신 서버가 사용자를 인증하고 ChatKit 프런트엔드에서 쓸 짧은 credential을 넘겨요. 이미 에이전트 오케스트레이션, 실행 이력, 재시도 정책을 백엔드에서 관리하는 Slack 에이전트라면 `advanced integration`을 검토해야 해요. 이때 ChatKit은 운영자가 기존 실행을 다루는 화면이 돼요.

## 액션과 위젯은 상태를 바꾸는 곳에 쓴다

실행 결과를 조회만 한다면 기존 대시보드와 크게 다르지 않아요. ChatKit에서는 결과를 위젯으로 보여주고, 운영자가 액션을 누르면 서버가 검증한 뒤 필요한 `thread item`을 스트리밍할 수 있어요.

공식 actions 문서에서는 위젯 버튼에 `action`을 붙여 서버의 `action handler`가 클릭을 받도록 해요. 버튼에는 `action type`과 `payload`가 들어가요.

```python
button = Button(
    label="Example",
    onClickAction=ActionConfig(
        type="example",
        payload={"id": 123},
    ),
)
```

프런트엔드에서 직접 보낼 수도 있어요.

```javascript
await chatKit.sendAction({
  type: "example",
  payload: { id: 123 },
});
```

여기서 `payload`는 브라우저에서 온 입력이므로 신뢰하면 안 돼요. 서버는 “이 실행 재시도”, “이 결과 승인”, “이 PR에 댓글 작성” 같은 액션을 받을 때마다 현재 로그인 사용자, 대상 실행의 접근 권한과 상태, 중복 처리 여부를 다시 확인해야 해요. `payload`에 내부 실행 ID가 들어 있어도 서버 DB에서 그 사용자에게 보이는 실행인지 조회해야 해요. ChatKit `action`은 명령을 전달하는 통로일 뿐, 권한을 판단할 근거는 아니에요.

ChatKit widgets 문서는 `WidgetRoot`와 `WidgetNode`를 중심으로 카드, 리스트, 배지, 폼을 설명해요. 공식 advanced samples의 customer support 예제는 항공권 옵션, 식사 선택, 예약 확정 상태를 위젯으로 보여줘요. 사용자가 선택하면 서버가 상태를 바꾼 뒤 기존 위젯을 잠그거나 새 위젯을 보내고, React 쪽은 위젯 액션을 받아 ChatKit 서버로 다시 전달해요.

```typescript
const handleWidgetAction = useCallback(
  async (
    action: { type: string; payload?: Record<string, unknown> },
    widgetItem: { id: string }
  ): Promise<void> => {
    const instance = chatkitRef.current;
    if (!instance) {
      return;
    }

    await instance.sendCustomAction(action, widgetItem.id);
    onWidgetActionComplete?.();
  },
  [onWidgetActionComplete]
);
```

Slack 에이전트에서도 비슷한 선택을 할 수 있어요. 할 일 정리 결과에는 “오늘 계획에 반영”이나 “내일로 미루기”, 업무 로그 초안에는 “이 문단 채택”이나 “근거 부족으로 재생성”, PR 리뷰에는 “댓글로 남기기 전에 승인”을 둘 수 있어요. 단순 텍스트 요약이라면 메시지로 충분하지만 사용자가 선택하거나 승인하거나 상태를 바꿔야 할 때는 위젯이 쓸모 있어요.

## 자체 서버에는 ChatKit 프로토콜을 처리할 책임이 생긴다

공식 `advanced integration` 샘플은 FastAPI 백엔드와 Vite/React 프런트엔드를 묶고, Python ChatKit SDK의 `ChatKitServer`가 요청 처리와 스트리밍을 맡아요. TypeScript·NestJS 백엔드에서는 이 서버 역할을 어떻게 도입할지가 비용을 가르는 핵심이에요.

customer support 예제의 FastAPI 엔드포인트는 ChatKit 요청 `body`를 서버 객체에 넘기고, 스트리밍 결과를 `text/event-stream`으로 돌려줘요.

```python
@app.post("/support/chatkit")
async def chatkit_endpoint(
    request: Request, server: CustomerSupportServer = Depends(get_server)
) -> Response:
    payload = await request.body()
    result = await server.process(payload, {"request": request})
    if isinstance(result, StreamingResult):
        return StreamingResponse(result, media_type="text/event-stream")
    if hasattr(result, "json"):
        return Response(content=result.json, media_type="application/json")
    return JSONResponse(result)
```

NestJS에 그대로 복사할 코드는 아니지만 역할의 경계는 분명해요. 브라우저의 ChatKit 컴포넌트가 서버의 `/chatkit` 같은 엔드포인트로 요청하면 서버는 `thread item` 저장소, 파일 저장소, 에이전트 실행, 스트리밍 이벤트를 책임져요. 단순 REST API 하나를 추가하는 것으로 끝나지는 않아요.

처음에는 운영 콘솔에 필요한 흐름부터 나눠 봐야 해요. `session`을 발급할지 ChatKit 서버에 연결할지 정하고 내부 실행 ID와 `thread ID`를 매핑하는 방법, 액션 검증, 파일 처리 여부, 피드백 저장 여부를 결정해요. 파일 업로드나 음성 입력처럼 당장 필요하지 않은 기능은 뒤로 미룰 수 있어요.

### `HiddenContextItem`과 감사 로그

공식 actions 문서와 샘플에는 `HiddenContextItem`이 나와요. 위젯 액션을 눌렀다는 사실을 모델이 다음 응답에서 알 수 있도록 숨겨진 `thread item`을 추가하는 패턴이에요. 샘플 서버는 식사 선택 액션 뒤에 `<WIDGET_ACTION ...>` 형태의 숨겨진 컨텍스트를 저장해요.

운영 콘솔에서도 재시도, 승인, 거절을 hidden context에 넣으면 모델이 다음 응답에서 그 맥락을 알 수 있어요. 다만 감사 로그는 따로 관리해야 해요. 감사 로그는 장애와 권한 문제를 추적하는 영속 기록이고 hidden context는 모델에게 보여줄 대화 입력에 가까우니까요. 재시도 여부, 승인자, 실행 상태, 실패 원인은 내부 DB에 먼저 남긴 뒤 필요한 일부만 ChatKit `thread`에 반영하는 편이 안전해요.

## 내 Slack 에이전트에서는 실행 상세가 첫 후보가 된다

제 시스템은 여러 역할의 에이전트가 실행 이력을 남기는 Slack 기반 멀티 에이전트 봇이에요. 할 일 정리, 업무 로그 작성, PR 리뷰, 진행 지연 원인 조회를 처리하고 모델 호출과 실행 라이프사이클은 백엔드에서 관리해요. ChatKit을 처음 붙일 곳은 이 실행 이력의 상세 화면이에요.

내부 실행 ID로 ChatKit `thread`를 만들거나 찾아서 사용자의 원래 요청, Slack 스레드 링크, 모델 응답, 실패 원인, 재시도 버튼, 피드백 버튼을 한 화면에 둬요. 매핑에는 내부 실행 ID, ChatKit `thread ID`, Slack 채널·스레드 식별자, 생성자, 생성 시각, 마지막 동기화 시각 정도가 필요해요. 이 값들이 운영 권한 판단에 쓰이므로 액션의 `payload`만 믿지 않고 서버 DB에서 다시 조회해야 해요.

| 표면 | 맡길 일 |
| --- | --- |
| Slack | 요청 접수, 완료 알림, 간단한 승인 |
| ChatKit 콘솔 | 실행 상세, 재시도, 디버깅, 피드백, 파일 확인 |
| 내부 백엔드 | 권한 판단, 실행 상태와 이력 저장, 실제 명령 처리 |

PR 리뷰와 업무 보고 초안은 외부에 내보내기 전에 사람이 결과를 검토할 이유가 있어 우선순위가 높아요. 실패 원인을 보고 입력을 보강하거나 재시도 조건을 바꾸는 흐름도 콘솔에 맞아요.

지연 원인을 결정론적으로 조회해 짧게 답하거나 주식 조회, 단순 일정 등록처럼 한 번의 명령으로 끝나는 기능은 이득이 작아요. 백테스트, 시장 데이터 수집, 문서 동기화 감사, 선호 학습 배치처럼 사람이 매번 대화형으로 개입하지 않는 흐름도 첫 대상은 아니에요.

ChatKit을 붙이려면 프런트엔드, 인증, `thread` 매핑, 액션 검증, 저장소 설계가 필요해요. 공식 advanced sample은 FastAPI, Python ChatKit SDK, Vite/React 조합을 중심으로 작성됐어요. React 쪽 패키지와 ChatKit.js 사용 예시는 있지만 NestJS에서 Python SDK 수준의 서버 구현을 그대로 제공받는다고 단정할 수는 없어요.

Python 서버를 별도로 두면 공식 샘플에 가까워 빠르게 실험할 수 있지만 인증·DB·권한 모델이 갈라질 수 있어요. TypeScript에 붙이면 운영 모델은 단순하지만 공식 예제와 맞지 않는 부분을 직접 메워야 해요.

## 다음 확인은 한 실행에서 시작한다

첫 실험은 내부 실행 하나를 ChatKit `thread` 하나에 연결하고 재시도 `action`과 피드백 `action`을 붙이는 범위가 적절해요. Slack에서 콘솔로 넘어가 같은 실행을 열 수 있는지, 서버가 재시도의 권한·상태·중복 실행을 검증한 뒤 내부 재시도 큐로 연결하는지 확인해야 해요. 그 결과를 보고 TypeScript·NestJS만 사용할지, 공식 샘플처럼 Python ChatKit 서버를 옆에 둘지 판단할 수 있어요.

최소 체크리스트는 이래요.

```typescript
type ChatKitThreadMapping = {
  agentRunId: string;
  chatkitThreadId: string;
  slackChannelId?: string;
  slackThreadTs?: string;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
};
```

이 타입은 공식 문서에 나온 코드가 아니라 현재 시스템에 필요한 매핑을 나타낸 설계 스케치예요. 실제 구현에서는 사용자 권한과 보존 기간, 삭제 정책도 정해야 해요. 파일 업로드, 음성 입력, 복잡한 위젯은 첫 실험을 마친 뒤 검토할 수 있어요.

출처:

- https://platform.openai.com/docs/guides/chatkit
- https://platform.openai.com/docs/guides/custom-chatkit
- https://platform.openai.com/docs/guides/chatkit-actions
- https://platform.openai.com/docs/guides/chatkit-widgets
- https://github.com/openai/openai-chatkit-advanced-samples
