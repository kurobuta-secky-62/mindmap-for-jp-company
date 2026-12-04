from __future__ import annotations

import logging
import math
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

import httpx
from bs4 import BeautifulSoup

from app.jp_companies import (
    CURATED_JP_COMPANIES,
    POPULAR_JP_STOCKS,
    translate_industry,
    translate_sector,
)
from app.mindmap_builder import build_company_mindmap
from app.models import (
    AnnualDividendPoint,
    CompanyAnalysisResponse,
    ExternalLinks,
    FinancialYear,
    GrowthPeriodMetric,
    LongTermGrowth,
    NewsItem,
    PricePoint,
    SegmentItem,
    ShikihoData,
    StockQuote,
    SuggestItem,
    ValuationMetrics,
)

logger = logging.getLogger(__name__)

JST = timezone(timedelta(hours=9))
CODE_PATTERN = re.compile(r"^[0-9][0-9A-Z]{3}$")

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
)

# TTLキャッシュ（5分）
_ANALYSIS_CACHE: Dict[Tuple[str, str], Tuple[float, CompanyAnalysisResponse]] = {}
_HISTORY_CACHE: Dict[Tuple[str, str], Tuple[float, List[PricePoint]]] = {}
_SUGGEST_CACHE: Dict[str, Tuple[float, List[SuggestItem]]] = {}
CACHE_TTL_SECONDS = 300


