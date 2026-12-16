from unittest import TestCase
from unittest.mock import patch
from pathlib import Path
import tempfile
import json

import apply_job as app


class TestApplier(TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        for key in ["EU","US"]:
            (self.root/(key+".json")).write_text(json.dumps({"region":key,"contact":{"address":key}}))
        (self.root/"shared.json").write_text(json.dumps({"roles":[{"company":"Example","bullets":["Original"]}],
                                                         "contact":{"email":"sample@example.com"}}))

    def test_select(self):
        self.assertEqual(app.select_region({"review":{"market":"Berlin"}}),"EU")
        self.assertEqual(app.select_region({"review":{"market":"US remote"}}),"US")
        with self.assertRaises(ValueError):
            app.select_region({"review":{"market":"London"}})

    def test_personalization(self):
        job=app.assemble("EU",{"summary":"Specific","bullets":{"Example":["Edited"]}},self.root)
        self.assertEqual(job["roles"][0]["bullets"],["Edited"])
        us=app.assemble("US",data=self.root)
        self.assertEqual(us["contact"]["address"],"US")
        self.assertEqual(us["roles"][0]["bullets"],["Original"])
        self.assertNotIn("summary",us)
        with self.assertRaises(ValueError):
            app.assemble("US",{"contact":{"address":"incorrect"}},self.root)

    def test_published_master(self):
        release=self.root/"published"/"EU"
        release.mkdir(parents=True)
        pdf=b"%PDF-local-version"
        html=b"<html>European version</html>"
        (release/"index.html").write_bytes(html)
        (release/"resume.pdf").write_bytes(pdf)
        (release/"manifest.json").write_text(json.dumps({
            "region":"EU","sha256":app.digest(pdf),"html_sha256":app.digest(html)}))
        doc=app.assemble("EU",data=self.root)
        with patch.object(app.subprocess,"run",side_effect=AssertionError("unexpected reprint")):
            copy=app.build(doc,self.root/"out")
        self.assertEqual(copy.read_bytes(),pdf)
        self.assertEqual(copy.with_suffix(".html").read_bytes(),html)
        with self.assertRaises(FileNotFoundError):
            app.assemble("US",data=self.root)
        with self.assertRaises(ValueError):
            app.assemble("EU",{"contact":{}},self.root)
        (release/"resume.pdf").write_bytes(b"modified")
        with self.assertRaises(ValueError):
            app.assemble("EU",data=self.root)
        with self.assertRaises(ValueError):
            app.build(doc,self.root/"out")

    def test_check_changed_packet(self):
        folder=self.root/"applications"/"123"
        folder.mkdir(parents=True)
        target=folder/"target.json"
        target.write_text('{"application":"https://example.com/job"}')
        (self.root/"jobs.json").write_text('{"123":{"versions":[{"path":"job.html"}],"review":{"market":"Berlin"},"company":"Example","title":"PM","url":"https://example.com"}}')
        (self.root/"job.html").write_text("Description")
        pdf=self.root/"review.pdf"
        pdf.write_bytes(b"approved")
        assemble=app.assemble
        with patch.multiple(app,LOCAL=self.root,OUT=self.root,DEST=self.root,
                            assemble=lambda region,edits=None:assemble(region,edits,self.root),
                            build=lambda doc,dest:pdf):
            app.prepare("123")
            self.assertEqual(app.check("123")["region"],"EU")
            pdf.write_bytes(b"changed")
            with self.assertRaises(ValueError):
                app.check("123")
            pdf.write_bytes(b"approved")
            approved = app.digest(pdf.read_bytes())
            with self.assertRaises(ValueError):
                app.log_attempt("123", "different")
            self.assertEqual(app.log_attempt("123",approved),"pending")
            with self.assertRaises(ValueError):
                app.prepare("123")
            with self.assertRaises(ValueError):
                app.log_attempt("123",approved)
            pdf.write_bytes(b"new master")
            with self.assertRaises(ValueError):
                app.log_attempt("123",approved," ")
            self.assertEqual(app.log_attempt("123",approved,"Received"),"submitted")
            saved=json.loads(target.read_text())["submitted"]
            self.assertEqual(Path(saved["pdf"]).read_bytes(),b"approved")
            with self.assertRaises(ValueError):
                app.prepare("123")
