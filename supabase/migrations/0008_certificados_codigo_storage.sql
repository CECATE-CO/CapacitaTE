-- CapacitaTE - Migração 0008: certificados com código por e-mail, PDF guardado no Storage e emissão em lote
-- Execute em: Supabase > SQL Editor > New query > colar este arquivo > Run. Depende da 0007 (certificados).
-- Idempotente: pode ser executada de novo sem erro e sem perder dados.
--
-- 1. "Meus certificados" (publico/certificado.html) passa a confirmar a pessoa com um código de 6 dígitos enviado ao
--    e-mail do cadastro (verificação em duas etapas), no lugar da data de nascimento:
--      public_certificate_request_code(cpf) → o gatilho pede à Edge Function enviar-confirmacao o e-mail com o código
--      public_certificate_verify_code(cpf, código) → token de acesso de 1 hora
--      public_certificates_by_token(token) → mesma lista de public_certificates_by_cpf
--    public_certificate_check e public_certificates_by_cpf deixam de ser públicas (o código substitui a data de nascimento).
-- 2. PDF guardado no Supabase Storage (bucket privado "certificados", arquivo <capacitação>/<código>.pdf): o painel gera
--    o PDF com o modelo do certificado (js/core/certificatePdf.js), envia ao bucket e registra em certificates.pdf_path.
--    Quem tem a avaliação (ver/editar) na capacitação lê/grava os arquivos dela. A página pública e o e-mail usam o
--    arquivo guardado pela Edge Function certificados.
-- 3. staff_issue_certificates(capacitação): emite de uma vez para todos com presença ou avaliação (inclusive os
--    registrados antes da 0007). A liberação continua a mesma: depois que a pessoa responde à avaliação.

-- 1. Código por e-mail
create table if not exists public.certificate_requests (
  id           uuid primary key default gen_random_uuid(),
  cpf          char(11) not null references public.people(cpf) on delete cascade,
  email        text not null,
  code_hash    text not null,                    -- sha256(id:código)
  pending_code text,                             -- só até a Edge Function enviar o e-mail; depois fica nulo
  attempts     int not null default 0,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  used_at      timestamptz,
  sent_at      timestamptz
);
create index if not exists certificate_requests_cpf_idx on public.certificate_requests (cpf, created_at desc);

create table if not exists public.certificate_sessions (
  token_hash  text primary key,                  -- sha256 do token entregue ao navegador
  cpf         char(11) not null references public.people(cpf) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);

alter table public.certificate_requests enable row level security;
alter table public.certificate_sessions enable row level security;
revoke all on public.certificate_requests, public.certificate_sessions from anon, authenticated;

create or replace function public._sha256(p text) returns text
language sql immutable as $$ select encode(extensions.digest(coalesce(p, ''), 'sha256'), 'hex') $$;

