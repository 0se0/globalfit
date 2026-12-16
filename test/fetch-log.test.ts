import { describe, expect, it, vi } from "vitest";
import {
  classifyFetchError,
  extractDomain,
  recordFetchLog,
  type FetchLogEntry,
  type FetchLogStore,
  type FetchLogSummaryRow,
} from "@/lib/fetch-log";
import { handleGet } from "@/lib/handle-fetch-logs";

const ENTRY: FetchLogEntry = { domain: "example.com", outcome: "success", failureReason: null, httpStatus: 200, durationMs: 1200 };

function fakeStore(overrides: Partial<FetchLogStore> = {}): FetchLogStore & { inserted: FetchLogEntry[] } {
  const inserted: FetchLogEntry[] = [];
  return {
    inserted,
    insert: async (entry) => {
      inserted.push(entry);
    },
    summarize: async () => [],
    ...overrides,
  };
}

describe("extractDomain — 호스트 이름만 남긴다", () => {
  it("경로·쿼리·계정 정보·포트를 버린다", () => {
    expect(extractDomain("https://user:pw@Jobs.Example.com:8443/careers/123?gh_jid=9#top")).toBe("jobs.example.com");
  });

  it("URL이 아니거나 문자열이 아니면 null이다", () => {
    expect(extractDomain("not a url")).toBeNull();
    expect(extractDomain(undefined)).toBeNull();
    expect(extractDomain(42)).toBeNull();
  });
});

describe("classifyFetchError — 에러 메시지의 URL을 저장하지 않는다", () => {
  it("타임아웃은 timeout 코드로 바꾼다", () => {
    const error = new Error("Navigation timeout of 20000 ms exceeded");
    error.name = "TimeoutError";
    expect(classifyFetchError(error)).toBe("timeout");
  });

  it("net::ERR 코드만 뽑고 URL은 버린다", () => {
    const code = classifyFetchError(new Error("net::ERR_NAME_NOT_RESOLVED at https://secret.example.com/apply?token=abc"));
    expect(code).toBe("ERR_NAME_NOT_RESOLVED");
    expect(code).not.toContain("secret");
  });

  it("브라우저 실행 실패와 알 수 없는 에러를 구분한다", () => {
    expect(classifyFetchError(new Error("Failed to launch the browser process!"))).toBe("browser_launch_failed");
    expect(classifyFetchError(new Error("something else with https://x.com/a"))).toBe("unknown");
    expect(classifyFetchError("문자열")).toBe("unknown");
  });
});

describe("recordFetchLog — 기록 실패가 수집을 깨뜨리지 않는다", () => {
  it("저장소가 없으면(DATABASE_URL 미설정) 아무것도 하지 않는다", async () => {
    await expect(recordFetchLog(ENTRY, null)).resolves.toBeUndefined();
  });

  it("정상이면 저장소에 한 줄을 넣는다", async () => {
    const store = fakeStore();
    await recordFetchLog(ENTRY, store);
    expect(store.inserted).toEqual([ENTRY]);
  });

  it("저장소가 에러를 던져도 밖으로 전파하지 않는다", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const store = fakeStore({
      insert: async () => {
        throw new Error("connection terminated");
      },
    });
    await expect(recordFetchLog(ENTRY, store)).resolves.toBeUndefined();
    spy.mockRestore();
  });
});

describe("GET /api/fetch-logs — 관리자 토큰", () => {
  const TOKEN = "test-admin-token";
  const get = (path: string, token?: string) =>
    new Request(`http://localhost/api/fetch-logs${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

  it("서버에 ADMIN_TOKEN이 없으면 토큰 없이 열리지 않고 503이다", async () => {
    const response = await handleGet(get("", ""), fakeStore(), undefined);
    expect(response.status).toBe(503);
  });

  it("토큰이 없거나 틀리면 401이고 저장소를 조회하지 않는다", async () => {
    const summarize = vi.fn(async () => []);
    const store = fakeStore({ summarize });
    expect((await handleGet(get(""), store, TOKEN)).status).toBe(401);
    expect((await handleGet(get("", "wrong"), store, TOKEN)).status).toBe(401);
    expect((await handleGet(get("", `${TOKEN}x`), store, TOKEN)).status).toBe(401);
    expect(summarize).not.toHaveBeenCalled();
  });

  it("DB가 없으면 503이다", async () => {
    expect((await handleGet(get("", TOKEN), null, TOKEN)).status).toBe(503);
  });

  it("올바른 토큰이면 집계와 전체·실패 건수를 돌려준다", async () => {
    const rows: FetchLogSummaryRow[] = [
      { domain: "a.com", outcome: "success", failureReason: null, count: 7 },
      { domain: "b.com", outcome: "http_error", failureReason: "http_status", count: 2 },
      { domain: "b.com", outcome: "error", failureReason: "timeout", count: 1 },
    ];
    const response = await handleGet(get("?domain=B.com", TOKEN), fakeStore({ summarize: async () => rows }), TOKEN);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { total: number; failed: number; rows: FetchLogSummaryRow[] };
    expect(body.total).toBe(10);
    expect(body.failed).toBe(3);
    expect(body.rows).toEqual(rows);
  });

  it("도메인은 소문자로 바꿔 조회한다", async () => {
    const summarize = vi.fn(async () => []);
    await handleGet(get("?domain=B.COM", TOKEN), fakeStore({ summarize }), TOKEN);
    expect(summarize).toHaveBeenCalledWith(expect.objectContaining({ domain: "b.com" }));
  });

  it("기간이 잘못되거나 90일을 넘으면 400이다", async () => {
    const store = fakeStore();
    expect((await handleGet(get("?from=not-a-date", TOKEN), store, TOKEN)).status).toBe(400);
    expect((await handleGet(get("?from=2026-12-10&to=2026-12-01", TOKEN), store, TOKEN)).status).toBe(400);
    expect((await handleGet(get("?from=2026-01-01&to=2026-12-01", TOKEN), store, TOKEN)).status).toBe(400);
  });

  it("조회가 실패하면 내부 에러 메시지 없이 502다", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const store = fakeStore({
      summarize: async () => {
        throw new Error("password authentication failed for user x");
      },
    });
    const response = await handleGet(get("", TOKEN), store, TOKEN);
    expect(response.status).toBe(502);
    expect(JSON.stringify(await response.json())).not.toContain("password");
    spy.mockRestore();
  });
});
