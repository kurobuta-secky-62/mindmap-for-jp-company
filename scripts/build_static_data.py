"""
GitHub Pages 向けの静的データセット生成スクリプト
- 日本の主要上場企業（100社 + 任意追加コード）の最新株価・財務指標・四季報風データ・
  マインドマップ・1年日足＆5年週足チャートを data/ 配下に JSON 出力します。
- GitHub Actions（日次/手動実行）からも同じスクリプトを呼び出して最新化します。
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

BASE_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE_DIR))

from app.jp_companies import POPULAR_JP_STOCKS
from app.stock_service import (
    get_company_analysis,
    get_price_history,
    is_valid_jp_code,
    normalize_code,
)

JST = timezone(timedelta(hours=9))
DATA_DIR = BASE_DIR / "data"
COMPANIES_DIR = DATA_DIR / "companies"


def fetch_one_company(code: str, meta_info: Optional[Dict[str, str]] = None) -> Optional[Dict[str, Any]]:
    """1銘柄分の完全データ（1年日足 + 5年週足）を取得してJSON保存用dictを返す"""
    for attempt in range(2):
        try:
            analysis = get_company_analysis(code, period="1y")
            payload = analysis.model_dump()
            # 3Y / 5Y 切替用に 5年週足、50Y 超長期用に最大50年月足を取得して同梱
            hist_5y = get_price_history(code, period="5y")
            hist_50y = get_price_history(code, period="50y")
            payload["price_history_5y"] = [p.model_dump() for p in hist_5y]
            payload["price_history_50y"] = [p.model_dump() for p in hist_50y]
            payload["yomi"] = (meta_info or {}).get("yomi", "")
            return payload
        except Exception as exc:
            if attempt == 0:
                time.sleep(0.8)
            else:
                print(f"[SKIP] {code}: {exc}", flush=True)
    return None


def main() -> None:
    parser = argparse.ArgumentParser(description="Build static JSON dataset for GitHub Pages")
    parser.add_argument(
        "--codes",
        type=str,
        default="",
        help="カンマ区切りの追加・限定証券コード (例: 7203,6758,9843)",
    )
    parser.add_argument(
        "--only-specified",
        action="store_true",
        help="--codes で指定した銘柄のみ更新し、既存の data/companies/*.json を保持する",
    )
    parser.add_argument("--workers", type=int, default=6, help="並列取得スレッド数")
    args = parser.parse_args()

    COMPANIES_DIR.mkdir(parents=True, exist_ok=True)

    meta_map: Dict[str, Dict[str, str]] = {
        s["code"]: s for s in POPULAR_JP_STOCKS
    }

    extra_codes: List[str] = []
    if args.codes.strip():
        for raw in args.codes.split(","):
            c = normalize_code(raw)
            if is_valid_jp_code(c):
                extra_codes.append(c)

    if args.only_specified and extra_codes:
        target_codes = list(dict.fromkeys(extra_codes))
    else:
        # 既にある既存カスタム銘柄も維持して更新対象に含める
        existing_codes = [p.stem for p in COMPANIES_DIR.glob("*.json") if is_valid_jp_code(p.stem)]
        target_codes = list(
            dict.fromkeys(list(meta_map.keys()) + existing_codes + extra_codes)
        )

    print(f"Fetching {len(target_codes)} Japanese listed companies (workers={args.workers})...", flush=True)
    started = time.time()

    updated_count = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        future_map = {
            pool.submit(fetch_one_company, code, meta_map.get(code)): code
            for code in target_codes
        }
        for idx, fut in enumerate(concurrent.futures.as_completed(future_map), start=1):
            code = future_map[fut]
            data = fut.result()
            if data:
                out_path = COMPANIES_DIR / f"{code}.json"
                out_path.write_text(
                    json.dumps(data, ensure_ascii=False, separators=(",", ":")),
                    encoding="utf-8",
                )
                updated_count += 1
            if idx % 15 == 0 or idx == len(target_codes):
                print(f"Progress: {idx}/{len(target_codes)} (saved: {updated_count})", flush=True)

    # 全保存済み JSON から stocks_index.json を再構築
    index_items: List[Dict[str, Any]] = []
    # POPULAR_JP_STOCKS の並び順を優先しつつ、追加銘柄もすべて収録
    ordered_codes = list(meta_map.keys()) + sorted(
        p.stem for p in COMPANIES_DIR.glob("*.json") if p.stem not in meta_map
    )
    seen = set()
    for code in ordered_codes:
        if code in seen:
            continue
        seen.add(code)
        f_path = COMPANIES_DIR / f"{code}.json"
        if not f_path.exists():
            continue
        try:
            obj = json.loads(f_path.read_text(encoding="utf-8"))
            base_meta = meta_map.get(code, {})
            index_items.append(
                {
                    "code": obj["code"],
                    "name": obj["name"],
                    "yomi": obj.get("yomi") or base_meta.get("yomi", ""),
                    "sector": obj.get("sector") or base_meta.get("sector", ""),
                    "market": obj.get("market") or base_meta.get("market", "東証上場"),
                    "price": (obj.get("quote") or {}).get("price"),
                    "change_percent": (obj.get("quote") or {}).get("change_percent"),
                }
            )
        except Exception as exc:
            print(f"[WARN] failed to index {code}: {exc}", flush=True)

    now_jst = datetime.now(tz=JST).strftime("%Y-%m-%d %H:%M JST")
    (DATA_DIR / "stocks_index.json").write_text(
        json.dumps(index_items, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    (DATA_DIR / "meta.json").write_text(
        json.dumps(
            {
                "updated_at": now_jst,
                "company_count": len(index_items),
                "mode": "static_github_pages",
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )

    elapsed = time.time() - started
    print(
        f"Done in {elapsed:.1f}s! Indexed {len(index_items)} companies in {DATA_DIR}.",
        flush=True,
    )


if __name__ == "__main__":
    main()