create or replace function public.public_certificate_request_code(p_cpf text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_cpf text := public._digits(p_cpf);
  v_person public.people;
  v_id uuid := gen_random_uuid();
  v_bytes bytea := extensions.gen_random_bytes(4);
  v_code text;
begin
  if not public._cpf_valid(v_cpf) then raise exception 'CPF inválido. Confira os números digitados.'; end if;
  perform public._rate_hit('cert-code-ip:' || public._client_ip(), 20, interval '10 minutes');
  perform public._rate_hit('cert-code:' || v_cpf, 3, interval '10 minutes');

  select * into v_person from people where cpf = v_cpf;
  if not found or not exists (select 1 from certificates where cpf = v_cpf) then
    return jsonb_build_object('ok', false, 'message', 'Não encontramos certificados para este CPF. O certificado é gerado quando a presença é registrada ou a avaliação da capacitação é respondida.');
  end if;
  if v_person.email is null or v_person.email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    return jsonb_build_object('ok', false, 'message', 'Não há um e-mail válido no seu cadastro para enviar o código. Fale com a equipe do CECATE para atualizar o e-mail.');
  end if;

  -- Só o código mais recente vale
  update certificate_requests set used_at = now(), pending_code = null where cpf = v_cpf and used_at is null;
  v_code := lpad((((get_byte(v_bytes, 0)::bigint << 24) | (get_byte(v_bytes, 1) << 16) | (get_byte(v_bytes, 2) << 8) | get_byte(v_bytes, 3)) % 1000000)::text, 6, '0');
  insert into certificate_requests(id, cpf, email, code_hash, pending_code, expires_at)
  values (v_id, v_cpf, lower(btrim(v_person.email)), public._sha256(v_id::text || ':' || v_code), v_code, now() + interval '15 minutes');

  insert into audit_log(module_key, action, target, details)
  values ('avaliacao', 'certificate.code', '***.' || substr(v_cpf, 4, 3) || '.' || substr(v_cpf, 7, 3) || '-**', jsonb_build_object('ip', public._client_ip()));
  return jsonb_build_object('ok', true, 'email', public._mask_email(v_person.email), 'masked_name', public._mask_name(v_person.full_name), 'minutes', 15);
end $$;

create or replace function public.public_certificate_verify_code(p_cpf text, p_code text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_cpf text := public._digits(p_cpf);
  v_code text := public._digits(p_code);
  r public.certificate_requests;
  v_token text;
begin
  perform public._rate_hit('cert-verify-ip:' || public._client_ip(), 30, interval '10 minutes');
  if not public._cpf_valid(v_cpf) or length(v_code) <> 6 then
    return jsonb_build_object('ok', false, 'message', 'Digite os 6 números do código enviado ao seu e-mail.');
  end if;
  select * into r from certificate_requests
   where cpf = v_cpf and used_at is null and expires_at > now()
   order by created_at desc limit 1 for update;
  if not found then
    return jsonb_build_object('ok', false, 'expired', true, 'message', 'O código expirou ou já foi usado. Peça um novo código.');
  end if;
  if r.code_hash <> public._sha256(r.id::text || ':' || v_code) then
    update certificate_requests set attempts = attempts + 1,
           used_at = case when attempts + 1 >= 5 then now() else null end,
           pending_code = case when attempts + 1 >= 5 then null else pending_code end
     where id = r.id;
    if r.attempts + 1 >= 5 then
      return jsonb_build_object('ok', false, 'expired', true, 'message', 'Código incorreto 5 vezes. Por segurança, peça um novo código.');
    end if;
    return jsonb_build_object('ok', false, 'message', format('Código incorreto. Você ainda tem %s tentativa%s.', 4 - r.attempts, case when 4 - r.attempts = 1 then '' else 's' end));
  end if;

  update certificate_requests set used_at = now(), pending_code = null where id = r.id;
  delete from certificate_sessions where expires_at < now();
  v_token := encode(extensions.gen_random_bytes(24), 'hex');
  insert into certificate_sessions(token_hash, cpf, expires_at) values (public._sha256(v_token), v_cpf, now() + interval '1 hour');
  insert into audit_log(module_key, action, target, details)
  values ('avaliacao', 'certificate.login', '***.' || substr(v_cpf, 4, 3) || '.' || substr(v_cpf, 7, 3) || '-**', jsonb_build_object('ip', public._client_ip()));
  return jsonb_build_object('ok', true, 'token', v_token, 'expires_in', 3600);
end $$;

create or replace function public.public_certificates_by_token(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_cpf text; p people;
begin
  perform public._rate_hit('cert-list-ip:' || public._client_ip(), 120, interval '10 minutes');
  select cpf into v_cpf from certificate_sessions where token_hash = public._sha256(btrim(coalesce(p_token, ''))) and expires_at > now();
  if v_cpf is null then raise exception 'Seu acesso expirou. Peça um novo código para ver os certificados.'; end if;
  select * into p from people where cpf = v_cpf;
  return jsonb_build_object('full_name', p.full_name, 'cpf', v_cpf, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('code', c.code, 'training', public._certificate_training(t),
      'available', public._certificate_block_reason(c) is null, 'reason', public._certificate_block_reason(c))
      order by public._training_end(t) desc nulls last)
    from certificates c join trainings t on t.id = c.training_id
    where c.cpf = v_cpf), '[]'::jsonb));
end $$;

-- O e-mail com o código sai pelo mesmo gatilho dos e-mails de confirmação (Edge Function enviar-confirmacao)
drop trigger if exists certificate_requests_email on public.certificate_requests;
create trigger certificate_requests_email after insert on public.certificate_requests
  for each row execute function public._request_confirmation_email();

