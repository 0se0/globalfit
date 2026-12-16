import postgres from "postgres";

export type FetchOutcome = "success" | "blocked_url" | "http_error" | "content_too_short" | "error";

export type FetchLogEntry = {
  domain: string | null;
  outcome: FetchOutcome;
  failureReason: string | null;
  httpStatus: number | null;
  durationMs: number;
};

export type FetchLogSummaryRow = {
  domain: string | null;
  outcome: FetchOutcome;
  failureReason: string | null;
  count: number;
};

export type SummaryRange = { from: Date; to: Date; domain?: string };

export interface FetchLogStore {
  insert(entry: FetchLogEntry): Promise<void>;
  summarize(range: SummaryRange): Promise<FetchLogSummaryRow[]>;
}

// 경로·쿼리·계정 정보에 개인 정보가 섞일 수 있어 호스트 이름만 남긴다
export function extractDomain(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string") return null;
  try {
    return new URL(rawUrl).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

// puppeteer 에러 메시지에는 접속하려던 전체 URL이 들어 있어 그대로 저장하지 않고,
// 원인을 나타내는 코드 부분만 뽑는다
export function classifyFetchError(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  if (error.name === "TimeoutError") return "timeout";
  const netError = /net::(ERR_[A-Z0-9_]+)/.exec(error.message);
  if (netError) return netError[1];
  if (/Failed to launch the browser process/i.test(error.message)) return "browser_launch_failed";
  return "unknown";
}

type Row = { domain: string | null; outcome: FetchOutcome; failure_reason: string | null; count: number };

export function createPostgresStore(sql: postgres.Sql): FetchLogStore {
  return {
    async insert(entry) {
      await sql`
        INSERT INTO fetch_logs (domain, outcome, failure_reason, http_status, duration_ms)
        VALUES (${entry.domain}, ${entry.outcome}, ${entry.failureReason}, ${entry.httpStatus}, ${entry.durationMs})
      `;
    },
    async summarize({ from, to, domain }) {
      // 도메인이 없을 때를 "IS NULL OR" 한 문장으로 합치면 인덱스를 못 쓸 수 있어 쿼리를 나눈다
      const rows = domain
        ? await sql<Row[]>`
            SELECT domain, outcome, failure_reason, count(*)::int AS count
            FROM fetch_logs
            WHERE fetched_at >= ${from} AND fetched_at < ${to} AND domain = ${domain}
            GROUP BY domain, outcome, failure_reason
            ORDER BY count DESC
          `
        : await sql<Row[]>`
            SELECT domain, outcome, failure_reason, count(*)::int AS count
            FROM fetch_logs
            WHERE fetched_at >= ${from} AND fetched_at < ${to}
            GROUP BY domain, outcome, failure_reason
            ORDER BY count DESC
          `;
      return rows.map((row) => ({
        domain: row.domain,
        outcome: row.outcome,
        failureReason: row.failure_reason,
        count: row.count,
      }));
    },
  };
}

let cachedStore: FetchLogStore | null | undefined;

// DATABASE_URL이 없으면 기록 기능만 꺼지고 공고 수집은 그대로 동작한다.
// max 1: 서버리스 인스턴스마다 커넥션을 여러 개 잡으면 무료 DB의 연결 한도를 금방 넘는다.
// prepare false: 연결 풀러(트랜잭션 모드)는 준비된 쿼리를 지원하지 않는다
export function getFetchLogStore(): FetchLogStore | null {
  if (cachedStore !== undefined) return cachedStore;
  const url = process.env.DATABASE_URL;
  cachedStore = url
    ? createPostgresStore(postgres(url, { max: 1, prepare: false, connect_timeout: 5, idle_timeout: 10 }))
    : null;
  return cachedStore;
}

// 기록 실패가 사용자의 공고 수집을 깨뜨리면 안 되므로 에러를 밖으로 던지지 않는다
export async function recordFetchLog(
  entry: FetchLogEntry,
  store: FetchLogStore | null = getFetchLogStore(),
): Promise<void> {
  if (!store) return;
  try {
    await store.insert(entry);
  } catch (error) {
    console.error("[fetch-log] insert failed", error instanceof Error ? error.message : error);
  }
}
