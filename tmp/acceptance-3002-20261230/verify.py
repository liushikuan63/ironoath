"""Offline replay of #3002. In the extracted local ZIP run python -B -X utf8 verify.py (Pillow)."""
import hashlib
import json
from collections import Counter
from pathlib import Path
from PIL import Image, ImageChops

if not __debug__:
    raise SystemExit("Assertions must be enabled")
base = Path(__file__).resolve().parent


def read(name):
    return json.loads((base / name).read_bytes())


def sha(name):
    return hashlib.sha256((base / name).read_bytes()).hexdigest()


def passed(call):
    return call["http"] == 200 and call["code"] == 0 and not call.get("error")


files = read("SHA256.json")
assert set(files) == {f.name for f in base.iterdir() if f.is_file()} - {"SHA256.json"}
for name, digest in files.items():
    assert Path(name).name == name and sha(name) == digest, name
a, r, end = map(read, ("acceptance.json", "run.json", "end.json"))
assert a["files"] == {n: h for n, h in files.items() if n != "acceptance.json"}
first = read("first-end.json")
assert first["exit"] == 1 and first["log"] == sha("first.log") and first["probe"] == sha("first.mjs")
assert b"ReferenceError: stamp is not defined" in (base / "first.log").read_bytes()
assert end == a["run"] and end["exit"] == 0 and end["beforeEqualsAfter"]
assert end["log"] == sha("run.log") and end["probe"] == sha("login.mjs") and end["driver"] == sha("run.py")
assert a["inputs"] == read("inputs.json") and a["inputs"]["HEAD"] == "6293cdbf9464078713fa67002f2734c4c982a509"
assert r["finished"] and r["stop"]["planned"] and not r["outside"] and not r["errors"]
assert all(r[k].startswith("http://127.0.0.1:") for k in ("backend", "api", "preview"))
assert a["profile"] == r["profile"] == dict(latency=400, downloadThroughput=50000,
                                              uploadThroughput=50000, connectionType="cellular3g")
