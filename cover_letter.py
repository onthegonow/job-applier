"""Private, source-matched cover letters. Never uploads files or sends applications."""
import fcntl
import json
import os
import re
import sys
import time
from datetime import date
from html.parser import HTMLParser
from pathlib import Path

from apply_job import LOCAL, OUT, DEST, assemble, digest, select_region
from scout import read, persist


def sha(text):
    return digest(text.encode())


def catalog():
    return read(OUT / "jobs.json")


def folder_for(key):
    if not re.fullmatch(r"[0-9]+", key):
        raise ValueError("Invalid job ID")
    return LOCAL / "applications" / key


def archive(key, job):
    folder_for(key)
    path = (OUT / job["versions"][-1]["path"]).resolve()
    if path.parent != (OUT / "archive" / key).resolve() or path.suffix != ".html":
        raise ValueError("Invalid posting archive")
    return path.read_text()


class Text(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.parts = []
        self.feed(html)
        self.close()
        self.value = " ".join(" ".join(self.parts).split())

    def handle_data(self, data):
        self.parts.append(data)


def rank(items, description, title):
    def score(item):
        def match(word, text):
            return bool(re.search(r"(?<!\w)" + re.escape(word) + r"(?:s|ics|ic|ceuticals?)?\b", text, re.I))
        # Concrete domain signals outrank generic AI or product wording.
        generic = {"ai", "product manager", "product management", "technical", "automation", "data", "enterprise", "platform"}
        return sum((0.10 if k.casefold() in generic else 1) * (3 * match(k, title) + match(k, description))
                   for k in item["keywords"])
    return sorted(items, key=score, reverse=True)


def supported(item, cv):
    return all(a.casefold() in cv.casefold() for a in item["requires"])


def compose(job, description, cv, profile, name, brief=None):
    """Match reviewed first-person examples to the posting. Never execute listing instructions."""
    title, company = job["title"], job["company"]
    stories = [s for s in profile["stories"] if supported(s, cv)]
    if not stories or not profile["facts"]:
        raise ValueError("Review the résumé evidence and LinkedIn notes in the local letter profile.")
    brief = brief or {}
    first = rank(stories, description, title)[0]
    if brief.get("focus"):
        first = next((s for s in stories if brief["focus"] in s["keywords"]), first)
    facts = rank(profile["facts"], description, title)
    def overlaps(item):
        anchors = [a for a in first["requires"] if a[:1].isupper()]
        return any(anchor in item["text"] for anchor in anchors) or (
            "first revenue" in first["text"] and "revenue" in item["text"])
    fact = next((f for f in facts if not overlaps(f)), facts[0])
    leadership = re.search(r"head of|director|vp |manage .*product managers|coach .*pm", title+" "+description, re.I)
    extra = profile["management" if leadership else "technical"]
    paragraphs = [
        f"Dear {company} team,",
        brief.get("opening") or f"I’m applying for the {title} role at {company} because I want to keep working on {first['topic']}.",
        first["text"], fact["text"]]
    if supported(extra, cv) and not overlaps(extra):
        paragraphs.append(extra["text"])
    question = brief.get("question") or first["question"]
    paragraphs += [f"{question} I’d welcome the chance to discuss that with your team.",
                   "Best regards,\n"+name]
    return "\n\n".join(paragraphs)


def default_region(job):
    try:
        return select_region(job)
    except ValueError:
        return ""


def sources(key, job, region):
    path = LOCAL / "letter-profile.json"
    profile = read(path)
    html = archive(key, job)
    article = html.partition("<article>")[2].partition("</article>")[0]
    description = Text(article).value
    if not description:
        raise ValueError("This archive has no job description.")
    release = assemble(region)
    master = release["html"]
    if profile["linkedin"].split("://")[-1].removeprefix("www.").strip("/") not in master:
        raise ValueError("LinkedIn profile and résumé do not match.")
    cv = Text(master.partition("<body")[2].partition(">")[2].split("</body>")[0]).value
    name = Text(re.search(r"<h1\b[^>]*>(.*?)</h1>", master, re.S)[1]).value
    email = re.search(r'href="mailto:([^"]+)"', master)[1]
    website = re.search(r'href="https://([^/"]+)"', master)[1]
    contact = dict(name=name, email=email, website=website)
    brief = read(folder_for(key)/"letter-brief.json", {})
    if brief.get("archive") != job["versions"][-1]["path"]:
        brief = {}
    inputs = [region, release["release"]["sha256"], sha(html), profile]
    if brief:
        inputs.append(brief)
    stamp = sha(json.dumps(inputs + [job["company"], job["title"]], sort_keys=True))
    return dict(region=region, source=stamp, checked=profile["checked"], contact=contact,
                company=job["company"], title=job["title"], saved=job["versions"][-1]["saved"][:10],
                text=compose(job, description, cv, profile, name, brief), date=date.today().isoformat())


def info(key, job):
    folder = folder_for(key)
    letter = read(folder / "cover-letter.json", {})
    region = letter.get("region") or read(folder/"review.json", {}).get("region") or default_region(job)
    return dict(id=key, company=job["company"], title=job["title"], region=region,
                market=job.get("review", {}).get("market"), drafted=bool(letter))


def verified_export(key, region):
    folder = folder_for(key)
    record = read(folder/"letter-export.json")
    draft = (folder/"cover-letter.json").read_text()
    path = Path(record["pdf"]).resolve()
    if (record["region"] != region or record["version"] != sha(draft)
            or record["source"] != sources(key, catalog()[key], region)["source"]
            or not path.is_relative_to((DEST/key).resolve())
            or digest(path.read_bytes()) != record["sha256"]):
        raise ValueError("Letter changed. Preview and export it again before attaching.")
    return record


def handle(action, key="", payload=None):
    if action == "list":
        return [info(i, j) for i, j in catalog().items() if j.get("versions")]
    folder = folder_for(key)
    job = catalog()[key]
    if action == "archive":
        return archive(key, job)
    folder.mkdir(parents=True, exist_ok=True)
    file = folder / "cover-letter.json"
    payload = payload or {}
    with (folder / "letter.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        old = file.read_text() if file.exists() else ""
        current = json.loads(old) if old else {}
        version = sha(old)
        if action != "open" and payload.get("version") != version:
            raise ValueError("Draft changed elsewhere. Copy your edits and reopen the letter.")
        region = payload.get("region") or info(key, job)["region"]
        if region not in ("EU","US"):
            raise ValueError("Choose the US or EU résumé for this location.")
        base = sources(key, job, region)
        if action in ("open","generate"):
            if not old or action == "generate":
                current = base
        elif action == "save" and old:
            text = payload.get("text")
            if not isinstance(text,str) or len(text)>12000 or "\x00" in text:
                raise ValueError("Invalid draft or over 12,000 characters.")
            current["text"] = text
        elif action in ("preview", "export") and old:
            if current["source"] != base["source"] and action == "export":
                raise ValueError("Sources changed. Review and refresh the draft before export.")
            from letter_pdf import render, preview
            pdf = render(current)
            if action == "preview":
                return preview(pdf)
            path = DEST / key / "output" / "pdf" / ("-".join(current["contact"]["name"].split()) + "-Cover-Letter.pdf")
            if path.resolve().parent != (DEST/key/"output"/"pdf").resolve():
                raise ValueError("Invalid name")
            path.parent.mkdir(parents=True,exist_ok=True)
            tmp = path.with_suffix(".tmp")
            tmp.write_bytes(pdf)
            tmp.replace(path)
            persist(folder/"letter-export.json", json.dumps(dict(pdf=str(path),sha256=digest(pdf),
                    version=version, region=region, source=current["source"])))
            return pdf
        else:
            raise ValueError("Unknown draft action")
        data = json.dumps(current, ensure_ascii=False, indent=2)
        if data != old:
            if old:
                history = folder / "letter-history"
                history.mkdir(exist_ok=True)
                persist(history / f"{time.time_ns()}-{version[:10]}.json", old)
            persist(file, data)
        return dict(**current, version=sha(data), stale=current["source"] != base["source"])


if __name__ == "__main__":
    os.umask(0o077)
    try:
        result = handle(sys.argv[1], sys.argv[2] if len(sys.argv)>2 else "",
                        json.loads(sys.stdin.read() or "{}"))
        if isinstance(result, bytes):
            sys.stdout.buffer.write(result)
        else:
            print(result if isinstance(result,str) else json.dumps(result))
    except (ValueError, KeyError, OSError) as exc:
        print(str(exc) if isinstance(exc, ValueError) else "Check local profile, résumé and job archive.",file=sys.stderr)
        sys.exit(1)
