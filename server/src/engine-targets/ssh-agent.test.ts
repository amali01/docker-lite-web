import { generateKeyPairSync } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import ssh2 from "ssh2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDockerClient, createSshDockerConnectionConfig, testSshConnection } from "./connection-test";

const pem = () =>
  generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs1", format: "pem" }, publicKeyEncoding: { type: "pkcs1", format: "pem" } }).privateKey;
const hostKey = pem();
const userKey = pem();

const listen = (server: Server) =>
  new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));

/** A real ssh server whose `docker system dial-stdio` reaches a stand-in for the Docker engine. */
describe("Docker over ssh", () => {
  let logins: number;
  let sessions: number;
  let maxSessions: number;
  let onExec: "answer" | "slow" | "hang" | "drop" | "no docker";
  let sockets: Set<Socket>;
  let port: number;
  let stop: () => void;

  beforeEach(async () => {
    logins = sessions = 0;
    maxSessions = 100;
    onExec = "answer";
    sockets = new Set();
    const engine = createHttpServer((request, response) => {
      const finish = () => response.end(JSON.stringify({ Version: "9.9" }));
      if (request.url?.includes("/info")) finish();
      else setTimeout(finish, 30);
    });
    const enginePort = await listen(engine);
    const server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
      let open = 0;
      client.on("error", () => {});
      client.on("authentication", (context) => context.accept());
      client.on("ready", () => {
        logins++;
        client.on("session", (accept, reject) => {
          if (open >= maxSessions) return reject();
          open++;
          sessions++;
          const session = accept();
          session.on("close", () => open--);
          session.on("exec", (acceptExec) => {
            if (onExec === "hang") return;
            if (onExec === "drop") return sockets.forEach((socket) => socket.destroy());
            const start = () => {
              const channel = acceptExec();
              if (onExec === "no docker") {
                channel.stderr.write("permission denied while connecting to docker.sock\n");
                channel.exit(1);
                channel.end();
                return;
              }
              const upstream = connect(enginePort, "127.0.0.1");
              channel.pipe(upstream).pipe(channel);
              upstream.on("error", () => {});
              channel.on("error", () => {});
            };
            if (onExec === "slow") setTimeout(start, 60);
            else start();
          });
        });
      });
    });
    const sshPort = await new Promise<number>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
    );
    // In front of it, so a test can cut the network itself.
    const front = createServer((socket) => {
      sockets.add(socket);
      const upstream = connect(sshPort, "127.0.0.1");
      for (const end of [socket, upstream]) end.on("error", () => {});
      socket.on("close", () => {
        sockets.delete(socket);
        upstream.destroy();
      });
      socket.pipe(upstream).pipe(socket);
    });
    port = await listen(front);
    stop = () => {
      sockets.forEach((socket) => socket.destroy());
      front.close();
      server.close();
      engine.close();
      engine.closeAllConnections();
    };
  });
  afterEach(() => stop());

  const target = () => ({
    kind: "ssh",
    connection: { host: "127.0.0.1", port },
    ssh: { username: "u", authMode: "keyFile", keyPath: "/key", knownHostsPath: "/known" },
  });
  const files = (key = userKey) => ({
    readFile: async (path: string) => {
      if (path === "/key") return Buffer.from(key);
      const parsed = ssh2.utils.parseKey(hostKey);
      if (parsed instanceof Error) throw parsed;
      return Buffer.from(`[127.0.0.1]:${port} ssh-rsa ${parsed.getPublicSSH().toString("base64")}\n`);
    },
  });
  async function connectDocker(key?: string) {
    const { dockerOptions } = await createSshDockerConnectionConfig(target(), files(key));
    return { docker: createDockerClient(dockerOptions), agent: dockerOptions.agent };
  }

  it("answers over one shared login, and another only past its session limit", async () => {
    const { docker, agent } = await connectDocker();
    expect(await docker.version()).toMatchObject({ Version: "9.9" });
    expect(await docker.version()).toMatchObject({ Version: "9.9" });
    expect(logins).toBe(1);

    await Promise.all(Array.from({ length: 12 }, () => docker.version()));
    expect(logins).toBe(2);
    agent?.destroy();
    await vi.waitFor(() => expect(sockets.size).toBe(0));
  });

  it("logs in again when the server allows fewer sessions than usual", async () => {
    maxSessions = 2;
    const { docker, agent } = await connectDocker();
    const versions = await Promise.all(Array.from({ length: 5 }, () => docker.version()));
    expect(versions).toHaveLength(5);
    expect(sessions).toBe(5);
    agent?.destroy();
  });

  it("gives back the place of a request that was abandoned while its session opened", async () => {
    const { docker, agent } = await connectDocker();
    await docker.version();
    onExec = "slow";
    // As many as one login holds; if they kept their places, the next request would need a second login.
    const abandoned = Array.from({ length: 8 }, () => docker.getEvents({ abortSignal: AbortSignal.timeout(20) }));
    expect((await Promise.allSettled(abandoned)).every((result) => result.status === "rejected")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 200));
    onExec = "answer";
    await docker.version();
    expect(logins).toBe(1);
    agent?.destroy();
  });

  it("cuts a login that is still connecting, without waiting for its handshake", async () => {
    const silent = createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket)).on("error", () => {}).resume();
    });
    port = await listen(silent);
    const result = await testSshConnection(target(), { ...files(), timeoutMs: 100, logFailure: () => {} });
    expect(result.code).toBe("connection_timeout");
    await vi.waitFor(() => expect(sockets.size).toBe(0));
    silent.close();
  });

  // docker-modem's own ssh mode throws outside any handler here, which stops the whole server.
  it("fails the request, not the process, when the link drops as a session opens, and recovers", async () => {
    onExec = "drop";
    const { docker, agent } = await connectDocker();
    await expect(docker.version()).rejects.toThrow();
    onExec = "answer";
    expect(await docker.version()).toMatchObject({ Version: "9.9" });
    agent?.destroy();
  });

  it("passes on what the remote host says is wrong", async () => {
    onExec = "no docker";
    const { docker, agent } = await connectDocker();
    const answer = "The remote host answered: permission denied while connecting to docker.sock";
    await expect(docker.version()).rejects.toThrow(answer);
    agent?.destroy();
    // Shown in full: whoever reads it could log in there, and it is not about their credentials.
    expect(await testSshConnection(target(), files())).toMatchObject({
      code: "ssh_remote_command_failed",
      health: { message: answer },
    });
  });

  it("reports an unreadable key each time instead of hanging the second request", async () => {
    const { docker } = await connectDocker("not a key");
    await expect(docker.version()).rejects.toThrow(/privateKey/);
    await expect(docker.version()).rejects.toThrow(/privateKey/);
  });

  it("closes the login after a connection test, also when it ran into the deadline", async () => {
    expect((await testSshConnection(target(), files())).code).toBe("connected");
    await vi.waitFor(() => expect(sockets.size).toBe(0));

    onExec = "hang";
    const result = await testSshConnection(target(), { ...files(), timeoutMs: 500, logFailure: () => {} });
    expect(result.code).toBe("connection_timeout");
    await vi.waitFor(() => expect(sockets.size).toBe(0));
  });
});
