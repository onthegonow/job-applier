import base64
from datetime import datetime, timedelta, timezone
from pathlib import Path
import tempfile
import unittest

from scout import refresh, rank
from sync import plan

PROFILE = dict(weights=dict(fit=45, network=25, priority=20, location=10),
               priority=["Pharmaceuticals","Robotics","Series A"], networkCap=5, markets={"Local":1})
REVIEW = dict(fit=4, tags=["Robotics"], market="Local", age="Today", location="City",
              mode="Hybrid", reason="Matches enterprise work", check="Confirm availability")


def sample(body="Work on software. " * 25):
    return dict(title="Product Lead",header="Example\nProduct Lead\nCity · 2 days ago\nApply",
                url="https://www.linkedin.com/jobs/view/123456/",body="About the job\n"+body,
                html='<h2>About the job</h2><p onclick="bad()">'+body+'</p><img src="a">')


class TestScout(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.out = Path(temp.name)
        self.now = datetime.now(timezone.utc)

    def save(self, data, review=REVIEW):
        self.now += timedelta(seconds=1)
        return refresh([data],{"123456":review},PROFILE,self.out,self.now)[0]

    def test_versions(self):
        first = self.save(sample())
        old = self.out / first["versions"][0]["path"]
        content = old.read_text()
        self.assertNotIn("onclick",content)
        self.assertNotIn("<img",content)
        self.assertIn(base64.b64encode(sample()["html"].encode()).decode(),content)
        again = self.save(dict(sample(),header="Example\nProduct Lead\nCity · 3 days ago\nSave"))
        self.assertEqual(len(again["versions"]),1)
        changed = self.save(sample("New requirements. " * 25))
        self.assertEqual(len(changed["versions"]),2)
        self.assertEqual(old.read_text(),content)
        self.assertIn("New requirements.",(self.out/changed["versions"][-1]["path"]).read_text())
        self.assertIn(first["versions"][0]["path"],(self.out/"index.html").read_text())

    def test_invalid_or_incomplete_capture(self):
        for bad in (dict(sample(),body="About the job"),dict(sample(),html="<p>About the job</p>"),
                    dict(sample(),url="https://example.org/123"),dict(sample(),body=sample()["body"]+"… more")):
            with self.assertRaises(ValueError):
                self.save(bad)

    def test_ranking(self):
        self.assertEqual(rank(REVIEW,PROFILE),66)
        self.assertEqual(rank(dict(REVIEW,direct=0),PROFILE),66)
        self.assertEqual(rank(dict(REVIEW,direct=2),PROFILE),76)
        self.assertEqual(rank(dict(REVIEW,direct=100,fit=5),PROFILE),100)
        self.assertEqual(rank(dict(REVIEW,mutual=80,contact="Recruiter"),PROFILE),66)
        with self.assertRaises(ValueError):
            rank(dict(REVIEW,direct=-1),PROFILE)
        with self.assertRaises(ValueError):
            self.save(sample(),dict(REVIEW,tags=["Series A"],fundingEvidence="closed Series A"))

    def test_sheet_refresh(self):
        job = self.save(sample())
        def touched(ids):
            requests = plan([job],ids,PROFILE,0)
            self.assertEqual(requests[-1]["sortRange"]["range"]["endColumnIndex"],24)
            return {(u["range"]["startRowIndex"],i) for q in requests if (u:=q.get("updateCells"))
                    for i in range(u["range"]["startColumnIndex"],u["range"]["endColumnIndex"])}
        self.assertIn((1,3),touched([]))
        fields = touched(["999","123456"])
        self.assertIn((2,17),fields)
        self.assertFalse(any(row!=2 or c in (3,4,18,19,20,21,22) for row,c in fields))
        with self.assertRaises(ValueError):
            touched(["123456","123456"])
        with self.assertRaises(ValueError):
            touched(["","123456"])

    def test_archive_only(self):
        job = self.save(sample(),dict(REVIEW,track=False))
        self.assertIsNone(job["score"])
        self.assertEqual(plan([job],[],PROFILE,0),[])
        self.assertTrue((self.out / job["versions"][0]["path"]).exists())


if __name__ == "__main__":
    unittest.main()

