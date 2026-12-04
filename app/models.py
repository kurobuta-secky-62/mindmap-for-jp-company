from __future__ import annotations

from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class MindMapNode(BaseModel):
    id: str
    label: str
    sublabel: Optional[str] = None
    category: str = "default"
    detail: Optional[str] = None
    badge: Optional[str] = None
    collapsed: bool = False
    children: List["MindMapNode"] = Field(default_factory=list)


MindMapNode.model_rebuild()


class PricePoint(BaseModel):
    date: str
    open: Optional[float] = None
    high: Optional[float] = None
    low: Optional[float] = None
    close: float
    volume: Optional[int] = None


class FinancialYear(BaseModel):
    period: str
    revenue: Optional[float] = None
    operating_income: Optional[float] = None
    net_income: Optional[float] = None
    eps: Optional[float] = None
    dividend_per_share: Optional[float] = None
    payout_ratio: Optional[float] = None
    operating_margin: Optional[float] = None
    revenue_growth: Optional[float] = None


class AnnualDividendPoint(BaseModel):
    year: str
    dividend: float


class SegmentItem(BaseModel):
    name: str
    share: Optional[float] = None  # percentage 0-100
    description: Optional[str] = None


class NewsItem(BaseModel):
    title: str
    publisher: Optional[str] = None
    published_at: Optional[str] = None
    link: Optional[str] = None


class StockQuote(BaseModel):
    price: Optional[float] = None
    previous_close: Optional[float] = None
    change: Optional[float] = None
    change_percent: Optional[float] = None
    open: Optional[float] = None
    day_high: Optional[float] = None
    day_low: Optional[float] = None
    volume: Optional[int] = None
    avg_volume: Optional[int] = None
    fifty_two_week_high: Optional[float] = None
    fifty_two_week_low: Optional[float] = None
    currency: str = "JPY"
    market_state: Optional[str] = None
    updated_at: Optional[str] = None


class ValuationMetrics(BaseModel):
    market_cap: Optional[float] = None
    per_trailing: Optional[float] = None
    per_forward: Optional[float] = None
    pbr: Optional[float] = None
    dividend_yield: Optional[float] = None  # percentage e.g. 2.85
    dividend_rate: Optional[float] = None
    payout_ratio: Optional[float] = None  # percentage
    roe: Optional[float] = None  # percentage
    roa: Optional[float] = None  # percentage
    operating_margin: Optional[float] = None  # percentage
    profit_margin: Optional[float] = None  # percentage
    equity_ratio: Optional[float] = None  # percentage
    eps_trailing: Optional[float] = None
    eps_forward: Optional[float] = None
    bps: Optional[float] = None
    beta: Optional[float] = None
    revenue_ttm: Optional[float] = None
    operating_cashflow: Optional[float] = None
    free_cashflow: Optional[float] = None
    total_cash: Optional[float] = None
    total_debt: Optional[float] = None
    total_assets: Optional[float] = None
    total_equity: Optional[float] = None
    current_assets: Optional[float] = None
    investment_securities: Optional[float] = None
    total_liabilities: Optional[float] = None
    net_cash: Optional[float] = None
    net_cash_ratio: Optional[float] = None
    shares_outstanding: Optional[float] = None


class ShikihoData(BaseModel):
    feature: str  # 【特色】
    business_summary: str  # 事業概要
    commentary_headline: Optional[str] = None  # 【見出し】例: 【堅調】【最高益】など
    commentary: Optional[str] = None  # 四季報風の解説・業績動向
    segments: List[SegmentItem] = Field(default_factory=list)  # 【連結事業】
    headquarters: Optional[str] = None
    established: Optional[str] = None
    listed_market: str = "東証プライム"
    fiscal_year_end: Optional[str] = None
    employees: Optional[int] = None
    ceo: Optional[str] = None
    website: Optional[str] = None
    major_shareholders: List[Dict[str, Any]] = Field(default_factory=list)
    financial_history: List[FinancialYear] = Field(default_factory=list)
    strengths: List[str] = Field(default_factory=list)
    growth_themes: List[str] = Field(default_factory=list)
    risks: List[str] = Field(default_factory=list)
    key_brands_or_subsidiaries: List[str] = Field(default_factory=list)


class ExternalLinks(BaseModel):
    yahoo_finance_jp: str
    kabutan: str
    shikiho_online: str
    minkabu: str
    ir_bank: str
    company_website: Optional[str] = None


class GrowthPeriodMetric(BaseModel):
    label: str  # "過去10年" / "過去30年"
    target_years: int
    actual_years: float
    start_date: str
    end_date: str
    start_price: float
    end_price: float
    total_return_pct: float
    multiple: float
    cagr_pct: float
    value_of_1m_yen: int
    grade: str  # "超高成長" / "高成長" / "堅調成長" / "緩やか" / "調整・停滞"
    sparkline: List[float] = Field(default_factory=list)


class LongTermGrowth(BaseModel):
    ten_year: Optional[GrowthPeriodMetric] = None
    thirty_year: Optional[GrowthPeriodMetric] = None


class CompanyAnalysisResponse(BaseModel):
    code: str
    ticker: str
    name: str
    english_name: Optional[str] = None
    sector: str
    industry: str
    market: str
    data_source: str  # "live", "live+curated", "curated_fallback"
    quote: StockQuote
    metrics: ValuationMetrics
    shikiho: ShikihoData
    long_term_growth: Optional[LongTermGrowth] = None
    mindmap: MindMapNode
    price_history: List[PricePoint] = Field(default_factory=list)
    annual_dividends: List[AnnualDividendPoint] = Field(default_factory=list)
    news: List[NewsItem] = Field(default_factory=list)
    external_links: ExternalLinks


class SuggestItem(BaseModel):
    code: str
    name: str
    sector: str
    market: str
