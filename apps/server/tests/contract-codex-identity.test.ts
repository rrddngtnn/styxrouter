import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import * as id from "../open-sse/config/codexIdentity.ts";
import {
  __resetCodexTurnStateOriginsForTesting,
  noteCodexTurnStateProvenance,
} from "../open-sse/config/codexTurnState.ts";

const SEED = "11111111-2222-4333-8444-555555555555";
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const NOW = 1_700_000_000_123;
const CLIENT = "client-sess-1";
const SEEDED = {
  installation: "342092ba-be05-41ff-a797-520eab33fa3e",
  session: "16f34678-9999-4663-8783-98f11bbae8ba",
  thread: "cd2c0f1b-52e4-402f-97a1-741b86cc459d",
};
const CONN_A = {
  session: "8eba5167-1a15-408a-b204-15ecf6bf37de",
  thread: "37a2ee32-5a4c-4980-a168-60958d10d403",
};

beforeEach(() => {
  __resetCodexTurnStateOriginsForTesting();
  setSystemTime(new Date(NOW));
});
afterEach(() => {
  setSystemTime();
});

const oauth = (psd: Record<string, unknown>, extra: object = {}) => ({
  accessToken: "tok",
  connectionId: "conn-A",
  providerSpecificData: psd,
  ...extra,
});
const clientHeaders = { "Session-Id": CLIENT };

test("public constants", () => {
  expect([...id.CODEX_FINGERPRINT_MODES]).toEqual(["off", "device", "session", "full"]);
  expect(id.CODEX_FINGERPRINT_MODE_KEY).toBe("codexFingerprintMode");
  expect(id.CODEX_FINGERPRINT_SEED_KEY).toBe("codexFingerprintSeed");
});

test("stable UUID derivation vectors", () => {
  expect(id.deriveStableUUIDv4("")).toBe("e3b0c442-98fc-4c14-9afb-f4c8996fb924");
  expect(id.deriveStableUUIDv4("abc")).toBe("ba7816bf-8f01-4fea-8141-40de5dae2223");
  expect(id.deriveStableUUIDv4("é")).toBe("4a99557e-4033-4353-9de2-eb65472017ca");
});

test("installation, session and thread ids for every seed source", () => {
  const ws = { workspaceId: "ws-1", accountId: "acc-1", email: "a@b.co" };
  const acc = { accountId: "acc-1", email: "a@b.co" };
  const email = { email: "a@b.co" };
  const conn = { connectionId: "conn-psd" };
  const table: Array<[object | null, string | undefined, string, string, string]> = [
    [{ codexFingerprintSeed: SEED }, undefined, SEEDED.installation, SEEDED.session, SEEDED.thread],
    [{ codexFingerprintSeed: ` ${SEED} `, workspaceId: "ws-1" }, "conn-A", SEEDED.installation, SEEDED.session, SEEDED.thread],
    [null, undefined, "8985e7dc-3e2c-4a21-8ff0-ebda1b47c904", "ad7ee998-235f-4a05-9397-66658642e9f9", "e4796ce4-26ed-4312-9c08-9fc6f5be2c18"],
    [{ codexFingerprintSeed: "junk" }, "conn-A", "67eb83fd-31cb-4174-882b-42fee99487d5", CONN_A.session, CONN_A.thread],
    [ws, undefined, "e4790ee4-8767-420b-a5c6-6e4213599ad5", "0b85b03f-d09d-4ecb-882f-861891b7e607", "cdf79ae3-5f1f-4d1f-9866-c0130e5ce72d"],
    [ws, "conn-A", "e4790ee4-8767-420b-a5c6-6e4213599ad5", CONN_A.session, CONN_A.thread],
    [acc, undefined, "329e7454-2f43-410e-a6c6-423bc64e078f", "9752ab48-3bc5-4a96-a702-435b22743e34", "bbccc197-0da7-4111-848f-a71510a0136e"],
    [email, undefined, "f6ed1895-9024-4f7f-a244-85547f59940a", "227bee4f-f29b-4199-b8c8-e0b185c52453", "04010bb5-fa40-4ee1-aee9-f9f447390283"],
    [conn, undefined, "24435a1d-3348-4bdf-b38d-54604c2decaa", "2c69dd5e-37ad-4248-9378-68c4601267f3", "49ae1f52-22c8-473a-a3a0-dad3e4ae542f"],
    [conn, "conn-A", "67eb83fd-31cb-4174-882b-42fee99487d5", CONN_A.session, CONN_A.thread],
  ];
  for (const [psd, key, installation, session, thread] of table) {
    expect(id.getCodexInstallationId(psd as any, key)).toBe(installation);
    expect(id.getCodexConvergedSessionId(psd as any, key)).toBe(session);
    expect(id.getCodexConvergedThreadId(CLIENT, psd as any, key)).toBe(thread);
  }
  for (const empty of [null, "", "  "]) expect(id.getCodexConvergedThreadId(empty, {}, "k")).toBe("");
});

