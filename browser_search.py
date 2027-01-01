"""Line-delimited JSON search worker. No persistent browser profile."""
import base64
import ipaddress
import json
import re
import sys
import time
import unicodedata
from urllib.parse import parse_qs, quote, urlsplit

ENGINES = (
    ("https://cn.bing.com/search?q={}&ensearch=0", "#b_results .b_algo", "h2 a", ".b_caption p, p"),
    ("https://html.duckduckgo.com/html/?q={}", ".result", ".result__a", ".result__snippet"),
)


def public_url(url):
    try:
        parts = urlsplit(url)
        args = parse_qs(parts.query)
        if parts.hostname in {"www.bing.com", "cn.bing.com"} and parts.path.startswith("/ck/"):
            value = args["u"][0]
            if not value.startswith("a1"):
                return None
            url = base64.urlsafe_b64decode(value[2:] + "===").decode("utf-8")
        elif parts.hostname in {"duckduckgo.com", "html.duckduckgo.com"}:
            url = args["uddg"][0]
        parts = urlsplit(url)
        host = (parts.hostname or "").rstrip(".")
        if parts.scheme != "https" or parts.username is not None or parts.port not in (None, 443):
            return None
        if "." not in host or host.endswith((".local", ".localhost", ".bing.com", ".duckduckgo.com")):
            return None
        try:
            if not ipaddress.ip_address(host).is_global:
                return None
        except ValueError:
            pass
        return url
    except (ValueError, KeyError, TypeError):
        return None


def normalized(text):
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def search(browser, query, source=""):
    encoded = quote(query + " 中文译名")
    # Search engines sometimes return dictionary hits for just the first word.
    term = normalized(source)
    pattern = re.escape(term)
    if re.match("[a-z0-9]", term):
        pattern = r"(?<![a-z0-9])" + pattern
    if term and re.match("[a-z0-9]", term[-1]):
        pattern += r"(?![a-z0-9])"
    match = re.compile(pattern).search
    completed = False
    for i, (template, items, heading, desc) in enumerate(ENGINES):
        if i:
            time.sleep(1)
        context = browser.new_context(locale="zh-CN")
        try:
            page = context.new_page()
            response = page.goto(template.format(encoded), timeout=6000, wait_until="domcontentloaded")
            if not response or response.status != 200:
                continue
            rows = page.locator(items).evaluate_all("""(items, [heading, desc]) =>
                items.slice(0, 15).map(item => {
                    const a = item.querySelector(heading)
                    return [a?.href || '', a?.textContent || '', item.querySelector(desc)?.textContent || '']
                })""", [heading, desc])
            if rows or page.locator("#b_results .b_no, .no-results, .result--no-result").count():
                completed = True
            results = {}
            for href, title, snippet in rows:
                url = public_url(href)
                title = " ".join(title.split())[:160]
                snippet = " ".join(snippet.split())[:450]
                if url and title and snippet and (match(normalized(title)) or match(normalized(snippet))):
                    results[url] = dict(url=url, title=title, snippet=snippet)
            if results:
                return {"results": list(results.values())[:6]}
        except Exception:
            continue
        finally:
            context.close()
    if completed:
        return {"results": []}
    return {"error": "搜索服务暂不可用或需要验证，请稍后重试。"}


def main():
    engine = browser = None
    try:
        for line in sys.stdin:
            try:
                data = json.loads(line)
                query = data.get("query") if isinstance(data, dict) else None
                if not isinstance(query, str) or not 1 <= len(query.strip()) <= 240:
                    result = {"error": "请输入 1 至 240 字的检索词。"}
                else:
                    if not engine:
                        from playwright.sync_api import sync_playwright
                        engine = sync_playwright().start()
                    if not browser or not browser.is_connected():
                        for channel in ("msedge", "chrome"):
                            try:
                                browser = engine.chromium.launch(channel=channel, headless=True, timeout=5000)
                                break
                            except Exception:
                                browser = None
                    result = search(browser, query.strip(), data.get("source", "")) if browser else {"error": "未能启动 Edge 或 Chrome。"}
            except (ValueError, TypeError):
                result = {"error": "检索请求格式错误。"}
            except Exception:
                result = {"error": "浏览器检索失败，请检查 Python Playwright 和浏览器安装。"}
            print(json.dumps(result, ensure_ascii=False), flush=True)
    finally:
        if browser:
            browser.close()
        if engine:
            engine.stop()


if __name__ == "__main__":
    main()
