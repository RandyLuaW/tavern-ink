import base64
import unittest
from unittest.mock import MagicMock, patch
from urllib.parse import quote

import browser_search


class BrowserSearchTests(unittest.TestCase):
    def test_public_links(self):
        url = "https://example.org/terms"
        value = base64.urlsafe_b64encode(url.encode()).decode().rstrip("=")
        self.assertEqual(browser_search.public_url("https://www.bing.com/ck/a?u=a1" + value), url)
        self.assertEqual(browser_search.public_url("https://duckduckgo.com/l/?uddg=" + quote(url)), url)
        for link in ("http://example.org", "https://localhost", "https://127.0.0.1/a",
                     "https://user@example.org", "https://www.bing.com/ck/a?u=a1!"):
            self.assertFalse(browser_search.public_url(link))

    @patch("browser_search.time.sleep")
    def test_irrelevant_hits_try_next_engine(self, _):
        browser = MagicMock()
        page = browser.new_context.return_value.new_page.return_value
        page.goto.return_value.status = 200
        page.locator.return_value.evaluate_all.side_effect = [
            [["https://example.org/grey", "Grey", "grey 和 gray 的区别"]],
            [["https://example.org/game", "游戏资料", "GREY   WARDENS（灰袍守护者）"]]]
        result = browser_search.search(browser, "Grey Wardens Dragon Age", "Grey Wardens")
        self.assertEqual([r["url"] for r in result["results"]], ["https://example.org/game"])

    @patch("browser_search.time.sleep")
    def test_no_evidence_is_distinct_from_failed_search(self, _):
        browser = MagicMock()
        page = browser.new_context.return_value.new_page.return_value
        page.goto.return_value.status = 200
        page.locator.return_value.evaluate_all.return_value = [
            ["https://example.org/a", "Mirage", "unrelated"]]
        self.assertEqual(browser_search.search(browser, "Mira", "Mira"), {"results": []})
        page.goto.return_value.status = 403
        self.assertIn("error", browser_search.search(browser, "Mira", "Mira"))

    @patch("browser_search.time.sleep")
    def test_fallback(self, _):
        browser = MagicMock()
        first, second = MagicMock(), MagicMock()
        browser.new_context.side_effect = [first, second]
        first.new_page.return_value.goto.return_value.status = 503
        page = second.new_page.return_value
        page.goto.return_value.status = 200
        page.locator.return_value.evaluate_all.return_value = [
            ["https://example.org/a", "Title", "A  term"],
            ["https://example.org/a", "Title", "A  term"],
            ["http://example.org/b", "Title", "B"]]
        result = browser_search.search(browser, "Grey Wardens")
        self.assertIn(quote("Grey Wardens 中文译名"), page.goto.call_args.args[0])
        self.assertEqual(result, {"results": [{"url": "https://example.org/a",
                                               "title": "Title", "snippet": "A term"}]})
        first.close.assert_called_once()
        second.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