assert r["rule"] == dict(urlPattern=r["api"] + "/*", **r["profile"]) and r["holdMs"] == 7800
rule, = r["ruleIds"]
assert rule and a["scale"] == r["scale"]
assert [(t["up"], t["down"], t["received"]) for t in r["scale"]] == [(0, 0, 0), (80000, 0, 0), (0, 80000, 80000)]
echo, up, down = [t["ms"] for t in r["scale"]]
assert 380 <= echo < 800 and all(1450 <= v - echo <= 1850 for v in (up, down))
assert [f["id"] for f in r["phases"]] == ["scale", "exhaust", "refresh", "normal"]
scale, exhaust, refresh, normal = r["phases"]
assert len(scale["cdp"]) == 4 and all(t["rule"] == rule for t in scale["cdp"])
login = "/player/init"
notice = "网络不稳定，重试 3 次仍未接通，请检查网络"
retry = [f"网络不稳定，正在重试（第 {i} 次）" for i in range(1, 4)]
disk = a["inputs"]["client/temp/qa-01a2c33b/2927/b4/client/build/web-mobile/assets/main/index.js"]
assert disk == a["previewMain"]["disk"] == "6fd7748b9d90f36c0dd38f94daf0f1bdaf0d16cf9d4748d4c15860fe792bb1ce"
assert a["previewMain"]["destination"] == r["api"]
main = a["previewMain"]["served"]
assert main == "33c19319fcbcec01f19c334ab65fc8f890dd63bdec2d7fc70de708ba632e5e36"
tuning = exhaust["state"]["calls"][0]["config"]
net = tuning["tuning"]
assert tuning["latest"] == "1.0.0" and not tuning["force"]
assert [net[k] for k in ("requestTimeoutMs", "maxRetryAttempts", "retryBaseDelayMs", "retryMaxDelayMs")] == [5000, 3, 500, 8000]
for f in (exhaust, refresh, normal):
    s = f["state"]
    failed = f is exhaust
    n = 7 if failed else 20
    assert f["docs"] == 1 and f["mains"] == [main] and s["sameDevice"]
    assert [f[k] for k in ("sockets", "opens", "bound")] == ([0] * 3 if failed else [1] * 3)
    calls = s["calls"]
    assert calls[0]["path"] == "/ops/app/version" and passed(calls[0]) and calls[0]["config"] == tuning
    wire = [v for v in r["wire"] if v["phase"] == f["id"] and v["method"] != "OPTIONS"]
    cdp = [v for v in f["cdp"] if v["method"] != "OPTIONS"]
    assert len(calls) == len(wire) == len(cdp) == n
    assert Counter(v["path"] for v in wire) == Counter(v["path"] for v in calls)
    assert Counter((v["path"], v["method"]) for v in wire) == Counter((v["path"], v["method"]) for v in cdp)
    assert all(v.get("rule") == (None if f is normal else rule) for v in cdp)
    assert all(v.get("http") == 200 and "error" not in v for v in calls if not failed or v["path"] != login)
    assert all(v["status"] == 200 and not v["cancelled"] and not v["slow"] for v in wire if not failed or v["path"] != login)
    assert all("fail" not in v for v in cdp if not failed or v["path"] != login)
    req = [v for v in calls if v["path"] == login]
    attempts = [v for v in wire if v["path"] == login]
    assert all(v["method"] == "POST" for v in attempts)
    stats = a["phases"][f["id"]]
    assert stats["api"] == n and stats["logins"] == len(req) and stats["ws101"] == f["opens"]
    assert stats["wsBound"] == f["bound"] and stats["stageRows"] == s["stage"]
    if failed:
        assert len(req) == 4 and s["stage"] == 0
        assert len({v["bodySha"] for v in attempts}) == 1
        assert all(v["slow"] and v["cancelled"] and "forward" not in v for v in attempts)
        assert all(v["fail"] == "net::ERR_ABORTED" for v in cdp if v["path"] == login)
        assert all(v["error"] == "AbortError" and v["abort"] <= v["end"] and "http" not in v for v in req)
        elapsed = [v["end"] - v["at"] for v in req]
        gaps = [v["at"] - u["end"] for u, v in zip(req, req[1:])]
        assert all(4990 <= ms <= 5200 for ms in elapsed) and elapsed == stats["fetchMs"]
        assert all(0.75 * b <= gap <= 1.25 * b + 50 for b, gap in zip([500, 1000, 2000], gaps))
        assert gaps == stats["backoffMs"] and sum(elapsed) + sum(gaps) == stats["totalMs"]
        assert [v["text"] for v in s["changes"]] == [None, *retry, notice]
        for i, change in enumerate(s["changes"][1:]):
            assert req[i]["end"] <= change["at"] < (req[i+1]["at"] if i < 3 else r["stallRemoved"])
        startup, boot = [v for v in calls if v["path"] == "/ops/track/batch"]
        assert passed(startup) and startup["events"] == [{"name": "startup"}]
        assert startup["complete"]["at"] < req[-1]["end"] <= boot["at"]
        assert boot["events"] == [{"name": "panel_load_failed"}, {"name": "boot_check", "started": "false"}]
        assert passed(boot) and boot["reply"] == {"accepted": 2, "failed": 0}
        done = boot["complete"]
        assert s["text"] == done["text"] == notice and done["at"] <= r["stallRemoved"]
        assert s["at"] - done["at"] == stats["afterTrackMs"] >= 3500
        assert s["samples"] - done["sample"] == stats["afterTrackFrames"] > 0
        assert s["at"] - r["stallRemoved"] == stats["afterUnstallMs"] >= 3500
        assert s["at"] <= r["reload"] <= refresh["at"]
    else:
        ok, = req
        stages, = [v for v in calls if v["path"] == "/stage/list"]
        assert passed(ok) and ok["player"] and passed(stages) and s["stage"] == 3
        assert s["text"] is None and [v["text"] for v in s["changes"]] == [None]
        assert ok["complete"]["at"] - ok["at"] == stats["fetchMs"][0]
        assert ok["at"] < f["boundAt"] <= s["at"] and s["drawn"] <= s["at"]
        assert round(s["drawn"] - s["origin"]) == stats["toRowsMs"]
assert [v["path"] for v in refresh["state"]["calls"]] == [v["path"] for v in normal["state"]["calls"]]
ocr = {o["name"]: o["lines"] for o in read("screen.json")}
assert [v["name"] for v in r["shots"]] == ["retry2", "failed", "reported", "before-refresh", "refresh", "normal"]
images = {}
for shot in r["shots"]:
    name = shot["name"]
    assert shot["fileName"] == name + ".png" and sha(shot["fileName"]) == shot["sha"]
    with Image.open(base / shot["fileName"]) as im:
        assert im.format == "PNG" and im.size == (1920, 1080)
        images[name] = im.convert("RGB")
    if name in ("refresh", "normal"):
        assert shot["rows"] == 3 and shot["text"] is None and "网络不稳定" not in "".join(ocr[name])
        assert all(f"第{i}关边境哨站" in "".join(ocr[name]) for i in (1, 2, 3))
    else:
        assert shot["text"] == (retry[1] if name == "retry2" else notice)
        assert ocr[name][0] == shot["text"].replace(" ", "") and "更多" in ocr[name]
assert r["shots"][1]["at"] < boot["at"] < done["at"] <= r["shots"][2]["at"] <= r["stallRemoved"]
assert r["stallRemoved"] + 3500 <= r["shots"][3]["at"] < r["reload"]
assert ImageChops.difference(images["retry2"], images["failed"]).getbbox() == (657, 34, 1263, 86)
assert images["failed"].tobytes() == images["reported"].tobytes() == images["before-refresh"].tobytes()
assert images["refresh"].tobytes() == images["normal"].tobytes()
print(json.dumps(dict(verified=len(files), timeouts=elapsed, gaps=gaps, frames=a["phases"]["exhaust"]["afterTrackFrames"],
                      api=[7, 20, 20], ws101=[0, 1, 1], screenshots=6, offline=True)))