test("explicit installation id wins only when it is a UUID", () => {
  const explicit = "ABCDEF01-2345-4789-ABCD-EF0123456789";
  expect(id.getCodexInstallationId({ codexInstallationId: ` ${explicit} `, codexFingerprintSeed: SEED })).toBe(explicit);
  expect(id.getCodexInstallationId({ codexInstallationId: "nope", codexFingerprintSeed: SEED })).toBe(SEEDED.installation);
});

test("mode selection", () => {
  const mode = id.getCodexFingerprintMode;
  for (const m of ["off", "device", "session", "full"]) {
    expect(mode({ codexFingerprintMode: ` ${m.toUpperCase()} ` })).toBe(m as any);
    expect(mode({ codex_fingerprint_mode: m })).toBe(m as any);
    expect(mode({ codexFingerprintMode: m }, false)).toBe("off");
  }
  expect(mode({ codexFingerprintMode: "full", codex_fingerprint_mode: "off" })).toBe("full");
  expect(mode({ codexFingerprintMode: "bogus", codex_fingerprint_mode: "off" })).toBe("session");
  expect(mode({})).toBe("session");
  expect(mode(null)).toBe("session");
  expect(id.CODEX_FINGERPRINT_MODES.map(id.codexFingerprintModeRequiresSeed)).toEqual([false, true, true, true]);
  expect(id.isCodexOAuthCredentials({ accessToken: "a" })).toBe(true);
  expect(id.isCodexOAuthCredentials({ refreshToken: "r" })).toBe(true);
  for (const c of [null, undefined, {}, { accessToken: " " }]) expect(id.isCodexOAuthCredentials(c)).toBe(false);
});

test("seed lifecycle", () => {
  const ensure = id.ensureCodexFingerprintSeed;
  const tok = { accessToken: "a" };
  const input = { x: 1, codexFingerprintSeed: SEED };
  expect(ensure(input, {})).toEqual({ x: 1 });
  expect(input.codexFingerprintSeed).toBe(SEED);
  expect(ensure({ codexFingerprintSeed: SEED }, {})).toBeUndefined();
  expect(ensure(null, null)).toBeUndefined();
  const made = ensure(null, tok)!;
  expect(made.codexFingerprintSeed).toMatch(V4);
  expect(ensure(input, tok)!.codexFingerprintSeed).not.toBe(SEED);
  expect(ensure({ codexFingerprintMode: "off" }, tok, { codexFingerprintSeed: SEED })).toEqual({ codexFingerprintMode: "off", codexFingerprintSeed: SEED });
  expect(ensure({ codexFingerprintMode: "off" }, tok)).toEqual({ codexFingerprintMode: "off" });
  for (const m of ["device", "full"]) expect(ensure({ codexFingerprintMode: m }, tok)!.codexFingerprintSeed).toMatch(V4);
  expect(id.getCodexFingerprintSeed({ codexFingerprintSeed: SEED })).toBe(SEED);
  expect(id.getCodexFingerprintSeed({ codexFingerprintSeed: "x" })).toBeNull();
  expect(id.getCodexFingerprintSeed(null)).toBeNull();
});

test("client session id comes from either header spelling and is validated", () => {
  const get = id.getCodexClientSessionId;
  expect(get({ "Session-ID": " a.b_c:d-1 " })).toBe("a.b_c:d-1");
  expect(get(new Headers({ session_id: "under" }))).toBe("under");
  expect(get({ "session-id": "dash", session_id: "under" })).toBe("dash");
  expect(get({ "session-id": "bad value", session_id: "good" })).toBe("good");
  expect(get({ "session-id": "a".repeat(201) })).toBeNull();
  expect(get(null)).toBeNull();
});

