"""Version full LinkedIn postings and rank reviewed opportunities locally."""
from datetime import datetime
from hashlib import sha256
from html import escape
from html.parser import HTMLParser
import base64
import json
import os
import re
import sys
from urllib.parse import urlparse
from receive import ROOT, validate

LOCAL = ROOT / "local"
OUT = ROOT / "outputs" / "opportunity-scout"
CSS = """body{font:17px/1.6 system-ui;color:#192c38;background:#f3f6f7;margin:0}
main{max-width:820px;margin:auto;padding:3em 7%;background:white}
a{color:#056461}h1,h2{line-height:1.2}h1{font-size:2em}
small{color:#506371}li{margin-bottom:.55em}p{margin:1em 0}
header{border-bottom:2px solid #198882;padding-bottom:1em}
article{overflow-wrap:anywhere}hr{border:0;border-bottom:1px solid #dae3e5}
@media print{body,main{background:white;padding:0}}"""


def read(path, default=None):
    if not path.exists() and default is not None:
        return default
    return json.loads(path.read_text())


def persist(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(value)
    tmp.replace(path)


class Description(HTMLParser):
    """Allow text, formatting and HTTPS links only. Original markup stays inert."""
    allowed = set("p br h1 h2 h3 h4 h5 h6 ul ol li b strong em i u hr blockquote div span a pre sub sup".split())

    def __init__(self):
        super().__init__()
        self.markup, self.text = [], []

    def handle_starttag(self, tag, attrs):
        if tag in self.allowed:
            url = dict(attrs).get("href") or ""
            attrib = ""
            if tag == "a" and urlparse(url).scheme == "https":
                attrib = f' href="{escape(url)}" rel="noreferrer"'
            self.markup.append(f"<{tag}{attrib}>")

    def handle_endtag(self, tag):
        if tag in self.allowed and tag not in ("br", "hr"):
            self.markup.append(f"</{tag}>")

    def handle_data(self, data):
        self.text.append(data)
        self.markup.append(escape(data))


def page(title, content):
    return f"""<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>{escape(title)}</title><style>{CSS}</style><main>{content}</main></html>"""


def normalize(text):
    return re.sub(r"[\s\u200b\u00ad]+", "", text)


def posting_fields(item):
    header = [s.strip() for s in item["header"].splitlines() if s.strip()]
    idx = max(i for i, s in enumerate(header) if s == item["title"])
    if idx < 1:
        raise ValueError("Missing company")
    details = [s for s in header[idx+1:] if s not in {"Apply", "Save", "Easy Apply", "Saved"}]
    return header[idx-1], details


def archive(item, job_id, now, out):
    parser = Description()
    parser.feed(item["html"])
    parser.close()
    if normalize("".join(parser.text)) != normalize(item["body"]):
        raise ValueError(f"{job_id}: rendered text differs from HTML. Inspect the capture.")
    company, details = posting_fields(item)
    original = base64.b64encode(item["html"].encode()).decode()
    label = company + " — " + item["title"]
    content = f"""<header><small>LinkedIn Jobs &nbsp; / &nbsp; {job_id}</small>
<h1>{escape(item['title'])}</h1><h2>{escape(company)}</h2>
<p>{'<br>'.join(map(escape, details))}</p><small>Saved {now.isoformat(timespec='seconds')}
&ensp; <a href="{escape(item['url'])}" rel="noreferrer">Original posting</a></small></header>
<article>{''.join(parser.markup)}</article>
<template id="original-description-base64">{original}</template>"""
    folder = out / "archive" / job_id
    folder.mkdir(parents=True, exist_ok=True)
    file = folder / (now.strftime("%Y%m%d-%H%M%S-%f") + ".html")
    with file.open("x") as f:
        f.write(page(label, content))
    return company, str(file.relative_to(out))


def rank(review, profile):
    w = profile["weights"]
    fit = review["fit"]
    if fit not in (1, 2, 3, 4, 5) or not review["reason"].strip():
        raise ValueError("Provide fit 1 to 5 and a reason")
    count = review.get("direct")
    for n in (count, review.get("mutual")):
        if n is not None and (type(n) is not int or n < 0):
            raise ValueError("Invalid connection count")
    if review.get("mutual") is not None and not review.get("contact"):
        raise ValueError("Mutual count requires a hiring contact")
    tags = review["tags"]
    if "Series A" in tags and not review.get("fundingEvidence"):
        raise ValueError("Series A requires evidence")
    priority = bool(set(tags).intersection(profile["priority"]))
    return round(w["fit"] * fit / 5 + w["network"] * min(count or 0, profile["networkCap"]) /
                 profile["networkCap"] + w["priority"] * priority +
                 w["location"] * profile["markets"][review["market"]], 1)


def fingerprint(item):
    # Ignore volatile applicant counts, posting age and generated CSS classes.
    company, details = posting_fields(item)
    stable = " ".join([company, item["title"]] + [line.split(" · ")[0] for line in details])
    return sha256((" ".join(stable.split()) + "\n" + item["body"].strip() +
                   "\n" + str(re.findall(r'href="([^"]+)"', item["html"]))).encode()).hexdigest()


def refresh(items, reviews, profile, out=OUT, now=None):
    now = now or datetime.now().astimezone()
    out.mkdir(parents=True, exist_ok=True)
    db = read(out / "jobs.json", {})
    ids = set()
    for item in items:
        key = validate(item)
        if key in ids:
            raise ValueError(f"Duplicate in batch: {key}")
        ids.add(key)
        row = db.setdefault(key, {"id": key, "first": str(now.date()), "versions": []})
        digest = fingerprint(item)
        if not row["versions"] or row["versions"][-1]["hash"] != digest:
            company, path = archive(item, key, now, out)
            row["versions"].append({"path": path, "hash": digest, "saved": now.isoformat()})
            row.update(company=company, title=item["title"], url=item["url"])
            row.pop("review", None)
        row["last"] = str(now.date())
    if not set(reviews).issubset(ids):
        raise ValueError("Reviews must reference this capture batch")
    for key, review in reviews.items():
        row = db[key]
        if "Series A" in review["tags"]:
            body = next(x["body"] for x in items if validate(x) == key)
            if "series a" not in review["fundingEvidence"].lower() or review["fundingEvidence"] not in body:
                raise ValueError("Use exact Series A wording from the listing")
        row["review"] = review
    for row in db.values():
        review = row.get("review")
        row["score"] = rank(review, profile) if review and review.get("track", True) else None
        for version in row["versions"]:
            if not (out / version["path"]).is_file():
                raise FileNotFoundError(version["path"])
    ordered = sorted(db.values(), key=lambda r: (-(r["score"] or 0),
                     -((r.get("review") or {}).get("direct") or 0), r["company"], r["id"]))
    persist(out / "jobs.json", json.dumps({r["id"]: r for r in ordered}, ensure_ascii=False, indent=2))
    blocks = []
    for row in ordered:
        links = " &nbsp; ".join(f'<a href="{v["path"]}">{escape(v["saved"][:19].replace("T"," "))}</a>'
                                for v in reversed(row["versions"]))
        blocks.append(f'<h3>{escape(row["company"])} — {escape(row["title"])}</h3>{links}<hr>')
    persist(out / "index.html", page("Job archive", "<header><h1>Job archive</h1>All reviewed postings, newest version first within each job.</header>" + "".join(blocks)))
    return ordered


if __name__ == "__main__":
    os.umask(0o077)
    profile = read(LOCAL / "profile.json")
    if len(sys.argv) not in (1, 2, 3):
        sys.exit("Usage: python3 scout.py [capture.json [reviews.json]]")
    batch = read(ROOT / sys.argv[1]) if len(sys.argv) >= 2 else []
    reviews = read(ROOT / sys.argv[2]) if len(sys.argv) == 3 else {}
    rows = refresh(batch, reviews, profile)
    for row in rows:
        print(row["id"], row["score"] if row["score"] is not None else "archive", row["company"], row["title"])

