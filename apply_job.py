"""Build region-specific, reviewable Job Applier packets from private CV masters."""
import argparse
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
from urllib.parse import urlsplit

from scout import ROOT, OUT, LOCAL, read, persist

DATA = LOCAL / "resumes"
DEST = ROOT / "outputs" / "job-applier"
RENDERER = ROOT.parent / "personal-websites" / "job-applier-resume" / "render.mjs"
RUNTIME = Path.home() / ".cache/codex-runtimes/codex-primary-runtime/dependencies"
REGIONS = {"Berlin":"EU", "Amsterdam":"EU", "Paris":"EU", "EU remote":"EU",
           "SF Bay Area":"US", "US remote":"US"}


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def valid_target(url):
    dest = urlsplit(url or "")
    return dest.scheme == "https" and dest.hostname and not dest.username and not dest.password


def select_region(job, explicit=None):
    if explicit:
        return explicit
    market = job.get("review", {}).get("market")
    if market not in REGIONS:
        raise ValueError(f"Check work country for {market} and choose --region EU or US explicitly.")
    return REGIONS[market]


def assemble(region, overrides=None, data=DATA):
    if region not in ("EU","US"):
        raise ValueError("Invalid region")
    current=data/"published"/region
    if (data/"published").exists():
        manifest=read(current/"manifest.json")
        html=(current/"index.html").read_bytes()
        if (manifest["region"]!=region or digest(html)!=manifest["html_sha256"]
                or digest((current/"resume.pdf").read_bytes())!=manifest["sha256"]):
            raise ValueError("Regional résumé files differ from the verified release")
        changes=overrides or {}
        if set(changes)-{"headline","summary","bullets"}:
            raise ValueError("Only headline, summary and bullets can be tailored")
        return {"region":region,"release":manifest,"html":html.decode(),"changes":changes,
                "original":str(current/"resume.pdf")}
    common = read(data / "shared.json")
    variant = read(data / (region+".json"))
    if variant["region"] != region:
        raise ValueError("Mismatched regional profile")
    doc = {**common, **variant, "contact":{**common["contact"], **variant["contact"]}}
    changes = overrides or {}
    if set(changes) - {"headline", "summary", "bullets"}:
        raise ValueError("Change credentials or contact details in the verified master only.")
    for key in ("headline", "summary"):
        if key in changes:
            doc[key] = changes[key]
    roles = {role["company"]:role for role in doc["roles"]}
    for company, bullets in changes.get("bullets",{}).items():
        if company not in roles or not isinstance(bullets,list) or not bullets:
            raise ValueError("Use exact company names and nonempty lists of bullets")
        roles[company]["bullets"] = bullets
    return doc


def build(doc, dest):
    dest.mkdir(parents=True,exist_ok=True)
    name = "Benjamin-Pollack-" + doc["region"]
    with tempfile.TemporaryDirectory(dir=dest) as tmp:
        target = Path(tmp) / name
        if "release" in doc and not doc["changes"]:
            raw=Path(doc["original"]).read_bytes()
            if digest(raw)!=doc["release"]["sha256"] or digest(doc["html"].encode())!=doc["release"]["html_sha256"]:
                raise ValueError("Release changed during preparation")
            target.with_suffix(".pdf").write_bytes(raw)
            target.with_suffix(".html").write_text(doc["html"])
        else:
            renderer=ROOT/"editor"/"tailor.mjs" if "release" in doc else RENDERER
            subprocess.run([RUNTIME/"node/bin/node",renderer,target],input=json.dumps(doc),text=True,
                           check=True,timeout=45)
        for suffix in (".pdf",".html"):
            file=target.with_suffix(suffix)
            if not file.stat().st_size:
                raise ValueError("Empty file")
        for suffix in (".html",".pdf"):
            target.with_suffix(suffix).replace(dest/(name+suffix))
    return dest / (name+".pdf")


def prepare(job_id, explicit=None):
    if not job_id.isdigit():
        raise ValueError("Use the numeric LinkedIn job ID")
    job = read(OUT/"jobs.json")[job_id]
    version = job["versions"][-1]
    if not (OUT/version["path"]).is_file():
        raise ValueError("Job archive missing")
    region = select_region(job,explicit)
    folder = LOCAL/"applications"/job_id
    folder.mkdir(parents=True,exist_ok=True)
    meta = read(folder/"target.json",{})
    if meta.get("submitted") or meta.get("pending"):
        raise ValueError("Check existing submission or unresolved attempt before retrying")
    doc = assemble(region,read(folder/"tailor.json",{}))
    content = json.dumps(doc,ensure_ascii=False,sort_keys=True)
    master = DEST/("Benjamin-Pollack-"+region+".pdf")
    saved = read(DEST/(region+".json"),{})
    if (doc == assemble(region) and master.exists()
        and saved.get("source")==digest(content.encode())
        and saved.get("sha256")==digest(master.read_bytes())
        and ("release" not in doc or doc["release"]["sha256"]==saved["sha256"])):
        pdf = master
    else:
        pdf = build(doc, DEST/job_id/digest(content.encode())[:12])
    record = dict(id=job_id,company=job["company"],position=job["title"],listing=job["url"],
                  application=meta.get("application"),region=region,archive=version["path"],
                  pdf=str(pdf.resolve()),sha256=digest(pdf.read_bytes()),source=digest(content.encode()))
    if (LOCAL/"letter-profile.json").exists():
        from cover_letter import handle
        letter = handle("open", job_id, {"region":region})
        record["letter_editor"] = "http://127.0.0.1:47861/#letters/" + job_id
        if letter["stale"] or letter["region"] != region:
            record["letter_warning"] = "Review cover letter sources and résumé region before export."
    persist(folder/"review.json",json.dumps(record,indent=2))
    return record


