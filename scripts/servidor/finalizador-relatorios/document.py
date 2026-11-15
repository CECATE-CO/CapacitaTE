"""Atualiza somente os resultados PAGEREF; preserva o DOCX produzido pelo site."""
import io
import re
import zipfile
from pathlib import Path
from lxml import etree

W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
NS = {'w': W}
DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
MAX_BYTES = 64 * 1024 * 1024
PAGEREF = re.compile(r'^\s*PAGEREF\s+([\w-]+)(?:\s+\\h)?\s*$', re.I)


def xml(data):
    if b'<!DOCTYPE' in data.upper():
        raise ValueError('XML com DTD não permitido.')
    return etree.fromstring(data, etree.XMLParser(resolve_entities=False, no_network=True))


def inspect_docx(data):
    if len(data) > MAX_BYTES:
        raise ValueError('Documento muito grande.')
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            entries = archive.infolist()
            if len(entries) > 5000 or sum(i.file_size for i in entries) > 256 * 1024 * 1024:
                raise ValueError('Pacote excede os limites.')
            names = [i.filename for i in entries]
            if len(names) != len(set(names)):
                raise ValueError('Pacote com entradas duplicadas.')
            for name in names:
                if name.startswith('/') or '..' in name.split('/') or '\\' in name:
                    raise ValueError('Caminho inválido no pacote.')
                if any(part in name.lower() for part in ('vbaproject', 'activex/', 'embeddings/')):
                    raise ValueError('Conteúdo ativo não permitido.')
                if name.endswith('.rels'):
                    for rel in xml(archive.read(name)):
                        if rel.get('TargetMode') == 'External' and not rel.get('Type', '').endswith('/hyperlink'):
                            raise ValueError('Recurso externo não permitido.')
            types = xml(archive.read('[Content_Types].xml'))
            expected = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
            if not any(n.get('PartName') == '/word/document.xml' and n.get('ContentType') == expected for n in types):
                raise ValueError('Tipo de documento não permitido.')
            root = xml(archive.read('word/document.xml'))
            targets = set()
            for field in root.findall('.//w:fldSimple', NS):
                match = PAGEREF.fullmatch(field.get(f'{{{W}}}instr', ''))
                if match:
                    targets.add(match[1])
            bookmarks = {b.get(f'{{{W}}}name') for b in root.findall('.//w:bookmarkStart', NS)}
            if 'sec_intro' not in targets or not targets <= bookmarks:
                raise ValueError('Referências do relatório ausentes ou inválidas.')
            sections = root.findall('.//w:sectPr', NS)
            numbering = sections[-1].find('w:pgNumType', NS) if sections else None
            if numbering is None or numbering.get(f'{{{W}}}start') != '1':
                raise ValueError('O conteúdo deve iniciar na página 1.')
            # O gerador possui uma única seção de conteúdo; novos reinícios exigem adaptar o cálculo.
            intro = root.find('.//w:bookmarkStart[@w:name="sec_intro"]', NS)
            after_intro = False
            for element in root.iter():
                if element is intro:
                    after_intro = True
                if after_intro and element.tag == f'{{{W}}}sectPr' and element is not sections[-1]:
                    raise ValueError('Seções adicionais no conteúdo não suportadas.')
            return targets
    except (zipfile.BadZipFile, KeyError, etree.XMLSyntaxError) as exc:
        raise ValueError('Arquivo DOCX inválido.') from exc


def patch_pages(data, pages, total_pages):
    """Mantém estilos, imagens, legendas, índices nativos e hyperlinks originais."""
    output = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as source, zipfile.ZipFile(output, 'w') as target:
        for info in source.infolist():
            content = source.read(info.filename)
            if info.filename == 'word/document.xml':
                root = xml(content)
                for field in root.findall('.//w:fldSimple', NS):
                    match = PAGEREF.fullmatch(field.get(f'{{{W}}}instr', ''))
                    if match:
                        value = str(pages[match[1]])
                        texts = field.findall('.//w:t', NS)
                        if not texts:
                            raise ValueError('Referência sem resultado em cache.')
                        texts[0].text = value
                        for text in texts[1:]:
                            text.text = ''
                        field.set(f'{{{W}}}dirty', 'false')
                for field in root.findall('.//w:fldChar', NS):
                    if field.get(f'{{{W}}}fldCharType') == 'begin':
                        field.set(f'{{{W}}}dirty', 'false')
                content = etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)
            elif info.filename == 'word/settings.xml':
                root = xml(content)
                update = root.find('w:updateFields', NS)
                if update is not None:
                    update.set(f'{{{W}}}val', 'false')
                content = etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)
            elif info.filename == 'docProps/app.xml':
                root = xml(content)
                page_count = root.find('{http://schemas.openxmlformats.org/officeDocument/2006/extended-properties}Pages')
                if page_count is not None:
                    page_count.text = str(total_pages)
                content = etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)
            target.writestr(info, content)
    return output.getvalue()


def finalize(source, target, measure):
    """Repagina até os números em cache e o layout convergirem; não entrega estimativas."""
    current = Path(source).read_bytes()
    targets = inspect_docx(current)
    previous = None
    for _ in range(5):
        Path(source).write_bytes(current)
        pages, total = measure(source, targets)
        if set(pages) != targets or any(not isinstance(p, int) or p < 1 for p in pages.values()):
            raise ValueError('O motor não resolveu todas as referências.')
        signature = (sorted(pages.items()), total)
        patched = patch_pages(current, pages, total)
        if signature == previous and patched == current:
            Path(target).write_bytes(patched)
            return total
        current, previous = patched, signature
    raise ValueError('A paginação não estabilizou.')
