"""Exercise the same packaged frontend checks for new releases and existing archives."""
import hashlib
import io
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import release_prepare as prep
from release_evidence import frontend_inventory


ENTRY = '<script type="module" src="/assets/main.js"></script>'


class FrontendAssetTests(unittest.TestCase):
    def inventory(self, html, *extra):
        files = {"index.html": html.encode(), "assets/main.js": b"export {}", **dict.fromkeys(extra, b"fixture")}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "frontend.tar"
            with tarfile.open(path, "w") as tar:
                for name, data in files.items():
                    item = tarfile.TarInfo(name)
                    item.size = len(data)
                    tar.addfile(item, io.BytesIO(data))
            self.assertEqual(frontend_inventory(path),
                             {name: hashlib.sha256(data).hexdigest() for name, data in files.items()})

    def test_missing_script_even_with_another_valid_entry(self):
        with self.assertRaisesRegex(ValueError, "Missing asset"):
            self.inventory(ENTRY + '<script src="/assets/missing.js"></script>')

    def test_missing_stylesheet(self):
        with self.assertRaisesRegex(ValueError, "Missing asset"):
            self.inventory(ENTRY + '<link href="./assets/lost.css?v=1" rel="stylesheet">')

    def test_missing_favicon(self):
        with self.assertRaisesRegex(ValueError, "Missing asset"):
            self.inventory(ENTRY + '<link rel="shortcut icon" href="/favicon.svg#icon">')

    def test_indirect_chunks_need_no_html_reference(self):
        self.inventory(ENTRY, "assets/lazy.js", "assets/vendor.js")

    def test_relative_root_relative_and_external_urls(self):
        self.inventory("""
            <link rel="canonical" href="https://example.org/demo">
            <link rel="stylesheet" href="//cdn.example.org/theme.css">
            <script src="https://cdn.example.org/library.js"></script>
            <script type="module" src="./assets/main.js?v=1&amp;lang=he#entry"></script>
            <LINK HREF="assets/theme.css#dark" REL="StyleSheet">
            <link rel="icon" href="/fav%69con.svg?v=1">
            <link rel="modulepreload" href="/assets/shared.js?x=2">
            <link rel="preload" as="font" href="assets/font.woff2">
        """, "assets/theme.css", "favicon.svg", "assets/shared.js", "assets/font.woff2")

    def test_missing_preloads(self):
        for rel in ("preload", "modulepreload"):
            with self.subTest(rel=rel), self.assertRaisesRegex(ValueError, "Missing asset"):
                self.inventory(ENTRY + f'<link rel="{rel}" as="script" href="absent.js">')

    def test_entry_must_be_a_local_script(self):
        for html in (f"<!-- {ENTRY} -->", '<script src="//cdn.example.org/main.js"></script>',
                     '<link rel="modulepreload" href="assets/main.js">',
                     '<script type="application/json" src="assets/main.js"></script>',
                     '<script src="theme.css"></script>'):
            with self.subTest(html=html), self.assertRaisesRegex(ValueError, "JavaScript entry"):
                self.inventory(html, "theme.css")

    def test_inert_scripts_do_not_supply_the_entry_point(self):
        for inert in (f"<template>{ENTRY}</template>", f"<noscript>{ENTRY}</noscript>",
                      '<script nomodule src="assets/main.js"></script>'):
            with self.subTest(inert=inert):
                with self.assertRaisesRegex(ValueError, "JavaScript entry"):
                    self.inventory(inert)
                self.inventory(inert + ENTRY)

    def test_invalid_local_paths(self):
        for ref in ("", "#only", "?v=2", "../assets/main.js", "/%2e%2E/assets/main.js",
                    "assets/%2fmain.js", "assets%5Cmain.js", r"assets\main.js", "assets//main.js",
                    "///assets/main.js", "assets/%00main.js", "assets/%xx.js", "file:///assets/main.js"):
            with self.subTest(ref=ref), self.assertRaisesRegex(ValueError, "Invalid|Unsafe|Unsupported"):
                self.inventory(ENTRY + f'<link rel="icon" href="{ref}">')

    def test_fresh_build_rejects_the_same_broken_archive(self):
        def build(command, *, cwd, **kwargs):
            if "build" in command:
                dist = cwd / "client/dist"
                (dist / "assets").mkdir(parents=True)
                (dist / "assets/main.js").write_bytes(b"export {}")
                (dist / "index.html").write_text(ENTRY + '<link rel="icon" href="/missing.svg">')

        with (tempfile.TemporaryDirectory() as tmp, patch.object(prep, "sp") as runner,
              patch.object(prep, "git", return_value=b"1"), patch.object(prep, "blobs", return_value=[]),
              patch("shutil.which", return_value="npm")):
            runner.run.side_effect = build
            with self.assertRaisesRegex(ValueError, "Missing asset"):
                prep.frontend("target", "backend", Path(tmp))
            with self.assertRaisesRegex(ValueError, "Missing asset"):
                frontend_inventory(Path(tmp) / "frontend.tar")
