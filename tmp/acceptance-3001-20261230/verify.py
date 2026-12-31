"""Offline evidence review. Run python -B -X utf8 verify.py with Pillow installed."""
import copy, hashlib, json, sys
from pathlib import Path
from PIL import Image, ImageChops

if not __debug__:
    sys.exit("Assertions must be enabled")
base = Path(__file__).resolve().parent

def read(name):
    return json.loads((base / name).read_bytes())

def sha(name):
    return hashlib.sha256((base / name).read_bytes()).hexdigest()

def rgb(name):
    with Image.open(base / name) as im:
        assert im.format == "PNG"
        return im.convert("RGB")

files = read("SHA256.json")
assert set(files) == {p.name for p in base.iterdir() if p.is_file()} - {"SHA256.json"}
for name, digest in files.items():
    assert Path(name).name == name and sha(name) == digest, name
a = read("acceptance.json")
raw, end, inputs = read("run.json"), read("end.json"), read("inputs.json")
assert all(files[name] == value for name, value in a["files"].items())
assert a["parent"] == inputs["HEAD"] == "5594ed40bc94d28b6f2dc2a147b28bfac258676a"
assert a["inputs"] == inputs and raw["passed"] and end["exit"] == 0 and end["beforeEqualsAfter"]
assert end["driver"] == sha("run.py") and end["probe"] == sha("notice.mjs")
assert end["log"] == sha("run.log")
assert raw["errors"] == raw["external"] == [] and raw["stop"]["planned"]
assert raw["docs"] == raw["sockets"] == raw["bound"] == 1
assert raw["mains"] == [raw["mainExpected"]] and raw["rewrites"] > 0
assert raw["mainSource"] == next(v for k, v in inputs.items() if k.endswith("assets/main/index.js"))
assert [n["key"] for n in raw["taps"]] == [
    "Nav-settings", "row-notice", "row-notice-back", "Nav-city",
    "Nav-settings", "row-notice", "row-notice-back", "Nav-city",
    "Nav-settings", "row-notice"]
stages, ocr, events = raw["stages"], read("ocr.json"), read("server-events.json")
assert len(stages) == len(ocr) == raw["noticeGets"] == 3
assert sum("Started Application in" in e for e in events) == 1
assert len({s["client"]["trace"] for s in stages if s["client"]["trace"]}) == 3
tables = [read(f"notice-{i}.json") for i in range(3)]
changed = copy.deepcopy(tables[0])
changed["rows"][0]["body"] = "河谷集市明日开放"
assert changed == tables[1]
changed["rows"][0].update(body="错误公告禁止展示", startAt=2, endAt=1)
assert changed == tables[2]
assert "reload" not in stages[0]
ok, bad = [s["reload"] for s in stages[1:]]
assert (ok["status"], ok["code"], ok["data"]["changed"]) == (200, 0, ["notice"])
assert (bad["status"], bad["code"]) == (500, 1005)
assert "公告生效窗口无效" in json.loads(bad["error"])["detail"]
assert any(bad["trace"] in e and "已保留旧版本" in e and "公告生效窗口无效" in e for e in events)
assert any(ok["trace"] in e and "内容变更表=[notice]" in e for e in events)
screens = []
for i, (s, body) in enumerate(zip(stages, ["雪山营地今日开放", "河谷集市明日开放", "河谷集市明日开放"])):
    assert sha(f"notice-{i}.json") == s["disk"]
    assert raw["pid"] == s["pid"] == s["endPid"] == a["process"]["pid"]
    assert s["scene"]["clock"] == stages[0]["scene"]["clock"] and s["scene"]["camera"]
    assert s["scene"]["device"] == "b16-notice-" + raw["synthetic"]
    assert s["guideHidden"] and "row-notice" in s["settings"] and "city" not in s["settings"]
    assert s["client"]["url"] == raw["backend"] + "/notice/list" and s["client"]["method"] == "GET"
    for key in ["client", "list", "table", "manifest"]:
        assert (s[key]["status"], s[key]["code"]) == (200, 0)
    view, tab, manifest = [s[k]["data"] for k in ["list", "table", "manifest"]]
    assert s["client"]["data"] == view
    assert view["notices"] == [dict(id="notice_live", title="旅途简报", body=body, priority=10)]
    assert tab["version"] == 1 and tab["name"] == "notice"
    public = json.loads(tab["json"])
    assert public["rows"] == [{k:v for k, v in row.items() if k != "why"}
                              for row in tables[min(i, 1)]["rows"]]
    assert [(x["name"], x["hash"]) for x in manifest["tables"]] == [("notice", tab["hash"])]
    assert manifest["outdated"] == ([] if i == 2 else ["notice"])
    assert [x["text"] for x in s["scene"]["labels"]] == ["运营公告", "旅途简报", body, "返回设置"]
    assert ocr[i]["stage"] == i and ocr[i]["settingsTop"] == ["设置"]
    assert ocr[i]["body"] == [body] and ocr[i]["panel"] == [body, "返回设置"]
    frame = rgb(f"notice-{i}.png")
    assert frame.size == rgb(f"settings-{i}.png").size == (1920, 1080)
    for kind, box in [("body", (532, 410, 1388, 504)), ("panel", (490, 150, 1430, 928))]:
        assert frame.crop(box).tobytes() == rgb(f"{kind}-{i}.png").tobytes()
    screens.append(frame)
    assert a["stages"][i]["body"] == body
    assert a["stages"][i]["trace"] == s["client"]["trace"]
    assert a["stages"][i]["listVersion"] == view["version"]
    assert a["stages"][i]["tableHash"] == tab["hash"]
for k, field in [("list", "version"), ("table", "hash"), ("manifest", "version")]:
    old, current, retained = [s[k]["data"][field] for s in stages]
    assert old != current == retained
for k in ["list", "table"]:
    assert stages[1][k]["data"] == stages[2][k]["data"]
delta = ImageChops.difference(screens[0], screens[1]).getbbox()
assert delta == tuple(a["visual"]["changedBox"]) == (552, 430, 712, 463)
assert screens[1].tobytes() == screens[2].tobytes()
print(json.dumps(dict(verified=len(files), stages=3, clientGets=3, pid=raw["pid"],
                      changedBox=delta, rejected=1005, retainedRGB=True, offline=True)))