-- 2. PDF no Storage
alter table public.certificates add column if not exists pdf_path text;
alter table public.certificates add column if not exists pdf_at timestamptz;

do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('certificados', 'certificados', false, 10485760, array['application/pdf'])
    on conflict (id) do update set public = false;

    drop policy if exists "certificados_staff_select" on storage.objects;
    create policy "certificados_staff_select" on storage.objects for select to authenticated
      using (bucket_id = 'certificados' and public.has_perm('avaliacao', 'view', (storage.foldername(name))[1]));
    drop policy if exists "certificados_staff_insert" on storage.objects;
    create policy "certificados_staff_insert" on storage.objects for insert to authenticated
      with check (bucket_id = 'certificados' and public.has_perm('avaliacao', 'edit', (storage.foldername(name))[1]));
    drop policy if exists "certificados_staff_update" on storage.objects;
    create policy "certificados_staff_update" on storage.objects for update to authenticated
      using (bucket_id = 'certificados' and public.has_perm('avaliacao', 'edit', (storage.foldername(name))[1]))
      with check (bucket_id = 'certificados' and public.has_perm('avaliacao', 'edit', (storage.foldername(name))[1]));
  else
    raise notice 'Storage não encontrado: os PDFs não serão guardados até o Storage estar ativo (rode esta migração de novo).';
  end if;
end $$;

-- O painel registra o arquivo enviado ao bucket
create or replace function public.staff_certificate_pdf_saved(p_code text, p_path text) returns void
language plpgsql security definer set search_path = public as $$
declare c certificates;
begin
  select * into c from certificates where code = lower(btrim(coalesce(p_code, '')));
  if c.id is null then raise exception 'Certificado não encontrado.'; end if;
  if not public.has_perm('avaliacao', 'edit', c.training_id) then raise exception 'Sem permissão para guardar certificados desta capacitação.'; end if;
  if p_path is distinct from c.training_id || '/' || c.code || '.pdf' then raise exception 'Caminho do arquivo inválido.'; end if;
  update certificates set pdf_path = p_path, pdf_at = now() where id = c.id;
end $$;

-- 3. Emitir para todos com presença ou avaliação na capacitação
create or replace function public.staff_issue_certificates(p_training text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_new int;
begin
  if not public.has_perm('avaliacao', 'edit', p_training) then raise exception 'Sem permissão para emitir certificados desta capacitação.'; end if;
  with gente as (
    select distinct on (cpf) cpf, full_name from (
      select cpf, full_name, submitted_at from attendance where training_id = p_training
      union all
      select cpf, full_name, submitted_at from evaluations where training_id = p_training
    ) x order by cpf, submitted_at desc
  ), ins as (
    insert into certificates(training_id, cpf, full_name, template_id)
    select p_training, g.cpf, g.full_name, (select max(id) from certificate_templates) from gente g
    on conflict (training_id, cpf) do nothing
    returning 1
  )
  select count(*) into v_new from ins;
  insert into audit_log(user_id, module_key, training_id, action, details)
  values (auth.uid(), 'avaliacao', p_training, 'certificate.issue', jsonb_build_object('novos', v_new));
  return jsonb_build_object('issued_now', v_new, 'total', (select count(*) from certificates where training_id = p_training));
end $$;

-- 4. Permissões
revoke execute on function public._sha256(text) from public, anon, authenticated;
revoke execute on function public.public_certificate_check(text) from public, anon, authenticated;
revoke execute on function public.public_certificates_by_cpf(text, date, text) from public, anon, authenticated;
revoke execute on function public.public_certificate_request_code(text) from public;
revoke execute on function public.public_certificate_verify_code(text, text) from public;
revoke execute on function public.public_certificates_by_token(text) from public;
grant execute on function public.public_certificate_request_code(text) to anon, authenticated;
grant execute on function public.public_certificate_verify_code(text, text) to anon, authenticated;
grant execute on function public.public_certificates_by_token(text) to anon, authenticated;
revoke execute on function public.staff_certificate_pdf_saved(text, text) from public, anon;
grant execute on function public.staff_certificate_pdf_saved(text, text) to authenticated;
revoke execute on function public.staff_issue_certificates(text) from public, anon;
grant execute on function public.staff_issue_certificates(text) to authenticated;

notify pgrst, 'reload schema';
