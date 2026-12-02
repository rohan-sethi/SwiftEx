// Position ROE = Aster's own formula (asterdex.com positions table), same as the alerts server:
//   uPnL / (|size| x mark x round(1/leverage, 4)), for cross and isolated.
import { positionRoe, initialMarginRate } from "../utils/roe";

const pct = (r) => Number(r.pct);

describe("initial margin rate (IMR)", () => {
  test("1/leverage rounded to 4 decimals", () => {
    expect(initialMarginRate("20")).toBe("0.0500");
    expect(initialMarginRate(3)).toBe("0.3333");
    expect(initialMarginRate("7")).toBe("0.1429");
    expect(initialMarginRate("125")).toBe("0.0080");
    expect(initialMarginRate("1")).toBe("1.0000");
  });
  test("missing / invalid leverage -> null", () => {
    [undefined, null, "", "0", "-5", "abc", 0].forEach((v) => expect(initialMarginRate(v)).toBeNull());
  });
});

describe("positionRoe", () => {
  test("real ETH case: 0.003 @ 1673.41, mark 1673.54, 20x -> +0.16%", () => {
    const r = positionRoe({ positionAmt: "0.003", entryPrice: "1673.41", markPrice: "1673.54", leverage: "20" });
    expect(Number(r.pnl)).toBeCloseTo(0.00039, 8);
    expect(Number(r.margin)).toBeCloseTo(0.251031, 6);
    expect(pct(r).toFixed(2)).toBe("0.16");
  });

  test("3x uses IMR 0.3333 (not 1/3)", () => {
    const r = positionRoe({ positionAmt: "1", entryPrice: "100", markPrice: "110", leverage: "3" });
    // 10 / (1 x 110 x 0.3333) = 27.2754...%
    expect(pct(r)).toBeCloseTo((10 / (110 * 0.3333)) * 100, 6);
    expect(pct(r)).not.toBeCloseTo((10 / (110 / 3)) * 100, 3);
  });

  test("short: profit when the mark falls", () => {
    const r = positionRoe({ positionAmt: "-0.001", entryPrice: "68000", markPrice: "66500", leverage: "10" });
    expect(Number(r.pnl)).toBeCloseTo(1.5, 8);
    expect(pct(r)).toBeCloseTo((1.5 / (0.001 * 66500 * 0.1)) * 100, 6);
    const loss = positionRoe({ positionAmt: "-0.001", entryPrice: "68000", markPrice: "69000", leverage: "10" });
    expect(pct(loss)).toBeLessThan(0);
  });

  test("isolated: added margin does NOT change ROE (matches Aster)", () => {
    const base = { positionAmt: "0.003", entryPrice: "1700", markPrice: "1742.5", leverage: "20" };
    const before = positionRoe({ ...base, marginType: "isolated", isolatedWallet: "0.255" });
    const after = positionRoe({ ...base, marginType: "isolated", isolatedWallet: "1.255" });
    expect(after.pct).toBe(before.pct);
    expect(pct(before)).toBeCloseTo((0.1275 / (0.003 * 1742.5 * 0.05)) * 100, 6);
  });

  test("zero / missing leverage or mark -> no ROE (shown as a dash), PnL still known", () => {
    const noLev = positionRoe({ positionAmt: "0.003", entryPrice: "1700", markPrice: "1710", leverage: undefined });
    expect(noLev.pct).toBeNull();
    expect(Number(noLev.pnl)).toBeCloseTo(0.03, 8);
    expect(positionRoe({ positionAmt: "0.003", entryPrice: "1700", markPrice: "1710", leverage: "0" }).pct).toBeNull();
    expect(positionRoe({ positionAmt: "0.003", entryPrice: "1700", markPrice: "0", leverage: "20" }).pct).toBeNull();
    expect(positionRoe({ positionAmt: "0", entryPrice: "1700", markPrice: "1710", leverage: "20" }).pct).toBeNull();
  });

  test("uses the live mark for both PnL and margin (number or string)", () => {
    const a = positionRoe({ positionAmt: "0.001", entryPrice: "68800", markPrice: 70000, leverage: "20" });
    expect(pct(a)).toBeCloseTo((1.2 / 3.5) * 100, 6);
  });
});
