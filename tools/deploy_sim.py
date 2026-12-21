"""A disposable local host. Never reads application state or calls a provider."""
import json

import deploy_static as static
from deploy import before, digest, require, save


class Simulation:
    def __init__(self, state, intent, previous):
        self.root = state / "site"
        self.backup = state / "previous"
        self.file = state / "synthetic.json"
        self.operation = digest(intent)
        self.old, self.new = before(intent), intent["candidate"]
        if self.file.exists():
            self.data = json.loads(self.file.read_bytes())
            return
        require(previous is not None, "supply --previous-frontend for simulation")
        files = static.archive_bytes(previous, self.old["frontend"]["assets"])
        self.root.mkdir()
        (self.root / "assets").mkdir()
        for name, body in files.items():
            (self.root / name).write_bytes(body)
        image = self.old["backend"]["ociIndex"]
        self.data = dict(backend=self.old["backend"], frontend=self.old["frontend"]["source"],
                         instance="old", healthy=True, maintenance=False, compatible=True,
                         owners=["old"], binding=image, idle=True, sessions=["synthetic"],
                         policy=dict(storage="fixture", expiry="2031-01-03", credentialExpiry="2031-01-04",
                                     limits=[25, 500000], grant=[50, 1000000, digest("original prefix")]),
                         totals=dict(attempts=26, units=53000, micros=530000),
                         events=[dict(event="allowance_activated", at=0, grant="original"),
                                 dict(event="opened", at=0, imageDigest=image),
                                 dict(event="attempt", at=1, attempt=26)])
        self.persist()

    def persist(self):
        save(self.file, self.data)

    def inspect(self):
        keys = ("backend", "frontend", "instance", "healthy", "maintenance", "compatible")
        return dict({k: self.data[k] for k in keys}, mount=str(self.root.stat().st_ino),
                    startReceipt=self.data.get("startReceipt"))

    def fetch(self, name):
        # Mirror the Caddy SPA fallback, including its misleading 200 status.
        path = self.root / name
        if not path.is_file():
            path = self.root / "index.html"
        return 200, sorted(static.MIME[path.suffix])[0], path.read_bytes()

    def stage_static(self, archive):
        self.archive = archive
        static.stage(self.root, archive, self.new["frontend"]["assets"], self.old["frontend"]["assets"], self.backup)

    def switch(self):
        static.switch(self.root, self.archive, self.new["frontend"]["assets"], previous=self.old["frontend"]["assets"])
        self.data["frontend"] = self.new["frontend"]["source"]
        self.persist()

    def restore(self):
        static.restore(self.root, self.backup, self.old["frontend"]["assets"], candidate=self.new["frontend"]["assets"])
        self.data["frontend"] = self.old["frontend"]["source"]
        self.persist()

    def stage_image(self):
        self.staged = self.new["backend"].copy()
        return self.staged

    def close_traffic(self):
        self.data["maintenance"] = True
        self.persist()

    def open_traffic(self):
        require(self.data["healthy"] and self.data["maintenance"], "cannot open")
        self.data["maintenance"] = False
        self.persist()

    def account(self, anchor):
        d = self.data
        events = d["events"]
        last = events[-1]
        valid = sum(e["event"] == "allowance_activated" for e in events) == 1
        if last["event"] == "opened":
            valid = valid and last.get("imageDigest") == d["binding"]
        # No provider traffic in simulation, so even a changed suffix is unexpected.
        return dict(owners=d["owners"], image=d["binding"], idle=d["idle"], policy=digest(d["policy"]),
                    totals=digest(d["totals"]), history=digest(events), prefix=digest(events[:-1]),
                    event=last["event"], reason=last.get("reason"), valid=valid,
                    preserved=bool(anchor and digest(events) == anchor["history"]))

    def stop(self):
        d = self.data
        require(d["maintenance"] and d["idle"] and d["owners"] == [d["instance"]], "still active")
        d["events"].append(dict(event="closed", reason="shutdown", at=len(d["events"])))
        d.update(owners=[], instance=None, healthy=False, sessions=[])
        self.persist()

    def rebind(self, image, history):
        d = self.data
        require(d["maintenance"] and not d["owners"] and not d["instance"]
                and digest(d["events"]) == history and self.staged["ociIndex"] == image, "rebind blocked")
        d["binding"] = image
        self.persist()

    def start(self):
        d = self.data
        require(d["maintenance"] and not d["owners"] and d["binding"] == self.staged["ociIndex"], "start blocked")
        receipt = dict(operation=self.operation, instance="new", image=d["binding"], stopped=digest(d["events"]))
        d["events"].append(dict(event="opened", at=len(d["events"]), imageDigest=d["binding"]))
        d.update(owners=["new"], instance="new", backend=self.staged, healthy=True, startReceipt=receipt)
        self.persist()
