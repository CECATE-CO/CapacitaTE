"""Motor LibreOffice isolado por trabalho, sem converter/reformatar o arquivo final."""
import json
import subprocess
import sys
import tempfile
import time
import uuid
import zipfile
from pathlib import Path

import uno
from com.sun.star.beans import PropertyValue
from com.sun.star.document.MacroExecMode import NEVER_EXECUTE
from com.sun.star.document.UpdateDocMode import NO_UPDATE
from document import W, NS, finalize, xml


def prop(name, value):
    result = PropertyValue()
    result.Name, result.Value = name, value
    return result


def run(source, target):
    # Substituir uma fonte altera as quebras de linha e invalida a paginação calculada.
    fonts = set()
    with zipfile.ZipFile(source) as archive:
        for name in archive.namelist():
            if name.startswith('word/') and name.endswith('.xml'):
                for run in xml(archive.read(name)).findall('.//w:rFonts', NS):
                    fonts.update(run.get(f'{{{W}}}{key}') for key in ('ascii', 'hAnsi') if run.get(f'{{{W}}}{key}'))
    for font in fonts:
        match = subprocess.check_output(['fc-match', '--format=%{family}', font], text=True)
        if font.casefold() not in {family.strip().casefold() for family in match.split(',')}:
            raise RuntimeError('Fonte do relatório indisponível no servidor.')
    with tempfile.TemporaryDirectory(prefix='lo-profile-') as profile:
        pipe = 'capacitate_' + uuid.uuid4().hex
        process = subprocess.Popen([
            'soffice', '--headless', '--nologo', '--nodefault', '--norestore', '--nofirststartwizard',
            '-env:UserInstallation=' + Path(profile).as_uri(),
            '--accept=pipe,name=' + pipe + ';urp;StarOffice.ServiceManager'
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        desktop = None
        try:
            local = uno.getComponentContext()
            resolver = local.ServiceManager.createInstanceWithContext('com.sun.star.bridge.UnoUrlResolver', local)
            deadline = time.monotonic() + 20
            while True:
                try:
                    context = resolver.resolve('uno:pipe,name=' + pipe + ';urp;StarOffice.ComponentContext')
                    break
                except Exception:
                    if process.poll() is not None or time.monotonic() >= deadline:
                        raise RuntimeError('Motor de documentos indisponível.')
                    time.sleep(0.2)
            desktop = context.ServiceManager.createInstanceWithContext('com.sun.star.frame.Desktop', context)

            def measure(path, targets):
                doc = desktop.loadComponentFromURL(Path(path).resolve().as_uri(), '_blank', 0, (
                    prop('Hidden', True), prop('ReadOnly', True),
                    prop('MacroExecutionMode', NEVER_EXECUTE), prop('UpdateDocMode', NO_UPDATE)
                ))
                if doc is None:
                    raise RuntimeError('Não foi possível abrir o documento.')
                try:
                    cursor = doc.getCurrentController().getViewCursor()
                    # jumpToLastPage força o cálculo integral do layout antes de consultar marcadores.
                    cursor.jumpToLastPage()
                    total = int(cursor.getPage())
                    bookmarks = doc.getBookmarks()
                    cursor.gotoRange(bookmarks.getByName('sec_intro').getAnchor().getStart(), False)
                    first = int(cursor.getPage())
                    pages = {}
                    for name in sorted(targets):
                        cursor.gotoRange(bookmarks.getByName(name).getAnchor().getStart(), False)
                        pages[name] = int(cursor.getPage()) - first + 1
                    return pages, total
                finally:
                    doc.close(True)

            pages = finalize(source, target, measure)
            print(json.dumps({'pages': pages}))
        finally:
            if desktop is not None:
                try:
                    desktop.terminate()
                except Exception:
                    pass
            if process.poll() is None:
                process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


if __name__ == '__main__':
    run(sys.argv[1], sys.argv[2])
