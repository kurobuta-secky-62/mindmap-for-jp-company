/**
 * 株価チャート & 業績推移チャート (純粋SVG・レスポンシブ・PC/スマホタッチ対応)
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
    return `${sign}${Math.round(abs).toLocaleString()}`;
  }

  /**
   * 株価推移チャート（ライン＋グラデーションエリア＋MA25/75＋出来高＋クロスヘア）
   */
  function renderPriceChart(svgEl, points, options = {}) {
    svgEl.innerHTML = "";
    const dark = isDark();
    const textCol = dark ? "#94a3b8" : "#64748b";
    const gridCol = dark ? "#1e293b" : "#e2e8f0";
    const showMA = options.showMA !== false;
    const period = options.period || "1y";
    const isUltraLong = period === "50y";
    const isLong = period === "3y" || period === "5y" || isUltraLong;
    const onHover = options.onHover || (() => {});

    const rect = svgEl.getBoundingClientRect();
    const W = Math.max(320, Math.round(rect.width || 640));
    const H = Math.max(210, Math.round(rect.height || 260));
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

    const pad = { top: 14, right: 58, bottom: 26, left: 10 };
    const plotW = W - pad.left - pad.right;
    const priceH = (H - pad.top - pad.bottom) * 0.76;
    const volTop = pad.top + priceH + 8;
    const volH = (H - pad.top - pad.bottom) * 0.2;

    const closes = points.map((p) => p.close);
    const isUp = closes[closes.length - 1] >= closes[0];
    const lineColor = isUp ? "#059669" : "#e11d48";

    // 月足（50Y）のときは12ヶ月線・36ヶ月線、それ以外は25・75本移動平均線
    const shortWin = isUltraLong ? 12 : 25;
    const longWin = isUltraLong ? 36 : 75;
    const shortLabel = isUltraLong ? "12ヶ月線" : "MA25";
    const longLabel = isUltraLong ? "36ヶ月線" : "MA75";

    const ma25 = showMA ? calcSMA(closes, shortWin) : [];
    const ma75 = showMA ? calcSMA(closes, longWin) : [];

    const allPriceVals = [...closes];
    if (showMA) {
      ma25.forEach((v) => v !== null && allPriceVals.push(v));
      ma75.forEach((v) => v !== null && allPriceVals.push(v));
    }

    let minP = Math.min(...allPriceVals);
    let maxP = Math.max(...allPriceVals);
    if (maxP === minP) {
      maxP += 10;
      minP = Math.max(0, minP - 10);
    }
    const marginP = (maxP - minP) * 0.08;
    minP = Math.max(0, minP - marginP);
    maxP = maxP + marginP;

    const maxVol = Math.max(1, ...points.map((p) => p.volume || 0));

    const xAt = (i) => pad.left + (i / (points.length - 1)) * plotW;
    const yAt = (val) => pad.top + ((maxP - val) / (maxP - minP)) * priceH;

    // Gradient
    const defs = el("defs");
    const grad = el("linearGradient", { id: "priceAreaGrad", x1: "0", y1: "0", x2: "0", y2: "1" });
    grad.appendChild(el("stop", { offset: "0%", "stop-color": lineColor, "stop-opacity": dark ? "0.28" : "0.22" }));
    grad.appendChild(el("stop", { offset: "100%", "stop-color": lineColor, "stop-opacity": "0.01" }));
    defs.appendChild(grad);
    svgEl.appendChild(defs);

    // Horizontal grid & Y axis labels (Right)
    const ticks = 4;
    for (let i = 0; i <= ticks; i++) {
      const val = minP + ((maxP - minP) * i) / ticks;
      const y = yAt(val);
      svgEl.appendChild(
        el("line", { x1: pad.left, y1: y, x2: pad.left + plotW, y2: y, stroke: gridCol, "stroke-dasharray": "3 3" })
      );
      const lbl = el("text", {
        x: pad.left + plotW + 6,
        y: y + 4,
        fill: textCol,
        "font-size": 10.5,
      });
      lbl.textContent = Math.round(val).toLocaleString();
      svgEl.appendChild(lbl);
    }

    // X axis labels
    const xTickCount = W < 420 ? 4 : isUltraLong ? 6 : 5;
    for (let i = 0; i < xTickCount; i++) {
      const idx = Math.round((i / (xTickCount - 1)) * (points.length - 1));
      const x = xAt(idx);
      const lbl = el("text", {
        x,
        y: H - 6,
        "text-anchor": i === 0 ? "start" : i === xTickCount - 1 ? "end" : "middle",
        fill: textCol,
        "font-size": 10,
      });
      const dt = points[idx].date;
      lbl.textContent = isUltraLong ? dt.slice(0, 4) : isLong ? dt.slice(0, 7) : dt.slice(2);
      svgEl.appendChild(lbl);
    }

    // Volume bars
    const barW = Math.max(1.2, Math.min(7, (plotW / points.length) * 0.7));
    const volG = el("g", { opacity: "0.45" });
    points.forEach((p, i) => {
      const v = p.volume || 0;
      const bh = (v / maxVol) * volH;
      const upBar = i === 0 || p.close >= points[i - 1].close;
      volG.appendChild(
        el("rect", {
          x: xAt(i) - barW / 2,
          y: volTop + volH - bh,
          width: barW,
          height: Math.max(1, bh),
          fill: upBar ? "#10b981" : "#f43f5e",
          rx: 1,
        })
      );
    });
    svgEl.appendChild(volG);

    // Area + Price Line
    const pathCoords = points.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.close).toFixed(1)}`);
    const areaD = `M ${xAt(0).toFixed(1)},${(pad.top + priceH).toFixed(1)} L ${pathCoords.join(" L ")} L ${xAt(points.length - 1).toFixed(1)},${(pad.top + priceH).toFixed(1)} Z`;
    svgEl.appendChild(el("path", { d: areaD, fill: "url(#priceAreaGrad)" }));
    svgEl.appendChild(
      el("path", {
        d: `M ${pathCoords.join(" L ")}`,
        fill: "none",
        stroke: lineColor,
        "stroke-width": 2.2,
        "stroke-linejoin": "round",
      })
    );

    // Moving Averages
    const drawMA = (arr, color) => {
      const segs = [];
      arr.forEach((v, i) => {
        if (v !== null) segs.push(`${segs.length === 0 ? "M" : "L"} ${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`);
      });
      if (segs.length > 1) {
        svgEl.appendChild(
          el("path", {
            d: segs.join(" "),
            fill: "none",
            stroke: color,
            "stroke-width": 1.4,
            opacity: "0.85",
          })
        );
      }
    };

    if (showMA) {
      drawMA(ma25, "#f59e0b");
      drawMA(ma75, "#8b5cf6");

      // MA Legend inside chart top-left
      const leg = el("g", { transform: `translate(${pad.left + 6}, ${pad.top + 10})` });
      leg.appendChild(el("rect", { x: 0, y: -6, width: 10, height: 3, fill: "#f59e0b", rx: 1 }));
      const t1 = el("text", { x: 14, y: -1, fill: textCol, "font-size": 10, "font-weight": "600" });
      t1.textContent = shortLabel;
      leg.appendChild(t1);
      const x2 = isUltraLong ? 66 : 52;
      leg.appendChild(el("rect", { x: x2, y: -6, width: 10, height: 3, fill: "#8b5cf6", rx: 1 }));
      const t2 = el("text", { x: x2 + 14, y: -1, fill: textCol, "font-size": 10, "font-weight": "600" });
      t2.textContent = longLabel;
      leg.appendChild(t2);
      svgEl.appendChild(leg);
    }

    // Interactive Crosshair
    const hoverG = el("g", { style: "display:none; pointer-events:none;" });
    const vLine = el("line", {
      y1: pad.top,
      y2: volTop + volH,
      stroke: textCol,
      "stroke-width": 1,
      "stroke-dasharray": "3 3",
    });
    const dot = el("circle", {
      r: 4.5,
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
      height: volTop + volH - pad.top,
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
      const cy = yAt(p.close);
      vLine.setAttribute("x1", cx);
      vLine.setAttribute("x2", cx);
      dot.setAttribute("cx", cx);
      dot.setAttribute("cy", cy);
      hoverG.style.display = "";
      onHover(
        `${p.date}  終値 ${fmtYen(p.close)}  高値 ${fmtYen(p.high)}  安値 ${fmtYen(p.low)}  出来高 ${(p.volume || 0).toLocaleString()}`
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
        if (e.touches.length === 1) {
          handlePointer(e.touches[0].clientX);
        }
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

    // Grid lines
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

      // Revenue Bar
      if (d.revenue !== null && d.revenue !== undefined) {
        const yTop = yAmt(Math.max(0, d.revenue));
        const h = Math.max(2, Math.abs(zeroY - yTop));
        svgEl.appendChild(
          el("rect", {
            x: cx - barW - 2,
            y: yTop,
            width: barW,
            height: h,
            fill: "#3b82f6",
            rx: 3,
          })
        );
      }

      // Operating Income Bar
      if (d.operating_income !== null && d.operating_income !== undefined) {
        const isPos = d.operating_income >= 0;
        const yVal = yAmt(d.operating_income);
        const yTop = isPos ? yVal : zeroY;
        const h = Math.max(2, Math.abs(yVal - zeroY));
        svgEl.appendChild(
          el("rect", {
            x: cx + 2,
            y: yTop,
            width: barW,
            height: h,
            fill: isPos ? "#10b981" : "#f43f5e",
            rx: 3,
          })
        );
      }

      if (d.operating_margin !== null && d.operating_margin !== undefined) {
        marginPoints.push({ x: cx, y: yMargin(d.operating_margin), val: d.operating_margin });
      }

      // Period Label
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

    // Operating Margin Line
    if (marginPoints.length >= 2) {
      const pathD = marginPoints
        .map((pt, i) => `${i === 0 ? "M" : "L"} ${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
        .join(" ");
      svgEl.appendChild(
        el("path", {
          d: pathD,
          fill: "none",
          stroke: "#f59e0b",
          "stroke-width": 2.3,
          "stroke-linejoin": "round",
        })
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
