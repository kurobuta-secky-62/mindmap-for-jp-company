from __future__ import annotations

from typing import List, Optional
from app.models import (
    FinancialYear,
    LongTermGrowth,
    MindMapNode,
    NewsItem,
    ShikihoData,
    StockQuote,
    ValuationMetrics,
)


def _fmt_oku(val: Optional[float]) -> str:
    """円を兆円 / 億円表記にフォーマット"""
    if val is None:
        return "—"
    abs_v = abs(val)
    sign = "-" if val < 0 else ""
    if abs_v >= 1e12:
        return f"{sign}{abs_v / 1e12:.2f}兆円"
    if abs_v >= 1e8:
        return f"{sign}{abs_v / 1e8:,.0f}億円"
    if abs_v >= 1e4:
        return f"{sign}{abs_v / 1e4:,.0f}万円"
    return f"{sign}{abs_v:,.0f}円"


def _fmt_pct(val: Optional[float], signed: bool = False) -> str:
    if val is None:
        return "—"
    prefix = "+" if signed and val > 0 else ""
    return f"{prefix}{val:.2f}%"


def _fmt_num(val: Optional[float], suffix: str = "", decimals: int = 2) -> str:
    if val is None:
        return "—"
    return f"{val:,.{decimals}f}{suffix}"


def _auto_infer_strengths(metrics: ValuationMetrics, sector: str, shikiho: ShikihoData) -> List[str]:
    inferred: List[str] = []
    if metrics.operating_margin is not None and metrics.operating_margin >= 15:
        inferred.append(f"高い営業利益率（{metrics.operating_margin:.1f}%）による優れた収益構造")
    elif metrics.operating_margin is not None and metrics.operating_margin >= 8:
        inferred.append(f"安定した営業利益率（{metrics.operating_margin:.1f}%）を維持")
    if metrics.roe is not None and metrics.roe >= 12:
        inferred.append(f"資本効率が高い高ROE経営（ROE {metrics.roe:.1f}%）")
    if metrics.equity_ratio is not None and metrics.equity_ratio >= 50:
        inferred.append(f"自己資本比率 {metrics.equity_ratio:.1f}% の堅固な財務基盤")
    if metrics.dividend_yield is not None and metrics.dividend_yield >= 3.5:
        inferred.append(f"配当利回り {metrics.dividend_yield:.2f}% の魅力的な株主還元")
    if metrics.market_cap is not None and metrics.market_cap >= 1e12:
        inferred.append(f"時価総額 {_fmt_oku(metrics.market_cap)} を誇る業界大手の事業規模")
    if not inferred:
        inferred.append(f"{sector}セクターにおける上場企業としての事業基盤と信用力")
        if shikiho.employees:
            inferred.append(f"従業員数 {shikiho.employees:,} 名体制による組織・事業推進力")
    return inferred[:4]


def _auto_infer_risks(metrics: ValuationMetrics, sector: str) -> List[str]:
    risks: List[str] = []
    if metrics.beta is not None and metrics.beta >= 1.25:
        risks.append(f"市場感応度（β={metrics.beta:.2f}）が高く株価変動リスクに留意")
    if metrics.per_trailing is not None and metrics.per_trailing >= 30:
        risks.append(f"高バリュエーション（PER {metrics.per_trailing:.1f}倍）による金利・成長鈍化リスク")
    if metrics.pbr is not None and metrics.pbr < 1.0:
        risks.append(f"PBR {metrics.pbr:.2f}倍（1倍割れ）で資本効率改善の進捗が注目点")
    if metrics.equity_ratio is not None and metrics.equity_ratio < 30:
        risks.append(f"自己資本比率 {metrics.equity_ratio:.1f}% とレバレッジ・金利上昇影響に注意")
    if not risks:
        risks.append(f"{sector}業界の景気サイクル・需要変動リスク")
        risks.append("為替・原材料価格・国内金利動向による利益率への影響")
        risks.append("競合他社との価格競争および技術・市場環境の変化")
    return risks[:4]


def _auto_infer_themes(metrics: ValuationMetrics, sector: str, financial_history: List[FinancialYear]) -> List[str]:
    themes: List[str] = []
    if financial_history:
        latest = financial_history[-1]
        if latest.revenue_growth is not None and latest.revenue_growth > 8:
            themes.append(f"売上高前年比 +{latest.revenue_growth:.1f}% の成長モメンタム継続")
    if metrics.pbr is not None and metrics.pbr < 1.2:
        themes.append("東証の資本コスト・株価を意識した経営（PBR改善・自社株買い等）")
    if metrics.free_cashflow is not None and metrics.free_cashflow > 0:
        themes.append(f"プラスのフリーCF（{_fmt_oku(metrics.free_cashflow)}）を活用した成長投資・還元")
    themes.append(f"{sector}領域におけるDX・AI活用と高付加価値化")
    themes.append("価格転嫁力・生産性向上による利益率の改善")
    return themes[:4]


