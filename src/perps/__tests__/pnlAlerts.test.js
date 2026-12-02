// Profit & loss alerts (app side): snapshot leverage + pnl switch, prefs, the bell-sheet switch,
// push handling (fresh upload on perps_pnl), the Android channel and tap routing.
import { buildSnapshot, leverageOf, snapshotSignature } from "../alerts/snapshot";
import { createAlertsSyncer } from "../alerts/syncer";
import {
  perpsAlertRoute,
  isPerpsPush,
  isPerpsAlert,
  isPerpsPnlAlert,
  findAlertPosition,
  notePerpsAlertOpened,
  takePendingPerpsOpen,
  requestPerpsScreenAction,
  getPerpsScreenAction,
  consumePerpsScreenAction,
} from "../alerts/notificationRoute";
import { findFocusTarget, positionKey } from "../utils/positionFocus";

const USER = "0x6Ad7A4C1F113F65aF139831D7D78EAAc6b9a4eA0";
const risk = (symbol, positionAmt, extra = {}) => ({
  symbol,
  positionAmt,
  entryPrice: "1700",
  markPrice: "1712.4",
  marginType: "cross",
  isolatedWallet: "0",
  positionSide: "BOTH",
  leverage: "20",
  ...extra,
});
const acc = (positions = []) => ({
  assets: [{ asset: "USDT", crossWalletBalance: "10" }],
  positions: positions.map((p) => ({ symbol: p.symbol, positionSide: p.positionSide || "BOTH", maintMargin: "0.05" })),
});
const pnlData = (over) => ({
  type: "perps_pnl",
  screen: "perps",
  symbol: "ETHUSDT",
  side: "LONG",
  kind: "cross",
  milestone: "0.5",
  roe: "0.5213",
  upnl: "2.61",
  price: "1712.4",
  ...over,
});

describe("snapshot: leverage + pnl switch", () => {
  test("leverage per position as a whole-number string", () => {
    const positionRisk = [risk("ETHUSDT", "0.003"), risk("BTCUSDT", "-0.001", { leverage: 5 })];
    const { account } = buildSnapshot({ account: acc(positionRisk), positionRisk, pnlOn: true });
    const lev = Object.fromEntries(account.positions.map((p) => [p.symbol, p.leverage]));
    expect(lev).toEqual({ ETHUSDT: "20", BTCUSDT: "5" });
    expect(account.pnl).toEqual({ on: true });
  });

  test("missing / invalid leverage is left out (no key at all)", () => {
    ["", null, undefined, "0", "2001", "abc", "-3", "2.5", true].forEach((lev) => {
      const positionRisk = [risk("ETHUSDT", "0.003", { leverage: lev })];
      const row = buildSnapshot({ account: acc(positionRisk), positionRisk }).account.positions[0];
      expect(Object.prototype.hasOwnProperty.call(row, "leverage")).toBe(false);
    });
    expect(leverageOf("1")).toBe("1");
    expect(leverageOf("2000")).toBe("2000");
    expect(leverageOf("20.0")).toBe("20");
  });

  test("pnl only when the switch value is given (display callers unchanged)", () => {
    const positionRisk = [risk("ETHUSDT", "0.003")];
    expect(buildSnapshot({ account: acc(positionRisk), positionRisk }).account.pnl).toBeUndefined();
    expect(buildSnapshot({ account: acc(positionRisk), positionRisk, pnlOn: false }).account.pnl).toEqual({ on: false });
    expect(Object.keys(buildSnapshot({ account: acc(positionRisk), positionRisk, pnlOn: true }).account)).toEqual([
      "assets",
      "positions",
      "muted",
      "pnl",
    ]);
  });

  test("everything else is unchanged by the new fields", () => {
    const positionRisk = [risk("ETHUSDT", "0.003", { marginType: "isolated", isolatedWallet: "0.26" })];
    const withNew = buildSnapshot({ account: acc(positionRisk), positionRisk, pnlOn: true }).account;
    const without = buildSnapshot({ account: acc(positionRisk), positionRisk: positionRisk.map(({ leverage, ...r }) => r) }).account;
    const { pnl, ...rest } = withNew;
    expect({ ...rest, positions: rest.positions.map(({ leverage, ...r }) => r) }).toEqual(without);
  });

  test("switching P&L changes the upload signature", () => {
    const positionRisk = [risk("ETHUSDT", "0.003")];
    const on = buildSnapshot({ account: acc(positionRisk), positionRisk, pnlOn: true }).account;
    const off = buildSnapshot({ account: acc(positionRisk), positionRisk, pnlOn: false }).account;
    expect(snapshotSignature(USER, on)).not.toBe(snapshotSignature(USER, off));
  });
});

