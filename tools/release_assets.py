"""Check the local entry point and its direct references in a static release."""
import re
from html.parser import HTMLParser
from urllib.parse import unquote, urlsplit


def _local_path(value):
    if not value or value.strip().startswith("///") or re.search(r"[\\\x00-\x1f\x7f]", value):
        raise ValueError("Invalid asset URL")
    url = urlsplit(value.strip())
    if url.scheme or url.netloc:
        if url.scheme in ("", "http", "https") and url.hostname:
            return None
        raise ValueError("Unsupported asset URL")

    # index.html is served at the root. Decode once, without changing path boundaries.
    path = url.path.removeprefix("/")
    if not path or re.search(r"%(?![0-9a-fA-F]{2})|%2[fF]", path):
        raise ValueError("Invalid local asset path")
    decoded = unquote(path, errors="strict")
    parts = decoded.split("/")
    if ({"", ".."}.intersection(parts) or parts[-1] == "."
            or re.search(r"[:\\\x00-\x1f\x7f]|%[a-fA-F0-9]{2}", decoded)):
        raise ValueError("Unsafe local asset path")
    return "/".join(part for part in parts if part != ".")


class _Index(HTMLParser):
    INERT = {"template", "noscript", "textarea", "title", "iframe"}
    LINKS = {"stylesheet", "icon", "apple-touch-icon", "mask-icon", "modulepreload", "preload"}
    JS_TYPES = {"", "module", "text/javascript", "application/javascript", "text/ecmascript", "application/ecmascript"}

    def __init__(self, assets):
        super().__init__()
        self.assets = assets
        self.entry = False
        self.inert_depth = 0

    def handle_endtag(self, tag):
        if tag in self.INERT and self.inert_depth:
            self.inert_depth -= 1

    def handle_starttag(self, tag, attrs):
        if tag in self.INERT:
            self.inert_depth += 1
        if self.inert_depth:
            return
        attributes = dict(reversed(attrs))  # Browsers use the first occurrence.
        if tag == "base" and attributes.get("href", "/") not in ("/", "./"):
            raise ValueError("Unsupported base URL in index.html")
        if tag == "script" and "src" in attributes:
            ref = attributes["src"]
        elif tag == "link" and self.LINKS.intersection((attributes.get("rel") or "").lower().split()):
            ref = attributes.get("href")
        else:
            return
        path = _local_path(ref)
        if path is None:
            return
        if path not in self.assets:
            raise ValueError(f"Missing asset referenced by index.html: {path}")
        if tag == "script":
            kind = (attributes.get("type") or "").split(";", 1)[0].strip().lower()
            if kind in self.JS_TYPES and "nomodule" not in attributes and path.endswith((".js", ".mjs")):
                self.entry = True


def validate_index(html, assets):
    if not html:
        raise ValueError("Missing or empty index.html")
    parser = _Index(assets)
    parser.feed(html.decode("utf-8"))
    parser.close()
    if not parser.entry:
        raise ValueError("Missing local JavaScript entry point in index.html")
