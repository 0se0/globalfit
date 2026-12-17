import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEgressProxy, type EgressProxy } from "@/lib/egress-proxy";
import type { HostResolver } from "@/lib/safe-url";

const PUBLIC = "93.184.216.34";

let target: http.Server;
let targetPort: number;
let proxy: EgressProxy | undefined;
let dialed: string[];

// 테스트는 외부로 나가지 않는다. 프록시가 접속하려던 주소만 기록하고 로컬 서버로 돌린다
const dial = (address: string, port: number) => {
  dialed.push(`${address}:${port}`);
  return net.connect(targetPort, "127.0.0.1");
};

async function start(resolve: HostResolver) {
  proxy = await startEgressProxy({ resolve, dial });
  return proxy.port;
}

function get(port: number, url: string): Promise<{ status: number; body: string }> {
  return new Promise((done, fail) => {
    http
      .get({ host: "127.0.0.1", port, path: url, agent: false, headers: { host: new URL(url).host } }, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => done({ status: res.statusCode ?? 0, body }));
      })
      .on("error", fail);
  });
}

function tunnel(port: number, authority: string): Promise<number> {
  return new Promise((done, fail) => {
    const req = http.request({ host: "127.0.0.1", port, method: "CONNECT", path: authority, agent: false });
    req.on("connect", (res, socket) => {
      socket.destroy();
      done(res.statusCode ?? 0);
    });
    req.on("error", fail);
    req.end();
  });
}

beforeEach(async () => {
  dialed = [];
  target = http.createServer((req, res) => res.end(`host=${req.headers.host} path=${req.url}`));
  await new Promise<void>((ready) => target.listen(0, "127.0.0.1", ready));
  targetPort = (target.address() as AddressInfo).port;
});

afterEach(async () => {
  await proxy?.close();
  proxy = undefined;
  await new Promise<void>((closed) => target.close(() => closed()));
});

describe("egress proxy — 허용", () => {
  it("공인 주소로 풀리는 http 요청을 검사한 IP로 전달한다", async () => {
    const port = await start(async () => [PUBLIC]);
    expect(await get(port, "http://jobs.example.com/view?id=1")).toEqual({ status: 200, body: "host=jobs.example.com path=/view?id=1" });
    expect(dialed).toEqual([`${PUBLIC}:80`]);
  });

  it("https 터널을 검사한 IP로 연결한다", async () => {
    const port = await start(async () => [PUBLIC]);
    expect(await tunnel(port, "jobs.example.com:443")).toBe(200);
    expect(dialed).toEqual([`${PUBLIC}:443`]);
  });
});

describe("egress proxy — 차단", () => {
  it("내부 주소로 가는 http 요청과 터널(WebSocket 포함)을 접속 전에 막는다", async () => {
    const port = await start(async () => ["10.0.0.5"]);
    expect((await get(port, "http://intra.example.com/")).status).toBe(403);
    for (const authority of ["intra.example.com:80", "intra.example.com:443", "127.0.0.1:80", "169.254.169.254:80", "[::1]:443", "localhost:80"]) {
      expect(await tunnel(port, authority), authority).toBe(403);
    }
    expect(dialed).toEqual([]);
  });

  it("공인 주소라도 기본 포트가 아니면 막는다", async () => {
    const port = await start(async () => [PUBLIC]);
    for (const authority of ["jobs.example.com:6379", "jobs.example.com:3000"]) {
      expect(await tunnel(port, authority), authority).toBe(403);
    }
    expect(dialed).toEqual([]);
  });

  it("잘못된 터널 주소와 프록시 자신을 향한 직접 요청을 거부한다", async () => {
    const port = await start(async () => [PUBLIC]);
    for (const authority of ["jobs.example.com", "a@b.example.com:443", "jobs.example.com:443/x"]) {
      expect(await tunnel(port, authority), authority).toBe(403);
    }
    const direct = await new Promise<number>((done, fail) => {
      http.get({ host: "127.0.0.1", port, path: "/", agent: false }, (res) => { res.resume(); done(res.statusCode ?? 0); }).on("error", fail);
    });
    expect(direct).toBe(403);
    expect(dialed).toEqual([]);
  });

  it("DNS 리바인딩: 한 번 조회한 결과를 검사하고 바로 그 IP로 접속한다", async () => {
    const answers = [PUBLIC, "127.0.0.1"];
    let lookups = 0;
    const port = await start(async () => [answers[Math.min(lookups++, 1)]]);
    expect(await tunnel(port, "rebind.example.com:443")).toBe(200);
    expect(lookups).toBe(1);
    expect(await tunnel(port, "rebind.example.com:443")).toBe(403);
    expect(dialed).toEqual([`${PUBLIC}:443`]);
  });
});