def build_company_mindmap(
    code: str,
    name: str,
    sector: str,
    industry: str,
    quote: StockQuote,
    metrics: ValuationMetrics,
    shikiho: ShikihoData,
    news: List[NewsItem],
    long_term_growth: Optional[LongTermGrowth] = None,
) -> MindMapNode:
    """企業データとリアルタイム指標から構造化マインドマップを生成"""

    price_sub = ""
    if quote.price is not None:
        chg = ""
        if quote.change_percent is not None:
            sign = "+" if quote.change_percent >= 0 else ""
            chg = f" ({sign}{quote.change_percent:.2f}%)"
        price_sub = f"{code}・¥{quote.price:,.1f}{chg}"
    else:
        price_sub = f"証券コード {code}・{shikiho.listed_market}"

    root_detail = (
        f"【{name}（{code}）】\n"
        f"市場: {shikiho.listed_market} / 業種: {sector}（{industry}）\n"
        f"特色: {shikiho.feature}"
    )

    # 1. 事業ポートフォリオ・セグメント
    business_children: List[MindMapNode] = []
    if shikiho.segments:
        for idx, seg in enumerate(shikiho.segments):
            share_badge = f"{seg.share:.0f}%" if seg.share is not None else None
            business_children.append(
                MindMapNode(
                    id=f"seg-{idx}",
                    label=seg.name,
                    badge=share_badge,
                    category="business",
                    detail=seg.description or f"{name}の主要事業セグメント「{seg.name}」",
                )
            )
    else:
        business_children.append(
            MindMapNode(
                id="seg-industry",
                label=industry,
                badge=sector,
                category="business",
                detail=shikiho.business_summary or shikiho.feature,
            )
        )

    if shikiho.key_brands_or_subsidiaries:
        brand_nodes = [
            MindMapNode(
                id=f"brand-{i}",
                label=b,
                category="business",
                detail=f"{name}グループの主要ブランド・関連子会社: {b}",
            )
            for i, b in enumerate(shikiho.key_brands_or_subsidiaries[:6])
        ]
        business_children.append(
            MindMapNode(
                id="brands-group",
                label="主要ブランド・子会社",
                badge=f"{len(shikiho.key_brands_or_subsidiaries)}件",
                category="business",
                detail="事業を支える主要プロダクト・サービスブランドおよびグループ会社",
                children=brand_nodes,
            )
        )

    business_branch = MindMapNode(
        id="branch-business",
        label="事業構造・セグメント",
        badge=f"{len(shikiho.segments)}事業" if shikiho.segments else sector,
        category="business",
        detail=shikiho.feature,
        children=business_children,
    )

    # 2. 財務・バリュエーション（リアルタイム連動）
    finance_children: List[MindMapNode] = []
    val_parts = []
    if metrics.per_trailing is not None:
        val_parts.append(f"PER {metrics.per_trailing:.1f}倍")
    elif metrics.per_forward is not None:
        val_parts.append(f"予想PER {metrics.per_forward:.1f}倍")
    if metrics.pbr is not None:
        val_parts.append(f"PBR {metrics.pbr:.2f}倍")

    finance_children.append(
        MindMapNode(
            id="fin-mcap",
            label=f"時価総額 {_fmt_oku(metrics.market_cap)}",
            sublabel=" / ".join(val_parts) if val_parts else None,
            category="finance",
            detail=(
                f"時価総額: {_fmt_oku(metrics.market_cap)}\n"
                f"実績PER: {_fmt_num(metrics.per_trailing, '倍', 1)} / 予想PER: {_fmt_num(metrics.per_forward, '倍', 1)}\n"
                f"PBR: {_fmt_num(metrics.pbr, '倍', 2)} / EPS: {_fmt_num(metrics.eps_trailing, '円', 1)}"
            ),
        )
    )

    prof_parts = []
    if metrics.operating_margin is not None:
        prof_parts.append(f"営業利益率 {metrics.operating_margin:.1f}%")
    if metrics.roe is not None:
        prof_parts.append(f"ROE {metrics.roe:.1f}%")
    finance_children.append(
        MindMapNode(
            id="fin-profit",
            label="収益性・効率性",
            sublabel=" / ".join(prof_parts) if prof_parts else "データ取得中",
            category="finance",
            detail=(
                f"売上高(TTM): {_fmt_oku(metrics.revenue_ttm)}\n"
                f"営業利益率: {_fmt_pct(metrics.operating_margin)} / 純利益率: {_fmt_pct(metrics.profit_margin)}\n"
                f"ROE: {_fmt_pct(metrics.roe)} / ROA: {_fmt_pct(metrics.roa)}"
            ),
        )
    )

    div_label = (
        f"配当利回り {metrics.dividend_yield:.2f}%"
        if metrics.dividend_yield is not None
        else "株主還元・配当"
    )
    div_sub = (
        f"年間 {_fmt_num(metrics.dividend_rate, '円', 1)}"
        if metrics.dividend_rate is not None
        else None
    )
    finance_children.append(
        MindMapNode(
            id="fin-div",
            label=div_label,
            sublabel=div_sub,
            category="finance",
            detail=(
                f"配当利回り: {_fmt_pct(metrics.dividend_yield)}\n"
                f"1株年間配当: {_fmt_num(metrics.dividend_rate, '円', 1)}\n"
                f"配当性向: {_fmt_pct(metrics.payout_ratio)}"
            ),
        )
    )

    bs_sub = (
        f"自己資本比率 {metrics.equity_ratio:.1f}%"
        if metrics.equity_ratio is not None
        else f"現金 {_fmt_oku(metrics.total_cash)}"
    )
    finance_children.append(
        MindMapNode(
            id="fin-health",
            label="財務健全性・CF",
            sublabel=bs_sub,
            category="finance",
            detail=(
                f"自己資本比率: {_fmt_pct(metrics.equity_ratio)}\n"
                f"現金同等物: {_fmt_oku(metrics.total_cash)} / 有利子負債: {_fmt_oku(metrics.total_debt)}\n"
                f"営業CF: {_fmt_oku(metrics.operating_cashflow)} / FCF: {_fmt_oku(metrics.free_cashflow)}"
            ),
        )
    )

    if shikiho.financial_history:
        latest = shikiho.financial_history[-1]
        growth_txt = (
            f"前年比 {_fmt_pct(latest.revenue_growth, signed=True)}"
            if latest.revenue_growth is not None
            else latest.period
        )
        finance_children.append(
            MindMapNode(
                id="fin-trend",
                label=f"直近売上 {_fmt_oku(latest.revenue)}",
                sublabel=growth_txt,
                category="finance",
                detail=(
                    f"決算期: {latest.period}\n"
                    f"売上高: {_fmt_oku(latest.revenue)} ({growth_txt})\n"
                    f"営業利益: {_fmt_oku(latest.operating_income)} / 純利益: {_fmt_oku(latest.net_income)}"
                ),
            )
        )

    finance_branch = MindMapNode(
        id="branch-finance",
        label="財務・株価指標",
        badge=_fmt_oku(metrics.market_cap) if metrics.market_cap else None,
        category="finance",
        detail="リアルタイム株価および直近決算・財務指標に基づく企業価値プロフィール",
        children=finance_children,
    )

    # 3. 競争優位性・強み (Moat)
    strengths_list = shikiho.strengths or _auto_infer_strengths(metrics, sector, shikiho)
    strength_branch = MindMapNode(
        id="branch-strength",
        label="強み・競争優位性",
        badge=f"{len(strengths_list)}点",
        category="strength",
        detail=f"{name}の競争優位性（経済的な堀・Moat）と差別化要因",
        children=[
            MindMapNode(
                id=f"str-{i}",
                label=s if len(s) <= 26 else s[:25] + "…",
                category="strength",
                detail=s,
            )
            for i, s in enumerate(strengths_list)
        ],
    )

    # 4. 成長戦略・投資テーマ（長期株価成長実績も含める）
    themes_list = shikiho.growth_themes or _auto_infer_themes(
        metrics, sector, shikiho.financial_history
    )
    growth_children: List[MindMapNode] = []
    if long_term_growth:
        lt_parts = []
        lt_detail_lines = []
        if long_term_growth.thirty_year:
            g30 = long_term_growth.thirty_year
            lt_parts.append(f"30年 {g30.multiple:.1f}倍")
            lt_detail_lines.append(
                f"過去30年（収録 {g30.actual_years}年: {g30.start_date}〜{g30.end_date}）: "
                f"{g30.multiple:.2f}倍 ({g30.total_return_pct:+.1f}% / 年率CAGR {g30.cagr_pct:+.1f}% / 判定: {g30.grade})"
            )
        if long_term_growth.ten_year:
            g10 = long_term_growth.ten_year
            lt_parts.append(f"10年 {g10.multiple:.1f}倍")
            lt_detail_lines.append(
                f"過去10年（収録 {g10.actual_years}年: {g10.start_date}〜{g10.end_date}）: "
                f"{g10.multiple:.2f}倍 ({g10.total_return_pct:+.1f}% / 年率CAGR {g10.cagr_pct:+.1f}% / 判定: {g10.grade})"
            )
        if lt_parts:
            top_grade = (
                long_term_growth.ten_year.grade
                if long_term_growth.ten_year
                else long_term_growth.thirty_year.grade
            )
            growth_children.append(
                MindMapNode(
                    id="grw-longterm",
                    label="長期成長実績 (30年/10年)",
                    sublabel=" / ".join(lt_parts),
                    badge=top_grade,
                    category="growth",
                    detail="\n".join(lt_detail_lines),
                )
            )

    growth_children.extend(
        [
            MindMapNode(
                id=f"grw-{i}",
                label=t if len(t) <= 26 else t[:25] + "…",
                category="growth",
                detail=t,
            )
            for i, t in enumerate(themes_list)
        ]
    )

    growth_branch = MindMapNode(
        id="branch-growth",
        label="成長戦略・テーマ",
        badge=shikiho.commentary_headline or f"{len(themes_list)}件",
        category="growth",
        detail=shikiho.commentary or "中長期の成長ドライバーと市場の注目テーマ",
        children=growth_children,
    )

    # 5. リスク・注目ポイント
    risks_list = shikiho.risks or _auto_infer_risks(metrics, sector)
    risk_branch = MindMapNode(
        id="branch-risk",
        label="リスク・懸念点",
        badge=f"{len(risks_list)}点",
        category="risk",
        detail="投資・企業分析において注視すべきリスク要因・変動要素",
        children=[
            MindMapNode(
                id=f"rsk-{i}",
                label=r if len(r) <= 26 else r[:25] + "…",
                category="risk",
                detail=r,
            )
            for i, r in enumerate(risks_list)
        ],
    )

    # 6. 企業プロフィール・四季報要点・ニュース
    profile_children: List[MindMapNode] = [
        MindMapNode(
            id="prof-market",
            label=f"上場: {shikiho.listed_market}",
            sublabel=f"業種: {sector}",
            category="profile",
            detail=f"証券コード: {code}\n上場市場: {shikiho.listed_market}\n業種: {sector} / {industry}",
        )
    ]
    if shikiho.headquarters:
        profile_children.append(
            MindMapNode(
                id="prof-hq",
                label=f"本社: {shikiho.headquarters[:18]}{'…' if len(shikiho.headquarters) > 18 else ''}",
                sublabel=f"決算月: {shikiho.fiscal_year_end}" if shikiho.fiscal_year_end else None,
                category="profile",
                detail=f"本社所在地: {shikiho.headquarters}\n設立: {shikiho.established or '—'}\n決算月: {shikiho.fiscal_year_end or '—'}",
            )
        )
    if shikiho.employees:
        profile_children.append(
            MindMapNode(
                id="prof-emp",
                label=f"従業員 {shikiho.employees:,}名",
                sublabel=f"代表: {shikiho.ceo}" if shikiho.ceo else None,
                category="profile",
                detail=f"連結/単体従業員数: {shikiho.employees:,}名\n代表者: {shikiho.ceo or '—'}",
            )
        )
    if news:
        news_nodes = [
            MindMapNode(
                id=f"news-{i}",
                label=n.title if len(n.title) <= 28 else n.title[:27] + "…",
                sublabel=n.publisher or n.published_at,
                category="profile",
                detail=f"{n.title}\n媒体: {n.publisher or '—'} / 日時: {n.published_at or '—'}",
            )
            for i, n in enumerate(news[:3])
        ]
        profile_children.append(
            MindMapNode(
                id="prof-news",
                label="最新ニュース・トピック",
                badge=f"{len(news_nodes)}件",
                category="profile",
                detail="直近の企業関連ニュース見出し",
                children=news_nodes,
            )
        )

    profile_branch = MindMapNode(
        id="branch-profile",
        label="企業基礎・トピック",
        badge=shikiho.fiscal_year_end + "決算" if shikiho.fiscal_year_end else "基礎情報",
        category="profile",
        detail=shikiho.business_summary or shikiho.feature,
        children=profile_children,
    )

    return MindMapNode(
        id=f"root-{code}",
        label=name,
        sublabel=price_sub,
        badge=code,
        category="root",
        detail=root_detail,
        children=[
            business_branch,
            strength_branch,
            growth_branch,
            finance_branch,
            risk_branch,
            profile_branch,
        ],
    )
