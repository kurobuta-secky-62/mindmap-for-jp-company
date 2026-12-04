/**
 * インタラクティブ企業マインドマップエンジン (SVG + Pan/Zoom + Touch + Custom Nodes)
 */
(function (global) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";

  const CATEGORY_COLORS = {
    root:     { stroke: "#1e293b", fill: "#1e293b", text: "#ffffff", sub: "#cbd5e1", link: "#64748b" },
    business: { stroke: "#2563eb", fill: "#eff6ff", darkFill: "#172554", text: "#1e3a8a", darkText: "#dbeafe", link: "#3b82f6" },
    strength: { stroke: "#059669", fill: "#ecfdf5", darkFill: "#064e3b", text: "#065f46", darkText: "#d1fae5", link: "#10b981" },
    growth:   { stroke: "#0891b2", fill: "#ecfeff", darkFill: "#164e63", text: "#155e75", darkText: "#cffafe", link: "#06b6d4" },
    finance:  { stroke: "#7c3aed", fill: "#f5f3ff", darkFill: "#3b0764", text: "#4c1d95", darkText: "#ede9fe", link: "#8b5cf6" },
    risk:     { stroke: "#d97706", fill: "#fffbeb", darkFill: "#451a03", text: "#92400e", darkText: "#fef3c7", link: "#f59e0b" },
    profile:  { stroke: "#475569", fill: "#f8fafc", darkFill: "#1e293b", text: "#334155", darkText: "#e2e8f0", link: "#64748b" },
    custom:   { stroke: "#db2777", fill: "#fdf2f8", darkFill: "#500724", text: "#9d174d", darkText: "#fce7f3", link: "#ec4899" },
    default:  { stroke: "#64748b", fill: "#f8fafc", darkFill: "#1e293b", text: "#334155", darkText: "#e2e8f0", link: "#94a3b8" },
  };

  function el(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
    return node;
  }

  /** 日本語（全角）を考慮した文字列表示幅の概算(px) */
  function estimateTextWidth(text, fontSize) {
    if (!text) return 0;
    let units = 0;
    for (const ch of String(text)) {
      const code = ch.charCodeAt(0);
      // ASCII範囲は0.58、日本語などマルチバイトは1.02
      units += code <= 0x00ff ? 0.58 : 1.02;
    }
    return units * fontSize;
  }

  function truncateLabel(text, maxUnits = 24) {
    if (!text) return "";
    let units = 0;
    let out = "";
    for (const ch of String(text)) {
      const w = ch.charCodeAt(0) <= 0x00ff ? 0.58 : 1.0;
      if (units + w > maxUnits) {
        return out + "…";
      }
      units += w;
      out += ch;
    }
    return out;
  }

  class CompanyMindMap {
    constructor(viewportEl, svgEl, callbacks = {}) {
      this.viewport = viewportEl;
      this.svg = svgEl;
      this.callbacks = callbacks;

      this.data = null;
      this.layoutMode = "radial"; // "radial" | "right"
      this.categoryFilter = "all"; // "all" | "business" | "strength" | "growth" | "finance" | "risk" | "profile"
      this.selectedId = null;

      // Pan & Zoom state
      this.scale = 1;
      this.tx = 0;
      this.ty = 0;
      this.isPanning = false;
      this.panStart = { x: 0, y: 0 };
      this.touchState = null;

      this.contentGroup = null;
      this.bounds = { minX: 0, maxX: 800, minY: 0, maxY: 500 };
      this.rootPos = { x: 0, y: 0, w: 200, h: 60 };

      this._bindInteractions();
    }

    isDark() {
      return document.documentElement.getAttribute("data-theme") === "dark";
    }

    isMobileViewport() {
      const rect = this.viewport.getBoundingClientRect();
      return rect.width > 0 && rect.width < 680;
    }

    setData(rootNode, autoFit = true) {
      this.data = JSON.parse(JSON.stringify(rootNode));
      this.selectedId = this.data.id;
      this.render();
      if (autoFit) {
        requestAnimationFrame(() => this.fitToView({ readableMobile: true }));
      }
    }

    setLayoutMode(mode) {
      this.layoutMode = mode === "right" ? "right" : "radial";
      this.render();
      requestAnimationFrame(() => this.fitToView({ readableMobile: true }));
    }

    setCategoryFilter(category) {
      this.categoryFilter = category || "all";
      if (this.data && this.categoryFilter !== "all") {
        // 選択された観点のブランチは自動で展開
        (this.data.children || []).forEach((b) => {
          if (b.category === this.categoryFilter) {
            b.collapsed = false;
          }
        });
      }
      this.render();
      requestAnimationFrame(() => this.fitToView({ readableMobile: true }));
    }

    getVisibleBranches() {
      if (!this.data || this.data.collapsed) return [];
      const all = this.data.children || [];
      if (this.categoryFilter === "all") return all;
      const filtered = all.filter(
        (b) => b.category === this.categoryFilter || b.category === "custom"
      );
      return filtered.length > 0 ? filtered : all;
    }

    expandAll() {
      if (!this.data) return;
      const walk = (n) => {
        n.collapsed = false;
        (n.children || []).forEach(walk);
      };
      walk(this.data);
      this.render();
      requestAnimationFrame(() => this.fitToView());
    }

    collapseToPrimary() {
      if (!this.data) return;
      (this.data.children || []).forEach((branch) => {
        branch.collapsed = false;
        (branch.children || []).forEach((leaf) => {
          if (leaf.children && leaf.children.length > 0) {
            leaf.collapsed = true;
          }
        });
      });
      this.render();
      requestAnimationFrame(() => this.fitToView());
    }

    findNodeById(id, current = this.data) {
      if (!current) return null;
      if (current.id === id) return current;
      for (const child of current.children || []) {
        const found = this.findNodeById(id, child);
        if (found) return found;
      }
      return null;
    }

    deleteNodeById(id, current = this.data) {
      if (!current || !current.children) return false;
      const idx = current.children.findIndex((c) => c.id === id);
      if (idx !== -1) {
        current.children.splice(idx, 1);
        return true;
      }
      for (const child of current.children) {
        if (this.deleteNodeById(id, child)) return true;
      }
      return false;
    }

    addChildNode(parentId, newNode) {
      const parent = this.findNodeById(parentId) || this.data;
      if (!parent) return;
      parent.collapsed = false;
      if (!parent.children) parent.children = [];
      parent.children.push(newNode);
      this.selectedId = newNode.id;
      this.render();
      if (this.callbacks.onSelectNode) {
        this.callbacks.onSelectNode(newNode);
      }
    }

    getSelectedNode() {
      return this.findNodeById(this.selectedId) || this.data;
    }

    /* ---------------- Layout Calculation ---------------- */
    _measureNode(node, depth) {
      const mobile = this.isMobileViewport();
      const isRoot = depth === 0;
      const isBranch = depth === 1;
      const fontSize = isRoot
        ? (mobile ? 16.5 : 15.5)
        : isBranch
          ? (mobile ? 14 : 13)
          : (mobile ? 12.6 : 11.8);
      const subFontSize = isRoot ? (mobile ? 12 : 11.5) : (mobile ? 10.8 : 10.2);

      const displayLabel = isRoot
        ? truncateLabel(node.label, 20)
        : truncateLabel(node.label, isBranch ? 18 : 24);
      const displaySub = node.sublabel ? truncateLabel(node.sublabel, 26) : "";

      const badgeW = node.badge ? estimateTextWidth(node.badge, 10) + 18 : 0;
      const labelW = estimateTextWidth(displayLabel, fontSize) + badgeW;
      const subW = displaySub ? estimateTextWidth(displaySub, subFontSize) : 0;

      const padX = isRoot ? 24 : isBranch ? 18 : 14;
      const minW = isRoot ? 184 : isBranch ? 152 : 124;
      const maxW = isRoot ? 310 : isBranch ? 250 : 285;

      const w = Math.max(minW, Math.min(maxW, Math.max(labelW, subW) + padX * 2));
      const h = isRoot
        ? (displaySub ? 66 : 50)
        : displaySub
          ? (isBranch ? 52 : 46)
          : (isBranch ? 40 : 34);

      return {
        node,
        depth,
        w,
        h,
        displayLabel,
        displaySub,
        fontSize,
        subFontSize,
        x: 0,
        y: 0,
        side: 1, // 1: right, -1: left
        children: [],
        subtreeH: h,
      };
    }

    _buildLayoutTree(node, depth, side) {
      const item = this._measureNode(node, depth);
      item.side = side;
      const rawChildren = node.collapsed ? [] : (node.children || []);
      item.children = rawChildren.map((ch) => this._buildLayoutTree(ch, depth + 1, side));

      const vGap = depth === 0 ? 22 : depth === 1 ? 11 : 8;
      if (item.children.length === 0) {
        item.subtreeH = item.h;
      } else {
        const totalH =
          item.children.reduce((acc, c) => acc + c.subtreeH, 0) +
          vGap * (item.children.length - 1);
        item.subtreeH = Math.max(item.h, totalH);
      }
      return item;
    }

    _assignPositions(item, x, centerY, side) {
      item.x = x;
      item.y = centerY - item.h / 2;
      item.side = side;

      if (item.children.length === 0) return;

      const hGap = item.depth === 0 ? 64 : item.depth === 1 ? 48 : 38;
      const vGap = item.depth === 0 ? 22 : item.depth === 1 ? 11 : 8;
      const totalChildrenH =
        item.children.reduce((acc, c) => acc + c.subtreeH, 0) +
        vGap * (item.children.length - 1);

      let cursorY = centerY - totalChildrenH / 2;
      for (const child of item.children) {
        const childCenterY = cursorY + child.subtreeH / 2;
        const childX =
          side === 1
            ? x + item.w + hGap
            : x - hGap - child.w;
        this._assignPositions(child, childX, childCenterY, side);
        cursorY += child.subtreeH + vGap;
      }
    }

    _computeLayout() {
      const rootItem = this._measureNode(this.data, 0);
      rootItem.side = 0;

      const allBranches = this.getVisibleBranches();
      // 単一観点フィルタ表示中は右展開ツリーにすると大きく綺麗に見える
      const effectiveMode = this.categoryFilter !== "all" ? "right" : this.layoutMode;

      if (effectiveMode === "right") {
        rootItem.children = allBranches.map((b) => this._buildLayoutTree(b, 1, 1));
        const vGap = 22;
        const totalH =
          rootItem.children.reduce((a, c) => a + c.subtreeH, 0) +
          Math.max(0, rootItem.children.length - 1) * vGap;
        rootItem.subtreeH = Math.max(rootItem.h, totalH);
        this._assignPositions(rootItem, 0, 0, 1);
        this.rootPos = { x: rootItem.x, y: rootItem.y, w: rootItem.w, h: rootItem.h };
        return { root: rootItem, leftBranches: [], rightBranches: rootItem.children };
      }

      // Radial (Balanced Left / Right)
      const rightRaw = [];
      const leftRaw = [];
      allBranches.forEach((b, idx) => {
        // 右側: 事業(0), 強み(1), 成長(2) / 左側: 財務(3), リスク(4), 基礎(5)
        if (idx < Math.ceil(allBranches.length / 2)) {
          rightRaw.push(b);
        } else {
          leftRaw.push(b);
        }
      });

      const rightBranches = rightRaw.map((b) => this._buildLayoutTree(b, 1, 1));
      const leftBranches = leftRaw.map((b) => this._buildLayoutTree(b, 1, -1));

      rootItem.x = -rootItem.w / 2;
      rootItem.y = -rootItem.h / 2;
      this.rootPos = { x: rootItem.x, y: rootItem.y, w: rootItem.w, h: rootItem.h };

      const hGap = 68;
      const vGap = 24;

      // Right side layout
      if (rightBranches.length > 0) {
        const totalR =
          rightBranches.reduce((a, c) => a + c.subtreeH, 0) +
          vGap * (rightBranches.length - 1);
        let curY = -totalR / 2;
        for (const b of rightBranches) {
          this._assignPositions(b, rootItem.x + rootItem.w + hGap, curY + b.subtreeH / 2, 1);
          curY += b.subtreeH + vGap;
        }
      }

      // Left side layout
      if (leftBranches.length > 0) {
        const totalL =
          leftBranches.reduce((a, c) => a + c.subtreeH, 0) +
          vGap * (leftBranches.length - 1);
        let curY = -totalL / 2;
        for (const b of leftBranches) {
          this._assignPositions(b, rootItem.x - hGap - b.w, curY + b.subtreeH / 2, -1);
          curY += b.subtreeH + vGap;
        }
      }

      rootItem.children = [...rightBranches, ...leftBranches];
      return { root: rootItem, leftBranches, rightBranches };
    }

    /* ---------------- Rendering ---------------- */
    render() {
      if (!this.data) return;
      this.svg.innerHTML = "";

      const dark = this.isDark();
      const { root } = this._computeLayout();

      // Calculate bounds
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      const updateBounds = (item) => {
        minX = Math.min(minX, item.x - 24);
        maxX = Math.max(maxX, item.x + item.w + 24);
        minY = Math.min(minY, item.y - 24);
        maxY = Math.max(maxY, item.y + item.h + 24);
        item.children.forEach(updateBounds);
      };
      updateBounds(root);
      this.bounds = { minX, maxX, minY, maxY };

      // Defs (drop shadow)
      const defs = el("defs");
      const filter = el("filter", { id: "mmShadow", x: "-10%", y: "-15%", width: "120%", height: "135%" });
      filter.appendChild(
        el("feDropShadow", {
          dx: 0,
          dy: 3,
          stdDeviation: 4,
          "flood-color": dark ? "#000000" : "#0f172a",
          "flood-opacity": dark ? "0.4" : "0.09",
        })
      );
      defs.appendChild(filter);
      this.svg.appendChild(defs);

      const gMain = el("g", { id: "mmContentGroup" });
      this.contentGroup = gMain;
      this._applyTransform();

      const gLinks = el("g", { class: "mm-links-layer" });
      const gNodes = el("g", { class: "mm-nodes-layer" });
      gMain.appendChild(gLinks);
      gMain.appendChild(gNodes);

      const drawLinks = (parent) => {
        for (const child of parent.children) {
          const cat = CATEGORY_COLORS[child.node.category] || CATEGORY_COLORS.default;
          const isRight = child.side === 1;
          const x1 = isRight ? parent.x + parent.w : parent.x;
          const y1 = parent.y + parent.h / 2;
          const x2 = isRight ? child.x : child.x + child.w;
          const y2 = child.y + child.h / 2;
          const dx = Math.abs(x2 - x1) * 0.52;
          const cx1 = isRight ? x1 + dx : x1 - dx;
          const cx2 = isRight ? x2 - dx : x2 + dx;

          const path = el("path", {
            class: "mm-link",
            d: `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`,
            stroke: cat.link,
            "stroke-width": parent.depth === 0 ? 2.8 : 1.9,
          });
          gLinks.appendChild(path);
          drawLinks(child);
        }
      };

      const drawNodes = (item) => {
        const node = item.node;
        const isRoot = item.depth === 0;
        const isBranch = item.depth === 1;
        const palette = CATEGORY_COLORS[node.category] || CATEGORY_COLORS.default;
        const isSelected = node.id === this.selectedId;

        const g = el("g", {
          class: `mm-node${isSelected ? " selected" : ""}`,
          transform: `translate(${item.x}, ${item.y})`,
          "data-id": node.id,
        });

        let fillColor = dark ? (palette.darkFill || "#1e293b") : palette.fill;
        let strokeColor = palette.stroke;
        let textColor = dark ? (palette.darkText || "#f1f5f9") : palette.text;
        let subColor = dark ? "#94a3b8" : "#64748b";

        if (isRoot) {
          fillColor = dark ? "#1d4ed8" : "#0f172a";
          strokeColor = dark ? "#60a5fa" : "#2563eb";
          textColor = "#ffffff";
          subColor = "#cbd5e1";
        } else if (isBranch) {
          fillColor = palette.stroke;
          strokeColor = palette.stroke;
          textColor = "#ffffff";
          subColor = "rgba(255,255,255,0.85)";
        }

        const rect = el("rect", {
          class: "mm-node-box",
          width: item.w,
          height: item.h,
          rx: isRoot ? 15 : isBranch ? 12 : 10,
          ry: isRoot ? 15 : isBranch ? 12 : 10,
          fill: fillColor,
          stroke: isSelected ? "#f59e0b" : strokeColor,
          "stroke-width": isSelected ? 3 : isRoot ? 2.5 : isBranch ? 1.8 : 1.4,
          filter: isRoot || isBranch ? "url(#mmShadow)" : undefined,
        });
        g.appendChild(rect);

        // Left accent stripe for leaf nodes
        if (!isRoot && !isBranch) {
          const stripe = el("rect", {
            x: 0,
            y: 5,
            width: 4,
            height: item.h - 10,
            rx: 2,
            fill: palette.stroke,
          });
          g.appendChild(stripe);
        }

        const padLeft = isRoot ? 16 : isBranch ? 14 : 13;
        const hasSub = Boolean(item.displaySub);
        const labelY = hasSub ? item.h * 0.42 : item.h * 0.56;

        const labelEl = el("text", {
          x: padLeft,
          y: labelY,
          fill: textColor,
          "font-size": item.fontSize,
          "font-weight": isRoot ? "800" : isBranch ? "700" : "600",
          "font-family": "inherit",
        });
        labelEl.textContent = item.displayLabel;
        g.appendChild(labelEl);

        if (hasSub) {
          const subEl = el("text", {
            x: padLeft,
            y: item.h * 0.78,
            fill: subColor,
            "font-size": item.subFontSize,
            "font-weight": "600",
            "font-family": "inherit",
          });
          subEl.textContent = item.displaySub;
          g.appendChild(subEl);
        }

        // Badge pill on top-right / right side
        if (node.badge && !isRoot) {
          const bw = Math.max(30, estimateTextWidth(node.badge, 9.5) + 12);
          const bx = item.w - bw - 8;
          const by = hasSub ? 7 : (item.h - 17) / 2;
          const badgeBg = el("rect", {
            x: bx,
            y: by,
            width: bw,
            height: 17,
            rx: 8.5,
            fill: isBranch ? "rgba(255,255,255,0.22)" : (dark ? "rgba(255,255,255,0.1)" : "rgba(15,23,42,0.07)"),
          });
          const badgeTxt = el("text", {
            x: bx + bw / 2,
            y: by + 12,
            "text-anchor": "middle",
            fill: isBranch ? "#ffffff" : textColor,
            "font-size": 9.5,
            "font-weight": "700",
          });
          badgeTxt.textContent = node.badge;
          g.appendChild(badgeBg);
          g.appendChild(badgeTxt);
        }

        // Collapse / Expand toggle handle if node has children
        const rawChildrenCount = (node.children || []).length;
        if (!isRoot && rawChildrenCount > 0) {
          const toggleX = item.side === 1 ? item.w + 9 : -9;
          const toggleY = item.h / 2;
          const tg = el("g", {
            class: "mm-toggle-btn",
            transform: `translate(${toggleX}, ${toggleY})`,
          });
          tg.appendChild(
            el("circle", {
              r: 9,
              fill: dark ? "#0f172a" : "#ffffff",
              stroke: palette.stroke,
              "stroke-width": 1.6,
            })
          );
          const sym = el("text", {
            x: 0,
            y: 3.5,
            "text-anchor": "middle",
            fill: palette.stroke,
            "font-size": 11,
            "font-weight": "800",
          });
          sym.textContent = node.collapsed ? `+` : `−`;
          tg.appendChild(sym);

          tg.addEventListener("click", (e) => {
            e.stopPropagation();
            node.collapsed = !node.collapsed;
            this.render();
          });
          g.appendChild(tg);
        }

        g.addEventListener("click", (e) => {
          e.stopPropagation();
          this.selectedId = node.id;
          this.render();
          if (this.callbacks.onSelectNode) {
            this.callbacks.onSelectNode(node);
          }
        });

        gNodes.appendChild(g);
        item.children.forEach(drawNodes);
      };

      drawLinks(root);
      drawNodes(root);
      this.svg.appendChild(gMain);
    }

    /* ---------------- Pan & Zoom ---------------- */
    _applyTransform() {
      if (this.contentGroup) {
        this.contentGroup.setAttribute(
          "transform",
          `translate(${this.tx.toFixed(1)}, ${this.ty.toFixed(1)}) scale(${this.scale.toFixed(3)})`
        );
      }
    }

    fitToView(options = {}) {
      const rect = this.viewport.getBoundingClientRect();
      if (!rect.width || !rect.height) return;

      const isMobile = rect.width < 680;
      const readableMobile = options.readableMobile !== false;
      const contentW = Math.max(100, this.bounds.maxX - this.bounds.minX);
      const contentH = Math.max(100, this.bounds.maxY - this.bounds.minY);
      const pad = isMobile ? 16 : 32;

      const scaleX = (rect.width - pad * 2) / contentW;
      const scaleY = (rect.height - pad * 2) / contentH;
      const rawFitScale = Math.min(scaleX, scaleY);

      if (isMobile && readableMobile) {
        // スマホ初期表示・観点切替時は文字がくっきり読める拡大サイズを保証
        const minReadable = this.categoryFilter !== "all" ? 0.68 : 0.82;
        this.scale = Math.max(minReadable, Math.min(1.15, rawFitScale));

        if (rawFitScale < minReadable) {
          // 全体がはみ出す場合はルートノード〜主要ブランチを大きく見やすくフォーカス
          const effectiveMode = this.categoryFilter !== "all" ? "right" : this.layoutMode;
          const rootCenterY = this.rootPos.y + this.rootPos.h / 2;
          if (effectiveMode === "right") {
            // ツリー配置：左端近くに企業名ルートを置き、すぐ右にブランチ群が大きく見える
            this.tx = 18 - this.rootPos.x * this.scale;
            this.ty = rect.height / 2 - rootCenterY * this.scale;
          } else {
            // 左右配置：中央のルートと左右ブランチの起点が大きく見える位置へ
            const rootCenterX = this.rootPos.x + this.rootPos.w / 2;
            this.tx = rect.width / 2 - rootCenterX * this.scale;
            this.ty = rect.height / 2 - rootCenterY * this.scale;
          }
          this._applyTransform();
          return;
        }
      } else {
        this.scale = Math.max(0.28, Math.min(1.18, rawFitScale));
      }

      const cx = (this.bounds.minX + this.bounds.maxX) / 2;
      const cy = (this.bounds.minY + this.bounds.maxY) / 2;
      this.tx = rect.width / 2 - cx * this.scale;
      this.ty = rect.height / 2 - cy * this.scale;
      this._applyTransform();
    }

    zoomBy(factor, pivotX, pivotY) {
      const rect = this.viewport.getBoundingClientRect();
      const px = pivotX !== undefined ? pivotX : rect.width / 2;
      const py = pivotY !== undefined ? pivotY : rect.height / 2;
      const newScale = Math.max(0.25, Math.min(2.4, this.scale * factor));
      const ratio = newScale / this.scale;
      this.tx = px - (px - this.tx) * ratio;
      this.ty = py - (py - this.ty) * ratio;
      this.scale = newScale;
      this._applyTransform();
    }

    exportSvg(filename) {
      if (!this.data) return;
      const clone = this.svg.cloneNode(true);
      const w = Math.ceil(this.bounds.maxX - this.bounds.minX + 60);
      const h = Math.ceil(this.bounds.maxY - this.bounds.minY + 60);
      clone.setAttribute("width", w);
      clone.setAttribute("height", h);
      clone.setAttribute("viewBox", `${this.bounds.minX - 30} ${this.bounds.minY - 30} ${w} ${h}`);

      const bg = el("rect", {
        x: this.bounds.minX - 30,
        y: this.bounds.minY - 30,
        width: w,
        height: h,
        fill: this.isDark() ? "#0b1120" : "#ffffff",
      });
      clone.insertBefore(bg, clone.firstChild);

      const content = clone.querySelector("#mmContentGroup");
      if (content) content.removeAttribute("transform");

      const serializer = new XMLSerializer();
      const svgText = '<?xml version="1.0" encoding="UTF-8"?>\n' + serializer.serializeToString(clone);
      const blob = new Blob([svgText], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename || "company_mindmap.svg";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    }

    _bindInteractions() {
      // Mouse Pan
      this.viewport.addEventListener("mousedown", (e) => {
        if (e.target.closest(".node-detail-panel")) return;
        this.isPanning = true;
        this.panStart = { x: e.clientX - this.tx, y: e.clientY - this.ty };
      });

      window.addEventListener("mousemove", (e) => {
        if (!this.isPanning) return;
        this.tx = e.clientX - this.panStart.x;
        this.ty = e.clientY - this.panStart.y;
        this._applyTransform();
      });

      window.addEventListener("mouseup", () => {
        this.isPanning = false;
      });

      // Mouse Wheel Zoom
      this.viewport.addEventListener(
        "wheel",
        (e) => {
          if (e.target.closest(".node-detail-panel")) return;
          e.preventDefault();
          const rect = this.viewport.getBoundingClientRect();
          const factor = e.deltaY < 0 ? 1.12 : 0.89;
          this.zoomBy(factor, e.clientX - rect.left, e.clientY - rect.top);
        },
        { passive: false }
      );

      // Touch Pan & Pinch Zoom (Smartphone / Tablet)
      this.viewport.addEventListener(
        "touchstart",
        (e) => {
          if (e.target.closest(".node-detail-panel")) return;
          if (e.touches.length === 1) {
            const t = e.touches[0];
            this.touchState = {
              mode: "pan",
              startX: t.clientX - this.tx,
              startY: t.clientY - this.ty,
            };
          } else if (e.touches.length === 2) {
            const [t1, t2] = e.touches;
            const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
            const rect = this.viewport.getBoundingClientRect();
            this.touchState = {
              mode: "pinch",
              dist,
              scale: this.scale,
              midX: (t1.clientX + t2.clientX) / 2 - rect.left,
              midY: (t1.clientY + t2.clientY) / 2 - rect.top,
            };
          }
        },
        { passive: true }
      );

      this.viewport.addEventListener(
        "touchmove",
        (e) => {
          if (!this.touchState) return;
          if (e.target.closest(".node-detail-panel")) return;
          e.preventDefault();
          if (this.touchState.mode === "pan" && e.touches.length === 1) {
            const t = e.touches[0];
            this.tx = t.clientX - this.touchState.startX;
            this.ty = t.clientY - this.touchState.startY;
            this._applyTransform();
          } else if (this.touchState.mode === "pinch" && e.touches.length === 2) {
            const [t1, t2] = e.touches;
            const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
            if (this.touchState.dist > 10) {
              const factor = dist / this.touchState.dist;
              this.touchState.dist = dist;
              this.zoomBy(factor, this.touchState.midX, this.touchState.midY);
            }
          }
        },
        { passive: false }
      );

      this.viewport.addEventListener("touchend", () => {
        this.touchState = null;
      });
    }
  }

  global.CompanyMindMap = CompanyMindMap;
  global.MINDMAP_CATEGORY_COLORS = CATEGORY_COLORS;
})(window);
