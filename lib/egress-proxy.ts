import http from "node:http";
import { connect, isIPv4, type AddressInfo, type Socket } from "node:net";
import { checkUrlSafety, defaultResolver, type HostResolver } from "./safe-url";

export type EgressProxy = { port: number; browserArgs: string[]; close: () => Promise<void> };

type EgressProxyOptions = {
  resolve?: HostResolver;
  // 테스트가 외부로 나가지 않도록 실제 접속만 바꿔 끼운다
  dial?: (address: string, port: number) => Socket;
};

const CONNECT_TIMEOUT_MS = 10000;

// 검사할 때 조회한 IP를 그대로 돌려준다. 접속할 때 이름을 다시 조회하면 그 사이 DNS 응답이
// 내부 주소로 바뀌는 우회(DNS 리바인딩)를 막을 수 없다
async function resolveSafeAddress(rawUrl: string, resolve: HostResolver = defaultResolver): Promise<string | null> {
  let addresses: string[] = [];
  const safety = await checkUrlSafety(rawUrl, async (hostname) => (addresses = await resolve(hostname)));
  if (!safety.ok) return null;
  // IP를 직접 쓴 주소는 조회가 없다. IPv6 경로가 없는 서버리스 환경이 있어 IPv4를 먼저 쓴다
  return addresses.find((address) => isIPv4(address)) ?? addresses[0] ?? safety.url.hostname.replace(/^\[|\]$/g, "");
}

// 페이지별 요청 가로채기는 새 탭과 WebSocket을 보지 못한다. 브라우저의 모든 TCP 접속이 이 프록시를
// 지나게 해서, 어떤 방법으로 연결하든 같은 검사를 받게 한다
export async function startEgressProxy(options: EgressProxyOptions = {}): Promise<EgressProxy> {
  const dial = options.dial ?? ((address: string, port: number) => connect(port, address));
  const sockets = new Set<Socket>();
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    return socket;
  };
  const open = (address: string, port: number) => {
    const socket = track(dial(address, port));
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => socket.destroy(new Error("connect timeout")));
    socket.once("connect", () => socket.setTimeout(0));
    return socket;
  };

  const server = http.createServer((req, res) => {
    void (async () => {
      const target = req.url ?? "";
      const address = target.startsWith("http://") ? await resolveSafeAddress(target, options.resolve) : null;
      if (!address) {
        res.writeHead(403).end();
        return;
      }
      const url = new URL(target);
      const headers: http.OutgoingHttpHeaders = { ...req.headers, host: url.host, connection: "close" };
      delete headers["proxy-connection"];
      const upstream = http.request(
        { method: req.method, path: `${url.pathname}${url.search}`, headers, createConnection: () => open(address, 80) },
        (upstreamRes) => {
          res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
          upstreamRes.pipe(res);
          upstreamRes.on("error", () => res.destroy());
        }
      );
      upstream.on("error", () => {
        if (res.headersSent) res.destroy();
        else res.writeHead(502).end();
      });
      res.on("close", () => upstream.destroy());
      req.pipe(upstream);
    })().catch(() => res.destroy());
  });

  // https와 WebSocket(ws, wss)은 모두 CONNECT 터널로 들어온다
  server.on("connect", (req, client: Socket, head: Buffer) => {
    client.on("error", () => client.destroy());
    void (async () => {
      const match = /^(\[[0-9a-f:.]+\]|[^\s:/?#@[\]]+):(\d{1,5})$/i.exec(req.url ?? "");
      const port = Number(match?.[2]);
      const scheme = port === 443 ? "https" : "http";
      const address = match ? await resolveSafeAddress(`${scheme}://${match[1]}:${port}/`, options.resolve) : null;
      if (!address) {
        client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      const upstream = open(address, port);
      let connected = false;
      upstream.once("connect", () => {
        connected = true;
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on("error", () => {
        if (connected) client.destroy();
        else client.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");
      });
      client.on("close", () => upstream.destroy());
      upstream.on("close", () => connected && client.destroy());
    })().catch(() => client.destroy());
  });
  server.on("connection", track);

  await new Promise<void>((ready, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", ready);
  });
  const { port } = server.address() as AddressInfo;

  return {
    port,
    browserArgs: [
      `--proxy-server=http://127.0.0.1:${port}`,
      // Chrome은 루프백 주소를 기본으로 프록시에서 제외하므로 그 예외를 없앤다
      "--proxy-bypass-list=<-loopback>",
      // WebRTC의 UDP는 HTTP 프록시를 지나지 않는다
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      "--webrtc-ip-handling-policy=disable_non_proxied_udp",
    ],
    close: () =>
      new Promise<void>((closed) => {
        server.close(() => closed());
        for (const socket of sockets) socket.destroy();
      }),
  };
}
