// node scripts/testes-finalizacao-relatorio.js — não precisa de navegador nem de serviços externos.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

async function run() {
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const input = new Blob(['original']);
  let requests = 0;
  const ctx = {
    window: { APP_ENV: {}, CapacitaTE: { auth: { client: () => ({ auth: {
      getSession: async () => ({ data: { session: { access_token: 'test-session' } } })
    } }) } } },
    URL, AbortController, Uint8Array, setTimeout, clearTimeout,
    fetch: async () => { requests++; throw Error('unexpected'); }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(require('node:path').join(__dirname, '../js/reportFinalizer.js'), 'utf8'), ctx);
  const finalizer = ctx.window.reportFinalizer;
  assert.equal((await finalizer.finalize(input)).blob, input);
  assert.equal(requests, 0, 'sem configuração, preserva o download existente');
  ctx.window.APP_ENV.REPORT_FINALIZER_URL = 'http://example.test/finalize';
  await assert.rejects(() => finalizer.finalize(input), /HTTPS/);
  ctx.window.APP_ENV.REPORT_FINALIZER_URL = 'https://example.test/finalize';
  ctx.fetch = async (url, init) => {
    assert.equal(url, 'https://example.test/finalize');
    assert.equal(init.headers.Authorization, 'Bearer test-session');
    assert.equal(init.body, input);
    assert.equal(init.redirect, 'error');
    return new Response(new Uint8Array([80, 75, 3, 4, 1]), {
      headers: { 'Content-Type': type, 'X-Capacitate-Finalized': '1' }
    });
  };
  assert.equal((await finalizer.finalize(input)).finalized, true);
  for (const status of [401, 403, 413, 429, 503, 504]) {
    ctx.fetch = async () => new Response('{}', { status });
    await assert.rejects(() => finalizer.finalize(input));
  }
  ctx.fetch = async () => new Response('html', { headers: { 'Content-Type': 'text/html' } });
  await assert.rejects(() => finalizer.finalize(input), /não confirmou/);
  ctx.fetch = async () => new Response('not-docx', { headers: { 'Content-Type': type, 'X-Capacitate-Finalized': '1' } });
  await assert.rejects(() => finalizer.finalize(input), /inválido/);
  ctx.fetch = async () => { const error = Error(); error.name = 'AbortError'; throw error; };
  await assert.rejects(() => finalizer.finalize(input), /demorou/);
  ctx.window.CapacitaTE.auth.client = () => null;
  await assert.rejects(() => finalizer.finalize(input), /Entre novamente/);

  // Exercita o caminho real do download: não libera o arquivo antes da confirmação.
  let clicks = 0;
  const notifications = [];
  ctx.console = { log() {}, warn() {}, error() {} };
  ctx.window.app = { showToast: (...args) => notifications.push(args) };
  ctx.document = { body: { appendChild() {}, removeChild() {} }, createElement: () => ({ click() { clicks++; } }) };
  ctx.URL = class extends URL { static createObjectURL() { return 'blob:test'; } static revokeObjectURL() {} };
  ctx.window.docx = {};
  vm.runInContext(fs.readFileSync(require('node:path').join(__dirname, '../js/reportDocxGenerator.js'), 'utf8'), ctx);
  const generator = ctx.window.reportDocxGenerator;
  generator.generateDocxBlob = async () => input;
  let finish;
  ctx.window.reportFinalizer = { getUrl: () => 'https://example.test/finalize',
    finalize: () => new Promise(resolve => { finish = resolve; }) };
  const download = generator.generateAndDownload({ number: 20 });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(clicks, 0);
  finish({ blob: input, finalized: true });
  assert.equal(await download, input);
  assert.equal(clicks, 1);
  assert.equal(notifications.at(-1)[1], 'success');
  clicks = 0;
  ctx.window.reportFinalizer.finalize = async () => { throw Error('service unavailable'); };
  await assert.rejects(() => generator.generateAndDownload({ number: 20 }), /service unavailable/);
  assert.equal(clicks, 0, 'falha no motor não baixa o arquivo com estimativas');
  console.log('Finalização: sessão, envio, retorno binário, erros, espera antes do download e compatibilidade sem serviço OK.');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