describe("syncer sends pnl from prefs", () => {
  const setup = (prefs) => {
    let p = prefs;
    const deps = {
      enabled: () => true,
      now: () => 1_000_000,
      platform: "android",
      getToken: jest.fn(async () => "tok-123456"),
      getAgent: jest.fn(async () => ({})),
      loadRaw: jest.fn(async () => {
        const positionRisk = [risk("ETHUSDT", "0.003")];
        return { account: acc(positionRisk), positionRisk };
      }),
      loadMode: jest.fn(async () => false),
      loadPrices: jest.fn(async () => ({})),
      post: jest.fn(async () => ({ status: 200 })),
      del: jest.fn(async () => ({ status: 200 })),
      saveWallet: jest.fn(async () => {}),
      loadWallet: jest.fn(async () => USER),
      log: jest.fn(),
      schedule: jest.fn(),
      getPrefs: jest.fn(async () => p),
      saveMuted: jest.fn(async () => {}),
    };
    return { s: createAlertsSyncer(deps), deps, setPrefs: (x) => (p = { ...p, ...x }) };
  };

  test("default on (prefs without pnlOn, e.g. older cache) -> pnl.on true + leverage", async () => {
    const { s, deps } = setup({ enabled: true, muted: [] });
    await s.sync({ reason: "foreground", force: true, user: USER });
    const body = deps.post.mock.calls[0][0];
    expect(body.account.pnl).toEqual({ on: true });
    expect(body.account.positions[0].leverage).toBe("20");
  });

  test("switched off -> pnl.on false; master off still sends nothing", async () => {
    const { s, deps, setPrefs } = setup({ enabled: true, muted: [], pnlOn: false });
    await s.sync({ reason: "pnl-off", force: true, user: USER });
    expect(deps.post.mock.calls[0][0].account.pnl).toEqual({ on: false });
    expect(deps.post.mock.calls[0][0].reason).toBe("foreground");
    setPrefs({ enabled: false, pnlOn: true });
    expect(await s.sync({ reason: "pnl-on", force: true, user: USER })).toEqual({ sent: false, skipped: "off" });
    expect(deps.post).toHaveBeenCalledTimes(1);
  });
});

describe("prefs: pnlOn", () => {
  let store;
  let prefs;
  beforeEach(() => {
    jest.resetModules();
    store = {};
    jest.doMock("@react-native-async-storage/async-storage", () => ({
      getItem: jest.fn(async (k) => (k in store ? store[k] : null)),
      setItem: jest.fn(async (k, v) => {
        store[k] = v;
      }),
    }));
    prefs = require("../alerts/prefs");
  });
  afterEach(() => jest.dontMock("@react-native-async-storage/async-storage"));

  test("default true; saved per wallet; master switch / mutes untouched", async () => {
    expect((await prefs.loadAlertPrefs(USER)).pnlOn).toBe(true);
    await prefs.savePnlAlertsOn(USER, false);
    expect(store[`perpsAlerts:pnl:${USER.toLowerCase()}`]).toBe("0");
    prefs.__resetAlertPrefsCache();
    const p = await prefs.loadAlertPrefs(USER);
    expect(p).toEqual({ enabled: true, muted: [], pnlOn: false });
    await prefs.saveMutedKeys(USER, ["cross"]);
    prefs.__resetAlertPrefsCache();
    expect((await prefs.loadAlertPrefs(USER)).pnlOn).toBe(false);
    await prefs.savePnlAlertsOn(USER, true);
    prefs.__resetAlertPrefsCache();
    expect(await prefs.loadAlertPrefs(USER)).toEqual({ enabled: true, muted: ["cross"], pnlOn: true });
  });
});

