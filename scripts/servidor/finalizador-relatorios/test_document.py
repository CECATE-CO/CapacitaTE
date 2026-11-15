import io
import tempfile
import unittest
import zipfile
from pathlib import Path

from document import W, NS, inspect_docx, patch_pages, finalize, xml


def fixture():
    result = io.BytesIO()
    with zipfile.ZipFile(result, 'w', zipfile.ZIP_DEFLATED) as package:
        package.writestr('[Content_Types].xml', '<Types><Override PartName="/word/document.xml" '
                         'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        package.writestr('word/document.xml', f'''<w:document xmlns:w="{W}"><w:body>
          <w:p><w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/><w:instrText>TOC</w:instrText></w:r></w:p>
          <w:p><w:fldSimple w:instr="PAGEREF sec_intro \\h"><w:r><w:t>99</w:t></w:r></w:fldSimple></w:p>
          <w:p><w:fldSimple w:instr="PAGEREF tab_1 \\h"><w:r><w:t>99</w:t></w:r></w:fldSimple></w:p>
          <w:p><w:bookmarkStart w:id="1" w:name="sec_intro"/><w:r><w:t>Título original</w:t></w:r></w:p>
          <w:p><w:bookmarkStart w:id="2" w:name="tab_1"/><w:r><w:t>Tabela original</w:t></w:r></w:p>
          <w:sectPr><w:pgNumType w:start="1"/></w:sectPr></w:body></w:document>''')
        package.writestr('word/styles.xml', b'<styles>estilos originais</styles>')
        package.writestr('word/media/image.png', b'original-image-bytes')
        package.writestr('word/settings.xml', f'<w:settings xmlns:w="{W}"><w:updateFields w:val="true"/></w:settings>')
    return result.getvalue()


class DocumentTests(unittest.TestCase):
    def test_preserves_assets_styles_and_native_fields(self):
        original = fixture()
        result = patch_pages(original, {'sec_intro': 1, 'tab_1': 12}, 20)
        with zipfile.ZipFile(io.BytesIO(original)) as before, zipfile.ZipFile(io.BytesIO(result)) as after:
            for name in ('word/styles.xml', 'word/media/image.png', '[Content_Types].xml'):
                self.assertEqual(before.read(name), after.read(name))
            root = xml(after.read('word/document.xml'))
            self.assertEqual([f.find('.//w:t', NS).text for f in root.findall('.//w:fldSimple', NS)], ['1', '12'])
            self.assertEqual(len(root.findall('.//w:fldSimple', NS)), 2)
            self.assertIn('Título original', after.read('word/document.xml').decode())
            self.assertEqual(xml(after.read('word/settings.xml')).find('w:updateFields', NS).get(f'{{{W}}}val'), 'false')
        self.assertEqual(inspect_docx(result), {'sec_intro', 'tab_1'})
        self.assertEqual(patch_pages(result, {'sec_intro': 1, 'tab_1': 12}, 20), result)

    def test_waits_for_layout_to_stabilize(self):
        with tempfile.TemporaryDirectory() as folder:
            source, target = Path(folder) / 'source.docx', Path(folder) / 'out.docx'
            source.write_bytes(fixture())
            measurements = iter([({'sec_intro': 1, 'tab_1': 9}, 20),
                                 ({'sec_intro': 1, 'tab_1': 10}, 21),
                                 ({'sec_intro': 1, 'tab_1': 10}, 21)])
            self.assertEqual(finalize(source, target, lambda *_: next(measurements)), 21)
            self.assertTrue(target.is_file())

    def test_never_delivers_unstable_layout(self):
        with tempfile.TemporaryDirectory() as folder:
            source, target = Path(folder) / 'source.docx', Path(folder) / 'out.docx'
            source.write_bytes(fixture())
            measurements = iter([({'sec_intro': 1, 'tab_1': i}, i + 1) for i in range(1, 6)])
            with self.assertRaisesRegex(ValueError, 'estabilizou'):
                finalize(source, target, lambda *_: next(measurements))
            self.assertFalse(target.exists())

    def test_rejects_missing_bookmark(self):
        data = fixture()
        with zipfile.ZipFile(io.BytesIO(data)) as source:
            body = source.read('word/document.xml').replace(b'w:name="tab_1"', b'w:name="other"')
        with self.assertRaisesRegex(ValueError, 'ausentes'):
            inspect_docx(replace_part(data, 'word/document.xml', body))

    def test_rejects_external_resources_and_macros(self):
        for name, content in [
            ('word/_rels/document.xml.rels', b'<Relationships><Relationship TargetMode="External" Type="image" Target="http://internal/"/></Relationships>'),
            ('word/vbaProject.bin', b'active')
        ]:
            with self.subTest(name=name), self.assertRaises(ValueError):
                inspect_docx(replace_part(fixture(), name, content))

    def test_rejects_dtd_and_non_docx(self):
        for data in [b'not zip', replace_part(fixture(), 'word/document.xml', b'<!DOCTYPE x><x/>')]:
            with self.assertRaises(ValueError):
                inspect_docx(data)


def replace_part(data, name, content):
    result = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as source, zipfile.ZipFile(result, 'w') as target:
        for item in source.infolist():
            if item.filename != name:
                target.writestr(item, source.read(item.filename))
        target.writestr(name, content)
    return result.getvalue()


if __name__ == '__main__':
    unittest.main()
