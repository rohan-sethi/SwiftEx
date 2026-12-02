// ROE of an open position, exactly as Aster shows it (asterdex.com positions table) and as the
// alerts server computes it (P&L milestones), for cross AND isolated:
//   margin = |positionAmt| x markPrice x IMR,   IMR = round(1 / leverage, 4 decimals)
//   ROE    = unrealized PnL / margin,           unrealized PnL = positionAmt x (mark - entry)
// Added isolated margin does not change it (Aster's "Margin" column shows isolatedWallet, but its
// ROE uses the formula above). Pure, no React Native imports.
import { unrealizedPnl } from "./orderMath";
import { isPositive, mul, gt, sub, toPlain } from "./decimal";

// 20 -> "0.05", 3 -> "0.3333"; missing / invalid leverage -> null.
export const initialMarginRate = (leverage) => {
  const lev = Number(leverage);
  if (!Number.isFinite(lev) || lev <= 0) return null;
  const imr = Math.round((1 / lev) * 10000) / 10000;
  return imr > 0 ? imr.toFixed(4) : null;
};

const absOf = (v) => (gt(v, "0") ? toPlain(v) : sub("0", v));

// -> { pnl, pct, margin }: strings (pct in percent, e.g. "16.6") or null when unknown.
// pct is null when the margin is 0 / unknown (Aster then shows "--").
export const positionRoe = ({ positionAmt, entryPrice, markPrice, leverage }) => {
  const imr = initialMarginRate(leverage);
  const mark = markPrice === undefined || markPrice === null ? null : toPlain(String(markPrice));
  let margin = null;
  if (imr && mark && isPositive(mark) && positionAmt !== undefined && positionAmt !== null) {
    try {
      margin = mul(mul(absOf(String(positionAmt)), mark), imr);
    } catch (e) {
      margin = null;
    }
  }
  const { pnl, pct } = unrealizedPnl({ positionAmt, entryPrice, markPrice, margin: margin && isPositive(margin) ? margin : null });
  return { pnl, pct, margin: margin && isPositive(margin) ? margin : null };
};
