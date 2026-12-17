# GlobalFit

**English** · [한국어](#한국어)

**A job-application assistant whose answers you can check.** Give it a job posting and your resume: it returns a
match score, the skills you are missing, how to apply, and rewrites of your documents that are checked against your
original. **[Live demo](https://globalfit-five.vercel.app/)**

> The demo runs on Gemini's free tier, so analysis can fail once the daily quota is used up; please try again later.
> What you enter is sent to the Gemini API, and if an analysis fails, the first 100 characters of the input may be
> sent to the developer as an error alert. Please do not enter sensitive personal information.
> For each posting-URL fetch, the server records only the hostname and the result in a database, never the full URL or the text.

Next.js · TypeScript · LangGraph.js · LangChain.js · Gemini (free tier) · PostgreSQL (Neon free tier) · Vitest · GitHub Actions

It started in a company-analysis competition, where I saw people rely on AI output they could not check.
The goal: use AI, but make the result checkable.

## Why it is different

Most AI tools ask you to trust the answer. GlobalFit checks the model in code.

- **The score is code, not a model.** The same input always gives the same score, verified on 13,500 random inputs.
- **Model claims are verified.** I ran three local open models (Gemma 3 12B, Llama 3.1 8B, Llama 3.2 3B) on 30 postings
  that never say how to apply. They named a method for 27–30 of them, and the checker turned every one into `unclear`.
  The live service runs the same checker on Gemini's answers.
- **A reproduced security hole, closed and re-tested.** With the SSRF guard on, a real-Chrome test sends 0 requests to the internal server.
- **Built to be run and observed.** Dockerized and run on AWS EC2 with locked-down access, fetch results logged to PostgreSQL, 114 tests on every push.

## Engineering highlights

**1. Closed an SSRF hole in posting-URL fetching.** The server opens whatever URL a user gives it. The old
check only required `http(s)`, and I reproduced a local page being returned for `127.0.0.1`, `localhost`,
`[::1]` and `2130706433`. Non-public addresses are now blocked on the first URL and on every redirect and
sub-request ([`lib/safe-url.ts`](lib/safe-url.ts)). Re-testing the guard exposed two bypasses, a new tab and a
WebSocket, so every browser connection now goes through a local proxy ([`lib/egress-proxy.ts`](lib/egress-proxy.ts)).
It looks the host up once, checks the IP and connects to that same IP, which also closes DNS rebinding. A
[real-Chrome script](scripts/verify-ssrf-guard.ts) tries all five (redirect, sub-request, new tab, WebSocket, DNS
rebinding): the internal server is reached with the guard off, and receives 0 requests with it on.

**2. The score is code, not an LLM.** [`calculateMatch`](lib/calculate-match.ts) is a pure function: the
same input gives the same score, and the required skills as a group count three times as much as the preferred ones. Property-based tests check 9 properties on
13,500 random inputs (for example, adding a skill never lowers the score), and 4 deliberately broken
implementations confirm the tests catch violations.

**3. Model claims are checked in code.**
- *How to apply:* the model's answer is lowered to `unclear` unless a sentence in the posting supports it
  ([`lib/verify-submission-method.ts`](lib/verify-submission-method.ts)).
- *Rewrites:* skills not confirmed in your original resume trigger a warning if they appear in the
  generated text ([`lib/detect-leaked-stacks.ts`](lib/detect-leaked-stacks.ts)).

**4. Measured three local open models instead of guessing.** The production parsing prompt, run on 3 local models
against 30 postings (15 English, 15 Korean; method and limits in [`bench/`](bench/README.md)):

| Model (4-bit) | Stack F1 | Skills absent from the posting |
|---|---|---|
| Gemma 3 12B | 86.5% | 1 / 305 |
| Llama 3.1 8B | 72.1% | 25 / 398 |
| Llama 3.2 3B | 63.0% | 37 / 276 |

None of these postings states how to apply, yet the models named a method for 27–30 of them. The checker
above turned every one into `unclear`. The live service runs the same checker on Gemini's answers; the table
shows the three local models.

**5. Deployed to AWS EC2 with Docker (2026-12-15).** The public demo runs on Vercel; the same app was also built
from this [`Dockerfile`](Dockerfile) and run on EC2 (Amazon Linux 2023), where page fetching and Gemini analysis worked.
- *Access:* the security group allowed SSH and HTTP from my IP only. The API key was passed at run time, not baked into the image.
- *Metadata:* with IMDSv2 required and a hop limit of 1, a token request from inside the container timed out.
- *Failure drills:* after `kill -9`, the container restarted on its own in about 1 second. After `docker stop` it stayed
  down, as configured, and returned HTTP 200 once started again.

**6. Logged posting fetches to PostgreSQL (2026-12-16).** In the EC2 run, one of the three company-source URLs
failed to load and nothing recorded why. `/api/fetch-job` now writes one row per fetch to PostgreSQL (Neon free
tier): time, hostname, outcome, a fixed failure code, HTTP status and duration
([`lib/fetch-log.ts`](lib/fetch-log.ts), [schema](db/migrations/001_create_fetch_logs.sql)). A token-protected
`GET /api/fetch-logs` counts failures by site and cause.
- *Privacy:* the full URL, posting text and resume are never stored. Error messages contain the URL, so only a code is kept.
- *Failure handling:* the row is written after the response is sent, and the app keeps working without a database.
- *Checked:* locally and on the Vercel demo, fetches were recorded and the query returned the counts. 15 new tests (114 in total).

**Also:** a LangGraph agent (3 tools, at most 5 iterations) reviews ambiguous requirements; skill names are
matched by embedding similarity with a 0.8 threshold chosen by comparing spelling variants of one technology with different technologies that have similar names; 9 serverless API routes; 114 tests run in CI.

## How it was built

The code was written with Claude Code. I designed the service, decided which proposals to adopt, and kept
finding weak points and fixing them. The agent works under a written rule file,
[`CLAUDE.md`](CLAUDE.md), which marks how each rule is enforced (code, schema, test or prompt only).

---

### 한국어

**답을 직접 확인할 수 있는 취업 지원 AI.** 채용 공고와 이력서를 넣으면 매칭 점수, 부족한 기술, 지원 방법, 그리고 원본과
대조해 검사한 문서 수정 제안을 보여 줍니다.

**[바로 써 보기](https://globalfit-five.vercel.app/)**

> 데모는 Gemini 무료 티어로 동작해서, 하루 호출 한도를 다 쓰면 분석이 실패할 수 있습니다. 그럴 때는 시간을
> 두고 다시 시도하면 됩니다. 입력한 내용은 Gemini API로 전송되고, 분석에 실패하면 입력의 앞 100자가 오류
> 알림으로 개발자에게 전달될 수 있습니다. 민감한 개인정보는 넣지 말아 주세요.
> 공고 URL을 가져올 때마다 서버 DB에 도메인과 결과만 기록하며, 주소 전체나 본문은 저장하지 않습니다.

이 서비스는 기업분석 공모전에서 확인할 수 없는 AI 결과에 의존하는 모습을 보고 만들기 시작했습니다. 목표는
AI를 쓰되 결과를 확인할 수 있게 만드는 것입니다.

#### 무엇이 다른가

대부분의 AI 도구는 답을 믿으라고 합니다. GlobalFit은 모델의 답을 코드로 확인합니다.

- **점수는 모델이 아니라 코드가 계산합니다.** 같은 입력이면 항상 같은 점수가 나오며, 무작위 입력 13,500개로 검증했습니다.
- **모델의 주장을 검증합니다.** 지원 방법이 적히지 않은 공고 30건에 로컬 오픈 모델 3개(Gemma 3 12B, Llama 3.1 8B,
  Llama 3.2 3B)를 돌렸더니 27~30건에 방식을 답했고, 검증기가 모두 `unclear`로 내렸습니다. 실제 서비스에서는 같은 검증기가
  Gemini의 답에 적용됩니다.
- **재현한 보안 취약점을 막고 다시 시험했습니다.** SSRF 방어를 켜면 실제 Chrome 시험에서 내부 서버로 가는 요청이 0건입니다.
- **실행하고 관찰할 수 있게 만들었습니다.** Docker로 AWS EC2에서 접근을 제한해 실행했고, 수집 결과를 PostgreSQL에 기록하며, 푸시할 때마다
  테스트 114개가 돌아갑니다.

#### 핵심 성과

**1. 공고 URL 수집의 SSRF 취약점을 막았습니다.** 서버가 사용자가 준 주소를 대신 여는데, 기존 검사는
`http(s)`인지만 확인했습니다. `127.0.0.1`, `localhost`, `[::1]`, `2130706433` 모두 로컬 페이지가 돌아오는 것을
재현했습니다. 지금은 첫 주소와 모든 리다이렉트·하위 요청에서 비공개 주소를 차단합니다
([`lib/safe-url.ts`](lib/safe-url.ts)). 방어를 다시 시험하다 새 탭과 WebSocket으로
우회되는 것을 찾아, 이제 브라우저의 모든 접속을 로컬 프록시([`lib/egress-proxy.ts`](lib/egress-proxy.ts))로 보냅니다.
프록시가 주소를 한 번만 조회해 검사하고 바로 그 IP로 접속하므로 DNS 리바인딩도 막힙니다.
[실제 Chrome 검증 스크립트](scripts/verify-ssrf-guard.ts)로 다섯 가지 우회(리다이렉트, 하위 요청, 새 탭, WebSocket,
DNS 리바인딩)를 시도하면, 방어를 끄면 내부 서버에 요청이 닿고 켜면 0건입니다.

**2. 점수는 LLM이 아니라 코드가 계산합니다.** [`calculateMatch`](lib/calculate-match.ts)는 순수 함수라 같은
입력이면 같은 점수가 나오고, 필수 항목 전체를 우대 항목 전체보다 3배 비중으로 셉니다. 속성 기반 테스트로 무작위 입력 13,500개에서 속성
9개를 검사하고(예: 스택이 늘면 점수가 내려가지 않습니다), 일부러 고장 낸 구현 4개를 잡아내는 것도
확인했습니다.

**3. 모델의 주장은 코드로 확인합니다.**
- *지원 방법:* 공고 문장에 근거가 없으면 모델의 답을 `unclear`로 내립니다
  ([`lib/verify-submission-method.ts`](lib/verify-submission-method.ts)).
- *문서 재구성:* 원본 이력서에서 확인되지 않은 기술이 생성문에 들어가면 경고합니다
  ([`lib/detect-leaked-stacks.ts`](lib/detect-leaked-stacks.ts)).

**4. 로컬 오픈 모델 3개를 직접 측정했습니다.** 서비스의 공고 파싱 프롬프트를 로컬 모델 3개에 돌려 공고 30건(영문 15,
한글 15)으로 비교했습니다. 스택 추출 F1은 Gemma 3 12B 86.5%, Llama 3.1 8B 72.1%, Llama 3.2 3B 63.0%입니다.
지원 방법이 적히지 않은 이 공고들에서 모델은 27~30건에 방식을 답했고, 위의 검증기가 모두 `unclear`로
내렸습니다. 실제 서비스에서는 같은 검증기가 Gemini의 답에 적용되며, 위 수치는 이 로컬 모델 3개의 결과입니다. 방법은 [`bench/`](bench/README.md)에 있습니다.

**5. Docker로 AWS EC2에 배포했습니다 (2026-12-15).** 공개 데모는 Vercel에서 동작하고, 같은 앱을 이
[`Dockerfile`](Dockerfile)로 빌드해 EC2(Amazon Linux 2023)에서도 실행했습니다. 페이지 수집과 Gemini 분석까지 동작했습니다.
- *접근 제한:* 보안 그룹에서 SSH와 HTTP를 제 IP에만 허용했습니다. API 키는 이미지에 넣지 않고 실행할 때 전달했습니다.
- *자격 증명 보호:* IMDSv2를 강제하고 홉 제한을 1로 두어, 컨테이너에서 보낸 메타데이터 토큰 요청이 시간 초과로 막혔습니다.
- *중단과 복구:* `kill -9` 후에는 약 1초 만에 컨테이너가 자동으로 다시 시작됐습니다. `docker stop` 후에는 설정대로 멈춘
  상태를 유지했고, 다시 시작하자 HTTP 200으로 응답했습니다.

**6. 공고 수집 결과를 PostgreSQL에 기록했습니다 (2026-12-16).** EC2 실습에서 회사 자료 URL 3개 중 1개가 수집되지
않았는데 이유가 어디에도 남지 않았습니다. 이제 `/api/fetch-job`이 수집할 때마다 시각, 도메인, 결과, 정해 둔 실패 코드,
HTTP 상태, 걸린 시간을 PostgreSQL(Neon 무료)에 한 줄씩 남깁니다
([`lib/fetch-log.ts`](lib/fetch-log.ts), [스키마](db/migrations/001_create_fetch_logs.sql)). 관리자 토큰이 있어야 쓸 수 있는
`GET /api/fetch-logs`가 사이트별·원인별 실패 건수를 셉니다.
- *개인정보:* 주소 전체, 공고 본문, 이력서는 저장하지 않습니다. 에러 메시지에는 URL이 들어 있어 코드만 남깁니다.
- *장애 대응:* 응답을 보낸 뒤에 기록하며, DB가 없어도 앱은 그대로 동작합니다.
- *확인:* 로컬과 Vercel 데모에서 수집이 기록되고 조회가 건수를 돌려주는 것을 확인했습니다. 테스트 15개를 추가했습니다(전체 114개).

**그 밖:** 애매한 요구사항은 LangGraph 에이전트(도구 3개, 최대 5회)가 다시 확인합니다. 기술명은 임베딩
유사도로 통일하며 임계값 0.8은 같은 기술의 표기 변형과 이름만 비슷한 다른 기술의 유사도를 비교해 정했습니다. 서버리스 API
라우트는 9개이고, 테스트 114개가 CI에서 실행됩니다.

#### 개발 방식

코드는 Claude Code로 작성했습니다. 저는 서비스를 설계하고, 제안 중 무엇을 채택할지 정하고, 부족한 부분을
찾아 고치는 과정을 반복했습니다. 에이전트는 규칙 파일 [`CLAUDE.md`](CLAUDE.md)에 따라 작업하며, 이 파일에는
규칙마다 무엇이 강제하는지(코드·스키마·테스트·프롬프트)를 표시했습니다.

#### 사용 방법

회원가입 없이 화면의 단계를 위에서부터 채우면 됩니다.

1. **기업분석**: 회사명과 회사 관련 URL 3~5개를 넣습니다. 이 분석이 끝나야 매칭 결과를 볼 수 있습니다.
2. **채용공고**: 본문을 붙여넣거나 URL을 넣습니다.
3. **이력서**: 텍스트를 붙여넣거나 파일(`.pdf` `.docx` `.html` `.htm` `.hwp`)을 첨부합니다.
4. **자소서 · 포트폴리오**(선택)를 넣고 **매칭 결과 보기**를 누릅니다.

- **매칭 점수**: 공고가 요구하는 스택 중 내가 가진 비율입니다(필수 항목 전체의 비중이 우대의 3배). 스택별 감점 내역을 함께
  보여 줍니다. 회사가 강조하는 스택이 필수와 겹치면 "필수"와 "기업 요구"로 나눠 표시합니다.
- **제출 방법**: 공고가 밝히지 않으면 "불명확"으로 표시합니다.
- **문서 재구성 제안**: 내 문서에 없는 기술은 본문에 넣지 않고 "개선 제안"에만 적습니다. 보유 여부는 직접
  판단하시면 됩니다.
- 가장 최근 입력과 결과 1건만 사용 중인 브라우저에 저장됩니다.