test("identity objects per mode", () => {
  const psd = { codexFingerprintSeed: SEED };
  const make = (mode: any, client: string | null = CLIENT) => id.createCodexClientIdentity(client, psd, { mode })!;
  expect(make("off")).toBeNull();
  expect(make("device")).toEqual({
    mode: "device", installationId: SEEDED.installation, sessionId: "", threadId: "", turnId: "", windowId: "", turnStartedAtUnixMs: NOW,
  });
  const session = make("session");
  expect(session).toEqual({
    mode: "session", installationId: SEEDED.installation, sessionId: SEEDED.session, threadId: SEEDED.thread,
    turnId: expect.stringMatching(V4), windowId: `${SEEDED.thread}:0`, turnStartedAtUnixMs: NOW,
  });
  expect(make("session").turnId).not.toBe(session.turnId);
  expect(make("session", null)).toMatchObject({ threadId: SEEDED.session, windowId: `${SEEDED.session}:0` });
  expect(make("full")).toMatchObject({ sessionId: SEEDED.session, threadId: SEEDED.session, windowId: `${SEEDED.session}:0` });
  expect(id.createCodexClientIdentity(CLIENT, psd)!.mode).toBe("session");
  expect(id.createCodexClientIdentity(CLIENT, psd, { isOAuth: false })).toBeNull();
});

test("request identity resolution and compact endpoints", () => {
  const resolve = (credentials: any) => id.resolveCodexFingerprintIdentity({ credentials, clientHeaders });
  expect(resolve(oauth({}))).toMatchObject({ sessionId: CONN_A.session, threadId: CONN_A.thread });
  expect(resolve({ providerSpecificData: {} })).toBeNull();
  expect(resolve(oauth({ codexFingerprintMode: "off" }))).toBeNull();
  expect(resolve(null)).toBeNull();
  for (const requestEndpointPath of ["/compact", "/v1/responses/compact", "responses\\Compact/x"]) {
    expect(resolve(oauth({}, { requestEndpointPath }))).toBeNull();
    expect(id.resolveCodexOriginalIdentityHeaders({ credentials: oauth({ codexFingerprintMode: "off" }, { requestEndpointPath }), clientHeaders })).toBeNull();
  }
  expect(resolve(oauth({}, { requestEndpointPath: "/v1/responses" }))).not.toBeNull();
});

const ORIGINAL = {
  "session-id": "s", session_id: "s2", "thread-id": "t", thread_id: "t2", "x-client-request-id": "r",
  "x-codex-installation-id": "i", "x-codex-window-id": "w", "x-codex-turn-metadata": "{}",
};

test("off mode preserves the client's identity headers", () => {
  const off = oauth({ codexFingerprintMode: "off" });
  const incoming = new Headers({ ...ORIGINAL, authorization: "secret" });
  const got = id.resolveCodexOriginalIdentityHeaders({ credentials: off, clientHeaders: incoming });
  expect(got).toEqual(ORIGINAL);
  expect(id.resolveCodexOriginalIdentityHeaders({ credentials: off, clientHeaders: {} })).toBeNull();
  expect(id.resolveCodexOriginalIdentityHeaders({ credentials: oauth({}), clientHeaders: incoming })).toBeNull();
  expect(id.resolveCodexOriginalIdentityHeaders({ credentials: { providerSpecificData: { codexFingerprintMode: "off" } }, clientHeaders: incoming })).toBeNull();
  const headers: Record<string, string> = { other: "1", "session-id": "old" };
  id.applyCodexOriginalIdentityHeaders(headers, { ...got!, thread_id: "", junk: "j" });
  const { thread_id: _, ...rest } = ORIGINAL;
  expect(headers).toEqual({ other: "1", ...rest });
  id.applyCodexOriginalIdentityHeaders(headers, null);
});

