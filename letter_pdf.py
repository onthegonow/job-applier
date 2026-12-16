"""One-page print layout and raster preview rendered from the very same PDF."""
from datetime import date
from io import BytesIO
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, letter
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import Paragraph


def render(draft):
    text = draft["text"].strip()
    if not text:
        raise ValueError("Write the letter before previewing it.")
    fonts = Path("/System/Library/Fonts/Supplemental")
    for face, filename in [("Body","Georgia"), ("Sans","Arial"), ("Bold","Arial Bold")]:
        pdfmetrics.registerFont(TTFont(face, str(fonts / (filename+".ttf"))))
    size = A4 if draft["region"] == "EU" else letter
    width, height = size
    margin = 52
    content = width - 2*margin
    out = BytesIO()
    doc = Canvas(out, pagesize=size, invariant=1)
    contact = draft["contact"]
    doc.setTitle(f"{draft['title']} | {draft['company']} | {contact['name']}")
    doc.setAuthor(contact["name"])
    ink, muted, copper = "#242320", "#545652", "#A45124"

    def label(x,y,s,face,pt,color=ink,right=False,href=None):
        doc.setFillColor(colors.HexColor(color))
        doc.setFont(face,pt)
        length = pdfmetrics.stringWidth(s,face,pt)
        left = x-length if right else x
        doc.drawString(left,y,s)
        if href:
            doc.linkURL(href,(left,y-2,left+length,y+pt),relative=0,thickness=0)

    label(margin,height-71,contact["name"],"Body",25)
    for i, (k, prefix) in enumerate([("email","mailto:"),("website","https://")]):
        label(width-margin,height-58-15*i,contact[k],"Sans",10,muted,True,prefix+contact[k])
    doc.setStrokeColor(colors.HexColor(copper))
    doc.setLineWidth(1.3)
    doc.line(margin,height-90,width-margin,height-90)
    label(width-margin,height-116,date.fromisoformat(draft["date"]).strftime("%d %B %Y"),"Sans",10,muted,True)
    title = Paragraph(escape(draft["title"]+"  ·  "+draft["company"]),
                      ParagraphStyle("Subject",fontName="Bold",fontSize=12.5,leading=16,textColor=colors.HexColor(copper)))
    y = height-104-title.wrap(content-108, height)[1]
    title.drawOn(doc,margin,y)
    top = y-24
    for pt in (11.5,11.25,11,10.75,10.5):
        style = ParagraphStyle("Body", fontName="Body",fontSize=pt,leading=pt*1.48,
                               textColor=colors.HexColor(ink))
        blocks = [Paragraph(escape(t.strip()).replace("\n","<br/>"),style)
                  for t in text.split("\n\n") if t.strip()]
        gap = pt * 1.14
        heights = [b.wrap(content, height)[1] for b in blocks]
        if sum(heights) + gap*(len(blocks)-1) <= top-46:
            break
    else:
        raise ValueError("This exceeds one page. Shorten the letter and preview again.")
    y = top
    for block, h in zip(blocks,heights):
        y -= h
        block.drawOn(doc, margin, y)
        y -= gap
    doc.showPage()
    doc.save()
    return out.getvalue()


def preview(data):
    import pypdfium2
    with pypdfium2.PdfDocument(data) as document:
        image = document[0].render(scale=2).to_pil()
        buf = BytesIO()
        image.save(buf, format="PNG")
        return buf.getvalue()
