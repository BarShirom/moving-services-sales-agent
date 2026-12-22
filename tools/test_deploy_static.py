"""Synthetic static files and an injected HTTP reader. No site or container needed."""

import hashlib
import io
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import deploy_static as deploy


def hashes(data):
    return {name: hashlib.sha256(raw).hexdigest() for name, raw in data.items()}


def files(tag):
    return {"index.html": f'<script src="/assets/main-{tag}.js"></script>'.encode(),
            "favicon.svg": f"<svg>{tag}</svg>".encode(), f"assets/main-{tag}.js": tag.encode(),
            "assets/common.css": b"body {}"}


class StaticTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        self.root, self.backup, self.archive = base / "site", base / "backup", base / "new.tar"
        (self.root / "assets").mkdir(parents=True)
        self.old, self.new = files("old"), files("new")
        for name, data in self.old.items():
            (self.root / name).write_bytes(data)
        self.previous, self.assets = hashes(self.old), hashes(self.new)
        self.pack(self.new)

    def pack(self, data):
        with tarfile.open(self.archive, "w") as tar:
            for name, raw in data.items():
                member = tarfile.TarInfo(name)
                member.size = len(raw)
                tar.addfile(member, io.BytesIO(raw))

    def stage(self):
        deploy.stage(self.root, self.archive, self.assets, self.previous, self.backup)

    def switch(self):
        deploy.switch(self.root, self.archive, self.assets, previous=self.previous)

    def restore(self):
        deploy.restore(self.root, self.backup, self.previous, candidate=self.assets)

    def check(self, wanted):
        for name, data in wanted.items():
            self.assertEqual((self.root / name).read_bytes(), data)

    def test_staged_files_atomic_order_and_repeated_recovery(self):
        identity = self.root.stat()
        self.stage()
        self.check(self.old | {"assets/main-new.js": b"new"})
        with patch.object(deploy.os, "replace", wraps=os.replace) as replace:
            self.switch()
            self.assertEqual([args[1].name for args, _ in replace.call_args_list], ["favicon.svg", "index.html"])
            self.assertTrue(all(src.parent == dst.parent for (src, dst), _ in replace.call_args_list))
        self.check(self.new | {"assets/main-old.js": b"old"})
        self.restore()
        self.restore()
        self.check(self.old | {"assets/main-new.js": b"new"})
        self.assertTrue(os.path.samestat(identity, self.root.stat()))

    def test_restore_leaves_corrupt_candidate_only_asset_in_place(self):
        self.stage()
        self.switch()
        path = self.root / "assets/main-new.js"
        path.write_bytes(b"corrupt")
        identity = path.stat()
        self.restore()
        self.restore()
        self.check(self.old | {"assets/main-new.js": b"corrupt"})
        self.assertTrue(os.path.samestat(identity, path.stat()))

    def test_restore_rejects_corrupt_previous_or_shared_assets(self):
        self.stage()
        self.switch()
        for name in ("assets/main-old.js", "assets/common.css"):
            with self.subTest(name=name):
                path = self.root / name
                path.write_bytes(b"corrupt")
                with self.assertRaisesRegex(ValueError, "Immutable asset collision"):
                    self.restore()
                self.check({"index.html": self.new["index.html"], name: b"corrupt"})
                path.write_bytes(self.old[name])

    def test_restore_still_rejects_unsafe_candidate_only_file(self):
        self.stage()
        self.switch()
        os.link(self.root / "assets/main-new.js", self.root.parent / "alias")
        with self.assertRaisesRegex(ValueError, "Unsafe static file"):
            self.restore()
        self.check(self.new)

    def test_failure_between_favicon_and_index_can_restore(self):
        self.stage()
        replace = os.replace

        def interrupt(src, dst):
            if dst.name == "index.html":
                raise OSError("interrupted")
            replace(src, dst)

        with patch.object(deploy.os, "replace", interrupt), self.assertRaises(OSError):
            self.switch()
        self.assertEqual((self.root / "index.html").read_bytes(), self.old["index.html"])
        self.restore()
        self.check(self.old)

    def test_interrupted_staging_preserves_active_site(self):
        with patch.object(deploy.os, "link", side_effect=OSError), self.assertRaises(OSError):
            self.stage()
        self.check(self.old)
        self.restore()
        self.check(self.old)

    def test_staging_rejects_drift_collision_and_existing_backup(self):
        index = self.root / "index.html"
        index.write_bytes(b"drift")
        with self.assertRaises(ValueError):
            self.stage()
        index.write_bytes(self.old["index.html"])
        stale = self.root / "assets/main-new.js"
        stale.write_bytes(b"collision")
        with self.assertRaises(ValueError):
            self.stage()
        self.assertFalse(self.backup.exists())
        stale.unlink()
        self.backup.mkdir()
        with self.assertRaises(ValueError):
            self.stage()
        self.assertFalse(stale.exists())
        self.check(self.old)

    def test_archive_and_disk_rechecked_before_switch(self):
        self.stage()
        self.pack(self.new | {"assets/extra.js": b"extra"})
        with self.assertRaises(ValueError):
            self.switch()
        self.pack(self.new)
        (self.root / "assets/main-new.js").write_bytes(b"corrupt")
        with self.assertRaisesRegex(ValueError, "Immutable asset collision"):
            self.switch()
        (self.root / "assets/main-new.js").unlink()
        with self.assertRaises(ValueError):
            self.switch()
        self.restore()
        self.check(self.old)
        (self.root / "assets/main-new.js").write_bytes(b"new")
        (self.root / "index.html").write_bytes(b"other")
        for operation in (self.switch, self.restore):
            with self.assertRaises(ValueError):
                operation()
        self.assertEqual((self.root / "index.html").read_bytes(), b"other")

    def test_malformed_backup_is_not_applied(self):
        self.stage()
        self.switch()
        extra = self.backup / "assets/unexpected.js"
        extra.write_bytes(b"extra")
        with self.assertRaises(ValueError):
            self.restore()
        extra.unlink()
        (self.backup / "index.html").write_bytes(b"unexpected")
        with self.assertRaises(ValueError):
            self.restore()
        self.check(self.new)

    def test_unsafe_and_duplicate_archive_paths(self):
        for name in ("../away.js", "assets/Main-new.js", "assets/aux.js", "assets/CoM1.min.js", "config.json"):
            data = self.new | {name: b"extra"}
            self.pack(data)
            with self.subTest(name=name), self.assertRaises(ValueError):
                deploy.archive_bytes(self.archive, hashes(data))
        self.pack(self.new)
        with tarfile.open(self.archive, "a") as tar:
            tar.addfile(tarfile.TarInfo("index.html"))
        with self.assertRaises(ValueError):
            self.stage()
        self.check(self.old)

    def test_linked_target_not_replaced(self):
        other = self.root.parent / "foreign"
        other.write_bytes(b"new")
        os.link(other, self.root / "assets/main-new.js")
        with self.assertRaises(ValueError):
            self.stage()
        self.check(self.old)

    def test_archive_symlinks_and_unsafe_backup_rejected(self):
        self.backup = self.root / "private"
        with self.assertRaises(ValueError):
            self.stage()
        self.assertFalse(self.backup.exists())
        with tarfile.open(self.archive, "a") as tar:
            link = tarfile.TarInfo("assets/link.js")
            link.type, link.linkname = tarfile.SYMTYPE, "../index.html"
            tar.addfile(link)
        with self.assertRaises(ValueError):
            deploy.archive_bytes(self.archive, self.assets | {"assets/link.js": self.assets["index.html"]})

    def test_fetch_mime_and_exact_bodies_for_all_paths(self):
        mime = {".js": "text/javascript", ".html": "text/html", ".css": "text/css", ".svg": "image/svg+xml"}
        replies = {n: (200, mime[Path(n).suffix] + "; charset=utf-8", b) for n, b in self.new.items()}
        seen = []
        deploy.verify_served(self.assets, lambda n: seen.append(n) or replies[n])
        self.assertCountEqual(seen, self.assets.keys())
        js = "assets/main-new.js"
        for wrong in ((404, "text/javascript", b"new"), (200, "text/javascript", b"other"),
                      (200, "text/html", b"new"), replies["index.html"]):
            with self.subTest(reply=wrong), self.assertRaises(ValueError):
                deploy.verify_served(self.assets, (replies | {js: wrong}).__getitem__)


if __name__ == "__main__":
    unittest.main()