def check(job_id):
    if not job_id.isdigit():
        raise ValueError("Invalid job ID")
    folder=LOCAL/"applications"/job_id
    record=read(folder/"review.json")
    meta=read(folder/"target.json",{})
    job=read(OUT/"jobs.json")[job_id]
    doc=assemble(record["region"],read(folder/"tailor.json",{}))
    if (meta.get("submitted") or meta.get("pending") or record["id"]!=job_id
        or not valid_target(record["application"]) or meta.get("application")!=record["application"]
        or (job["company"],job["title"],job["url"])!=(record["company"],record["position"],record["listing"])
        or not (OUT/record["archive"]).is_file()
        or job["versions"][-1]["path"]!=record["archive"]
        or record["source"]!=digest(json.dumps(doc,ensure_ascii=False,sort_keys=True).encode())
        or not Path(record["pdf"]).resolve().is_relative_to(DEST.resolve())
        or record["sha256"]!=digest(Path(record["pdf"]).read_bytes())):
        raise ValueError("Packet changed, unavailable, or already attempted. Check before proceeding.")
    return record


def log_attempt(job_id, approved_hash, receipt=None):
    """Keep local evidence across master edits. Browser actions are separate."""
    if not job_id.isdigit() or not approved_hash:
        raise ValueError("Supply the job ID and the reviewed PDF checksum")
    folder = LOCAL/"applications"/job_id
    target = folder/"target.json"
    with (folder/"submission.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        meta = read(target)
        now = datetime.now(timezone.utc).isoformat()
        if receipt is None:
            record = check(job_id)
            data = Path(record["pdf"]).read_bytes()
            if approved_hash != record["sha256"] or approved_hash != digest(data):
                raise ValueError("Revisit the approved CV before continuing")
            copy = folder/(approved_hash+".pdf")
            if not copy.exists():
                with copy.open("xb") as out:
                    out.write(data)
            if digest(copy.read_bytes()) != approved_hash:
                raise ValueError("Unexpected content in private snapshot")
            meta["pending"] = {**record, "pdf":str(copy), "started":now}
        else:
            attempt = meta.get("pending") or {}
            if (not receipt.strip() or meta.get("submitted") or attempt.get("sha256") != approved_hash
                or attempt.get("application") != meta.get("application")
                or digest(Path(attempt["pdf"]).read_bytes()) != approved_hash):
                raise ValueError("A matching pending attempt and a confirmed receipt are required")
            meta["submitted"] = {**meta.pop("pending"), "confirmed":now, "receipt":receipt.strip()}
        persist(target,json.dumps(meta,indent=2))
        return "submitted" if receipt is not None else "pending"


if __name__=="__main__":
    os.umask(0o077)
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("action", choices=["build","prepare","check","check-letter","begin","confirm"])
    p.add_argument("job_id",nargs="?")
    p.add_argument("--region",choices=["EU","US"])
    p.add_argument("--approved-hash")
    args=p.parse_args()
    if args.action=="build":
        for region in [args.region] if args.region else ["EU","US"]:
            doc=assemble(region)
            pdf=build(doc,DEST)
            persist(DEST/(region+".json"),json.dumps({
                "source":digest(json.dumps(doc,ensure_ascii=False,sort_keys=True).encode()),
                "sha256":digest(pdf.read_bytes())}))
            print(pdf)
    else:
        if not args.job_id:
            p.error("Supply a LinkedIn job ID")
        if args.action == "check-letter":
            from cover_letter import verified_export
            result = verified_export(args.job_id, check(args.job_id)["region"])
        elif args.action in ("begin","confirm"):
            receipt = input("Confirmed receipt text > ") if args.action=="confirm" else None
            result = log_attempt(args.job_id, args.approved_hash, receipt)
        else:
            result=check(args.job_id) if args.action=="check" else prepare(args.job_id,args.region)
        print(json.dumps(result,indent=2))
