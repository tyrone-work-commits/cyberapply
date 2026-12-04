"""Optional local draft DOCX/PDF export. No Google upload or acceptance claim."""
import os
import re
import uuid
from pathlib import Path
from xml.sax.saxutils import escape

from .pipeline import bounded_text, now, private_path, read_json, write_json
from .rules import fingerprint


def export_documents(root, owner, run_id, version):
    if not re.fullmatch(r"tailoring-[a-f0-9]{32}", version):
        raise ValueError("Invalid tailoring version.")
    run_path = private_path(root, owner, run_id)
    directory = run_path / version
    if not directory.resolve().is_relative_to(run_path.resolve()):
        raise ValueError("Tailoring version must remain within its owner run.")
    review = read_json(directory / "review.json")
    if review["owner"] != owner or review["run_id"] != run_id:
        raise ValueError("Document export must match this owner and run.")
    text = bounded_text(directory / "resume-draft.md")
    if fingerprint(text) != review["draft_sha256"]:
        raise ValueError("Draft changed after evidence mapping. Prepare a new version before exporting.")
    try:
        from docx import Document
        from docx.shared import Inches, Pt, RGBColor
        from docx.oxml.ns import qn
        from reportlab.lib import colors
        from reportlab.lib.styles import ParagraphStyle
        from reportlab.pdfbase import pdfmetrics
        from reportlab.pdfbase.ttfonts import TTFont
        from reportlab.platypus import SimpleDocTemplate, Paragraph
        from pypdf import PdfReader
    except ImportError:
        raise ValueError("Local document export needs python-docx, reportlab and pypdf in the chosen Python environment; core discovery does not.") from None
    # Use Times New Roman if installed. Do not silently paint unsupported glyphs.
    font_path = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / "times.ttf"
    pdf_font = "Times-Roman"
    if font_path.is_file():
        pdf_font = "HuntTimes"
        font = TTFont(pdf_font, str(font_path))
        if any(ord(char) not in font.face.charToGlyph for char in text if not char.isspace()):
            raise ValueError("The available PDF font does not cover all CV characters; supply a suitable rendering environment.")
        pdfmetrics.registerFont(font)
    elif any(ord(char) > 126 for char in text if not char.isspace()):
        raise ValueError("A Unicode Times New Roman font is required to render this CV without lost characters.")
    output = directory / ("documents-" + uuid.uuid4().hex)
    output.mkdir()
    doc = Document()
    section = doc.sections[0]
    section.page_width, section.page_height = Inches(8.5), Inches(11)
    section.top_margin = section.bottom_margin = section.left_margin = section.right_margin = Inches(1)
    for name, size in (("Normal", 12), ("Title", 18), ("Heading 1", 15), ("Heading 2", 13), ("Heading 3", 12), ("List Bullet", 12), ("Header", 9)):
        style = doc.styles[name]
        style.font.name = "Times New Roman"
        style.font.size = Pt(size)
        style.font.color.rgb = RGBColor(0, 0, 0)
        for attribute in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme"):
            style.element.get_or_add_rPr().get_or_add_rFonts().attrib.pop(qn("w:" + attribute), None)
        style.paragraph_format.line_spacing = 1.1
        style.paragraph_format.space_after = Pt(6)
    for border in doc.styles["Title"].element.xpath("./w:pPr/w:pBdr/w:bottom"):
        border.set(qn("w:val"), "nil")
    section.header.paragraphs[0].text = "Draft for review"
    styles = {
        "body": ParagraphStyle("body", fontName=pdf_font, fontSize=12, leading=14, spaceAfter=6, textColor=colors.black),
        "title": ParagraphStyle("title", fontName=pdf_font, fontSize=18, leading=21, spaceAfter=12, keepWithNext=True),
        "heading": ParagraphStyle("heading", fontName=pdf_font, fontSize=15, leading=18, spaceBefore=12, spaceAfter=6, keepWithNext=True),
        "bullet": ParagraphStyle("bullet", fontName=pdf_font, fontSize=12, leading=14, leftIndent=12, firstLineIndent=-8, spaceAfter=6),
    }
    flow = []
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            # Paragraph spacing handles layout; avoid accumulating accidental blank pages.
            continue
        heading = re.match(r"^(#{1,4})\s+(.+)", line)
        bullet = re.match(r"^[-*•]\s+(.+)", line)
        content = heading[2] if heading else bullet[1] if bullet else line
        content = content.replace("**", "")
        if heading:
            level = len(heading[1])
            paragraph = doc.add_paragraph(content, "Title" if level == 1 else f"Heading {min(level - 1, 3)}")
            paragraph.paragraph_format.keep_with_next = True
            flow.append(Paragraph(escape(content), styles["title" if level == 1 else "heading"]))
        else:
            doc.add_paragraph(content, "List Bullet" if bullet else "Normal")
            flow.append(Paragraph(("- " if bullet else "") + escape(content), styles["bullet" if bullet else "body"]))
    doc.core_properties.title = "Draft tailored resume"
    doc.core_properties.author = ""
    doc.save(output / "resume-draft.docx")

    def header(canvas, document):
        canvas.saveState()
        canvas.setFont(pdf_font, 9)
        canvas.drawString(72, 765, "Draft for review")
        canvas.drawRightString(540, 40, str(document.page))
        canvas.restoreState()

    SimpleDocTemplate(str(output / "resume-draft.pdf"), pagesize=(612, 792), rightMargin=72, leftMargin=72,
                      topMargin=72, bottomMargin=72, title="Draft tailored resume", author="").build(flow, onFirstPage=header, onLaterPages=header)
    pages = len(PdfReader(output / "resume-draft.pdf").pages)
    write_json(output / "export.json", {"owner": owner, "job_id": review["job_id"], "created_at": now(),
               "draft_sha256": review["draft_sha256"], "status": "draft_documents_require_visual_and_user_review",
               "local_pdf_pages": pages, "docx_visual_review": "pending", "pdf_visual_review": "pending",
               "google_docs_page_count": None, "google_docs_upload": "not performed",
               "note": "DOCX and PDF are separate local renders; Google Docs pagination may differ. No acceptance or submission."})
    return output
