-- CapacitaTE - Migração 0009: eventos pontuais (webinars, palestras, workshops) com inscrição, presença e certificado
-- Execute em: Supabase > SQL Editor > New query > colar este arquivo > Run (ou pelo scripts/servidor/atualizar-servidor.sh).
-- Depende da 0007 e da 0008 (certificados). Idempotente: pode ser executada de novo sem erro e sem perder dados.
--
-- Um evento é um registro de public.trainings com kind = 'evento'. Assim ele usa os mesmos formulários públicos
-- (inscrição = passo 1, presença = passo 2), a mesma base de pessoas pelo CPF, os mesmos certificados (gatilho na
-- presença, PDF no Storage, "Meus certificados" pelo CPF) sem duplicar tabelas. Regras próprias dos eventos:
--   - o certificado é liberado na confirmação da presença (não depende de avaliação);
--   - o texto do certificado vem do evento (data->>'certificateBody', com {nome}, {evento}, {data}, {carga_horaria});
--   - o município é qualquer município do Brasil (UF + município do IBGE), não uma lista de cidades convidadas;
--   - NENHUM e-mail automático: os gatilhos de confirmação e a rodada de certificados ignoram eventos. O envio em lote
--     fica para um acionamento manual futuro (painel Eventos).
-- Também: importação de respostas de planilha (admin_import_event) e pendências de importação (CPF inválido etc.).

-- 1. Tipo do registro
alter table public.trainings add column if not exists kind text not null default 'capacitacao';
do $$ begin
  alter table public.trainings add constraint trainings_kind_check check (kind in ('capacitacao', 'evento'));
exception when duplicate_object then null;
end $$;
create index if not exists trainings_kind_idx on public.trainings (kind);

create or replace function public._is_event(p_training text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from trainings where id = p_training and kind = 'evento');
$$;

-- Quem administra eventos: admin ou permissão "eventos" (editar)
create or replace function public._can_manage_events(p_training text default null) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin() or public.has_perm('eventos', 'edit', p_training);
$$;

-- Leitura dos registros: inclui quem tem acesso aos eventos
drop policy if exists "app_trainings_select" on public.trainings;
create policy "app_trainings_select" on public.trainings for select to authenticated
  using (public.has_perm('relatorio', 'view', id) or public.has_perm('inscricao', 'view', id)
      or public.has_perm('presenca', 'view', id) or public.has_perm('avaliacao', 'view', id)
      or (kind = 'evento' and public.has_perm('eventos', 'view', id)));

-- 2. Pendências de importação: linhas que não puderam entrar (CPF inválido), com os dados para correr atrás depois
create table if not exists public.import_issues (
  id           uuid primary key default gen_random_uuid(),
  training_id  text not null references public.trainings(id) on delete cascade,
  row_data     jsonb not null,
  row_hash     text not null,
  reason       text not null,
  status       text not null default 'pendente' check (status in ('pendente', 'resolvida', 'descartada')),
  created_at   timestamptz not null default now(),
  resolved_at  timestamptz,
  resolved_by  uuid references public.profiles(user_id) on delete set null,
  resolved_cpf char(11),
  unique (training_id, row_hash)
);
alter table public.import_issues enable row level security;
drop policy if exists "import_issues_select" on public.import_issues;
create policy "import_issues_select" on public.import_issues for select to authenticated
  using (public._can_manage_events(training_id));
revoke all on public.import_issues from anon;
grant select on public.import_issues to authenticated;

-- 3. Certificados dos eventos
create or replace function public._certificate_training(t public.trainings) returns jsonb
language sql immutable as $$
  select jsonb_build_object('number', t.number, 'polo', t.polo, 'uf', t.uf,
    'startDate', t.data->>'startDate', 'endDate', t.data->>'endDate', 'datesFormatted', t.data->>'datesFormatted',
    'workload', t.data->>'workload',
    'kind', t.kind, 'title', t.data->>'title', 'eventType', t.data->>'eventType', 'modality', t.data->>'modality');
$$;

-- Evento: liberado na presença. Capacitação: depois da avaliação (regra da 0007)
create or replace function public._certificate_block_reason(c public.certificates) returns text
language sql stable security definer set search_path = public as $$
  select case
    when public._is_event(c.training_id) then null
    when not exists (select 1 from evaluations e where e.training_id = c.training_id and e.cpf = c.cpf)
      then 'Responda à avaliação da capacitação para liberar o certificado.'
  end;
