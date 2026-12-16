-- 공고 수집(/api/fetch-job) 한 번당 한 줄. 이력서·공고 본문·전체 URL은 저장하지 않는다
CREATE TABLE IF NOT EXISTS fetch_logs (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fetched_at     timestamptz NOT NULL DEFAULT now(),
  -- 호스트 이름만. 경로·쿼리·계정 정보는 개인 정보가 섞일 수 있어 저장하지 않는다
  domain         text,
  outcome        text NOT NULL CHECK (outcome IN ('success', 'blocked_url', 'http_error', 'content_too_short', 'error')),
  -- 정해 둔 코드만 저장한다(에러 메시지에는 URL이 들어갈 수 있다). 성공이면 비어 있고, 실패면 반드시 채운다
  failure_reason text,
  http_status    integer,
  duration_ms    integer NOT NULL CHECK (duration_ms >= 0),
  CHECK ((outcome = 'success') = (failure_reason IS NULL))
);

-- 기간별 집계("지난 7일 실패 건수")가 시간 범위로 먼저 좁히므로 시간 인덱스가 필요하다
CREATE INDEX IF NOT EXISTS fetch_logs_fetched_at_idx ON fetch_logs (fetched_at);

-- 사이트별 조회("이 사이트는 왜 자꾸 실패하나")는 도메인으로 거른 뒤 시간 범위로 좁힌다
CREATE INDEX IF NOT EXISTS fetch_logs_domain_fetched_at_idx ON fetch_logs (domain, fetched_at);