const identity = (mode: any) => ({
  mode, installationId: "inst", sessionId: "sess", threadId: "thr", turnId: "turn", windowId: "thr:0", turnStartedAtUnixMs: 42,
});
const FRESH = '{"thread_source":"user","sandbox":"none","installation_id":"inst","session_id":"sess","thread_id":"thr","turn_id":"turn","window_id":"thr:0","turn_started_at_unix_ms":42}';

test("headers for session and full modes", () => {
  for (const mode of ["session", "full"]) {
    const headers: Record<string, string> = { keep: "k" };
    id.applyCodexClientIdentityHeaders(headers, identity(mode));
    expect(headers).toEqual({
      keep: "k", "x-codex-installation-id": "inst", "session-id": "sess", session_id: "sess", "thread-id": "thr",
      "x-client-request-id": "thr", "x-codex-window-id": "thr:0", "x-codex-turn-metadata": FRESH,
    });
  }
  const merged: Record<string, string> = { "x-codex-turn-metadata": '{"a":1,"session_id":"old"}' };
  id.applyCodexClientIdentityHeaders(merged, identity("session"));
  expect(merged["x-codex-turn-metadata"]).toBe(
    '{"a":1,"session_id":"sess","installation_id":"inst","thread_id":"thr","turn_id":"turn","window_id":"thr:0","turn_started_at_unix_ms":42}'
  );
  for (const junk of ["nope", "[1]", " "]) {
    const h: Record<string, string> = { "x-codex-turn-metadata": junk };
    id.applyCodexClientIdentityHeaders(h, identity("session"));
    expect(h["x-codex-turn-metadata"]).toBe(FRESH);
  }
  const noThread: Record<string, string> = {};
  id.applyCodexClientIdentityHeaders(noThread, { ...identity("session"), threadId: "" });
  expect(noThread["thread-id"]).toBe("sess");
  expect(noThread["x-client-request-id"]).toBe("sess");
});

test("headers for device mode touch installation data only", () => {
  const bare: Record<string, string> = { "session-id": "mine" };
  id.applyCodexClientIdentityHeaders(bare, identity("device"));
  expect(bare).toEqual({ "session-id": "mine", "x-codex-installation-id": "inst" });
  const withMeta: Record<string, string> = { "x-codex-turn-metadata": '{"session_id":"mine"}' };
  id.applyCodexClientIdentityHeaders(withMeta, identity("device"));
  expect(withMeta["x-codex-turn-metadata"]).toBe('{"session_id":"mine","installation_id":"inst"}');
  const none: Record<string, string> = {};
  id.applyCodexClientIdentityHeaders(none, null);
  expect(none).toEqual({});
});

test("client_metadata per mode", () => {
  const session: any = { client_metadata: { keep: 1, "x-codex-turn-metadata": '{"a":1}' } };
  const original = session.client_metadata;
  id.applyCodexClientMetadata(session, identity("session"));
  expect(session.client_metadata).toEqual({
    keep: 1, "x-codex-installation-id": "inst", session_id: "sess", thread_id: "thr", turn_id: "turn", "x-codex-window-id": "thr:0",
    "x-codex-turn-metadata": '{"a":1,"installation_id":"inst","session_id":"sess","thread_id":"thr","turn_id":"turn","window_id":"thr:0","turn_started_at_unix_ms":42}',
  });
  expect(original).toEqual({ keep: 1, "x-codex-turn-metadata": '{"a":1}' });

  const full: any = { client_metadata: [1] };
  id.applyCodexClientMetadata(full, identity("full"));
  expect(full.client_metadata).toEqual({
    "x-codex-installation-id": "inst", session_id: "sess", thread_id: "thr", turn_id: "turn", "x-codex-window-id": "thr:0",
  });

  const device: any = { client_metadata: { session_id: "mine", "x-codex-turn-metadata": '{"b":2}' } };
  id.applyCodexClientMetadata(device, identity("device"));
  expect(device.client_metadata).toEqual({
    session_id: "mine", "x-codex-installation-id": "inst", "x-codex-turn-metadata": '{"b":2,"installation_id":"inst"}',
  });

  const off = { model: "m" };
  id.applyCodexClientMetadata(off, null);
  expect(off).toEqual({ model: "m" });
});

