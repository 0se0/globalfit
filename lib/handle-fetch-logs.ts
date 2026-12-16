import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import type { FetchLogStore } from "@/lib/fetch-log";

const DEFAULT_RANGE_DAYS = 7;
const MAX_RANGE_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

// 해시로 길이를 맞춘 뒤 비교해야 timingSafeEqual이 길이 불일치로 던지지 않고,
// 토큰 길이도 응답 시간으로 새지 않는다
function isAuthorized(request: Request, adminToken: string): boolean {
  const header = request.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(adminToken));
}

function parseDate(value: string | null, fallback: Date): Date | null {
  if (value === null) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

// route 파일은 정해진 이름(GET 등)만 내보낼 수 있고, 테스트에서 가짜 저장소를 넣어야 해서 여기로 분리했다
export async function handleGet(request: Request, store: FetchLogStore | null, adminToken: string | undefined) {
  // 토큰이 설정되지 않은 서버가 "토큰 없이 열린 API"가 되지 않도록 막는다
  if (!adminToken) return NextResponse.json({ error: "admin_token_not_configured" }, { status: 503 });
  if (!isAuthorized(request, adminToken)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!store) return NextResponse.json({ error: "db_not_configured" }, { status: 503 });

  const params = new URL(request.url).searchParams;
  const now = new Date();
  const to = parseDate(params.get("to"), now);
  const from = parseDate(params.get("from"), new Date((to ?? now).getTime() - DEFAULT_RANGE_DAYS * DAY_MS));
  if (!from || !to || from >= to) return NextResponse.json({ error: "invalid_range" }, { status: 400 });
  // 기간이 무제한이면 무료 DB에서 전체 테이블을 훑게 된다
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * DAY_MS) {
    return NextResponse.json({ error: "range_too_long", maxDays: MAX_RANGE_DAYS }, { status: 400 });
  }

  const domain = params.get("domain")?.trim().toLowerCase() || undefined;

  try {
    const rows = await store.summarize({ from, to, domain });
    const total = rows.reduce((sum, row) => sum + row.count, 0);
    const failed = rows.filter((row) => row.outcome !== "success").reduce((sum, row) => sum + row.count, 0);
    return NextResponse.json({ from: from.toISOString(), to: to.toISOString(), total, failed, rows });
  } catch (error) {
    console.error("[fetch-logs] query failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "query_failed" }, { status: 502 });
  }
}
