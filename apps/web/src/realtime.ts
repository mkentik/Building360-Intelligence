/**
 * A small client for one private Supabase Realtime topic (Phoenix protocol, JSON). No library.
 * It only says "something changed". The caller then reads through the database functions, so a lost hint loses no message.
 */
export interface SocketLike { send(s: string): void; close(): void; readyState: number; onopen: (() => void) | null; onmessage: ((e: { data: unknown }) => void) | null; onclose: (() => void) | null; onerror: (() => void) | null }
export interface RealtimeOptions {
  url: string; topic: string; token: string;
  onHint: (what: string) => void;
  /** Joined: the caller must look for everything it missed while there was no connection. */
  onLive: (live: boolean) => void;
  open?: (url: string) => SocketLike;
}
const WAITS = [1000, 2000, 5000, 10000, 30000];
export class Realtime {
  private ws: SocketLike | null = null;
  private ref = 1;
  private tries = 0;
  private beat: ReturnType<typeof setInterval> | null = null;
  private again: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private answered = true;
  private token: string;
  private live = false;
  private readonly topic: string;
  constructor(private readonly o: RealtimeOptions) { this.token = o.token; this.topic = `realtime:${o.topic}`; this.connect(); }
  isLive() { return this.live; }
  private put(event: string, payload: unknown, topic = this.topic) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ topic, event, payload, ref: String(++this.ref), join_ref: "1" })); }
  private set(v: boolean) { if (this.live !== v) { this.live = v; this.o.onLive(v); } }
  private connect() {
    if (this.stopped) return;
    let ws: SocketLike;
    try { ws = (this.o.open ?? ((u) => new WebSocket(u) as unknown as SocketLike))(this.o.url); } catch { this.retry(); return; }
    this.ws = ws; this.answered = true;
    ws.onopen = () => {
      this.put("phx_join", { config: { broadcast: { ack: false, self: false }, presence: { enabled: false }, postgres_changes: [], private: true }, access_token: this.token });
      this.beat = setInterval(() => { if (!this.answered) { ws.close(); return; } this.answered = false; this.put("heartbeat", {}, "phoenix"); }, 25000);
    };
    ws.onmessage = (e) => {
      let m: { topic?: string; event?: string; payload?: { status?: string; event?: string; payload?: { what?: unknown } } };
      try { m = JSON.parse(String(e.data)) as typeof m; } catch { return; }
      if (m.topic === "phoenix") { this.answered = true; return; }
      if (m.topic !== this.topic) return;
      if (m.event === "phx_reply" && m.payload?.status === "ok") { this.tries = 0; this.set(true); }
      else if (m.event === "phx_reply" || m.event === "phx_error" || m.event === "phx_close") ws.close();
      else if (m.event === "broadcast" && m.payload?.event === "sync") this.o.onHint(String(m.payload.payload?.what ?? ""));
    };
    ws.onclose = () => { if (this.ws === ws) { this.ws = null; this.set(false); this.retry(); } };
    ws.onerror = () => undefined; // onclose follows
  }
  private retry() {
    if (this.beat) { clearInterval(this.beat); this.beat = null; }
    if (this.stopped || this.again) return;
    const wait = WAITS[Math.min(this.tries, WAITS.length - 1)] as number;
    this.tries += 1;
    this.again = setTimeout(() => { this.again = null; this.connect(); }, wait);
  }
  /** After a token refresh the server must know the new one, or it ends the channel when the old one expires. */
  setToken(t: string) { if (t !== this.token) { this.token = t; if (this.live) this.put("access_token", { access_token: t }); } }
  /** The device is online again: do not wait for the timer. */
  wake() { if (this.again) { clearTimeout(this.again); this.again = null; this.connect(); } }
  stop() {
    this.stopped = true;
    if (this.beat) clearInterval(this.beat);
    if (this.again) clearTimeout(this.again);
    const ws = this.ws; this.ws = null; ws?.close();
    this.live = false;
  }
}