describe("P&L tap routing", () => {
  test("perps_pnl -> view with symbol + side; liquidation routes unchanged", () => {
    expect(perpsAlertRoute(pnlData())).toEqual({
      action: "view",
      symbol: "ETHUSDT",
      side: "LONG",
      kind: "cross",
      level: null,
      state: null,
      milestone: 0.5,
    });
    expect(perpsAlertRoute(pnlData({ side: "SHORT", milestone: "-0.25" }))).toMatchObject({ side: "SHORT", milestone: -0.25 });
    expect(perpsAlertRoute(pnlData({ side: "x", kind: "y", symbol: "" }))).toMatchObject({ action: "view", symbol: null, side: null, kind: null });
    expect(perpsAlertRoute({ type: "perps_liquidation", symbol: "ETHUSDT", level: "1" }).action).toBe("addMargin");
    expect(perpsAlertRoute({ type: "perps_liquidation", symbol: "ETHUSDT", state: "liquidated" }).action).toBe("review");
    expect(perpsAlertRoute({ type: "other" })).toBeNull();
  });

  test("type checks", () => {
    expect(isPerpsPush(pnlData())).toBe(true);
    expect(isPerpsPush({ type: "perps_liquidation" })).toBe(true);
    expect(isPerpsPush({ type: "price" })).toBe(false);
    expect(isPerpsPush(null)).toBe(false);
    expect(isPerpsAlert(pnlData())).toBe(false); // liquidation-only checks are unaffected
    expect(isPerpsPnlAlert(pnlData())).toBe(true);
  });

  test("a tapped P&L push becomes a pending 'view' and a screen action (not dropped like 'open')", () => {
    expect(notePerpsAlertOpened({ data: pnlData() })).toBe(true);
    const p = takePendingPerpsOpen();
    expect(p.action).toBe("view");
    requestPerpsScreenAction(p);
    expect(getPerpsScreenAction()).toMatchObject({ action: "view", symbol: "ETHUSDT", side: "LONG" });
    consumePerpsScreenAction();
    expect(getPerpsScreenAction()).toBeNull();
  });

  test("finds that position by symbol + side; closed position -> null (just Perps)", () => {
    const route = perpsAlertRoute(pnlData({ side: "SHORT" }));
    const long = risk("ETHUSDT", "0.003", { positionSide: "LONG" });
    const short = risk("ETHUSDT", "-0.002", { positionSide: "SHORT" });
    expect(findAlertPosition(route, [long, short])).toBe(short);
    expect(findAlertPosition(route, [])).toBeNull();
    expect(findAlertPosition(route, [risk("BTCUSDT", "0.001")])).toBeNull();
    expect(findAlertPosition(route, undefined)).toBeNull();
  });

  test("highlight picks the side asked for; old requests (no side) unchanged", () => {
    const long = risk("ETHUSDT", "0.003", { positionSide: "LONG" });
    const short = risk("ETHUSDT", "-0.002", { positionSide: "SHORT" });
    expect(findFocusTarget({ kind: "position", symbol: "ETHUSDT", side: "SHORT" }, [long, short], [])).toBe(positionKey(short));
    expect(findFocusTarget({ kind: "position", symbol: "ETHUSDT" }, [long, short], [])).toBe(positionKey(long));
    expect(findFocusTarget({ kind: "position", symbol: "ETHUSDT", side: "SHORT" }, [], [])).toBeNull();
  });

  test("waits for the PIN lock like liquidation taps (same gate, same 5 min TTL)", () => {
    const { setAppLocked, isAppLocked } = require("../../utils/appLock");
    const now = Date.now();
    const spy = jest.spyOn(Date, "now").mockReturnValue(now);
    setAppLocked(true);
    requestPerpsScreenAction(perpsAlertRoute(pnlData()));
    spy.mockReturnValue(now + 4 * 60 * 1000);
    expect(isAppLocked()).toBe(true);
    expect(getPerpsScreenAction()).toMatchObject({ action: "view" }); // still there after a slow PIN
    setAppLocked(false);
    spy.mockRestore();
    consumePerpsScreenAction();
  });
});