$$;

-- Modelo do certificado: no evento, o texto vem do próprio evento (fundo, assinaturas e posições continuam do modelo)
create or replace function public._certificate_template_for(t public.trainings, p_template jsonb) returns jsonb
language sql immutable as $$
  select case
    when t.kind = 'evento' and coalesce(btrim(t.data->>'certificateBody'), '') <> ''
      then coalesce(p_template, '{}'::jsonb) || jsonb_build_object('body', t.data->>'certificateBody')
    else coalesce(p_template, '{}'::jsonb)
  end;
$$;

create or replace function public.public_certificate(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c certificates; t trainings; p people; v_reason text; v_tpl jsonb; v_code text := lower(btrim(coalesce(p_code, '')));
begin
  perform public._rate_hit('cert-ip:' || public._client_ip(), 60);
  if v_code !~ '^[0-9a-f]{32}$' then raise exception 'Código de certificado inválido.'; end if;
  select * into c from certificates where code = v_code;
  if c.id is null then return jsonb_build_object('found', false); end if;
  select * into t from trainings where id = c.training_id;
  select * into p from people where cpf = c.cpf;
  v_reason := public._certificate_block_reason(c);
  if v_reason is not null then
    return jsonb_build_object('found', true, 'available', false, 'reason', v_reason,
      'masked_name', public._mask_name(coalesce(p.full_name, c.full_name)), 'training', public._certificate_training(t));
  end if;
  select config into v_tpl from certificate_templates
  where id = coalesce(c.template_id, (select max(id) from certificate_templates));
  return jsonb_build_object('found', true, 'available', true, 'code', c.code,
    'full_name', coalesce(nullif(p.full_name, ''), c.full_name), 'issued_at', c.created_at,
    'training', public._certificate_training(t), 'template', public._certificate_template_for(t, v_tpl),
    'base_url', (select value from app_settings where key = 'public_base_url'));
end $$;

-- 4. Formulários públicos: o evento aparece com o próprio nome
create or replace function public.public_get_form(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare f forms; t trainings;
begin
  f := public._form_by_token(p_token);
  select * into t from trainings where id = f.training_id;
  return jsonb_build_object(
    'module_key', f.module_key, 'session_key', f.session_key, 'state', public._form_state(f),
    'opens_at', f.opens_at, 'closes_at', f.closes_at,
    'config', f.config - 'internal',
    'training', jsonb_build_object(
      'number', t.number, 'polo', t.polo, 'uf', t.uf,
      'startDate', t.data->>'startDate', 'endDate', t.data->>'endDate', 'datesFormatted', t.data->>'datesFormatted',
      'locationVenue', t.data->>'locationVenue', 'locationAddress', t.data->>'locationAddress',
      'kind', t.kind, 'title', t.data->>'title', 'eventType', t.data->>'eventType', 'modality', t.data->>'modality',
      'workload', t.data->>'workload'));
end $$;

-- Validações comuns dos dados pessoais. Formulário com "nationalMunicipality" (eventos): qualquer município do Brasil,
-- escolhido da lista do IBGE no navegador (UF + município + código IBGE de 7 dígitos).
create or replace function public._check_person(f public.forms, d jsonb, p_need_birth boolean, p_need_municipality boolean)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_mun jsonb; v_phone text := public._digits(d->>'phone'); v_uf text; v_ibge text;
begin
  if public._txt(d, 'full_name') is null or array_length(regexp_split_to_array(public._txt(d, 'full_name'), '\s+'), 1) < 2 then
    raise exception 'Informe o nome completo (nome e sobrenome).';
  end if;
  if coalesce(public._txt(d, 'email'), '') !~* '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'Informe um e-mail válido.'; end if;
  if length(v_phone) not in (10, 11) then raise exception 'Informe o telefone com DDD: (XX)XXXXX-XXXX.'; end if;
  if p_need_birth then
    if public._txt(d, 'birth_date') is null then raise exception 'Informe a data de nascimento.'; end if;
    if (public._txt(d, 'birth_date'))::date not between date '1920-01-01' and current_date - interval '14 years' then
      raise exception 'Data de nascimento inválida.';
    end if;
  end if;
  if p_need_municipality then
    if coalesce((f.config->>'nationalMunicipality')::boolean, false) then
      v_uf := upper(coalesce(public._txt(d, 'uf'), ''));
      v_ibge := public._digits(d->>'ibge_code');
      if public._txt(d, 'municipality') is null or v_uf !~ '^[A-Z]{2}$' or v_ibge !~ '^[0-9]{7}$' then
        raise exception 'Escolha o estado e o município da lista.';
      end if;
    else
      select m.value into v_mun from jsonb_array_elements(coalesce(f.config->'municipalities', '[]'::jsonb)) as m(value)
      where lower(m.value->>'name') = lower(coalesce(public._txt(d, 'municipality'), '')) limit 1;
      if v_mun is null then raise exception 'Escolha um município da lista.'; end if;
    end if;
    if coalesce(public._txt(d, 'category'), '') not in ('CACS-FUNDEB', 'Gestão municipal') then
      raise exception 'Informe se você faz parte do CACS-FUNDEB ou da Gestão municipal.';
    end if;
    if public._txt(d, 'category') = 'Gestão municipal' and public._txt(d, 'role_gestao') is null then
      raise exception 'Informe o cargo que você ocupa na gestão municipal.';
    end if;
    if public._txt(d, 'category') = 'CACS-FUNDEB' and public._txt(d, 'role_cacs') is null then
      raise exception 'Informe o cargo que você ocupa no CACS-FUNDEB.';
    end if;
    if v_mun is not null then
      d := d || jsonb_build_object('municipality', v_mun->>'name', 'ibge_code', v_mun->>'ibge', 'uf', v_mun->>'uf');
    else
      d := d || jsonb_build_object('municipality', public._txt(d, 'municipality'), 'ibge_code', v_ibge, 'uf', v_uf);
    end if;
  end if;
  return d;
end $$;
revoke execute on function public._check_person(public.forms, jsonb, boolean, boolean) from public, anon;

-- Dados do cadastro depois da 2ª confirmação: inclui UF e código IBGE (o formulário de evento escolhe UF + município)
create or replace function public.public_unlock_profile(p_token text, p_cpf text, p_birth_date date default null, p_email text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare f forms; v_cpf text := public._digits(p_cpf); p people; r registrations;
begin
  f := public._form_by_token(p_token);
  if not public._cpf_valid(v_cpf) then raise exception 'CPF inválido.'; end if;
  perform public._rate_hit('unlock:' || v_cpf, 3);
  select * into p from people where cpf = v_cpf;
  if p.cpf is null or (p.birth_date is null and p.email is null) or not public._second_factor_ok(p, p_birth_date, p_email) then
    return jsonb_build_object('ok', false, 'message', 'Os dados não conferem. Confira e tente novamente ou preencha manualmente.');
  end if;
  select * into r from registrations where training_id = f.training_id and cpf = v_cpf and status = 'valida';
  return jsonb_build_object(
    'ok', true,
    'full_name', p.full_name, 'email', p.email, 'birth_date', p.birth_date, 'phone', p.phone,
    'municipality', coalesce(r.municipality, p.municipality), 'category', coalesce(r.category, p.category),
    'role_gestao', coalesce(r.role_gestao, p.role_gestao), 'role_cacs', coalesce(r.role_cacs, p.role_cacs),
    'institution', p.institution,
    'uf', p.uf, 'ibge_code', case when r.id is not null then r.ibge_code else p.ibge_code end);
end $$;
grant execute on function public.public_unlock_profile(text, text, date, text) to anon;

-- Presença do evento: devolve o código do certificado (gerado pelo gatilho da presença e já liberado)
create or replace function public.public_submit_attendance(p_token text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f forms; v_res jsonb; v_code text;
begin
  perform public._rate_hit('submit-ip:' || btrim(coalesce(p_token, '')) || ':' || public._client_ip(), 120);
  f := public._form_by_token(p_token);
  v_res := public._submit_attendance(f, coalesce(p_payload, '{}'::jsonb), false);
  -- Só na presença recém-registrada: "já registrada" responde antes de conferir os dados e não pode expor o código
  if public._is_event(f.training_id) and not coalesce((v_res->>'already')::boolean, false) then
    select c.code into v_code from certificates c
    where c.training_id = f.training_id and c.cpf = public._digits(p_payload->>'cpf');
    if v_code is not null then v_res := v_res || jsonb_build_object('certificate_code', v_code); end if;
  end if;
  return v_res;
end $$;

-- 5. Nenhum e-mail automático para eventos (o mesmo gatilho atende os pedidos de código de "Meus certificados",
--    que não têm capacitação: por isso a verificação usa to_jsonb(new) e só olha as respostas)
create or replace function public._request_confirmation_email() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare v_url text;
begin
  if tg_table_name in ('registrations', 'attendance', 'evaluations')
     and public._is_event(to_jsonb(new)->>'training_id') then
    return new;
  end if;
  select value into v_url from app_settings where key = 'confirmation_function_url';
  if v_url is not null and v_url <> '' then
    begin
      perform net.http_post(
        url := v_url,
        body := jsonb_build_object('table', tg_table_name, 'record', jsonb_build_object('id', new.id)),
        headers := '{"Content-Type": "application/json"}'::jsonb,
        timeout_milliseconds := 10000
      );
    exception when others then
      -- Sem rede ou pg_net indisponível: não impede a gravação da resposta
      null;
    end;
  end if;
  return new;
end $$;
revoke execute on function public._request_confirmation_email() from public, anon, authenticated;

-- Rodada de e-mails de certificados (de hora em hora) e lembretes: só capacitações
create or replace function public._pending_certificate_emails(p_limit int default 15)
returns table(id uuid, code text, full_name text, email text, number int, polo text, uf text, dates text)
language sql stable security definer set search_path = public as $$
  select c.id, c.code, coalesce(nullif(p.full_name, ''), c.full_name), coalesce(nullif(btrim(e.email), ''), p.email),
         t.number, t.polo, t.uf, t.data->>'datesFormatted'
  from certificates c
  join trainings t on t.id = c.training_id
  join evaluations e on e.training_id = c.training_id and e.cpf = c.cpf
  left join people p on p.cpf = c.cpf
  where c.email_sent_at is null and c.email_attempts < 3
    and t.kind <> 'evento'
    and coalesce(nullif(btrim(e.email), ''), p.email) is not null
    and e.submitted_at < now() - interval '15 minutes'
    and (public._training_end(t) is null or public._training_end(t) >= (now() at time zone 'America/Sao_Paulo')::date - 30)
  order by c.created_at
  limit greatest(1, least(coalesce(p_limit, 15), 100));
$$;

create or replace function public._pending_certificate_reminders(p_limit int default 15)
returns table(id uuid, full_name text, email text, number int, polo text, uf text, dates text, form_token text)
language sql stable security definer set search_path = public as $$
  select c.id, coalesce(nullif(p.full_name, ''), c.full_name), m.email, t.number, t.polo, t.uf, t.data->>'datesFormatted', f.public_token
  from certificates c
  join trainings t on t.id = c.training_id
  left join people p on p.cpf = c.cpf
  cross join lateral (
    select coalesce((select nullif(btrim(a.email), '') from attendance a
                     where a.training_id = c.training_id and a.cpf = c.cpf and nullif(btrim(a.email), '') is not null
                     order by a.submitted_at desc limit 1), p.email) as email) m
  join lateral (
    select fo.* from forms fo
    where fo.training_id = c.training_id and fo.module_key = 'avaliacao' and public._form_state(fo) = 'aberto'
    order by (fo.session_key = 'unico') desc, fo.created_at limit 1) f on true
  where c.reminder_sent_at is null and c.reminder_attempts < 3 and m.email is not null
    and t.kind <> 'evento'
    and exists (select 1 from attendance a where a.training_id = c.training_id and a.cpf = c.cpf)
    and not exists (select 1 from evaluations e where e.training_id = c.training_id and e.cpf = c.cpf)
    and public._training_end(t) is not null
    and (now() at time zone 'America/Sao_Paulo') >= (public._training_end(t) + time '18:00')
    and public._training_end(t) >= (now() at time zone 'America/Sao_Paulo')::date - 30
  order by c.created_at
  limit greatest(1, least(coalesce(p_limit, 15), 100));
$$;

-- 6. Painel: cadastrar, editar e excluir eventos
create or replace function public.admin_save_event(p_id text, p_data jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare v_id text := nullif(btrim(coalesce(p_id, '')), ''); v_data jsonb; v_kind text;
begin
  if not public._can_manage_events(v_id) then raise exception 'Sem permissão para cadastrar eventos.'; end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' then raise exception 'Dados do evento inválidos.'; end if;
  if coalesce(btrim(p_data->>'title'), '') = '' then raise exception 'Informe o nome do evento.'; end if;
  if coalesce(btrim(p_data->>'eventType'), '') = '' then raise exception 'Informe o tipo do evento.'; end if;
  if coalesce(p_data->>'startDate', '') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'Informe a data do evento.'; end if;
  if coalesce(p_data->>'workload', '') !~ '^\d+([.,]\d+)?$' or replace(p_data->>'workload', ',', '.')::numeric <= 0 then
    raise exception 'Informe a carga horária em horas.';
  end if;
  if coalesce(btrim(p_data->>'certificateBody'), '') = '' or position('{nome}' in p_data->>'certificateBody') = 0 then
    raise exception 'O texto do certificado precisa ter o campo {nome}.';
  end if;
  if v_id is not null then
    select kind into v_kind from trainings where id = v_id;
    if v_kind is not null and v_kind <> 'evento' then raise exception 'Este registro é uma capacitação, não um evento.'; end if;
  else
    v_id := 'evt_' || to_char(now() at time zone 'America/Sao_Paulo', 'YYYYMMDDHH24MISS') || '_' || substr(md5(random()::text), 1, 6);
  end if;
  v_data := (p_data - 'id' - 'kind') || jsonb_build_object('id', v_id, 'kind', 'evento', 'updatedAt', now());
  insert into trainings(id, number, polo, uf, status, is_historical, data, kind)
  values (v_id, null, '', '', 'in_progress', false, v_data || jsonb_build_object('createdAt', now()), 'evento')
  on conflict (id) do update set data = trainings.data || (excluded.data - 'createdAt'), updated_at = now()
  where trainings.kind = 'evento';
  insert into audit_log(user_id, module_key, action, training_id, target, details)
  values (auth.uid(), 'eventos', case when p_id is null or btrim(p_id) = '' then 'event.create' else 'event.update' end, v_id, v_id,
          jsonb_build_object('title', p_data->>'title'));
  return v_id;
end $$;

create or replace function public.admin_delete_event(p_id text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Só administradores excluem eventos.'; end if;
  if not public._is_event(p_id) then raise exception 'Evento não encontrado.'; end if;
  if exists (select 1 from certificates where training_id = p_id) then
    raise exception 'Este evento já tem certificados emitidos e não pode ser excluído.';
  end if;
  delete from trainings where id = p_id and kind = 'evento';
  insert into audit_log(user_id, module_key, action, training_id, target) values (auth.uid(), 'eventos', 'event.delete', null, p_id);
end $$;

-- 7. Importação de respostas (planilha do Google Forms) como inscrição + presença confirmada.
--    O certificado sai pelo gatilho da presença (0007). Sem e-mail: o gatilho de confirmação ignora eventos.
create or replace function public._import_event_row(t public.trainings, f_ins public.forms, f_pre public.forms, r jsonb)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_cpf text := public._digits(r->>'cpf');
  v_name text := btrim(regexp_replace(coalesce(r->>'full_name', ''), '\s+', ' ', 'g'));
  v_at timestamptz := coalesce(nullif(r->>'submitted_at', '')::timestamptz, now());
  v_cat text := case when r->>'category' in ('CACS-FUNDEB', 'Gestão municipal') then r->>'category' end;
  v_phone text := nullif(public._digits(r->>'phone'), '');
  v_phone2 text := nullif(public._digits(r->>'phone2'), '');
  v_birth date := case when coalesce(r->>'birth_date', '') ~ '^\d{4}-\d{2}-\d{2}$' then (r->>'birth_date')::date end;
  v_uf text := case when upper(coalesce(r->>'uf', '')) ~ '^[A-Z]{2}$' then upper(r->>'uf') end;
  v_ibge text := case when public._digits(r->>'ibge_code') ~ '^[0-9]{7}$' then public._digits(r->>'ibge_code') end;
  v_session text;
  v_new_att int;
begin
  if not public._cpf_valid(v_cpf) then return 'cpf'; end if;
  if v_name = '' then return 'nome'; end if;

  insert into people(cpf, full_name, email, birth_date, phone, municipality, ibge_code, uf, category, role_gestao, role_cacs, source)
  values (v_cpf, v_name, nullif(lower(btrim(r->>'email')), ''), v_birth, coalesce(v_phone, v_phone2),
          nullif(btrim(r->>'municipality'), ''), v_ibge, v_uf, v_cat,
          nullif(btrim(r->>'role_gestao'), ''), nullif(btrim(r->>'role_cacs'), ''), 'importacao')
  on conflict (cpf) do update set
    email = coalesce(people.email, excluded.email), birth_date = coalesce(people.birth_date, excluded.birth_date),
    phone = coalesce(people.phone, excluded.phone), municipality = coalesce(people.municipality, excluded.municipality),
    ibge_code = coalesce(people.ibge_code, excluded.ibge_code), uf = coalesce(people.uf, excluded.uf),
    category = coalesce(people.category, excluded.category), role_gestao = coalesce(people.role_gestao, excluded.role_gestao),
    role_cacs = coalesce(people.role_cacs, excluded.role_cacs);

  insert into registrations(form_id, training_id, cpf, submitted_at, email, full_name, birth_date, phone, municipality, ibge_code,
                            category, role_gestao, success_case, role_cacs, truth_confirmed, answers)
  values (f_ins.id, t.id, v_cpf, v_at, nullif(lower(btrim(r->>'email')), ''), v_name, v_birth, coalesce(v_phone, v_phone2),
          nullif(btrim(r->>'municipality'), ''), v_ibge, v_cat,
          case when v_cat = 'Gestão municipal' then nullif(btrim(r->>'role_gestao'), '') end,
          case when v_cat = 'Gestão municipal' then nullif(btrim(r->>'success_case'), '') end,
          case when v_cat = 'CACS-FUNDEB' then nullif(btrim(r->>'role_cacs'), '') end, true,
          jsonb_strip_nulls(jsonb_build_object('importado', true, 'origem', 'planilha', 'respostas_mescladas', r->'merged')))
  on conflict (training_id, cpf) do nothing;

  v_session := coalesce(nullif(r->>'session_key', ''), t.data->>'startDate', to_char(v_at at time zone 'America/Sao_Paulo', 'YYYY-MM-DD'));
  insert into attendance(form_id, training_id, session_key, cpf, submitted_at, full_name, phone, email, was_registered, birth_date,
                         phone2, municipality, ibge_code, category, role_gestao, success_case, role_cacs, answers)
  values (f_pre.id, t.id, v_session, v_cpf, v_at, v_name, v_phone, nullif(lower(btrim(r->>'email')), ''),
          coalesce((r->>'was_registered')::boolean, false), v_birth, v_phone2, nullif(btrim(r->>'municipality'), ''), v_ibge, v_cat,
          case when v_cat = 'Gestão municipal' then nullif(btrim(r->>'role_gestao'), '') end,
          case when v_cat = 'Gestão municipal' then nullif(btrim(r->>'success_case'), '') end,
          case when v_cat = 'CACS-FUNDEB' then nullif(btrim(r->>'role_cacs'), '') end,
          jsonb_strip_nulls(jsonb_build_object('importado', true, 'origem', 'planilha', 'respondido_em', r->>'submitted_at')))
  on conflict (training_id, session_key, cpf) do nothing;
  get diagnostics v_new_att = row_count;
  -- Já tinha presença em outro dia (ex.: importação repetida com outra data): garante o certificado mesmo assim
  insert into certificates(training_id, cpf, full_name, template_id)
  values (t.id, v_cpf, v_name, (select max(id) from certificate_templates))
  on conflict (training_id, cpf) do nothing;
  return case when v_new_att > 0 then 'ok' else 'dup' end;
end $$;
revoke execute on function public._import_event_row(public.trainings, public.forms, public.forms, jsonb) from public, anon, authenticated;

create or replace function public._event_forms(p_training text, out f_ins public.forms, out f_pre public.forms)
language plpgsql stable security definer set search_path = public as $$
begin
  select * into f_ins from forms where training_id = p_training and module_key = 'inscricao' order by (session_key = 'unico') desc, created_at limit 1;
  select * into f_pre from forms where training_id = p_training and module_key = 'presenca' order by (session_key = 'unico') desc, created_at limit 1;
  if f_ins.id is null or f_pre.id is null then
    raise exception 'O evento precisa dos formulários de inscrição e de presença. Abra o evento no painel para criá-los.';
  end if;
end $$;
revoke execute on function public._event_forms(text) from public, anon, authenticated;

create or replace function public.admin_import_event(p_training text, p_rows jsonb, p_issues jsonb default '[]'::jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t trainings; v_forms record; r jsonb; v_res text; v_ok int := 0; v_dup int := 0; v_bad int := 0; v_iss int := 0; v_n int;
begin
  if not public._can_manage_events(p_training) then raise exception 'Sem permissão para importar respostas deste evento.'; end if;
  select * into t from trainings where id = p_training and kind = 'evento';
  if t.id is null then raise exception 'Evento não encontrado.'; end if;
  if jsonb_typeof(coalesce(p_rows, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_rows, '[]'::jsonb)) > 300
     or jsonb_typeof(coalesce(p_issues, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_issues, '[]'::jsonb)) > 300 then
    raise exception 'Envie no máximo 300 linhas por vez.';
  end if;
  select * into v_forms from public._event_forms(p_training);

  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_res := public._import_event_row(t, v_forms.f_ins, v_forms.f_pre, r);
    if v_res = 'ok' then v_ok := v_ok + 1;
    elsif v_res = 'dup' then v_dup := v_dup + 1;
    else
      v_bad := v_bad + 1;
      insert into import_issues(training_id, row_data, row_hash, reason)
      values (p_training, r, md5(r::text), case v_res when 'cpf' then 'CPF inválido' else 'Nome ausente' end)
      on conflict (training_id, row_hash) do nothing;
    end if;
  end loop;

  for r in select * from jsonb_array_elements(coalesce(p_issues, '[]'::jsonb)) loop
    insert into import_issues(training_id, row_data, row_hash, reason)
    values (p_training, r - 'reason', md5((r - 'reason')::text), coalesce(nullif(r->>'reason', ''), 'Revisar'))
    on conflict (training_id, row_hash) do nothing;
    get diagnostics v_n = row_count;
    v_iss := v_iss + v_n;
  end loop;

  insert into audit_log(user_id, module_key, action, training_id, target, details)
  values (auth.uid(), 'eventos', 'event.import', p_training, p_training,
          jsonb_build_object('presencas_novas', v_ok, 'ja_existentes', v_dup, 'recusadas', v_bad, 'pendencias', v_iss));
  return jsonb_build_object('imported', v_ok, 'existing', v_dup, 'rejected', v_bad, 'issues', v_iss + v_bad,
    'certificates', (select count(*) from certificates where training_id = p_training));
end $$;

-- Pendência resolvida com o CPF corrigido: entra como as demais (inscrição + presença + certificado)
create or replace function public.admin_resolve_import_issue(p_issue uuid, p_cpf text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare i import_issues; t trainings; v_forms record; v_cpf text := public._digits(p_cpf); v_res text;
begin
  select * into i from import_issues where id = p_issue;
  if i.id is null then raise exception 'Pendência não encontrada.'; end if;
  if not public._can_manage_events(i.training_id) then raise exception 'Sem permissão.'; end if;
  if i.status <> 'pendente' then raise exception 'Esta pendência já foi tratada.'; end if;
  if not public._cpf_valid(v_cpf) then raise exception 'CPF inválido. Confira os 11 dígitos.'; end if;
  select * into t from trainings where id = i.training_id;
  select * into v_forms from public._event_forms(i.training_id);
  v_res := public._import_event_row(t, v_forms.f_ins, v_forms.f_pre, i.row_data || jsonb_build_object('cpf', v_cpf));
  if v_res not in ('ok', 'dup') then raise exception 'Não foi possível importar esta linha (nome ausente).'; end if;
  update import_issues set status = 'resolvida', resolved_at = now(), resolved_by = auth.uid(), resolved_cpf = v_cpf where id = i.id;
  insert into audit_log(user_id, module_key, action, training_id, target) values (auth.uid(), 'eventos', 'event.issue_resolved', i.training_id, i.id::text);
  return jsonb_build_object('ok', true, 'already', v_res = 'dup');
end $$;

create or replace function public.admin_dismiss_import_issue(p_issue uuid) returns void
language plpgsql security definer set search_path = public as $$
declare i import_issues;
begin
  select * into i from import_issues where id = p_issue;
  if i.id is null then raise exception 'Pendência não encontrada.'; end if;
  if not public._can_manage_events(i.training_id) then raise exception 'Sem permissão.'; end if;
  update import_issues set status = 'descartada', resolved_at = now(), resolved_by = auth.uid() where id = i.id and status = 'pendente';
end $$;

-- 8. Painel do evento: certificados com os dados para gerar o PDF (uma chamada; o modelo vai uma vez, não por pessoa,
--    porque carrega as imagens das assinaturas). Usado para listar e para "Gerar e guardar PDFs".
create or replace function public.staff_event_certificates(p_training text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare t trainings; v_last bigint := (select max(id) from certificate_templates);
begin
  if not public._can_manage_events(p_training) then raise exception 'Sem permissão para ver os certificados deste evento.'; end if;
  select * into t from trainings where id = p_training and kind = 'evento';
  if t.id is null then raise exception 'Evento não encontrado.'; end if;
  return jsonb_build_object(
    'training', public._certificate_training(t),
    'base_url', (select value from app_settings where key = 'public_base_url'),
    'templates', coalesce((select jsonb_object_agg(ct.id::text, public._certificate_template_for(t, ct.config))
                           from certificate_templates ct
                           where ct.id in (select coalesce(c.template_id, v_last) from certificates c where c.training_id = p_training)), '{}'::jsonb),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', c.id, 'code', c.code, 'training_id', c.training_id, 'cpf', c.cpf,
        'full_name', coalesce(nullif(p.full_name, ''), c.full_name), 'issued_at', c.created_at,
        'template_id', coalesce(c.template_id, v_last), 'pdf_path', c.pdf_path, 'pdf_at', c.pdf_at,
        'email', coalesce(nullif(a.email, ''), p.email), 'municipality', coalesce(a.municipality, p.municipality), 'uf', p.uf,
        'email_sent_at', c.email_sent_at)
        order by coalesce(nullif(p.full_name, ''), c.full_name))
      from certificates c
      left join people p on p.cpf = c.cpf
      left join lateral (select at.email, at.municipality from attendance at where at.training_id = c.training_id and at.cpf = c.cpf
                         order by at.submitted_at desc limit 1) a on true
      where c.training_id = p_training), '[]'::jsonb));
end $$;
revoke execute on function public.staff_event_certificates(text) from public, anon;
grant execute on function public.staff_event_certificates(text) to authenticated;

revoke execute on function public._is_event(text) from public, anon;
grant execute on function public._is_event(text) to authenticated;
revoke execute on function public._can_manage_events(text) from public, anon;
grant execute on function public._can_manage_events(text) to authenticated;
revoke execute on function public.admin_save_event(text, jsonb) from public, anon;
grant execute on function public.admin_save_event(text, jsonb) to authenticated;
revoke execute on function public.admin_delete_event(text) from public, anon;
grant execute on function public.admin_delete_event(text) to authenticated;
revoke execute on function public.admin_import_event(text, jsonb, jsonb) from public, anon;
grant execute on function public.admin_import_event(text, jsonb, jsonb) to authenticated;
revoke execute on function public.admin_resolve_import_issue(uuid, text) from public, anon;
grant execute on function public.admin_resolve_import_issue(uuid, text) to authenticated;
revoke execute on function public.admin_dismiss_import_issue(uuid) from public, anon;
grant execute on function public.admin_dismiss_import_issue(uuid) to authenticated;
grant execute on function public.public_get_form(text) to anon, authenticated;
grant execute on function public.public_submit_attendance(text, jsonb) to anon, authenticated;
grant execute on function public.public_certificate(text) to anon, authenticated;

notify pgrst, 'reload schema';
