/**
 * 株価チャート（SBI・Yahoo!ファイナンス級テクニカル＆第2軸ラジオ切替対応）
 * ＆ 業績推移複合チャート (純粋SVG・レスポンシブ・PC/スマホタッチ対応)
 */
(function (global) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";

  function el(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
    return node;
  }

  function isDark() {
    return document.documentElement.getAttribute("data-theme") === "dark";
  }

  /* ---------------- テクニカル指標計算ユーティリティ ---------------- */
  function calcSMA(values, windowSize) {
    const out = [];
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= windowSize) sum -= values[i - windowSize];
      out.push(i >= windowSize - 1 ? sum / windowSize : null);
    }
    return out;
  }

  function calcEMA(values, period) {
    const out = new Array(values.length).fill(null);
    if (values.length < period) return out;
    const k = 2 / (period + 1);
    let sum = 0;
    for (let i = 0; i < period; i++) sum += values[i];
    let prev = sum / period;
    out[period - 1] = prev;
    for (let i = period; i < values.length; i++) {
      prev = values[i] * k + prev * (1 - k);
      out[i] = prev;
    }
    return out;
  }

  function calcBollinger(values, period = 20, mult = 2) {
    const mid = calcSMA(values, period);
    const upper = new Array(values.length).fill(null);
    const lower = new Array(values.length).fill(null);
    for (let i = period - 1; i < values.length; i++) {
      const m = mid[i];
      let sq = 0;
      for (let j = i - period + 1; j <= i; j++) {
        const diff = values[j] - m;
        sq += diff * diff;
      }
      const sd = Math.sqrt(sq / period);
      upper[i] = m + mult * sd;
      lower[i] = m - mult * sd;
    }
    return { mid, upper, lower };
  }

  function calcIchimoku(points) {
    const n = points.length;
    const highs = points.map((p) => (p.high != null ? p.high : p.close));
    const lows = points.map((p) => (p.low != null ? p.low : p.close));

    const hlMid = (idx, len) => {
      if (idx < len - 1) return null;
      let hi = -Infinity;
      let lo = Infinity;
      for (let j = idx - len + 1; j <= idx; j++) {
        if (highs[j] > hi) hi = highs[j];
        if (lows[j] < lo) lo = lows[j];
      }
      return (hi + lo) / 2;
    };

    const tenkan = new Array(n).fill(null);
    const kijun = new Array(n).fill(null);
    const spanA = new Array(n).fill(null);
    const spanB = new Array(n).fill(null);

    for (let i = 0; i < n; i++) {
      tenkan[i] = hlMid(i, 9);
      kijun[i] = hlMid(i, 26);
      // チャート範囲内に収まるよう26本先行シフトして格納
      const shifted = i + 26;
      if (shifted < n) {
        if (tenkan[i] !== null && kijun[i] !== null) {
          spanA[shifted] = (tenkan[i] + kijun[i]) / 2;
        }
        spanB[shifted] = hlMid(i, 52);
      }
    }
    return { tenkan, kijun, spanA, spanB };
  }

  function calcRSI(closes, period = 14) {
    const out = new Array(closes.length).fill(null);
    if (closes.length <= period) return out;
    let avgGain = 0;
    let avgLoss = 0;
    for (let i = 1; i <= period; i++) {
      const diff = closes[i] - closes[i - 1];
      if (diff >= 0) avgGain += diff;
      else avgLoss -= diff;
    }
    avgGain /= period;
    avgLoss /= period;
    out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

    for (let i = period + 1; i < closes.length; i++) {
      const diff = closes[i] - closes[i - 1];
      const gain = diff > 0 ? diff : 0;
      const loss = diff < 0 ? -diff : 0;
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
      out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    }
    return out;
  }

  function calcMACD(closes, fast = 12, slow = 26, sig = 9) {
    const emaFast = calcEMA(closes, fast);
    const emaSlow = calcEMA(closes, slow);
    const macd = closes.map((_, i) =>
      emaFast[i] !== null && emaSlow[i] !== null ? emaFast[i] - emaSlow[i] : null
    );
    const validPairs = [];
    macd.forEach((v, i) => {
      if (v !== null) validPairs.push({ i, v });
    });
    const signal = new Array(closes.length).fill(null);
    const hist = new Array(closes.length).fill(null);
    if (validPairs.length >= sig) {
      const sigVals = calcEMA(validPairs.map((p) => p.v), sig);
      validPairs.forEach((p, k) => {
        if (sigVals[k] !== null) {
          signal[p.i] = sigVals[k];
          hist[p.i] = p.v - sigVals[k];
        }
      });
    }
    return { macd, signal, hist };
  }

  function calcStochastics(points, kPeriod = 9, dPeriod = 3) {
    const n = points.length;
    const kLine = new Array(n).fill(null);
    for (let i = kPeriod - 1; i < n; i++) {
      let hi = -Infinity;
      let lo = Infinity;
      for (let j = i - kPeriod + 1; j <= i; j++) {
        const h = points[j].high != null ? points[j].high : points[j].close;
        const l = points[j].low != null ? points[j].low : points[j].close;
        if (h > hi) hi = h;
        if (l < lo) lo = l;
      }
      const denom = hi - lo;
      kLine[i] = denom > 0 ? ((points[i].close - lo) / denom) * 100 : 50;
    }
    const dLine = new Array(n).fill(null);
    for (let i = kPeriod + dPeriod - 2; i < n; i++) {
      let sum = 0;
      let cnt = 0;
      for (let j = i - dPeriod + 1; j <= i; j++) {
        if (kLine[j] !== null) {
          sum += kLine[j];
          cnt++;
        }
      }
      if (cnt === dPeriod) dLine[i] = sum / dPeriod;
    }
    return { kLine, dLine };
  }

  function calcDeviation(closes, period = 25) {
    const sma = calcSMA(closes, period);
    return closes.map((c, i) =>
      sma[i] !== null && sma[i] !== 0 ? ((c - sma[i]) / sma[i]) * 100 : null
    );
  }

  function calcPsychological(closes, period = 12) {
    const out = new Array(closes.length).fill(null);
    for (let i = period; i < closes.length; i++) {
      let wins = 0;
      for (let j = i - period + 1; j <= i; j++) {
        if (closes[j] > closes[j - 1]) wins++;
      }
      out[i] = (wins / period) * 100;
    }
    return out;
  }

  /* ---------------- フォーマット補助 ---------------- */
  function fmtYen(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return "—";
    return "¥" + Number(v).toLocaleString("ja-JP", { maximumFractionDigits: 1 });
  }

  function fmtCompactOku(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return "—";
    const abs = Math.abs(v);
    const sign = v < 0 ? "-" : "";
    if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(1)}兆`;
    if (abs >= 1e8) return `${sign}${Math.round(abs / 1e8).toLocaleString()}億`;
    if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(0)}百万`;
    if (abs >= 1e4) return `${sign}${Math.round(abs / 1e4).toLocaleString()}万`;
    return `${sign}${Math.round(abs).toLocaleString()}`;
  }

  function fmtCompactShares(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return "0";
    if (v >= 1e8) return `${(v / 1e8).toFixed(1)}億`;
    if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
    if (v >= 1e4) return `${Math.round(v / 1e4)}万`;
    return `${Math.round(v)}`;
  }

  function drawLineSeries(parent, arr, xAt, yAt, color, width = 1.4, opacity = 0.9, dash = null) {
    const segs = [];
    arr.forEach((v, i) => {
      if (v !== null && v !== undefined && !Number.isNaN(v)) {
        segs.push(`${segs.length === 0 ? "M" : "L"} ${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`);
      }
    });
    if (segs.length > 1) {
      parent.appendChild(
        el("path", {
          d: segs.join(" "),
          fill: "none",
          stroke: color,
          "stroke-width": width,
          opacity,
          "stroke-dasharray": dash || undefined,
          "stroke-linejoin": "round",
        })
      );
    }
  }

  /* =========================================================
     株価推移チャート（主軸 + オーバーレイ + 第2軸ラジオ指標）
     ========================================================= */
  function renderPriceChart(svgEl, points, options = {}) {
    svgEl.innerHTML = "";
    const dark = isDark();
    const textCol = dark ? "#94a3b8" : "#64748b";
    const gridCol = dark ? "#1e293b" : "#e2e8f0";
    const sepCol = dark ? "#334155" : "#cbd5e1";

    const period = options.period || "1y";
    const chartStyle = options.chartStyle || "line"; // "line" | "candle"
    const showMA = options.showMA !== false;
    const showBB = options.showBB === true;
    const showIchimoku = options.showIchimoku === true;
    const secondaryAxis = options.secondaryAxis || "volume";
    const companyData = options.companyData || null;
    const onHover = options.onHover || (() => {});

    const isUltraLong = period === "50y";
    const isLong = period === "3y" || period === "5y" || isUltraLong;

    const rect = svgEl.getBoundingClientRect();
    const W = Math.max(260, Math.round(rect.width || 660));
    const H = Math.max(290, Math.round(rect.height || 345));
    svgEl.setAttribute("viewBox", `0 0 ${W} ${H}`);

    if (!points || points.length < 2) {
      const msg = el("text", {
        x: W / 2,
        y: H / 2,
        "text-anchor": "middle",
        fill: textCol,
        "font-size": 13,
      });
      msg.textContent = "株価履歴データがありません";
      svgEl.appendChild(msg);
      return;
    }

    const pad = { top: 18, right: 62, bottom: 24, left: 10 };
    const plotW = W - pad.left - pad.right;
    const totalPlotH = H - pad.top - pad.bottom;
    const mainH = totalPlotH * 0.62;
    const gapH = 22;
    const subTop = pad.top + mainH + gapH;
    const subH = Math.max(58, totalPlotH - mainH - gapH);

    const closes = points.map((p) => p.close);
    const isUpOverall = closes[closes.length - 1] >= closes[0];
    const lineColor = isUpOverall ? "#059669" : "#e11d48";

    // 1M/3M等の短期間でも途切れず描画できるよう、フル履歴(fullPoints)で指標計算してから末尾をスライス
    const calcPts =
      Array.isArray(options.fullPoints) && options.fullPoints.length >= points.length
        ? options.fullPoints
        : points;
    const calcCloses = calcPts.map((p) => p.close);
    const sliceTail = (arr) => arr.slice(arr.length - points.length);

    // 主軸オーバーレイ計算
    const maShortWin = isUltraLong ? 6 : 5;
    const maMidWin = isUltraLong ? 12 : 25;
    const maLongWin = isUltraLong ? 36 : 75;
    const maShort = showMA ? sliceTail(calcSMA(calcCloses, maShortWin)) : [];
    const maMid = showMA ? sliceTail(calcSMA(calcCloses, maMidWin)) : [];
    const maLong = showMA ? sliceTail(calcSMA(calcCloses, maLongWin)) : [];

    let bb = null;
    if (showBB) {
      const fullBB = calcBollinger(calcCloses, 20, 2);
      bb = {
        mid: sliceTail(fullBB.mid),
        upper: sliceTail(fullBB.upper),
        lower: sliceTail(fullBB.lower),
      };
    }

    let ichi = null;
    if (showIchimoku) {
      const fullIchi = calcIchimoku(calcPts);
      ichi = {
        tenkan: sliceTail(fullIchi.tenkan),
        kijun: sliceTail(fullIchi.kijun),
        spanA: sliceTail(fullIchi.spanA),
        spanB: sliceTail(fullIchi.spanB),
      };
    }

    // 主軸Yレンジ計算
    const allMainVals = [];
    points.forEach((p) => {
      allMainVals.push(p.close);
      if (chartStyle === "candle") {
        if (p.high != null) allMainVals.push(p.high);
        if (p.low != null) allMainVals.push(p.low);
      }
    });
    if (showMA) {
      [maShort, maMid, maLong].forEach((arr) => arr.forEach((v) => v !== null && allMainVals.push(v)));
    }
    if (bb) {
      bb.upper.forEach((v) => v !== null && allMainVals.push(v));
      bb.lower.forEach((v) => v !== null && allMainVals.push(v));
    }
    if (ichi) {
      [ichi.tenkan, ichi.kijun, ichi.spanA, ichi.spanB].forEach((arr) =>
        arr.forEach((v) => v !== null && allMainVals.push(v))
      );
    }

    let minP = Math.min(...allMainVals);
    let maxP = Math.max(...allMainVals);
    if (maxP === minP) {
      maxP += 10;
      minP = Math.max(0, minP - 10);
    }
    const marginP = (maxP - minP) * 0.07;
    minP = Math.max(0, minP - marginP);
    maxP = maxP + marginP;

    const xAt = (i) => pad.left + (i / (points.length - 1)) * plotW;
    const yMain = (val) => pad.top + ((maxP - val) / (maxP - minP)) * mainH;

    // Gradient defs
    const defs = el("defs");
    const grad = el("linearGradient", { id: "priceAreaGrad", x1: "0", y1: "0", x2: "0", y2: "1" });
    grad.appendChild(el("stop", { offset: "0%", "stop-color": lineColor, "stop-opacity": dark ? "0.26" : "0.2" }));
    grad.appendChild(el("stop", { offset: "100%", "stop-color": lineColor, "stop-opacity": "0.01" }));
    defs.appendChild(grad);
    svgEl.appendChild(defs);

    // 主軸Yグリッド＆右軸ラベル
    for (let i = 0; i <= 4; i++) {
      const val = minP + ((maxP - minP) * i) / 4;
      const y = yMain(val);
      svgEl.appendChild(
        el("line", { x1: pad.left, y1: y, x2: pad.left + plotW, y2: y, stroke: gridCol, "stroke-dasharray": "3 3" })
      );
      const lbl = el("text", { x: pad.left + plotW + 6, y: y + 3.5, fill: textCol, "font-size": 10 });
      lbl.textContent = Math.round(val).toLocaleString();
      svgEl.appendChild(lbl);
    }

    // オーバーレイ1：一目均衡表の「雲」
    if (ichi) {
      let seg = [];
      const flushCloud = (s) => {
        if (s.length < 2) return;
        const topPath = s.map((k) => `${xAt(k.i).toFixed(1)},${yMain(k.a).toFixed(1)}`);
        const botPath = [...s].reverse().map((k) => `${xAt(k.i).toFixed(1)},${yMain(k.b).toFixed(1)}`);
        const bull = s[s.length - 1].a >= s[s.length - 1].b;
        svgEl.appendChild(
          el("path", {
            d: `M ${topPath.join(" L ")} L ${botPath.join(" L ")} Z`,
            fill: bull ? "rgba(16, 185, 129, 0.16)" : "rgba(244, 63, 94, 0.15)",
          })
        );
      };
      for (let i = 0; i < points.length; i++) {
        const a = ichi.spanA[i];
        const b = ichi.spanB[i];
        if (a !== null && b !== null) {
          if (seg.length > 0 && (seg[seg.length - 1].a >= seg[seg.length - 1].b) !== (a >= b)) {
            seg.push({ i, a, b });
            flushCloud(seg);
            seg = [{ i, a, b }];
          } else {
            seg.push({ i, a, b });
          }
        } else if (seg.length) {
          flushCloud(seg);
          seg = [];
        }
      }
      flushCloud(seg);
      drawLineSeries(svgEl, ichi.tenkan, xAt, yMain, "#ec4899", 1.1, 0.85);
      drawLineSeries(svgEl, ichi.kijun, xAt, yMain, "#0284c7", 1.1, 0.85);
    }

    // オーバーレイ2：ボリンジャーバンド (±2σ)
    if (bb) {
      const validIdx = [];
      for (let i = 0; i < points.length; i++) {
        if (bb.upper[i] !== null && bb.lower[i] !== null) validIdx.push(i);
      }
      if (validIdx.length > 1) {
        const topP = validIdx.map((i) => `${xAt(i).toFixed(1)},${yMain(bb.upper[i]).toFixed(1)}`);
        const botP = [...validIdx].reverse().map((i) => `${xAt(i).toFixed(1)},${yMain(bb.lower[i]).toFixed(1)}`);
        svgEl.appendChild(
          el("path", {
            d: `M ${topP.join(" L ")} L ${botP.join(" L ")} Z`,
            fill: "rgba(59, 130, 246, 0.11)",
          })
        );
      }
      drawLineSeries(svgEl, bb.upper, xAt, yMain, "#3b82f6", 1.1, 0.75, "3 2");
      drawLineSeries(svgEl, bb.lower, xAt, yMain, "#3b82f6", 1.1, 0.75, "3 2");
      drawLineSeries(svgEl, bb.mid, xAt, yMain, "#60a5fa", 1.0, 0.65);
    }

    // 主軸プロット（ライン or ローソク足）
    if (chartStyle === "candle") {
      const candleW = Math.max(1.6, Math.min(8, (plotW / points.length) * 0.66));
      const gCandles = el("g");
      points.forEach((p, i) => {
        const o = p.open != null ? p.open : p.close;
        const c = p.close;
        const hi = p.high != null ? p.high : Math.max(o, c);
        const lo = p.low != null ? p.low : Math.min(o, c);
        const cx = xAt(i);
        const up = c >= o;
        const col = up ? "#059669" : "#e11d48";

        gCandles.appendChild(
          el("line", {
            x1: cx,
            x2: cx,
            y1: yMain(hi),
            y2: yMain(lo),
            stroke: col,
            "stroke-width": Math.max(1, candleW * 0.22),
          })
        );
        const bodyTop = yMain(Math.max(o, c));
        const bodyBot = yMain(Math.min(o, c));
        gCandles.appendChild(
          el("rect", {
            x: cx - candleW / 2,
            y: bodyTop,
            width: candleW,
            height: Math.max(1.2, bodyBot - bodyTop),
            fill: col,
            rx: 0.6,
          })
        );
      });
      svgEl.appendChild(gCandles);
    } else {
      const pathCoords = points.map((p, i) => `${xAt(i).toFixed(1)},${yMain(p.close).toFixed(1)}`);
      const areaD = `M ${xAt(0).toFixed(1)},${(pad.top + mainH).toFixed(1)} L ${pathCoords.join(" L ")} L ${xAt(points.length - 1).toFixed(1)},${(pad.top + mainH).toFixed(1)} Z`;
      svgEl.appendChild(el("path", { d: areaD, fill: "url(#priceAreaGrad)" }));
      svgEl.appendChild(
        el("path", {
          d: `M ${pathCoords.join(" L ")}`,
          fill: "none",
          stroke: lineColor,
          "stroke-width": 2.1,
          "stroke-linejoin": "round",
        })
      );
    }

    // オーバーレイ3：移動平均線 (3本)
    const legendItems = [];
    if (showMA) {
      drawLineSeries(svgEl, maShort, xAt, yMain, "#06b6d4", 1.2, 0.9);
      drawLineSeries(svgEl, maMid, xAt, yMain, "#f59e0b", 1.35, 0.9);
      drawLineSeries(svgEl, maLong, xAt, yMain, "#8b5cf6", 1.35, 0.9);
      legendItems.push(
        { label: isUltraLong ? "6M" : "MA5", color: "#06b6d4" },
        { label: isUltraLong ? "12M" : "MA25", color: "#f59e0b" },
        { label: isUltraLong ? "36M" : "MA75", color: "#8b5cf6" }
      );
    }
    if (showBB) legendItems.push({ label: "BB±2σ", color: "#3b82f6" });
    if (showIchimoku) legendItems.push({ label: "一目雲", color: "#ec4899" });

    if (legendItems.length) {
      const leg = el("g", { transform: `translate(${pad.left + 4}, 11)` });
      let lx = 0;
      legendItems.forEach((it) => {
        leg.appendChild(el("rect", { x: lx, y: -6, width: 9, height: 3, fill: it.color, rx: 1 }));
        const t = el("text", { x: lx + 12, y: -1, fill: textCol, "font-size": 9.8, "font-weight": "700" });
        t.textContent = it.label;
        leg.appendChild(t);
        lx += it.label.length * 7 + 22;
      });
      svgEl.appendChild(leg);
    }

    /* ---------------- 第2軸サブチャート描画 ---------------- */
    // 区切り線
    svgEl.appendChild(
      el("line", { x1: pad.left, y1: subTop - 6, x2: pad.left + plotW, y2: subTop - 6, stroke: sepCol, "stroke-width": 1 })
    );

    let subHeaderText = "";
    let getSubHoverText = () => "";

    const drawSubAxisTicks = (ticks, yFn, fmtFn) => {
      ticks.forEach((tv) => {
        const y = yFn(tv);
        svgEl.appendChild(
          el("line", { x1: pad.left, y1: y, x2: pad.left + plotW, y2: y, stroke: gridCol, "stroke-dasharray": "2 3" })
        );
        const lbl = el("text", { x: pad.left + plotW + 6, y: y + 3.2, fill: textCol, "font-size": 9.3 });
        lbl.textContent = fmtFn(tv);
        svgEl.appendChild(lbl);
      });
    };

    const lastNonNull = (arr) => {
      for (let i = arr.length - 1; i >= 0; i--) {
        if (arr[i] !== null && arr[i] !== undefined) return arr[i];
      }
      return null;
    };

    if (secondaryAxis === "volume") {
      const vols = points.map((p) => p.volume || 0);
      const maxVol = Math.max(1, ...vols);
      const volMA = sliceTail(calcSMA(calcPts.map((p) => p.volume || 0), 5));
      const ySub = (v) => subTop + ((maxVol - v) / maxVol) * subH;
      drawSubAxisTicks([0, maxVol / 2, maxVol], ySub, fmtCompactShares);

      const barW = Math.max(1.2, Math.min(7, (plotW / points.length) * 0.7));
      points.forEach((p, i) => {
        const v = vols[i];
        const bh = (v / maxVol) * subH;
        const upBar = i === 0 || p.close >= points[i - 1].close;
        svgEl.appendChild(
          el("rect", {
            x: xAt(i) - barW / 2,
            y: subTop + subH - bh,
            width: barW,
            height: Math.max(1, bh),
            fill: upBar ? "rgba(16,185,129,0.58)" : "rgba(244,63,94,0.55)",
            rx: 1,
          })
        );
      });
      drawLineSeries(svgEl, volMA, xAt, ySub, "#f59e0b", 1.2, 0.85);
      subHeaderText = `第2軸: 出来高 (最新 ${fmtCompactShares(vols[vols.length - 1])}株)`;
      getSubHoverText = (i) => `出来高 ${(vols[i] || 0).toLocaleString()}株`;
    } else if (secondaryAxis === "turnover") {
      const turns = points.map((p) => (p.close || 0) * (p.volume || 0));
      const maxT = Math.max(1, ...turns);
      const ySub = (v) => subTop + ((maxT - v) / maxT) * subH;
      drawSubAxisTicks([0, maxT / 2, maxT], ySub, fmtCompactOku);

      const barW = Math.max(1.2, Math.min(7, (plotW / points.length) * 0.7));
      points.forEach((p, i) => {
        const bh = (turns[i] / maxT) * subH;
        svgEl.appendChild(
          el("rect", {
            x: xAt(i) - barW / 2,
            y: subTop + subH - bh,
            width: barW,
            height: Math.max(1, bh),
            fill: "rgba(59, 130, 246, 0.62)",
            rx: 1,
          })
        );
      });
      subHeaderText = `第2軸: 概算売買代金 (最新 ${fmtCompactOku(turns[turns.length - 1])}円)`;
      getSubHoverText = (i) => `売買代金 ${fmtCompactOku(turns[i])}円`;
    } else if (secondaryAxis === "rsi") {
      const rsi = sliceTail(calcRSI(calcCloses, 14));
      const ySub = (v) => subTop + ((100 - v) / 100) * subH;
      // 30-70帯
      svgEl.appendChild(
        el("rect", {
          x: pad.left,
          y: ySub(70),
          width: plotW,
          height: ySub(30) - ySub(70),
          fill: dark ? "rgba(148,163,184,0.08)" : "rgba(37,99,235,0.05)",
        })
      );
      drawSubAxisTicks([30, 50, 70], ySub, (v) => `${v}%`);
      svgEl.appendChild(el("line", { x1: pad.left, y1: ySub(70), x2: pad.left + plotW, y2: ySub(70), stroke: "#e11d48", "stroke-dasharray": "3 3", opacity: 0.65 }));
      svgEl.appendChild(el("line", { x1: pad.left, y1: ySub(30), x2: pad.left + plotW, y2: ySub(30), stroke: "#059669", "stroke-dasharray": "3 3", opacity: 0.65 }));
      drawLineSeries(svgEl, rsi, xAt, ySub, "#7c3aed", 1.8, 0.95);
      const lastR = lastNonNull(rsi);
      subHeaderText = `第2軸: RSI(14)  最新 ${lastR !== null ? lastR.toFixed(1) + "%" : "—"} (70%買われすぎ / 30%売られすぎ)`;
      getSubHoverText = (i) => `RSI(14) ${rsi[i] !== null ? rsi[i].toFixed(1) + "%" : "—"}`;
    } else if (secondaryAxis === "macd") {
      const fullMacd = calcMACD(calcCloses, 12, 26, 9);
      const macd = sliceTail(fullMacd.macd);
      const signal = sliceTail(fullMacd.signal);
      const hist = sliceTail(fullMacd.hist);
      const allM = [...macd, ...signal, ...hist].filter((v) => v !== null);
      const maxAbs = Math.max(1, ...allM.map((v) => Math.abs(v))) * 1.12;
      const ySub = (v) => subTop + ((maxAbs - v) / (maxAbs * 2)) * subH;
      drawSubAxisTicks([-maxAbs * 0.75, 0, maxAbs * 0.75], ySub, (v) => v.toFixed(0));
      svgEl.appendChild(el("line", { x1: pad.left, y1: ySub(0), x2: pad.left + plotW, y2: ySub(0), stroke: sepCol }));

      const barW = Math.max(1.2, Math.min(6, (plotW / points.length) * 0.6));
      const zeroY = ySub(0);
      hist.forEach((hVal, i) => {
        if (hVal === null) return;
        const yv = ySub(hVal);
        svgEl.appendChild(
          el("rect", {
            x: xAt(i) - barW / 2,
            y: hVal >= 0 ? yv : zeroY,
            width: barW,
            height: Math.max(1, Math.abs(yv - zeroY)),
            fill: hVal >= 0 ? "rgba(16,185,129,0.55)" : "rgba(244,63,94,0.55)",
          })
        );
      });
      drawLineSeries(svgEl, macd, xAt, ySub, "#2563eb", 1.6, 0.95);
      drawLineSeries(svgEl, signal, xAt, ySub, "#f59e0b", 1.4, 0.9);
      const lm = lastNonNull(macd);
      const ls = lastNonNull(signal);
      subHeaderText = `第2軸: MACD(12,26,9)  MACD ${lm !== null ? lm.toFixed(1) : "—"} / Signal ${ls !== null ? ls.toFixed(1) : "—"}`;
      getSubHoverText = (i) =>
        `MACD ${macd[i] !== null ? macd[i].toFixed(1) : "—"} / Sig ${signal[i] !== null ? signal[i].toFixed(1) : "—"}`;
    } else if (secondaryAxis === "stoch") {
      const fullStoch = calcStochastics(calcPts, 9, 3);
      const kLine = sliceTail(fullStoch.kLine);
      const dLine = sliceTail(fullStoch.dLine);
      const ySub = (v) => subTop + ((100 - v) / 100) * subH;
      drawSubAxisTicks([20, 50, 80], ySub, (v) => `${v}%`);
      svgEl.appendChild(el("line", { x1: pad.left, y1: ySub(80), x2: pad.left + plotW, y2: ySub(80), stroke: "#e11d48", "stroke-dasharray": "3 3", opacity: 0.65 }));
      svgEl.appendChild(el("line", { x1: pad.left, y1: ySub(20), x2: pad.left + plotW, y2: ySub(20), stroke: "#059669", "stroke-dasharray": "3 3", opacity: 0.65 }));
      drawLineSeries(svgEl, kLine, xAt, ySub, "#2563eb", 1.6, 0.95);
      drawLineSeries(svgEl, dLine, xAt, ySub, "#f59e0b", 1.4, 0.9);
      const lk = lastNonNull(kLine);
      const ld = lastNonNull(dLine);
      subHeaderText = `第2軸: ストキャスティクス(9,3)  %K ${lk !== null ? lk.toFixed(1) : "—"} / %D ${ld !== null ? ld.toFixed(1) : "—"}`;
      getSubHoverText = (i) =>
        `%K ${kLine[i] !== null ? kLine[i].toFixed(1) + "%" : "—"} / %D ${dLine[i] !== null ? dLine[i].toFixed(1) + "%" : "—"}`;
    } else if (secondaryAxis === "deviation") {
      const devPeriod = isUltraLong ? 12 : 25;
      const dev = sliceTail(calcDeviation(calcCloses, devPeriod));
      const vals = dev.filter((v) => v !== null);
      const maxAbs = Math.max(5, ...vals.map((v) => Math.abs(v))) * 1.15;
      const ySub = (v) => subTop + ((maxAbs - v) / (maxAbs * 2)) * subH;
      drawSubAxisTicks([-maxAbs * 0.7, 0, maxAbs * 0.7], ySub, (v) => `${v >= 0 ? "+" : ""}${v.toFixed(0)}%`);
      svgEl.appendChild(el("line", { x1: pad.left, y1: ySub(0), x2: pad.left + plotW, y2: ySub(0), stroke: sepCol }));
      drawLineSeries(svgEl, dev, xAt, ySub, "#0891b2", 1.7, 0.95);
      const ld = lastNonNull(dev);
      subHeaderText = `第2軸: ${devPeriod}本移動平均乖離率  最新 ${ld !== null ? (ld >= 0 ? "+" : "") + ld.toFixed(1) + "%" : "—"}`;
      getSubHoverText = (i) =>
        `乖離率 ${dev[i] !== null ? (dev[i] >= 0 ? "+" : "") + dev[i].toFixed(2) + "%" : "—"}`;
    } else if (secondaryAxis === "psych") {
      const psy = sliceTail(calcPsychological(calcCloses, 12));
      const ySub = (v) => subTop + ((100 - v) / 100) * subH;
      drawSubAxisTicks([25, 50, 75], ySub, (v) => `${v}%`);
      svgEl.appendChild(el("line", { x1: pad.left, y1: ySub(75), x2: pad.left + plotW, y2: ySub(75), stroke: "#e11d48", "stroke-dasharray": "3 3", opacity: 0.65 }));
      svgEl.appendChild(el("line", { x1: pad.left, y1: ySub(25), x2: pad.left + plotW, y2: ySub(25), stroke: "#059669", "stroke-dasharray": "3 3", opacity: 0.65 }));
      drawLineSeries(svgEl, psy, xAt, ySub, "#db2777", 1.7, 0.95);
      const lp = lastNonNull(psy);
      subHeaderText = `第2軸: サイコロジカル(12)  最新 ${lp !== null ? lp.toFixed(1) + "%" : "—"} (75%過熱 / 25%底値圏)`;
      getSubHoverText = (i) => `サイコロ ${psy[i] !== null ? psy[i].toFixed(1) + "%" : "—"}`;
    } else if (secondaryAxis === "returnPct") {
      const base = closes[0] || 1;
      const rets = closes.map((c) => ((c - base) / base) * 100);
      let minR = Math.min(0, ...rets);
      let maxR = Math.max(0, ...rets);
      if (maxR === minR) {
        maxR += 5;
        minR -= 5;
      }
      const padR = (maxR - minR) * 0.1;
      minR -= padR;
      maxR += padR;
      const ySub = (v) => subTop + ((maxR - v) / (maxR - minR)) * subH;
      drawSubAxisTicks([minR, 0, maxR], ySub, (v) => `${v >= 0 ? "+" : ""}${v.toFixed(0)}%`);
      svgEl.appendChild(el("line", { x1: pad.left, y1: ySub(0), x2: pad.left + plotW, y2: ySub(0), stroke: sepCol }));
      drawLineSeries(svgEl, rets, xAt, ySub, rets[rets.length - 1] >= 0 ? "#059669" : "#e11d48", 1.8, 0.95);
      const lastRet = rets[rets.length - 1];
      subHeaderText = `第2軸: 期間騰落率 (始点=0%)  現在 ${lastRet >= 0 ? "+" : ""}${lastRet.toFixed(1)}%`;
      getSubHoverText = (i) => `期間騰落率 ${rets[i] >= 0 ? "+" : ""}${rets[i].toFixed(1)}%`;
    } else if (secondaryAxis === "marketCap") {
      const m = companyData?.metrics || {};
      const q = companyData?.quote || {};
      let shares = m.shares_outstanding;
      if (!shares && m.market_cap && q.price && q.price > 0) {
        shares = m.market_cap / q.price;
      }
      if (!shares && m.market_cap && closes[closes.length - 1] > 0) {
        shares = m.market_cap / closes[closes.length - 1];
      }
      if (shares && shares > 0) {
        const mcaps = closes.map((c) => c * shares);
        let minM = Math.min(...mcaps);
        let maxM = Math.max(...mcaps);
        if (maxM === minM) {
          maxM *= 1.1;
          minM *= 0.9;
        }
        const padM = (maxM - minM) * 0.1;
        minM = Math.max(0, minM - padM);
        maxM += padM;
        const ySub = (v) => subTop + ((maxM - v) / (maxM - minM)) * subH;
        drawSubAxisTicks([minM, (minM + maxM) / 2, maxM], ySub, fmtCompactOku);

        const coords = mcaps.map((v, i) => `${xAt(i).toFixed(1)},${ySub(v).toFixed(1)}`);
        const areaD = `M ${xAt(0).toFixed(1)},${(subTop + subH).toFixed(1)} L ${coords.join(" L ")} L ${xAt(mcaps.length - 1).toFixed(1)},${(subTop + subH).toFixed(1)} Z`;
        svgEl.appendChild(el("path", { d: areaD, fill: "rgba(124, 58, 237, 0.14)" }));
        drawLineSeries(svgEl, mcaps, xAt, ySub, "#7c3aed", 1.9, 0.95);

        const latestMcap = mcaps[mcaps.length - 1];
        subHeaderText = `第2軸: 時価総額推移 (折れ線)  最新 ${fmtCompactOku(latestMcap)}円`;
        getSubHoverText = (i) => `時価総額 ${fmtCompactOku(mcaps[i])}円`;
      } else {
        subHeaderText = "第2軸: 時価総額データがありません";
      }
    } else if (secondaryAxis === "dividend") {
      // 年次1株配当額（棒グラフ）— 第1軸の時間軸(xAt)に厳密同期
      const divMap = new Map();
      (companyData?.annual_dividends || []).forEach((d) => {
        const v = Number(d.dividend);
        if (!Number.isNaN(v) && v >= 0) divMap.set(String(d.year), v);
      });
      if (!divMap.size && companyData?.metrics?.dividend_rate != null) {
        const lastYr = points[points.length - 1].date.slice(0, 4);
        divMap.set(lastYr, Number(companyData.metrics.dividend_rate));
      }

      // 第1軸(points)の連続する年グループ [startIdx, endIdx] を抽出
      const yearGroups = [];
      points.forEach((p, i) => {
        const yr = p.date.slice(0, 4);
        const lastG = yearGroups[yearGroups.length - 1];
        if (lastG && lastG.year === yr) {
          lastG.endIdx = i;
        } else {
          yearGroups.push({ year: yr, startIdx: i, endIdx: i, val: divMap.has(yr) ? divMap.get(yr) : null });
        }
      });

      // 各ポイントのホバー用配列
      const divPerPoint = points.map((p) => {
        const yr = p.date.slice(0, 4);
        return divMap.has(yr) ? divMap.get(yr) : null;
      });
      const visibleGroups = yearGroups.filter((g) => g.val !== null);

      if (visibleGroups.length) {
        const maxD = Math.max(1, ...visibleGroups.map((g) => g.val)) * 1.18;
        const ySub = (v) => subTop + ((maxD - v) / maxD) * subH;
        drawSubAxisTicks([0, maxD / 2, maxD], ySub, (v) => `¥${Math.round(v)}`);

        const baseY = subTop + subH;
        visibleGroups.forEach((g) => {
          const x1 = xAt(g.startIdx);
          const x2 = xAt(g.endIdx);
          const spanW = Math.max(4, x2 - x1);
          const barW = visibleGroups.length <= 2 ? Math.max(12, spanW * 0.88) : Math.max(3, spanW * 0.76);
          const cx = (x1 + x2) / 2;
          const yTop = ySub(g.val);
          const bh = Math.max(2, baseY - yTop);
          svgEl.appendChild(
            el("rect", {
              x: cx - barW / 2,
              y: yTop,
              width: barW,
              height: bh,
              fill: "#059669",
              opacity: 0.72,
              rx: 2,
            })
          );
          if (barW >= 20) {
            const vLbl = el("text", {
              x: cx,
              y: Math.max(subTop + 9, yTop - 3),
              "text-anchor": "middle",
              fill: textCol,
              "font-size": 8.6,
              "font-weight": "700",
            });
            vLbl.textContent = `¥${g.val >= 100 ? Math.round(g.val) : g.val.toFixed(1)}`;
            svgEl.appendChild(vLbl);
          }
        });
        const latest = visibleGroups[visibleGroups.length - 1];
        subHeaderText = `第2軸: 年間配当額 (棒・横軸同期)  最新(${latest.year}年) ¥${latest.val.toFixed(1)}`;
        getSubHoverText = (i) => {
          const v = divPerPoint[i];
          const yr = points[i].date.slice(0, 4);
          return v !== null ? `年間配当額(${yr}年) ¥${v.toFixed(1)}` : "年間配当額 データなし";
        };
      } else {
        subHeaderText = "第2軸: 表示期間内の配当額データがありません";
      }
    } else if (secondaryAxis === "payout") {
      // 配当性向（棒グラフ）— 第1軸の時間軸(xAt)に決算期区間を厳密同期
      const fyList = (companyData?.shikiho?.financial_history || [])
        .filter((f) => f.payout_ratio != null && !Number.isNaN(f.payout_ratio) && /^\d{4}\/\d{2}$/.test(f.period))
        .map((f) => {
          const [y, m] = f.period.split("/").map(Number);
          const endYm = `${y}-${String(m).padStart(2, "0")}`;
          const startYm = `${y - 1}-${String(m).padStart(2, "0")}`;
          return { period: f.period, startYm, endYm, val: Number(f.payout_ratio) };
        })
        .sort((a, b) => a.endYm.localeCompare(b.endYm));

      // 各ポイントに該当決算期を割り当て（直近決算期以降は最新決算期を適用）
      const mapPointToFy = (dateStr) => {
        const ym = dateStr.slice(0, 7);
        for (const fy of fyList) {
          if (ym > fy.startYm && ym <= fy.endYm) return fy;
        }
        // 最新決算期末より新しい日付には直近決算期を適用（最大1年先まで）
        if (fyList.length) {
          const latest = fyList[fyList.length - 1];
          const [ly, lm] = latest.period.split("/").map(Number);
          const nextYm = `${ly + 1}-${String(lm).padStart(2, "0")}`;
          if (ym > latest.endYm && ym <= nextYm) return latest;
        }
        return null;
      };

      const fyGroups = [];
      const payoutPerPoint = [];
      points.forEach((p, i) => {
        const fy = mapPointToFy(p.date);
        payoutPerPoint.push(fy);
        if (!fy) return;
        const lastG = fyGroups[fyGroups.length - 1];
        if (lastG && lastG.period === fy.period) {
          lastG.endIdx = i;
        } else {
          fyGroups.push({ period: fy.period, startIdx: i, endIdx: i, val: fy.val });
        }
      });

      if (fyGroups.length) {
        const maxP = Math.max(60, ...fyGroups.map((g) => g.val)) * 1.15;
        const ySub = (v) => subTop + ((maxP - v) / maxP) * subH;
        drawSubAxisTicks([0, 30, Math.round(maxP)], ySub, (v) => `${Math.round(v)}%`);
        if (30 < maxP) {
          svgEl.appendChild(
            el("line", { x1: pad.left, y1: ySub(30), x2: pad.left + plotW, y2: ySub(30), stroke: "#f59e0b", "stroke-dasharray": "3 3", opacity: 0.7 })
          );
        }

        const baseY = subTop + subH;
        fyGroups.forEach((g) => {
          const x1 = xAt(g.startIdx);
          const x2 = xAt(g.endIdx);
          const spanW = Math.max(6, x2 - x1);
          const barW = fyGroups.length <= 2 ? Math.max(12, spanW * 0.88) : Math.max(5, spanW * 0.76);
          const cx = (x1 + x2) / 2;
          const clamped = Math.max(0, g.val);
          const yTop = ySub(clamped);
          const bh = Math.max(2, baseY - yTop);
          svgEl.appendChild(
            el("rect", {
              x: cx - barW / 2,
              y: yTop,
              width: barW,
              height: bh,
              fill: clamped > 80 ? "#f59e0b" : "#0891b2",
              opacity: 0.76,
              rx: 2,
            })
          );
          if (barW >= 24) {
            const vLbl = el("text", {
              x: cx,
              y: Math.max(subTop + 9, yTop - 3),
              "text-anchor": "middle",
              fill: textCol,
              "font-size": 8.6,
              "font-weight": "700",
            });
            vLbl.textContent = `${g.val.toFixed(1)}%`;
            svgEl.appendChild(vLbl);
          }
        });
        const latest = fyGroups[fyGroups.length - 1];
        subHeaderText = `第2軸: 配当性向 (棒・横軸同期)  最新(${latest.period}期) ${latest.val.toFixed(1)}%`;
        getSubHoverText = (i) => {
          const fy = payoutPerPoint[i];
          return fy ? `配当性向(${fy.period}期) ${fy.val.toFixed(1)}%` : "配当性向 該当決算データなし";
        };
      } else {
        subHeaderText = "第2軸: 表示期間内の配当性向データがありません";
      }
    } else if (secondaryAxis === "eps") {
      // EPS（折れ線グラフ）— 第1軸の時間軸(xAt)に決算期区間を厳密同期
      const fyList = (companyData?.shikiho?.financial_history || [])
        .filter((f) => f.eps != null && !Number.isNaN(f.eps) && /^\d{4}\/\d{2}$/.test(f.period))
        .map((f) => {
          const [y, m] = f.period.split("/").map(Number);
          const endYm = `${y}-${String(m).padStart(2, "0")}`;
          const startYm = `${y - 1}-${String(m).padStart(2, "0")}`;
          return { period: f.period, startYm, endYm, val: Number(f.eps) };
        })
        .sort((a, b) => a.endYm.localeCompare(b.endYm));

      const mapPointToEps = (dateStr) => {
        const ym = dateStr.slice(0, 7);
        for (const fy of fyList) {
          if (ym > fy.startYm && ym <= fy.endYm) return fy;
        }
        if (fyList.length) {
          const latest = fyList[fyList.length - 1];
          const [ly, lm] = latest.period.split("/").map(Number);
          const nextYm = `${ly + 1}-${String(lm).padStart(2, "0")}`;
          if (ym > latest.endYm && ym <= nextYm) return latest;
        }
        return null;
      };

      const epsPerPoint = points.map((p) => mapPointToEps(p.date));
      const epsSeries = epsPerPoint.map((fy) => (fy ? fy.val : null));
      const validVals = epsSeries.filter((v) => v !== null);

      // 各決算期の中心位置（丸点・値ラベル用）
      const fyNodes = [];
      epsPerPoint.forEach((fy, i) => {
        if (!fy) return;
        const lastN = fyNodes[fyNodes.length - 1];
        if (lastN && lastN.period === fy.period) {
          lastN.endIdx = i;
        } else {
          fyNodes.push({ period: fy.period, startIdx: i, endIdx: i, val: fy.val });
        }
      });

      if (validVals.length) {
        let minE = Math.min(0, ...validVals);
        let maxE = Math.max(1, ...validVals);
        const padE = (maxE - minE) * 0.16 || 10;
        maxE += padE;
        if (minE < 0) minE -= padE * 0.5;
        const ySub = (v) => subTop + ((maxE - v) / (maxE - minE)) * subH;
        drawSubAxisTicks([minE, (minE + maxE) / 2, maxE], ySub, (v) => `¥${Math.round(v)}`);
        if (minE < 0 && maxE > 0) {
          svgEl.appendChild(el("line", { x1: pad.left, y1: ySub(0), x2: pad.left + plotW, y2: ySub(0), stroke: sepCol }));
        }

        // 第1軸の各日付座標(xAt)に完全一致した折れ線を描画
        drawLineSeries(svgEl, epsSeries, xAt, ySub, "#2563eb", 2.1, 0.95);

        fyNodes.forEach((node) => {
          const cx = (xAt(node.startIdx) + xAt(node.endIdx)) / 2;
          const cy = ySub(node.val);
          svgEl.appendChild(
            el("circle", {
              cx,
              cy,
              r: 3.8,
              fill: node.val >= 0 ? "#2563eb" : "#e11d48",
              stroke: dark ? "#0f172a" : "#ffffff",
              "stroke-width": 1.6,
            })
          );
          if (xAt(node.endIdx) - xAt(node.startIdx) >= 24 || fyNodes.length <= 4) {
            const vLbl = el("text", {
              x: cx,
              y: Math.max(subTop + 9, cy - 6),
              "text-anchor": "middle",
              fill: textCol,
              "font-size": 8.6,
              "font-weight": "700",
            });
            vLbl.textContent = `¥${Math.round(node.val).toLocaleString()}`;
            svgEl.appendChild(vLbl);
          }
        });

        const latest = fyNodes[fyNodes.length - 1];
        subHeaderText = `第2軸: EPS 1株当たり純利益 (折れ線・横軸同期)  最新(${latest.period}期) ¥${latest.val.toFixed(1)}`;
        getSubHoverText = (i) => {
          const fy = epsPerPoint[i];
          return fy ? `EPS(${fy.period}期) ¥${fy.val.toFixed(1)}` : "EPS 該当決算データなし";
        };
      } else {
        subHeaderText = "第2軸: 表示期間内のEPS推移データがありません";
      }
    }

    // 第2軸パネル見出し
    const subTitle = el("text", {
      x: pad.left + 4,
      y: subTop - 9,
      fill: textCol,
      "font-size": 9.8,
      "font-weight": "700",
    });
    subTitle.textContent = subHeaderText;
    svgEl.appendChild(subTitle);

    // X軸ラベル（最下部）
    const xTickCount = W < 420 ? 4 : isUltraLong ? 6 : 5;
    for (let i = 0; i < xTickCount; i++) {
      const idx = Math.round((i / (xTickCount - 1)) * (points.length - 1));
      const x = xAt(idx);
      const lbl = el("text", {
        x,
        y: H - 5,
        "text-anchor": i === 0 ? "start" : i === xTickCount - 1 ? "end" : "middle",
        fill: textCol,
        "font-size": 9.8,
      });
      const dt = points[idx].date;
      lbl.textContent = isUltraLong ? dt.slice(0, 4) : isLong ? dt.slice(0, 7) : dt.slice(2);
      svgEl.appendChild(lbl);
    }

    // インタラクティブ・クロスヘア（主軸＋第2軸連動）
    const hoverG = el("g", { style: "display:none; pointer-events:none;" });
    const vLine = el("line", {
      y1: pad.top,
      y2: subTop + subH,
      stroke: textCol,
      "stroke-width": 1,
      "stroke-dasharray": "3 3",
    });
    const dot = el("circle", {
      r: 4.2,
      fill: lineColor,
      stroke: dark ? "#0f172a" : "#ffffff",
      "stroke-width": 2,
    });
    hoverG.appendChild(vLine);
    hoverG.appendChild(dot);
    svgEl.appendChild(hoverG);

    const overlay = el("rect", {
      x: pad.left,
      y: pad.top,
      width: plotW,
      height: subTop + subH - pad.top,
      fill: "transparent",
      style: "cursor: crosshair;",
    });

    const handlePointer = (clientX) => {
      const box = svgEl.getBoundingClientRect();
      const relX = ((clientX - box.left) / box.width) * W;
      const ratio = Math.max(0, Math.min(1, (relX - pad.left) / plotW));
      const idx = Math.round(ratio * (points.length - 1));
      const p = points[idx];
      const cx = xAt(idx);
      const cy = yMain(p.close);
      vLine.setAttribute("x1", cx);
      vLine.setAttribute("x2", cx);
      dot.setAttribute("cx", cx);
      dot.setAttribute("cy", cy);
      hoverG.style.display = "";
      const subTxt = getSubHoverText(idx);
      onHover(
        `${p.date}  終 ${fmtYen(p.close)}  高 ${fmtYen(p.high)}  安 ${fmtYen(p.low)}${subTxt ? `  ｜  ${subTxt}` : ""}`
      );
    };

    overlay.addEventListener("mousemove", (e) => handlePointer(e.clientX));
    overlay.addEventListener("mouseleave", () => {
      hoverG.style.display = "none";
      onHover(null);
    });
    overlay.addEventListener(
      "touchmove",
      (e) => {
        if (e.touches.length === 1) handlePointer(e.touches[0].clientX);
      },
      { passive: true }
    );
    overlay.addEventListener("touchend", () => {
      hoverG.style.display = "none";
      onHover(null);
    });

    svgEl.appendChild(overlay);
  }

  /**
   * 業績推移複合チャート（売上高・営業利益バー + 営業利益率折れ線）
   */
  function renderFinancialChart(svgEl, history) {
    svgEl.innerHTML = "";
    const dark = isDark();
    const textCol = dark ? "#94a3b8" : "#64748b";
    const gridCol = dark ? "#1e293b" : "#e2e8f0";

    const rect = svgEl.getBoundingClientRect();
    const W = Math.max(300, Math.round(rect.width || 520));
    const H = Math.max(190, Math.round(rect.height || 215));
    svgEl.setAttribute("viewBox", `0 0 ${W} ${H}`);

    if (!history || history.length === 0) {
      const msg = el("text", {
        x: W / 2,
        y: H / 2,
        "text-anchor": "middle",
        fill: textCol,
        "font-size": 12.5,
      });
      msg.textContent = "本決算の業績推移データがありません";
      svgEl.appendChild(msg);
      return;
    }

    const pad = { top: 26, right: 44, bottom: 26, left: 52 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    // Legend
    const leg = el("g", { transform: `translate(${pad.left}, 12)` });
    const legItems = [
      { label: "売上高", color: "#3b82f6", x: 0 },
      { label: "営業利益", color: "#10b981", x: 64 },
      { label: "営業利益率(%)", color: "#f59e0b", x: 142, line: true },
    ];
    legItems.forEach((it) => {
      if (it.line) {
        leg.appendChild(el("line", { x1: it.x, y1: -3, x2: it.x + 12, y2: -3, stroke: it.color, "stroke-width": 2.4 }));
      } else {
        leg.appendChild(el("rect", { x: it.x, y: -8, width: 10, height: 10, rx: 2, fill: it.color }));
      }
      const txt = el("text", { x: it.x + 15, y: 1, fill: textCol, "font-size": 10.5, "font-weight": "600" });
      txt.textContent = it.label;
      leg.appendChild(txt);
    });
    svgEl.appendChild(leg);

    const revVals = history.map((d) => d.revenue || 0);
    const opVals = history.map((d) => d.operating_income || 0);
    const maxAmt = Math.max(1, ...revVals, ...opVals) * 1.12;
    const minAmt = Math.min(0, ...opVals);

    const marginVals = history.map((d) => d.operating_margin).filter((v) => v !== null && v !== undefined);
    const maxMargin = Math.max(15, ...(marginVals.length ? marginVals : [15])) * 1.15;
    const minMargin = Math.min(0, ...(marginVals.length ? marginVals : [0]));

    const yAmt = (v) => pad.top + ((maxAmt - v) / (maxAmt - minAmt)) * plotH;
    const yMargin = (v) => pad.top + ((maxMargin - v) / (maxMargin - minMargin)) * plotH;

    for (let i = 0; i <= 3; i++) {
      const val = minAmt + ((maxAmt - minAmt) * i) / 3;
      const y = yAmt(val);
      svgEl.appendChild(
        el("line", { x1: pad.left, y1: y, x2: pad.left + plotW, y2: y, stroke: gridCol, "stroke-dasharray": "3 3" })
      );
      const lbl = el("text", {
        x: pad.left - 6,
        y: y + 3.5,
        "text-anchor": "end",
        fill: textCol,
        "font-size": 9.8,
      });
      lbl.textContent = fmtCompactOku(val);
      svgEl.appendChild(lbl);

      const mVal = minMargin + ((maxMargin - minMargin) * i) / 3;
      const mLbl = el("text", {
        x: pad.left + plotW + 6,
        y: y + 3.5,
        fill: "#d97706",
        "font-size": 9.8,
      });
      mLbl.textContent = `${mVal.toFixed(0)}%`;
      svgEl.appendChild(mLbl);
    }

    const groupW = plotW / history.length;
    const barW = Math.min(26, Math.max(10, groupW * 0.28));
    const zeroY = yAmt(0);
    const marginPoints = [];

    history.forEach((d, idx) => {
      const cx = pad.left + groupW * idx + groupW / 2;

      if (d.revenue !== null && d.revenue !== undefined) {
        const yTop = yAmt(Math.max(0, d.revenue));
        const h = Math.max(2, Math.abs(zeroY - yTop));
        svgEl.appendChild(el("rect", { x: cx - barW - 2, y: yTop, width: barW, height: h, fill: "#3b82f6", rx: 3 }));
      }

      if (d.operating_income !== null && d.operating_income !== undefined) {
        const isPos = d.operating_income >= 0;
        const yVal = yAmt(d.operating_income);
        const yTop = isPos ? yVal : zeroY;
        const h = Math.max(2, Math.abs(yVal - zeroY));
        svgEl.appendChild(
          el("rect", { x: cx + 2, y: yTop, width: barW, height: h, fill: isPos ? "#10b981" : "#f43f5e", rx: 3 })
        );
      }

      if (d.operating_margin !== null && d.operating_margin !== undefined) {
        marginPoints.push({ x: cx, y: yMargin(d.operating_margin), val: d.operating_margin });
      }

      const xLbl = el("text", {
        x: cx,
        y: H - 6,
        "text-anchor": "middle",
        fill: textCol,
        "font-size": 10.5,
        "font-weight": "600",
      });
      xLbl.textContent = d.period;
      svgEl.appendChild(xLbl);
    });

    if (marginPoints.length >= 2) {
      const pathD = marginPoints
        .map((pt, i) => `${i === 0 ? "M" : "L"} ${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
        .join(" ");
      svgEl.appendChild(
        el("path", { d: pathD, fill: "none", stroke: "#f59e0b", "stroke-width": 2.3, "stroke-linejoin": "round" })
      );
    }

    marginPoints.forEach((pt) => {
      svgEl.appendChild(
        el("circle", {
          cx: pt.x,
          cy: pt.y,
          r: 3.8,
          fill: "#f59e0b",
          stroke: dark ? "#0f172a" : "#ffffff",
          "stroke-width": 1.6,
        })
      );
    });
  }

  global.StockCharts = {
    renderPriceChart,
    renderFinancialChart,
  };
})(window);
