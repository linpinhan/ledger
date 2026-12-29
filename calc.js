// 純計算，不碰畫面，方便單獨測試
(function (root) {
  const FEE_RATE = 0.001425;

  // 消掉 0.1+0.2 這類浮點誤差後再無條件捨去到元
  const floorNT = x => Math.floor(Math.round(x * 1e6) / 1e6);

  // discount：手續費幾折，10 = 不打折，6 = 六折
  function estimateFee(price, shares, discount) {
    const min = shares >= 1000 ? 20 : 1; // 整股常見低消 20 元，零股多為 1 元
    return Math.max(min, floorNT(price * shares * FEE_RATE * discount / 10));
  }

  // 只有賣出要繳：一般股票 0.3%，ETF（代號 00 開頭）0.1%
  function estimateTax(price, shares, code) {
    return floorNT(price * shares * (/^00/.test(code || '') ? 0.001 : 0.003));
  }

  // 照元大證券「股票庫存」的公式：
  //   成本均價 = Σ(成交價 × 股數 + 買進手續費) ／ 股數
  //   盈虧     = 市值 −（持有成本 + 賣出手續費 + 交易稅），盈虧% = 盈虧 ／ 持有成本
  // 賣出先扣最早買的（先進先出）。trades 不需先排序；賣超過持有股數會回傳 error
  function summarize(trades, price, code, discount = 10) {
    const sorted = [...trades].sort((a, b) =>
      a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id);
    const lots = [], realizedById = {};
    let shares = 0, realized = 0;
    for (const t of sorted) {
      if (t.side === 'buy') {
        shares += t.shares;
        lots.push({ shares: t.shares, cost: t.price * t.shares + t.fee });
        continue;
      }
      if (t.shares > shares) return { error: `${t.date} 要賣 ${t.shares} 股，但當時只有 ${shares} 股` };
      shares -= t.shares;
      let left = t.shares, costOut = 0;
      while (left) {
        const lot = lots[0], n = Math.min(left, lot.shares), c = lot.cost * n / lot.shares;
        costOut += c; lot.cost -= c; lot.shares -= n; left -= n;
        if (!lot.shares) lots.shift();
      }
      realized += realizedById[t.id] = t.price * t.shares - t.fee - t.tax - costOut;
    }
    const cost = lots.reduce((n, l) => n + l.cost, 0), value = shares * (price || 0);
    const unrealized = shares && price ? value - cost - estimateFee(price, shares, discount) - estimateTax(price, shares, code) : 0;
    const taxRate = /^00/.test(code || '') ? 0.001 : 0.003;
    return {
      shares, cost, realized, realizedById, value, unrealized,
      avg: shares ? cost / shares : 0,
      even: shares ? cost / shares / (1 - FEE_RATE * discount / 10 - taxRate) : 0, // 損益平衡價
      pct: cost ? unrealized / cost * 100 : 0
    };
  }

  const api = { estimateFee, estimateTax, summarize };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Calc = api;
})(this);
