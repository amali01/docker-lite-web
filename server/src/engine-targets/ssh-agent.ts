import { Agent, type ClientRequestArgs } from "node:http";
import type { Duplex } from "node:stream";
import ssh2, { type Client, type ClientChannel, type ConnectConfig } from "ssh2";

/** sshd allows ten sessions per login by default; log, event and terminal streams each keep one for as long as they run. */
const MAX_CHANNELS = 8;
const IDLE_CLOSE_MS = 30_000;

type Login = { client: Client; ready: Promise<void>; channels: number; full: boolean; idle?: NodeJS.Timeout };

/**
 * Carries Docker API requests over ssh, each through its own `docker system dial-stdio`, as the docker CLI does.
 * docker-modem has an ssh mode of its own, but it logs in again for every request, builds a URL Node 26 refuses, and
 * throws outside any handler, taking the server down, when the link drops while a session is being opened.
 */
export class SshDockerAgent extends Agent {
  private readonly logins = new Set<Login>();

  constructor(private readonly config: ConnectConfig) {
    super();
  }

  override createConnection(_options: ClientRequestArgs, callback?: (error: Error | null, stream: Duplex) => void) {
    this.open().then(
      (stream) => callback?.(null, stream),
      // Node's types ask for a stream here too, but there is none on failure and Node does not look at it.
      (error: Error) => (callback as ((error: Error) => void) | undefined)?.(error),
    );
    return undefined;
  }

  /** Cuts every login at once, also one still connecting, and with it whatever runs over it. */
  override destroy() {
    for (const login of this.logins) {
      // Before the polite goodbye in drop(), which would wait for a connection that is still being made.
      login.client.destroy();
      this.drop(login);
    }
    super.destroy();
  }

  private async open(): Promise<ClientChannel> {
    const login = [...this.logins].find((candidate) => !candidate.full && candidate.channels < MAX_CHANNELS) ?? this.connect();
    clearTimeout(login.idle);
    login.channels++;
    try {
      await login.ready;
      const channel = await new Promise<ClientChannel>((resolve, reject) => {
        login.client.exec("docker system dial-stdio", (error, stream) => (error ? reject(error) : resolve(stream)));
      });
      channel.once("close", () => this.release(login));
      // The request sees a broken channel as a closed socket; without a listener an error would crash the server.
      channel.on("error", () => {});
      channel.stderr.resume();
      // ssh2 reports a channel closed only once it was read to the end, which nobody does for a request given up
      // before it got its channel: without this, each of those would keep its place in the login for good.
      const destroy = channel.destroy.bind(channel);
      channel.destroy = (...args) => {
        channel.resume();
        return destroy(...args);
      };
      return channel;
    } catch (error) {
      const shared = login.channels > 1 && this.logins.has(login);
      this.release(login);
      if (!shared) throw error;
      // A server may allow fewer sessions per login than usual: leave this one as it is and log in once more.
      login.full = true;
      return this.open();
    }
  }

  private connect() {
    const client = new ssh2.Client();
    const login: Login = {
      client,
      channels: 0,
      full: false,
      ready: new Promise((resolve, reject) => {
        client.once("ready", resolve);
        client.on("error", (error) => {
          this.drop(login);
          reject(error);
        });
        client.once("close", () => {
          this.drop(login);
          reject(new Error("The SSH connection closed"));
        });
      }),
    };
    // Whoever opened it reports the failure; one after the last request gave up is nobody's.
    login.ready.catch(() => {});
    this.logins.add(login);
    try {
      // Notices a link that died silently, such as after the laptop slept, instead of waiting on it forever.
      client.connect({ keepaliveInterval: 15_000, keepaliveCountMax: 3, ...this.config });
      // Requests are small and wait for each other; letting the system hold them back doubled the time of each.
      client.setNoDelay(true);
    } catch (error) {
      // An unreadable private key is refused right here, before there is any connection.
      this.drop(login);
      throw error;
    }
    return login;
  }

  private release(login: Login) {
    login.channels--;
    if (login.channels > 0 || !this.logins.has(login)) return;
    login.idle = setTimeout(() => this.drop(login), IDLE_CLOSE_MS);
    login.idle.unref();
  }

  private drop(login: Login) {
    clearTimeout(login.idle);
    this.logins.delete(login);
    login.client.end();
  }
}
