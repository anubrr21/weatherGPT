import pytest

from app.services.alerts import parse_feed

RSS = b"""<rss><channel><item><title>Heavy rain</title><link>https://example.in/FetchXMLFile?identifier=11</link>
<guid>11</guid><author>IMD Hyderabad</author></item></channel></rss>"""

PAGE = """<html><head><META http-equiv="Content-Type" content="text/html"><link href="feed.css"></head><body>
<a href="https://example.in/rss_india.xml">All India feeds</a><dl>
<dd><a href="https://example.in/FetchXMLFile?identifier=21">Rain &amp; hail over Chamba</a></dd><dt><br></dt>
<dd><a href="https://example.in/FetchXMLFile?identifier=22">\u0918\u0928\u093e \u0915\u094b\u0939\u0930\u093e</a></dd>
<dd><a href="https://example.in/FetchXMLFile?identifier=21">Rain &amp; hail over Chamba</a></dd></dl></body></html>""".encode()


def test_reads_rss():
    assert parse_feed(RSS) == [{"link": "https://example.in/FetchXMLFile?identifier=11", "guid": "11", "title": "Heavy rain", "author": "IMD Hyderabad"}]


def test_reads_html_page_without_duplicates():
    entries = parse_feed(PAGE)
    assert [e["guid"] for e in entries] == ["21", "22"]
    assert entries[0]["title"] == "Rain & hail over Chamba"
    assert entries[1]["title"] == "\u0918\u0928\u093e \u0915\u094b\u0939\u0930\u093e"


def test_quiet_rss_is_not_an_error():
    assert parse_feed(b"<rss><channel></channel></rss>") == []


def test_unrecognised_page_is_an_error():
    with pytest.raises(ValueError):
        parse_feed(b"<html><body>Maintenance</body></html>")
