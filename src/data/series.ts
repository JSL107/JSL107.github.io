/**
 * 같은 주제를 이어 쓴 글 묶음. 글 아래 「함께 읽기」가 이 목록을 읽는다.
 *
 * 글 본문에 링크를 직접 적지 않고 여기에 모으는 이유: 글은 자동으로 발행되고 사람이 나중에
 * 다듬기 때문에, 본문 링크는 새 글이 생길 때마다 옛 글을 다시 열어 고쳐야 한다. 여기 한 줄만
 * 더하면 묶음의 모든 글에 반영된다. 값은 글 파일 이름(확장자 제외)이고, 없는 이름은 빌드가 막는다.
 */
export const SERIES: ReadonlyArray<{ title: string; posts: string[] }> = [
  {
    title: "에이전트의 쓰기 권한과 승인",
    posts: [
      "2026-08-20-agent-security-permission-boundaries",
      "2026-08-24-agent-write-action-permission-chain",
      "2026-09-02-agent-action-authorization-runtime",
      "2026-11-13-separating-long-running-approval-state",
      "2026-11-18-nango-agent-sessions-for-slack-agents",
      "2026-11-26-button-approval-cannot-secure-agent-payments",
      "2026-12-01-enforce-agent-approval-at-write-path",
    ],
  },
  {
    title: "외부 입력과 프롬프트의 신뢰 경계",
    posts: [
      "2026-10-15-agent-input-authority-hierarchy",
      "2026-11-06-boundaries-before-prompt-rules",
      "2026-11-10-trust-boundaries-in-single-string-prompts",
    ],
  },
  {
    title: "도구 연결과 MCP",
    posts: [
      "2026-08-22-why-code-mode-scales-with-tools",
      "2026-09-03-slack-bot-to-agent-tools",
      "2026-11-11-why-bind-tokens-to-mcp",
      "2026-11-12-mcp-stateless-core-explicit-state",
    ],
  },
  {
    title: "성공으로 기록된 실패",
    posts: [
      "2026-09-04-verify-state-before-retrying",
      "2026-09-09-silent-failures-recorded-as-success",
      "2026-09-11-observable-automation-through-failure-records",
      "2026-09-13-preserve-failure-for-retry",
      "2026-09-23-ci-cd-success-verification",
      "2026-11-20-worker-ack-policy-for-infrastructure-failures",
    ],
  },
  {
    title: "작업 큐와 비동기 실행",
    posts: [
      "2026-09-06-converging-agent-completion-events",
      "2026-10-21-bullmq-concurrency-missed-jobs-order-race",
      "2026-11-09-bullmq-sweep-duplicate-pr-reviews",
      "2026-11-09-slack-async-work-status-tracking",
      "2026-11-30-llm-service-tier-workload-scheduling",
    ],
  },
  {
    title: "크롤러 운영",
    posts: [
      "2026-10-07-classifying-non-retryable-crawl-targets",
      "2026-10-11-three-layer-crawler-detection",
      "2026-10-18-record-crawl-checks-and-missing-posts",
      "2026-10-20-preserving-crawler-failures-in-logs",
    ],
  },
  {
    title: "모의투자와 백테스트",
    posts: [
      "2026-09-29-screening-ledger-for-unselected-stocks",
      "2026-09-30-turning-exit-rules-into-measurable-experiments",
      "2026-10-02-removing-survivorship-bias-from-backtests",
      "2026-10-05-backtest-parameter-no-change",
      "2026-10-12-automatic-parameter-search-hypothesis-validation",
      "2026-11-25-dividend-adjustment-investment-evaluation-error",
    ],
  },
  {
    title: "에이전트 실행 관측",
    posts: [
      "2026-10-17-langfuse-agent-observation-design",
      "2026-10-21-tracing-agent-failures-with-genai-conventions",
      "2026-11-17-slack-agent-operational-metrics-semantic-layer",
      "2026-11-19-slack-browserbase-session-debugging",
      "2026-11-24-record-llm-response-timeline",
      "2026-12-02-slack-agent-operations-console",
    ],
  },
  {
    title: "LLM 평가와 리뷰 봇",
    posts: [
      "2026-08-28-evaluate-agent-execution-paths",
      "2026-10-06-human-feedback-learning-pr-review-bot",
      "2026-10-27-evalite-pr-llm-regression-gate",
      "2026-11-02-review-prompt-historical-replay-tests",
      "2026-11-22-reproducible-code-review-evaluation",
      "2026-11-27-building-comparison-data-before-model-switch",
      "2026-12-08-natural-language-agent-safety-and-quality",
    ],
  },
  {
    title: "파일 보관과 파기",
    posts: [
      "2026-10-08-safe-expired-file-deletion-rollout",
      "2026-10-13-storage-db-consistency-on-deletion",
      "2026-10-14-connect-object-storage-lifecycle",
    ],
  },
  {
    title: "사무실 화면 만들기",
    posts: [
      "2026-09-22-spritekit-office-layout-data-rendering",
      "2026-10-29-tracing-character-walk-image-selection",
      "2026-11-23-reduce-idle-office-rendering",
    ],
  },
  {
    title: "에이전트 런타임 검토",
    posts: [
      "2026-08-23-mastra-ai-work-bot-execution-structure",
      "2026-08-27-deep-agents-execution-harness",
      "2026-09-01-cli-wrapping-and-acp-boundary",
      "2026-10-19-a2a-internal-workers-independent-agents",
      "2026-10-22-when-agents-need-temporal-workflows",
      "2026-10-24-agent-code-execution-boundary",
      "2026-10-30-delegation-before-sdk-adoption",
      "2026-11-07-genkit-agents-slack-runtime-boundaries",
      "2026-11-09-claude-agent-sdk-nestjs-boundaries",
      "2026-12-07-agentcore-as-an-operational-boundary",
    ],
  },
  {
    title: "에이전트의 기억",
    posts: [
      "2026-09-05-long-term-agent-prompt-cache-design",
      "2026-10-26-graphiti-for-slack-agent-memory",
      "2026-11-04-file-based-agent-memory-boundaries",
    ],
  },
];