class _YahooFinanceClient:
    """純粋Python (httpx) による軽量 Yahoo Finance API クライアント（Cookie + Crumb管理付き）"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._client = httpx.Client(
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "application/json,text/html,*/*",
                "Accept-Language": "ja,en-US;q=0.9,en;q=0.8",
            },
            follow_redirects=True,
            timeout=10.0,
        )
        self._crumb: Optional[str] = None
        self._crumb_fetched_at: float = 0.0

    def _ensure_crumb(self, force: bool = False) -> Optional[str]:
        with self._lock:
            now = time.time()
            if not force and self._crumb and (now - self._crumb_fetched_at < 1800):
                return self._crumb
            try:
                self._client.get("https://fc.yahoo.com", timeout=6.0)
                resp = self._client.get(
                    "https://query2.finance.yahoo.com/v1/test/getcrumb", timeout=6.0
                )
                if resp.status_code == 200 and resp.text and "Too Many" not in resp.text:
                    self._crumb = resp.text.strip()
                    self._crumb_fetched_at = now
                    return self._crumb
            except Exception as exc:
                logger.debug("Yahoo crumb fetch failed: %s", exc)
            return self._crumb

    def fetch_chart(self, ticker: str, period: str = "1y") -> Dict[str, Any]:
        if period == "50y":
            p2 = int(time.time())
            p1 = p2 - 50 * 365 * 86400
            url = (
                f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}"
                f"?period1={p1}&period2={p2}&interval=1mo&events=div&includePrePost=false"
            )
        else:
            valid_ranges = {
                "1mo": ("1mo", "1d"),
                "3mo": ("3mo", "1d"),
                "6mo": ("6mo", "1d"),
                "1y": ("1y", "1d"),
                "3y": ("3y", "1wk"),
                "5y": ("5y", "1wk"),
            }
            rng, interval = valid_ranges.get(period, ("1y", "1d"))
            url = (
                f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}"
                f"?range={rng}&interval={interval}&includePrePost=false"
            )
        try:
            resp = self._client.get(url, timeout=8.0)
            if resp.status_code != 200:
                return {}
            data = resp.json()
            results = data.get("chart", {}).get("result")
            if isinstance(results, list) and results:
                return results[0]
        except Exception as exc:
            logger.debug("Yahoo chart fetch error for %s: %s", ticker, exc)
        return {}

    def fetch_fundamentals_timeseries(self, ticker: str) -> Dict[str, List[Tuple[str, float]]]:
        """Yahoo fundamentals-timeseries API からBS/PL/CF年次データを一括取得"""
        p2 = int(time.time())
        p1 = p2 - 10 * 365 * 86400
        types = ",".join(
            [
                "annualCurrentAssets",
                "annualAvailableForSaleSecurities",
                "annualInvestmentsAndAdvances",
                "annualTotalLiabilitiesNetMinorityInterest",
                "annualTotalAssets",
                "annualStockholdersEquity",
                "annualTotalRevenue",
                "annualOperatingIncome",
                "annualNetIncome",
                "annualOperatingCashFlow",
                "annualFreeCashFlow",
            ]
        )
        url = f"https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/{ticker}"
        out: Dict[str, List[Tuple[str, float]]] = {}
        try:
            resp = self._client.get(url, params={"type": types, "period1": p1, "period2": p2}, timeout=8.0)
            if resp.status_code != 200:
                return {}
            results = resp.json().get("timeseries", {}).get("result") or []
            for row in results:
                meta_types = row.get("meta", {}).get("type") or []
                if not meta_types:
                    continue
                key = meta_types[0]
                entries = row.get(key) or []
                parsed: List[Tuple[str, float]] = []
                for item in entries:
                    as_of = item.get("asOfDate")
                    val = _safe_float((item.get("reportedValue") or {}).get("raw"))
                    if as_of and val is not None:
                        parsed.append((str(as_of), val))
                if parsed:
                    parsed.sort(key=lambda x: x[0])
                    out[key] = parsed
        except Exception as exc:
            logger.debug("Yahoo fundamentals-timeseries error for %s: %s", ticker, exc)
        return out

    def fetch_quote_summary(self, ticker: str) -> Dict[str, Any]:
        modules = ",".join(
            [
                "price",
                "summaryDetail",
                "defaultKeyStatistics",
                "financialData",
                "assetProfile",
                "incomeStatementHistory",
                "balanceSheetHistory",
                "cashflowStatementHistory",
                "institutionOwnership",
            ]
        )
        for attempt in range(2):
            crumb = self._ensure_crumb(force=(attempt == 1))
            if not crumb:
                return {}
            url = (
                f"https://query2.finance.yahoo.com/v10/finance/quoteSummary/{ticker}"
                f"?modules={modules}&crumb={crumb}"
            )
            try:
                resp = self._client.get(url, timeout=8.0)
                if resp.status_code in (401, 403) and attempt == 0:
                    continue
                if resp.status_code != 200:
                    return {}
                data = resp.json()
                results = data.get("quoteSummary", {}).get("result")
                if isinstance(results, list) and results:
                    return results[0]
                return {}
            except Exception as exc:
                logger.debug("Yahoo quoteSummary error for %s: %s", ticker, exc)
        return {}

    def fetch_news(self, ticker: str) -> List[NewsItem]:
        url = f"https://query2.finance.yahoo.com/v1/finance/search?q={ticker}&newsCount=6&quotesCount=0"
        items: List[NewsItem] = []
        try:
            resp = self._client.get(url, timeout=6.0)
            if resp.status_code != 200:
                return []
            raw_news = resp.json().get("news", [])
            for entry in raw_news[:6]:
                title = entry.get("title")
                if not title:
                    continue
                pub_str = None
                if entry.get("providerPublishTime"):
                    try:
                        dt = datetime.fromtimestamp(int(entry["providerPublishTime"]), tz=JST)
                        pub_str = dt.strftime("%Y-%m-%d")
                    except Exception:
                        pass
                items.append(
                    NewsItem(
                        title=title,
                        publisher=entry.get("publisher"),
                        published_at=pub_str,
                        link=entry.get("link"),
                    )
                )
        except Exception as exc:
            logger.debug("Yahoo news error for %s: %s", ticker, exc)
        return items


_YAHOO = _YahooFinanceClient()


def normalize_code(raw: str) -> str:
    """全角文字や .T サフィックス、'7203 トヨタ自動車' 形式から証券コード（4文字）を抽出・正規化"""
    if not raw:
        return ""
    trans = str.maketrans(
        "０１２３４５６７８９ＡＢＣＤＥＦＧＨＩＪＫＬＭＮＯＰＱＲＳＴＵＶＷＸＹＺａｂｃｄｅｆｇｈｉｊｋｌｍｎｏｐｑｒｓｔｕｖｗｘｙｚ　",
        "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz ",
    )
    cleaned = raw.translate(trans).strip().upper()
    # "7203 トヨタ自動車" のように先頭に証券コードがある場合を抽出
    m_head = re.match(r"^([0-9][0-9A-Z]{3})(?:\.T)?(?:\s+|$)", cleaned)
    if m_head:
        return m_head.group(1)
    if cleaned.endswith(".T"):
        cleaned = cleaned[:-2]
    return cleaned


def _kata_to_hira(text: str) -> str:
    """カタカナをひらがなへ正規化（検索マッチ精度向上用）"""
    out = []
    for ch in text:
        code = ord(ch)
        if 0x30A1 <= code <= 0x30F6:
            out.append(chr(code - 0x60))
        else:
            out.append(ch)
    return "".join(out)


def _format_market_label(raw_market: str) -> str:
    mapping = {
        "東証PRM": "東証プライム",
        "東証STD": "東証スタンダード",
        "東証GRT": "東証グロース",
    }
    return mapping.get(raw_market, raw_market or "東証上場")


def _fetch_yahoo_jp_suggestions(query: str, limit: int = 10) -> List[SuggestItem]:
    """Yahoo!ファイナンス日本版の銘柄検索から東証上場企業候補をリアルタイム取得"""
    url = "https://finance.yahoo.co.jp/search/"
    headers = {
        "User-Agent": USER_AGENT,
        "Accept-Language": "ja,en-US;q=0.9,en;q=0.8",
    }
    results: List[SuggestItem] = []
    seen: set[str] = set()
    try:
        with httpx.Client(timeout=4.0, follow_redirects=True) as client:
            resp = client.get(url, params={"query": query}, headers=headers)
            if resp.status_code != 200:
                return []
            soup = BeautifulSoup(resp.text, "html.parser")
            for a in soup.find_all("a", href=re.compile(r"^/quote/[0-9][0-9A-Z]{3}\.T$")):
                m = re.match(r"^/quote/([0-9][0-9A-Z]{3})\.T$", a["href"])
                if not m:
                    continue
                code = m.group(1)
                if code in seen:
                    continue
                seen.add(code)

                header = a.find("header")
                raw_name = header.get_text("", strip=True) if header else a.get_text("", strip=True)
                name = re.sub(r"\s+", " ", raw_name).strip()
                if not name:
                    continue

                lis = [li.get_text("", strip=True) for li in a.find_all("li")]
                raw_market = next(
                    (
                        x
                        for x in lis
                        if x.startswith(("東証", "名証", "福証", "札証"))
                    ),
                    "東証上場",
                )
                market = _format_market_label(raw_market)

                # ローカル辞書に業種があれば補完
                pop = next((s for s in POPULAR_JP_STOCKS if s["code"] == code), None)
                sector = pop["sector"] if pop else market
                results.append(
                    SuggestItem(code=code, name=name, sector=sector, market=market)
                )
                if len(results) >= limit:
                    break
    except Exception as exc:
        logger.debug("Yahoo JP suggest fetch failed for %s: %s", query, exc)
    return results


def resolve_jp_code(raw_input: str) -> str:
    """証券コードまたは企業名から日本上場企業の証券コードを解決する"""
    code = normalize_code(raw_input)
    if is_valid_jp_code(code):
        return code

    query = (raw_input or "").strip()
    if not query:
        raise ValueError("証券コード（例: 7203）または企業名（例: トヨタ）を入力してください。")

    # 企業名で候補検索して最有力候補のコードを採用
    suggestions = search_suggestions(query)
    if suggestions:
        return suggestions[0].code

    raise LookupError(
        f"「{query}」に一致する日本の上場企業が見つかりませんでした。証券コード（4桁）または別の企業名でお試しください。"
    )


def is_valid_jp_code(code: str) -> bool:
    return bool(CODE_PATTERN.match(code))


def _raw(obj: Any) -> Any:
    """Yahoo quoteSummary の {'raw': 123.4, 'fmt': '...'} 構造から raw 値を展開"""
    if isinstance(obj, dict) and "raw" in obj:
        return obj["raw"]
    return obj


def _safe_float(val: Any) -> Optional[float]:
    val = _raw(val)
    if val is None:
        return None
    try:
        f = float(val)
        if math.isnan(f) or math.isinf(f):
            return None
        return f
    except (ValueError, TypeError):
        return None


def _safe_int(val: Any) -> Optional[int]:
    f = _safe_float(val)
    if f is None:
        return None
    return int(round(f))


def _normalize_percent(val: Any, already_pct_threshold: float = 1.5) -> Optional[float]:
    f = _safe_float(val)
    if f is None:
        return None
    if abs(f) <= already_pct_threshold:
        return round(f * 100.0, 2)
    return round(f, 2)


def _unescape_rsc_text(raw: str) -> str:
    """Next.js RSC文字列内のエスケープを解除"""
    return (
        raw.replace("\\\\n", "\n")
        .replace("\\n", "\n")
        .replace('\\"', '"')
        .replace("\\\\", "\\")
        .strip()
    )


def _fetch_yahoo_jp_profile(code: str) -> Dict[str, Any]:
    """Yahoo!ファイナンス日本版の公開プロフィールから日本語社名・特色・連結事業等を補完"""
    url = f"https://finance.yahoo.co.jp/quote/{code}.T/profile"
    headers = {
        "User-Agent": USER_AGENT,
        "Accept-Language": "ja,en-US;q=0.9,en;q=0.8",
    }
    result: Dict[str, Any] = {}
    try:
        with httpx.Client(timeout=4.5, follow_redirects=True) as client:
            resp = client.get(url, headers=headers)
            if resp.status_code != 200:
                return {}
            html = resp.text
            soup = BeautifulSoup(html, "html.parser")

            if soup.title:
                m = re.match(r"^(.+?)【\d[0-9A-Z]{3}】", soup.title.get_text(strip=True))
                if m:
                    result["name"] = m.group(1).strip()

            if "name" not in result:
                h1 = soup.find("h1")
                if h1:
                    txt = h1.get_text(" ", strip=True)
                    txt = re.sub(r"\s*の企業情報.*$", "", txt).strip()
                    txt = re.sub(r"\s*[\(（]\d[0-9A-Z]{3}[\)）]\s*$", "", txt).strip()
                    if txt and len(txt) <= 60:
                        result["name"] = txt

            # Next.js RSCペイロードから【特色】【連結事業】を抽出
            m_feat = re.search(
                r'\\?"title\\?"\s*:\s*\\?"特色\\?"\s*,\s*\\?"text\\?"\s*:\s*\\?"(.*?)\\?"(?=,|\})',
                html,
            )
            if m_feat:
                feat_txt = _unescape_rsc_text(m_feat.group(1))
                feat_txt = re.sub(r"^【特色】\s*", "", feat_txt).strip()
                if feat_txt:
                    result["feature"] = feat_txt

            m_seg = re.search(
                r'\\?"title\\?"\s*:\s*\\?"(?:連結事業|単独事業)\\?"\s*,\s*\\?"text\\?"\s*:\s*\\?"(.*?)\\?"(?=,|\})',
                html,
            )
            if m_seg:
                seg_txt = _unescape_rsc_text(m_seg.group(1))
                if seg_txt:
                    result["segments_text"] = seg_txt

            for row in soup.find_all("tr"):
                th = row.find("th")
                td = row.find("td")
                if not th or not td:
                    continue
                key = th.get_text(" ", strip=True)
                val = td.get_text(" ", strip=True)
                if not val or val == "-":
                    continue
                if "特色" in key and "feature" not in result:
                    result["feature"] = val
                elif ("連結事業" in key or "単独事業" in key) and "segments_text" not in result:
                    result["segments_text"] = val
                elif "本社所在地" in key:
                    result["headquarters"] = re.sub(r"\[周辺地図\]", "", val).strip()
                elif "業種分類" in key:
                    result["sector"] = val
                elif "設立年月日" in key:
                    result["established"] = val
                elif "市場名" in key:
                    result["market"] = val
                elif "決算" in key and "fiscal_year_end" not in result:
                    result["fiscal_year_end"] = val
                elif "代表者名" in key:
                    result["ceo"] = val
                elif "従業員数（連結）" in key or ("従業員数" in key and "employees" not in result):
                    m_emp = re.search(r"([\d,]+)\s*人", val)
                    if m_emp:
                        result["employees"] = int(m_emp.group(1).replace(",", ""))
    except Exception as exc:
        logger.debug("Yahoo JP profile fetch skipped for %s: %s", code, exc)
    return result


def _parse_segments_text(text: str) -> List[SegmentItem]:
    """例: '【連結事業】\nテストシステム事業90(51)、サービス他10(8)\n【海外】\n98(2026.3)' をパース"""
    # 【海外】以降の補足行を分離
    main_line = re.split(r"【海外】|【輸出】", text)[0]
    cleaned = re.sub(r"^【[^】]+】\s*", "", main_line).strip()
    cleaned = cleaned.replace("\n", "")
    cleaned = re.sub(r"[（(]\d{4}\.\d+[)）]$", "", cleaned).strip()
    parts = re.split(r"[、,]", cleaned)
    segments: List[SegmentItem] = []
    for part in parts:
        p = part.strip()
        if not p:
            continue
        m = re.match(r"^([^\d(（]+?)\s*(\d+(?:\.\d+)?)\s*(?:\(([^)]+)\))?", p)
        if m:
            seg_name = m.group(1).strip()
            share = float(m.group(2))
            margin_note = f" / 営業利益率目安 {m.group(3)}%" if m.group(3) else ""
            if seg_name:
                segments.append(
                    SegmentItem(
                        name=seg_name,
                        share=share,
                        description=f"売上構成比 {share:.0f}%{margin_note}",
                    )
                )
        elif len(p) <= 30:
            segments.append(SegmentItem(name=p, share=None, description=p))
    return segments[:8]


def _parse_chart_points(chart_result: Dict[str, Any]) -> List[PricePoint]:
    timestamps = chart_result.get("timestamp") or []
    indicators = chart_result.get("indicators", {}).get("quote") or []
    if not timestamps or not indicators:
        return []
    q = indicators[0]
    opens = q.get("open") or []
    highs = q.get("high") or []
    lows = q.get("low") or []
    closes = q.get("close") or []
    volumes = q.get("volume") or []

    points: List[PricePoint] = []
    for i, ts in enumerate(timestamps):
        close = _safe_float(closes[i] if i < len(closes) else None)
        if close is None:
            continue
        dt_str = datetime.fromtimestamp(int(ts), tz=JST).strftime("%Y-%m-%d")
        points.append(
            PricePoint(
                date=dt_str,
                open=_safe_float(opens[i] if i < len(opens) else None),
                high=_safe_float(highs[i] if i < len(highs) else None),
                low=_safe_float(lows[i] if i < len(lows) else None),
                close=round(close, 2),
                volume=_safe_int(volumes[i] if i < len(volumes) else None),
            )
        )
    return points


def _parse_annual_dividends(chart_result: Dict[str, Any]) -> List[AnnualDividendPoint]:
    """Yahoo chart の events.dividends から年次1株配当額推移を算出"""
    events = chart_result.get("events") or {}
    divs = events.get("dividends") or {}
    if not isinstance(divs, dict) or not divs:
        return []
    by_year: Dict[int, float] = {}
    for _, item in divs.items():
        if not isinstance(item, dict):
            continue
        ts = item.get("date")
        amt = _safe_float(item.get("amount"))
        if ts is None or amt is None or amt < 0:
            continue
        yr = datetime.fromtimestamp(int(ts), tz=JST).year
        by_year[yr] = by_year.get(yr, 0.0) + amt

    return [
        AnnualDividendPoint(year=str(yr), dividend=round(val, 2))
        for yr, val in sorted(by_year.items())
    ]


def _parse_financial_history(
    summary: Dict[str, Any],
    shares_outstanding: Optional[float],
    ts_data: Optional[Dict[str, List[Tuple[str, float]]]] = None,
    annual_dividends: Optional[List[AnnualDividendPoint]] = None,
) -> Tuple[List[FinancialYear], Dict[str, Optional[float]]]:
    history: List[FinancialYear] = []
    extra: Dict[str, Optional[float]] = {
        "total_assets": None,
        "total_equity": None,
        "equity_ratio": None,
        "operating_cashflow": None,
        "free_cashflow": None,
        "current_assets": None,
        "investment_securities": None,
        "total_liabilities": None,
    }
    ts_data = ts_data or {}
    div_by_year: Dict[str, float] = {d.year: d.dividend for d in (annual_dividends or [])}

    # 1. fundamentals-timeseries を優先して過去決算を統合（なければ summary の incomeStatementHistory）
    by_date: Dict[str, Dict[str, Optional[float]]] = {}
    for field_key, ts_key in [
        ("revenue", "annualTotalRevenue"),
        ("operating_income", "annualOperatingIncome"),
        ("net_income", "annualNetIncome"),
    ]:
        for as_of, val in ts_data.get(ts_key, []):
            period_key = as_of[:7].replace("-", "/")
            by_date.setdefault(period_key, {})[field_key] = val

    if not by_date:
        inc_list = (
            summary.get("incomeStatementHistory", {}).get("incomeStatementHistory") or []
        )
        for stmt in inc_list:
            end_date = stmt.get("endDate", {})
            if isinstance(end_date, dict) and end_date.get("fmt"):
                period_key = end_date["fmt"][:7].replace("-", "/")
                by_date[period_key] = {
                    "revenue": _safe_float(stmt.get("totalRevenue")),
                    "operating_income": _safe_float(stmt.get("operatingIncome"))
                    or _safe_float(stmt.get("ebit")),
                    "net_income": _safe_float(stmt.get("netIncome")),
                }

    prev_rev: Optional[float] = None
    for period_str in sorted(by_date.keys()):
        row = by_date[period_str]
        rev = row.get("revenue")
        op_inc = row.get("operating_income")
        net_inc = row.get("net_income")
        if rev is None and op_inc is None and net_inc is None:
            continue

        op_margin = (
            round((op_inc / rev) * 100.0, 2)
            if rev and op_inc is not None and rev != 0
            else None
        )
        rev_growth = (
            round(((rev - prev_rev) / abs(prev_rev)) * 100.0, 2)
            if rev is not None and prev_rev and prev_rev != 0
            else None
        )
        eps_est = (
            round(net_inc / shares_outstanding, 2)
            if net_inc is not None and shares_outstanding and shares_outstanding > 0
            else None
        )
        yr_key = period_str[:4]
        dps = div_by_year.get(yr_key)
        payout = (
            round((dps / eps_est) * 100.0, 1)
            if dps is not None and eps_est is not None and eps_est > 0
            else None
        )
        # 異常な外れ値（赤字ギリギリで500%超など）は表示用に上限キャップせず素直に記録しつつ極端値を抑制
        if payout is not None and payout > 300:
            payout = round(payout, 1)

        prev_rev = rev if rev is not None else prev_rev
        history.append(
            FinancialYear(
                period=period_str,
                revenue=rev,
                operating_income=op_inc,
                net_income=net_inc,
                eps=eps_est,
                dividend_per_share=dps,
                payout_ratio=payout,
                operating_margin=op_margin,
                revenue_growth=rev_growth,
            )
        )

    def _latest_ts(key: str) -> Optional[float]:
        arr = ts_data.get(key)
        return arr[-1][1] if arr else None

    # 2. BS / CF は timeseries 優先、欠損分は quoteSummary から補完
    bs_list = summary.get("balanceSheetHistory", {}).get("balanceSheetStatements") or []
    latest_bs = bs_list[0] if bs_list else {}
    assets = _latest_ts("annualTotalAssets") or _safe_float(latest_bs.get("totalAssets"))
    equity = _latest_ts("annualStockholdersEquity") or _safe_float(
        latest_bs.get("totalStockholderEquity")
    )
    current_assets = _latest_ts("annualCurrentAssets") or _safe_float(
        latest_bs.get("totalCurrentAssets")
    )
    inv_sec = (
        _latest_ts("annualAvailableForSaleSecurities")
        or _latest_ts("annualInvestmentsAndAdvances")
        or _safe_float(latest_bs.get("longTermInvestments"))
    )
    total_liab = _latest_ts("annualTotalLiabilitiesNetMinorityInterest") or _safe_float(
        latest_bs.get("totalLiab")
    )
    if total_liab is None and assets is not None and equity is not None:
        total_liab = max(0.0, assets - equity)

    extra["total_assets"] = assets
    extra["total_equity"] = equity
    extra["current_assets"] = current_assets
    extra["investment_securities"] = inv_sec
    extra["total_liabilities"] = total_liab
    if assets and equity is not None and assets > 0:
        extra["equity_ratio"] = round((equity / assets) * 100.0, 2)

    cf_list = summary.get("cashflowStatementHistory", {}).get("cashflowStatements") or []
    latest_cf = cf_list[0] if cf_list else {}
    op_cf = _latest_ts("annualOperatingCashFlow") or _safe_float(
        latest_cf.get("totalCashFromOperatingActivities")
    )
    fcf = _latest_ts("annualFreeCashFlow")
    if fcf is None and op_cf is not None:
        capex = _safe_float(latest_cf.get("capitalExpenditures"))
        if capex is not None:
            fcf = op_cf + capex if capex < 0 else op_cf - capex
    extra["operating_cashflow"] = op_cf
    extra["free_cashflow"] = fcf

    return history[-6:], extra


def _parse_major_shareholders(summary: Dict[str, Any]) -> List[Dict[str, Any]]:
    ownership = summary.get("institutionOwnership", {}).get("ownershipList") or []
    holders: List[Dict[str, Any]] = []
    for item in ownership[:6]:
        name = str(item.get("organization", "")).strip()
        pct = _safe_float(item.get("pctHeld"))
        shares = _safe_int(item.get("position"))
        if name:
            ratio = round(pct * 100.0, 2) if pct is not None and pct <= 1.0 else (round(pct, 2) if pct is not None else None)
            holders.append({"name": name, "ratio": ratio, "shares": shares})
    return holders


def _grade_cagr(cagr: float) -> str:
    if cagr >= 15.0:
        return "超高成長"
    if cagr >= 9.0:
        return "高成長"
    if cagr >= 4.0:
        return "堅調成長"
    if cagr >= 0.0:
        return "緩やか成長"
    return "調整・停滞"


def _downsample_closes(points: List[PricePoint], max_points: int = 28) -> List[float]:
    if not points:
        return []
    if len(points) <= max_points:
        return [round(p.close, 2) for p in points]
    step = (len(points) - 1) / (max_points - 1)
    return [round(points[int(round(i * step))].close, 2) for i in range(max_points)]


def _calc_growth_metric(
    points: List[PricePoint], target_years: int, label: str
) -> Optional[GrowthPeriodMetric]:
    """月足/日足リストから指定年数（または最長収録期間）の成長度合いを算出"""
    valid = [p for p in points if p.close is not None and p.close > 0]
    if len(valid) < 2:
        return None

    end_pt = valid[-1]
    end_dt = datetime.strptime(end_pt.date, "%Y-%m-%d")
    cutoff_dt = end_dt - timedelta(days=int(target_years * 365.25))

    # cutoff_dt 以降の最初のポイント（cutoffに最も近い開始点）を選択
    start_idx = 0
    for i, pt in enumerate(valid):
        pt_dt = datetime.strptime(pt.date, "%Y-%m-%d")
        if pt_dt >= cutoff_dt:
            start_idx = i
            break

    start_pt = valid[start_idx]
    start_dt = datetime.strptime(start_pt.date, "%Y-%m-%d")
    actual_days = (end_dt - start_dt).days
    if actual_days < 180 or start_pt.close <= 0:
        return None

    actual_years = round(actual_days / 365.25, 1)
    multiple = end_pt.close / start_pt.close
    total_return_pct = (multiple - 1.0) * 100.0
    cagr_pct = ((multiple ** (1.0 / max(0.5, actual_years))) - 1.0) * 100.0
    value_1m = int(round(100 * multiple))  # 100万円投資時の評価額（万円）

    slice_pts = valid[start_idx:]
    return GrowthPeriodMetric(
        label=label,
        target_years=target_years,
        actual_years=actual_years,
        start_date=start_pt.date[:7],
        end_date=end_pt.date[:7],
        start_price=round(start_pt.close, 1),
        end_price=round(end_pt.close, 1),
        total_return_pct=round(total_return_pct, 1),
        multiple=round(multiple, 2),
        cagr_pct=round(cagr_pct, 2),
        value_of_1m_yen=value_1m,
        grade=_grade_cagr(cagr_pct),
        sparkline=_downsample_closes(slice_pts, 28),
    )


def _compute_long_term_growth(long_points: List[PricePoint]) -> Optional[LongTermGrowth]:
    if len(long_points) < 6:
        return None
    g10 = _calc_growth_metric(long_points, 10, "過去10年")
    g30 = _calc_growth_metric(long_points, 30, "過去30年")
    if g10 is None and g30 is None:
        return None
    return LongTermGrowth(ten_year=g10, thirty_year=g30)


def _build_external_links(code: str, website: Optional[str]) -> ExternalLinks:
    return ExternalLinks(
        yahoo_finance_jp=f"https://finance.yahoo.co.jp/quote/{code}.T",
        kabutan=f"https://kabutan.jp/stock/?code={code}",
        shikiho_online=f"https://shikiho.toyokeizai.net/stocks/{code}",
        minkabu=f"https://minkabu.jp/stock/{code}",
        ir_bank=f"https://irbank.net/{code}",
        company_website=website,
    )


def get_price_history(raw_code: str, period: str = "1y") -> List[PricePoint]:
    code = normalize_code(raw_code)
    if not is_valid_jp_code(code):
        raise ValueError("証券コードは4桁の英数字（例: 7203）で入力してください。")

    cache_key = (code, period)
    now = time.time()
    cached = _HISTORY_CACHE.get(cache_key)
    if cached and now - cached[0] < CACHE_TTL_SECONDS:
        return cached[1]

    chart_res = _YAHOO.fetch_chart(f"{code}.T", period=period)
    points = _parse_chart_points(chart_res)
    if points:
        _HISTORY_CACHE[cache_key] = (now, points)
    return points


def get_company_analysis(raw_code: str, period: str = "1y") -> CompanyAnalysisResponse:
    """証券コードまたは企業名から日本上場企業のマインドマップ・株価・四季報風データを統合取得"""
    code = resolve_jp_code(raw_code)

    cache_key = (code, period)
    now = time.time()
    cached = _ANALYSIS_CACHE.get(cache_key)
    if cached and now - cached[0] < CACHE_TTL_SECONDS:
        return cached[1]

    ticker_symbol = f"{code}.T"
    curated = CURATED_JP_COMPANIES.get(code)
    popular_match = next((s for s in POPULAR_JP_STOCKS if s["code"] == code), None)

    chart_res = _YAHOO.fetch_chart(ticker_symbol, period=period)
    chart_50y_res = chart_res if period == "50y" else _YAHOO.fetch_chart(ticker_symbol, period="50y")
    summary = _YAHOO.fetch_quote_summary(ticker_symbol)
    ts_data = _YAHOO.fetch_fundamentals_timeseries(ticker_symbol)
    news = _YAHOO.fetch_news(ticker_symbol)

    price_history = _parse_chart_points(chart_res)
    if price_history:
        _HISTORY_CACHE[(code, period)] = (now, price_history)

    price_history_50y = (
        price_history if period == "50y" else _parse_chart_points(chart_50y_res)
    )
    if price_history_50y:
        _HISTORY_CACHE[(code, "50y")] = (now, price_history_50y)

    annual_dividends = _parse_annual_dividends(chart_50y_res)
    long_term_growth = _compute_long_term_growth(price_history_50y)

    chart_meta = chart_res.get("meta") or {}
    p_mod = summary.get("price") or {}
    sd_mod = summary.get("summaryDetail") or {}
    ks_mod = summary.get("defaultKeyStatistics") or {}
    fd_mod = summary.get("financialData") or {}
    ap_mod = summary.get("assetProfile") or {}

    live_ok = bool(price_history or p_mod.get("regularMarketPrice") or chart_meta.get("regularMarketPrice"))

    # キュレーション未登録銘柄は Yahoo!ファイナンス日本版から日本語社名・特色・連結事業等を補完
    jp_profile: Dict[str, Any] = {}
    if not curated:
        jp_profile = _fetch_yahoo_jp_profile(code)
        if jp_profile.get("name"):
            live_ok = True

    if not live_ok and not curated:
        raise LookupError(
            f"証券コード「{code}」に該当する日本の上場企業データが見つかりませんでした。東証の上場銘柄コードかご確認ください。"
        )

    # --- 株価クォート ---
    price = (
        _safe_float(p_mod.get("regularMarketPrice"))
        or _safe_float(fd_mod.get("currentPrice"))
        or _safe_float(chart_meta.get("regularMarketPrice"))
        or (price_history[-1].close if price_history else None)
    )
    prev_close = (
        _safe_float(p_mod.get("regularMarketPreviousClose"))
        or _safe_float(sd_mod.get("previousClose"))
        or _safe_float(chart_meta.get("chartPreviousClose"))
        or (price_history[-2].close if len(price_history) >= 2 else None)
    )
    change = _safe_float(p_mod.get("regularMarketChange"))
    change_pct_raw = _safe_float(p_mod.get("regularMarketChangePercent"))
    change_pct = (
        round(change_pct_raw * 100.0, 2)
        if change_pct_raw is not None and abs(change_pct_raw) < 1.5
        else (round(change_pct_raw, 2) if change_pct_raw is not None else None)
    )
    if change is None and price is not None and prev_close is not None:
        change = round(price - prev_close, 2)
    if change_pct is None and change is not None and prev_close and prev_close != 0:
        change_pct = round((change / prev_close) * 100.0, 2)

    quote = StockQuote(
        price=round(price, 2) if price is not None else None,
        previous_close=round(prev_close, 2) if prev_close is not None else None,
        change=round(change, 2) if change is not None else None,
        change_percent=change_pct,
        open=_safe_float(p_mod.get("regularMarketOpen")) or _safe_float(sd_mod.get("open")),
        day_high=_safe_float(p_mod.get("regularMarketDayHigh")) or _safe_float(sd_mod.get("dayHigh")) or _safe_float(chart_meta.get("regularMarketDayHigh")),
        day_low=_safe_float(p_mod.get("regularMarketDayLow")) or _safe_float(sd_mod.get("dayLow")) or _safe_float(chart_meta.get("regularMarketDayLow")),
        volume=_safe_int(p_mod.get("regularMarketVolume")) or _safe_int(sd_mod.get("volume")) or _safe_int(chart_meta.get("regularMarketVolume")),
        avg_volume=_safe_int(sd_mod.get("averageVolume")),
        fifty_two_week_high=_safe_float(sd_mod.get("fiftyTwoWeekHigh")) or _safe_float(chart_meta.get("fiftyTwoWeekHigh")),
        fifty_two_week_low=_safe_float(sd_mod.get("fiftyTwoWeekLow")) or _safe_float(chart_meta.get("fiftyTwoWeekLow")),
        currency=str(p_mod.get("currency") or chart_meta.get("currency") or "JPY"),
        market_state=p_mod.get("marketState"),
        updated_at=datetime.now(tz=JST).strftime("%Y-%m-%d %H:%M JST"),
    )

    # 決算推移 & BS/CF抽出
    market_cap_val = _safe_float(p_mod.get("marketCap")) or _safe_float(sd_mod.get("marketCap"))
    shares_out = _safe_float(ks_mod.get("sharesOutstanding"))
    if shares_out is None and market_cap_val and price and price > 0:
        shares_out = market_cap_val / price

    financial_history, bs_extra = _parse_financial_history(
        summary, shares_out, ts_data=ts_data, annual_dividends=annual_dividends
    )
    major_shareholders = _parse_major_shareholders(summary)

    # ネットキャッシュ & ネットキャッシュ比率
    # ネットキャッシュ = 流動資産 + 投資有価証券 × 0.7 - 負債合計
    cur_assets = bs_extra.get("current_assets")
    inv_sec = bs_extra.get("investment_securities")
    tot_liab = bs_extra.get("total_liabilities")
    net_cash: Optional[float] = None
    if cur_assets is not None and tot_liab is not None:
        net_cash = cur_assets + (inv_sec or 0.0) * 0.7 - tot_liab
    net_cash_ratio: Optional[float] = (
        round(net_cash / market_cap_val, 3)
        if net_cash is not None and market_cap_val and market_cap_val > 0
        else None
    )

    # 配当利回りの安全な算出
    div_rate = _safe_float(sd_mod.get("dividendRate"))
    raw_div_yield = _safe_float(sd_mod.get("dividendYield"))
    div_yield: Optional[float] = None
    if div_rate is not None and price and price > 0:
        calc_y = round((div_rate / price) * 100.0, 2)
        if 0 <= calc_y <= 25:
            div_yield = calc_y
    if div_yield is None and raw_div_yield is not None:
        div_yield = round(raw_div_yield * 100.0, 2) if raw_div_yield < 0.35 else round(raw_div_yield, 2)

    metrics = ValuationMetrics(
        market_cap=market_cap_val,
        per_trailing=_safe_float(sd_mod.get("trailingPE")),
        per_forward=_safe_float(sd_mod.get("forwardPE")) or _safe_float(ks_mod.get("forwardPE")),
        pbr=_safe_float(ks_mod.get("priceToBook")),
        dividend_yield=div_yield,
        dividend_rate=div_rate,
        payout_ratio=_normalize_percent(sd_mod.get("payoutRatio")),
        roe=_normalize_percent(fd_mod.get("returnOnEquity")),
        roa=_normalize_percent(fd_mod.get("returnOnAssets")),
        operating_margin=_normalize_percent(fd_mod.get("operatingMargins")),
        profit_margin=_normalize_percent(fd_mod.get("profitMargins")),
        equity_ratio=bs_extra.get("equity_ratio"),
        eps_trailing=_safe_float(ks_mod.get("trailingEps")),
        eps_forward=_safe_float(ks_mod.get("forwardEps")),
        bps=_safe_float(ks_mod.get("bookValue")),
        beta=_safe_float(sd_mod.get("beta")) or _safe_float(ks_mod.get("beta")),
        revenue_ttm=_safe_float(fd_mod.get("totalRevenue")),
        operating_cashflow=_safe_float(fd_mod.get("operatingCashflow")) or bs_extra.get("operating_cashflow"),
        free_cashflow=_safe_float(fd_mod.get("freeCashflow")) or bs_extra.get("free_cashflow"),
        total_cash=_safe_float(fd_mod.get("totalCash")),
        total_debt=_safe_float(fd_mod.get("totalDebt")),
        total_assets=bs_extra.get("total_assets"),
        total_equity=bs_extra.get("total_equity"),
        current_assets=cur_assets,
        investment_securities=inv_sec,
        total_liabilities=tot_liab,
        net_cash=net_cash,
        net_cash_ratio=net_cash_ratio,
        shares_outstanding=shares_out,
    )

    # --- 企業名・業種・四季報風データ ---
    english_name = (
        p_mod.get("longName")
        or p_mod.get("shortName")
        or chart_meta.get("longName")
        or chart_meta.get("shortName")
    )
    name = (
        (curated["name"] if curated else None)
        or jp_profile.get("name")
        or (popular_match["name"] if popular_match else None)
        or english_name
        or f"日本上場企業 ({code})"
    )

    sector = (
        (curated["sector"] if curated else None)
        or jp_profile.get("sector")
        or (popular_match["sector"] if popular_match else None)
        or translate_sector(ap_mod.get("sector"))
    )
    industry = (
        (curated["industry"] if curated else None)
        or translate_industry(ap_mod.get("industry"))
    )
    market = (
        (curated["market"] if curated else None)
        or jp_profile.get("market")
        or (popular_match["market"] if popular_match else None)
        or "東証上場"
    )

    segments: List[SegmentItem] = []
    if curated and curated.get("segments"):
        segments = [SegmentItem(**s) for s in curated["segments"]]
    elif jp_profile.get("segments_text"):
        segments = _parse_segments_text(jp_profile["segments_text"])

    ceo = jp_profile.get("ceo")
    if not ceo and isinstance(ap_mod.get("companyOfficers"), list) and ap_mod["companyOfficers"]:
        first_officer = ap_mod["companyOfficers"][0]
        if isinstance(first_officer, dict):
            ceo = first_officer.get("name")

    hq = (curated.get("headquarters") if curated else None) or jp_profile.get("headquarters")
    if not hq:
        parts = [ap_mod.get("state"), ap_mod.get("city"), ap_mod.get("address1")]
        hq = " ".join([p for p in parts if p]) or None

    feature = (
        (curated["feature"] if curated else None)
        or jp_profile.get("feature")
        or f"{sector}（{industry}）を展開する日本の東証上場企業。"
    )
    business_summary = (
        (curated["feature"] if curated else None)
        or jp_profile.get("feature")
        or ap_mod.get("longBusinessSummary")
        or feature
    )

    commentary_headline = curated.get("commentary_headline") if curated else None
    commentary = curated.get("commentary") if curated else None
    if not commentary_headline:
        if financial_history and financial_history[-1].revenue_growth is not None:
            g = financial_history[-1].revenue_growth
            if g >= 10:
                commentary_headline = "【増収拡大】"
            elif g >= 2:
                commentary_headline = "【堅調推移】"
            elif g >= -3:
                commentary_headline = "【横ばい圏】"
            else:
                commentary_headline = "【調整局面】"
        elif metrics.dividend_yield and metrics.dividend_yield >= 3.5:
            commentary_headline = "【高配当注目】"
        else:
            commentary_headline = "【事業展開】"

    if not commentary:
        bits = []
        if financial_history:
            latest_fy = financial_history[-1]
            if latest_fy.revenue_growth is not None:
                direction = "増収" if latest_fy.revenue_growth >= 0 else "減収"
                bits.append(
                    f"直近本決算（{latest_fy.period}期）の売上高は前年比{latest_fy.revenue_growth:+.1f}%の{direction}。"
                )
        if metrics.operating_margin is not None:
            bits.append(f"営業利益率は{metrics.operating_margin:.1f}%。")
        if metrics.pbr is not None and metrics.per_trailing is not None:
            bits.append(f"足元の指標はPER {metrics.per_trailing:.1f}倍、PBR {metrics.pbr:.2f}倍水準。")
        if metrics.dividend_yield is not None:
            bits.append(f"配当利回りは{metrics.dividend_yield:.2f}%。")
        commentary = "".join(bits) or f"{sector}領域を主軸に事業を展開。最新の決算・IR開示は外部リンクより確認可能。"

    employees = _safe_int(ap_mod.get("fullTimeEmployees")) or jp_profile.get("employees")

    shikiho = ShikihoData(
        feature=feature,
        business_summary=business_summary,
        commentary_headline=commentary_headline,
        commentary=commentary,
        segments=segments,
        headquarters=hq,
        established=(curated.get("established") if curated else None) or jp_profile.get("established"),
        listed_market=market,
        fiscal_year_end=(curated.get("fiscal_year_end") if curated else None) or jp_profile.get("fiscal_year_end"),
        employees=employees,
        ceo=ceo,
        website=ap_mod.get("website"),
        major_shareholders=major_shareholders,
        financial_history=financial_history,
        strengths=curated.get("strengths", []) if curated else [],
        growth_themes=curated.get("growth_themes", []) if curated else [],
        risks=curated.get("risks", []) if curated else [],
        key_brands_or_subsidiaries=curated.get("brands", []) if curated else [],
    )

    mindmap = build_company_mindmap(
        code=code,
        name=name,
        sector=sector,
        industry=industry,
        quote=quote,
        metrics=metrics,
        shikiho=shikiho,
        news=news,
        long_term_growth=long_term_growth,
    )

    data_source = (
        "live+curated" if (live_ok and curated) else ("live" if live_ok else "curated_fallback")
    )

    response = CompanyAnalysisResponse(
        code=code,
        ticker=ticker_symbol,
        name=name,
        english_name=english_name,
        sector=sector,
        industry=industry,
        market=market,
        data_source=data_source,
        quote=quote,
        metrics=metrics,
        shikiho=shikiho,
        long_term_growth=long_term_growth,
        mindmap=mindmap,
        price_history=price_history,
        annual_dividends=annual_dividends,
        news=news,
        external_links=_build_external_links(code, ap_mod.get("website")),
    )

    _ANALYSIS_CACHE[cache_key] = (now, response)
    return response


def search_suggestions(query: str) -> List[SuggestItem]:
    """証券コード・企業名（漢字/かな/カナ/英字）・業種による日本上場企業サジェスト"""
    raw_q = (query or "").strip()
    if not raw_q:
        return [
            SuggestItem(
                code=s["code"], name=s["name"], sector=s["sector"], market=s["market"]
            )
            for s in POPULAR_JP_STOCKS[:10]
        ]

    cache_key = raw_q.lower()
    now = time.time()
    cached = _SUGGEST_CACHE.get(cache_key)
    if cached and now - cached[0] < CACHE_TTL_SECONDS:
        return cached[1]

    code_q = normalize_code(raw_q)
    norm_q = _kata_to_hira(raw_q.lower())

    matches: List[SuggestItem] = []
    seen_codes: set[str] = set()

    # 1. ローカル主要銘柄辞書から即座にマッチ（コード・社名・よみ・通称・業種）
    for item in POPULAR_JP_STOCKS:
        name_norm = _kata_to_hira(item["name"].lower())
        yomi_norm = _kata_to_hira(item.get("yomi", "").lower())
        sector_norm = _kata_to_hira(item["sector"].lower())
        if (
            (code_q and item["code"].startswith(code_q))
            or norm_q in name_norm
            or (yomi_norm and norm_q in yomi_norm)
            or norm_q in sector_norm
        ):
            matches.append(
                SuggestItem(
                    code=item["code"],
                    name=item["name"],
                    sector=item["sector"],
                    market=item["market"],
                )
            )
            seen_codes.add(item["code"])
        if len(matches) >= 10:
            break

    # 2. 候補が十分でない場合はYahoo!ファイナンス日本版から東証全銘柄を検索補完
    if len(matches) < 10:
        remote_items = _fetch_yahoo_jp_suggestions(raw_q, limit=10)
        for r_item in remote_items:
            if r_item.code not in seen_codes:
                matches.append(r_item)
                seen_codes.add(r_item.code)
            if len(matches) >= 10:
                break

    _SUGGEST_CACHE[cache_key] = (now, matches)
    return matches
