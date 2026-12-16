"""Build a native Google Sheets batch for the Drive connector. No OAuth keys."""
import json
import sys
from datetime import date
from scout import LOCAL, OUT, read

HEADERS = ["Position title","Company","Score","Status","Direct","Fit / 5","Industry or stage","Location","Workplace",
           "Listing","Experience match","Check before applying","Compensation","Entered","Last seen","Age at capture",
           "Local HTML file","LinkedIn ID","Applied","Notes","Last response","Response","Mutuals","Location fit"]
STATUSES = ["New","Shortlisted","Preparing","Applied","Interview","Offer","Passed","Rejected","Closed"]


def serial(value):
    return (date.fromisoformat(value) - date(1899, 12, 30)).days


def cell(value):
    if value is None:
        return {}
    if isinstance(value, dict):
        return value
    kind = "numberValue" if isinstance(value, (int, float)) else "stringValue"
    return {"userEnteredValue": {kind: value}}


def update(sheet, row, col, values, fields="userEnteredValue"):
    return {"updateCells":{"range":{"sheetId":sheet, "startRowIndex":row-1,"endRowIndex":row,
            "startColumnIndex":col,"endColumnIndex":col+len(values)},
            "rows":[{"values":[cell(v) for v in values]}],"fields":fields}}


def record(job, row, profile):
    r = job["review"]
    score = (f'=ROUND(F{row}*Progress!$B$9/5+MIN(N(E{row}),Progress!$B$13)*Progress!$B$10/Progress!$B$13'
             f'+IF(REGEXMATCH(G{row},Progress!$B$14),Progress!$B$11,0)+X{row}*Progress!$B$12,1)')
    return [job["title"],job["company"],{"userEnteredValue":{"formulaValue":score}},"New",
            r.get("direct"),r["fit"],", ".join(r["tags"]),r["location"],r["mode"],
            {"userEnteredValue":{"stringValue":"LinkedIn"},"userEnteredFormat":{"textFormat":{"link":{"uri":job["url"]}}}},
            r["reason"],r["check"],r.get("pay"),serial(job["first"]),serial(job["last"]),r["age"],
            job["versions"][-1]["path"],job["id"],None,None,None,None,r.get("mutual"),
            profile["markets"][r["market"]]]


def plan(jobs, current, profile, sheet, capacity=500):
    """current is a live list of text IDs in R2:R, trimmed only at the end."""
    if len(set(current)) != len(current) or not all(isinstance(k, str) and k.isdigit() for k in current):
        raise ValueError("Check blank, duplicate or invalid IDs before syncing")
    order = {k:i for i,k in enumerate(current,2)}
    requests = []
    for job in jobs:
        if job["score"] is None:
            continue
        key = job["id"]
        new = key not in order
        n = order.setdefault(key, len(order)+2)
        if n > capacity:
            raise ValueError("Extend grid and formatting before syncing")
        values = record(job,n,profile)
        # Leave workflow fields D and S:V untouched on refresh. Keep manual network evidence.
        requests.append(update(sheet,n,0,values[:4 if new else 3]))
        if values[4] is not None:
            requests.append(update(sheet,n,4,values[4:5]))
        requests.append(update(sheet,n,5,values[5:9]))
        requests.append(update(sheet,n,9,values[9:10],"userEnteredValue,userEnteredFormat.textFormat.link"))
        requests.append(update(sheet,n,10,values[10:18]))
        if values[22] is not None:
            requests.append(update(sheet,n,22,values[22:23]))
        requests.append(update(sheet,n,23,values[23:]))
    if order:
        requests.append({"sortRange":{"range":{"sheetId":sheet,"startRowIndex":1,"endRowIndex":len(order)+1,
            "startColumnIndex":0,"endColumnIndex":len(HEADERS)},"sortSpecs":[{"dimensionIndex":i,"sortOrder":direction}
            for i,direction in ((2,"DESCENDING"),(4,"DESCENDING"),(1,"ASCENDING"))]}})
    return requests


if __name__ == "__main__":
    config = read(LOCAL / "sheet.json")
    current = json.loads(sys.argv[1])
    if not current and "--initial" not in sys.argv:
        sys.exit("Verify the live ID range before attempting an initial sync.")
    requests = plan(read(OUT / "jobs.json").values(), current, read(LOCAL / "profile.json"), config["sheetId"])
    # A sort in the same API batch can run before Sheets evaluates new score formulas.
    sort = [q for q in requests if "sortRange" in q]
    writes = [q for q in requests if "updateCells" in q]
    print(json.dumps({"writes":writes, "sort":sort},ensure_ascii=False))