test("turn-state echo is stripped only for a known different account", () => {
  const headers = { "session-id": CLIENT, "x-codex-turn-state": " blob " };
  expect(id.resolveCodexTurnStateEcho(headers, "conn-A")).toBe("blob");
  noteCodexTurnStateProvenance(CLIENT, "conn-A");
  expect(id.resolveCodexTurnStateEcho(headers, "conn-A")).toBe("blob");
  expect(id.resolveCodexTurnStateEcho(headers, "conn-B")).toBeNull();
  expect(id.resolveCodexTurnStateEcho(headers, null)).toBe("blob");
  expect(id.resolveCodexTurnStateEcho({ "x-codex-turn-state": "blob" }, "conn-B")).toBe("blob");
  expect(id.resolveCodexTurnStateEcho(clientHeaders, "conn-A")).toBeNull();
  setSystemTime(new Date(NOW + 7_200_000));
  expect(id.resolveCodexTurnStateEcho(headers, "conn-B")).toBe("blob");
});

test("credentials are decorated per mode without mutation", () => {
  const headers = { "session-id": CLIENT, "x-codex-turn-state": "blob" };
  for (const mode of ["device", "session", "full"]) {
    const creds = oauth({ codexFingerprintMode: mode, codexFingerprintSeed: SEED });
    const out = id.withCodexFingerprintCredentials(creds, headers);
    expect(out).not.toBe(creds);
    expect(creds.providerSpecificData).toEqual({ codexFingerprintMode: mode, codexFingerprintSeed: SEED });
    const psd = out.providerSpecificData as any;
    expect(Object.keys(psd).sort()).toEqual(["codexClientIdentity", "codexFingerprintMode", "codexFingerprintSeed", "codexTurnStateEcho"]);
    expect(psd.codexTurnStateEcho).toBe("blob");
    expect(psd.codexClientIdentity).toMatchObject({
      mode,
      installationId: SEEDED.installation,
      sessionId: mode === "device" ? "" : SEEDED.session,
      threadId: mode === "device" ? "" : mode === "full" ? SEEDED.session : SEEDED.thread,
    });
  }
  const off = id.withCodexFingerprintCredentials(oauth({ codexFingerprintMode: "off" }), headers).providerSpecificData as any;
  expect(off).toEqual({ codexFingerprintMode: "off", codexOriginalIdentityHeaders: { "session-id": CLIENT }, codexTurnStateEcho: "blob" });

  noteCodexTurnStateProvenance(CLIENT, "conn-other");
  const stripped = id.withCodexFingerprintCredentials(oauth({}), headers).providerSpecificData as any;
  expect(stripped.codexTurnStateEcho).toBeUndefined();
  const compact = oauth({}, { requestEndpointPath: "/responses/compact" });
  expect(id.withCodexFingerprintCredentials(compact, headers)).toBe(compact);
  const apiKey = { providerSpecificData: {} };
  expect(id.withCodexFingerprintCredentials(apiKey, clientHeaders)).toBe(apiKey);
});

test("native Codex request detection", () => {
  const origin = id.isCodexOriginatedHeaders;
  expect(origin({ Originator: "Codex_cli" })).toBe(true);
  expect(origin(new Headers({ "user-agent": "codex-tui/1" }))).toBe(true);
  expect(origin({ "user-agent": "my-codex" })).toBe(false);
  expect(origin(null)).toBe(false);
  const bind = (v: unknown) => ({ client_metadata: { "x-codex-turn-metadata": v } });
  const turn = { thread_id: "a", turn_id: "b" };
  expect(id.hasNativeCodexTurnBinding(bind(turn))).toBe(true);
  expect(id.hasNativeCodexTurnBinding(bind(JSON.stringify(turn)))).toBe(true);
  for (const bad of [bind("{"), bind({ thread_id: "a" }), bind({ thread_id: " ", turn_id: "b" }), {}, null]) {
    expect(id.hasNativeCodexTurnBinding(bad)).toBe(false);
  }
  expect(id.isVerifiedNativeCodexRequest(bind(turn), { originator: "codex" })).toBe(true);
  expect(id.isVerifiedNativeCodexRequest(bind(turn), {})).toBe(false);
  expect(id.isVerifiedNativeCodexRequest({}, { originator: "codex" })).toBe(false);
});