describe("push handling + channel (alertsClient)", () => {
  const load = ({ os = "android", wallet = USER } = {}) => {
    jest.resetModules();
    const store = { "perpsAlerts:lastWallet": wallet };
    const createChannel = jest.fn(async (c) => c.id);
    jest.doMock("react-native", () => ({ Platform: { OS: os } }));
    jest.doMock("@react-native-async-storage/async-storage", () => ({
      getItem: jest.fn(async (k) => (k in store ? store[k] : null)),
      setItem: jest.fn(async (k, v) => {
        store[k] = v;
      }),
      removeItem: jest.fn(async () => {}),
    }));
    jest.doMock("@react-native-firebase/messaging", () => () => ({ getToken: jest.fn(async () => "tok-123456") }));
    jest.doMock("@notifee/react-native", () => ({
      __esModule: true,
      default: { createChannel },
      AndroidImportance: { HIGH: 4, DEFAULT: 3 },
    }));
    jest.doMock("../config", () => ({ PERPS_ALERTS_URL: "https://alerts.test", PERPS_ALERTS_ENABLED: true }));
    jest.doMock("../hooks/usePerpsAgent", () => ({ getUsableAgent: jest.fn(async () => ({ address: "0xagent" })) }));
    jest.doMock("../api/asterPublic", () => ({ asterFetch: jest.fn(async () => ({ data: [] })) }));
    jest.doMock("../utils/perpsLog", () => ({ logPerpsError: jest.fn() }));
    jest.doMock("../api/asterTrade", () => {
      const positionRisk = [risk("ETHUSDT", "0.003")];
      return {
        fetchAccount: jest.fn(async () => ({ data: acc(positionRisk) })),
        fetchPositions: jest.fn(async () => ({ data: positionRisk })),
        fetchMultiAssetsMode: jest.fn(async () => ({ data: { multiAssetsMargin: false } })),
      };
    });
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
    // eslint-disable-next-line global-require
    return { client: require("../alerts/alertsClient"), createChannel };
  };
  afterEach(() => {
    ["react-native", "@react-native-async-storage/async-storage", "@react-native-firebase/messaging", "@notifee/react-native", "../config", "../hooks/usePerpsAgent", "../api/asterPublic", "../utils/perpsLog", "../api/asterTrade"].forEach((m) => jest.dontMock(m));
    delete global.fetch;
  });

  test("perps_pnl push -> fresh 'push' upload with pnl + leverage; other pushes ignored", async () => {
    const { client } = load();
    expect(client.onPerpsPushReceived({ data: { type: "price" } })).toBeNull();
    const r = await client.onPerpsPushReceived({ data: pnlData() });
    expect(r.sent).toBe(true);
    const [url, init] = global.fetch.mock.calls[0];
    expect(url).toBe("https://alerts.test/v1/snapshot");
    const body = JSON.parse(init.body);
    expect(body.reason).toBe("push");
    expect(body.account.pnl).toEqual({ on: true });
    expect(body.account.positions[0].leverage).toBe("20");
  }, 10000);

  test("channel perps_pnl: default importance, sound on; perps_alerts unchanged", async () => {
    const { client, createChannel } = load();
    await client.ensurePerpsAlertsChannel();
    await client.ensurePerpsPnlChannel();
    const ids = createChannel.mock.calls.map((c) => c[0]);
    expect(ids.find((c) => c.id === "perps_pnl")).toEqual({ id: "perps_pnl", name: "Perps profit & loss", importance: 3, sound: "default" });
    expect(ids.find((c) => c.id === "perps_alerts")).toEqual({
      id: "perps_alerts",
      name: "Perps liquidation alerts",
      importance: 4,
      sound: "default",
      vibration: true,
    });
    expect(createChannel.mock.calls.filter((c) => c[0].id === "perps_pnl")).toHaveLength(1); // created once
    expect(client.PERPS_PNL_CHANNEL).toBe("perps_pnl");
  });

  test("toggling P&L saves and uploads at once with pnl.on", async () => {
    const { client } = load();
    await client.setPerpsPnlAlerts(USER, false);
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body.account.pnl).toEqual({ on: false });
    expect(body.reason).toBe("foreground");
  }, 10000);
});
