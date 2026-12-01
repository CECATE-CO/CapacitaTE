-- CapacitaTE - estrutura da nuvem (Supabase)
-- Execute uma única vez em: Supabase > SQL Editor > New query > colar este arquivo > Run.
-- Pode ser executado novamente sem perder dados (usa "if not exists").

-- 1. Capacitações (cada linha guarda a capacitação completa no campo "data")
create table if not exists public.trainings (
  id            text primary key,
  number        integer,
  polo          text default '',
  uf            text default '',
  status        text default 'in_progress',
  is_historical boolean default false,
  data          jsonb not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index if not exists trainings_updated_at_idx on public.trainings (updated_at desc);
create index if not exists trainings_number_idx on public.trainings (number);

-- 2. Catálogo da equipe mestra
create table if not exists public.master_team (
  id         text primary key,
  data       jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. Acesso pelo app (chave pública "publishable/anon")
-- O app não tem login: ele lê, grava e exclui com a chave pública. As políticas abaixo liberam isso
-- para quem tiver a chave do projeto. Não publique a chave em sites abertos se os dados forem sensíveis.
alter table public.trainings enable row level security;
alter table public.master_team enable row level security;

drop policy if exists "app_trainings_select" on public.trainings;
drop policy if exists "app_trainings_insert" on public.trainings;
drop policy if exists "app_trainings_update" on public.trainings;
drop policy if exists "app_trainings_delete" on public.trainings;
create policy "app_trainings_select" on public.trainings for select to anon, authenticated using (true);
create policy "app_trainings_insert" on public.trainings for insert to anon, authenticated with check (true);
create policy "app_trainings_update" on public.trainings for update to anon, authenticated using (true) with check (true);
create policy "app_trainings_delete" on public.trainings for delete to anon, authenticated using (true);

drop policy if exists "app_master_team_select" on public.master_team;
drop policy if exists "app_master_team_write" on public.master_team;
create policy "app_master_team_select" on public.master_team for select to anon, authenticated using (true);
create policy "app_master_team_write" on public.master_team for all to anon, authenticated using (true) with check (true);

grant select, insert, update, delete on public.trainings to anon, authenticated;
grant select, insert, update, delete on public.master_team to anon, authenticated;

-- ============================================================================
-- Migração 0002 (supabase/migrations/0002_auth_permissoes.sql)
-- ============================================================================

-- 1. Perfis dos usuários internos (1:1 com auth.users)
create table if not exists public.profiles (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  full_name   text not null default '',
  email       text not null default '',
  is_admin    boolean not null default false,
  is_active   boolean not null default true,
  last_seen   timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- 2. Permissões por módulo/ação (training_id null = todas as capacitações)
create table if not exists public.module_permissions (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles(user_id) on delete cascade,
  module_key  text not null,
  action      text not null,
  training_id text references public.trainings(id) on delete cascade,
  granted_by  uuid references public.profiles(user_id),
  created_at  timestamptz not null default now()
);
-- Nulos não colidem no unique comum; por isso o índice usa coalesce
create unique index if not exists module_permissions_uniq
  on public.module_permissions (user_id, module_key, action, coalesce(training_id, '*'));

-- 3. Trilha de auditoria
create table if not exists public.audit_log (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  user_id     uuid,              -- null = público (via RPC)
  module_key  text,
  training_id text,
  action      text not null,     -- 'login','perm.grant','perm.revoke','user.admin','user.active','user.invite',...
  target      text,
  details     jsonb
);
create index if not exists audit_log_at_idx on public.audit_log (at desc);

-- 4. Funções de permissão
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where user_id = auth.uid() and is_admin and is_active);
$$;

-- p_action 'view' é satisfeita por edit/export/generate
create or replace function public.has_perm(p_module text, p_action text, p_training text default null)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_admin() or exists (
    select 1 from module_permissions mp
    join profiles p on p.user_id = mp.user_id and p.is_active
    where mp.user_id = auth.uid()
      and mp.module_key = p_module
      and (mp.action = p_action or (p_action = 'view' and mp.action in ('edit','export','generate')))
      and (mp.training_id is null or mp.training_id = p_training)
  );
$$;

create or replace function public.my_permissions()
returns table(module_key text, action text, training_id text, is_admin boolean)
language sql stable security definer set search_path = public as $$
  select mp.module_key, mp.action, mp.training_id, p.is_admin
  from profiles p left join module_permissions mp on mp.user_id = p.user_id
  where p.user_id = auth.uid() and p.is_active;
$$;

-- 5. Primeiro admin (executar no SQL Editor; só funciona se ainda não houver admin)
create or replace function public.bootstrap_admin(p_email text) returns text
language plpgsql security definer set search_path = public as $$
declare v_uid uuid;
begin
  if exists (select 1 from profiles where is_admin) then
    return 'Já existe admin; use a tela Admin.';
  end if;
  select id into v_uid from auth.users where lower(email) = lower(p_email);
  if v_uid is null then return 'Usuário não encontrado em Authentication > Users.'; end if;
  insert into profiles(user_id, email, is_admin) values (v_uid, p_email, true)
    on conflict (user_id) do update set is_admin = true, is_active = true;
  return 'Admin definido: ' || p_email;
end $$;
revoke execute on function public.bootstrap_admin(text) from public, anon, authenticated;

-- Situação da configuração, para a tela de login saber se já existe admin (não expõe dados pessoais)
create or replace function public.auth_setup_status() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('installed', true, 'has_admin', exists (select 1 from profiles where is_admin and is_active));
$$;
grant execute on function public.auth_setup_status() to anon, authenticated;

-- 6. Triggers: perfil criado junto com o usuário, updated_at e proteção do último admin
create or replace function public.handle_new_auth_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles(user_id, email, full_name)
  values (new.id, coalesce(new.email, ''), coalesce(new.raw_user_meta_data->>'full_name', ''))
  on conflict (user_id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- Usuários que já existiam antes desta migração também ganham perfil
insert into public.profiles(user_id, email, full_name)
select u.id, coalesce(u.email, ''), coalesce(u.raw_user_meta_data->>'full_name', '')
from auth.users u
on conflict (user_id) do nothing;

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists profiles_touch_updated_at on public.profiles;
create trigger profiles_touch_updated_at before update on public.profiles
  for each row execute function public.touch_updated_at();

create or replace function public.protect_last_admin() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.is_admin and old.is_active and (not new.is_admin or not new.is_active) then
    if not exists (select 1 from profiles where is_admin and is_active and user_id <> old.user_id) then
      raise exception 'Não é possível rebaixar ou desativar o último admin ativo.';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists profiles_protect_last_admin on public.profiles;
create trigger profiles_protect_last_admin before update on public.profiles
  for each row execute function public.protect_last_admin();

-- 7. RLS: leitura do próprio perfil (ou de todos, para admin). Escritas só pelas funções abaixo.
alter table public.profiles enable row level security;
alter table public.module_permissions enable row level security;
alter table public.audit_log enable row level security;

drop policy if exists "profiles_select" on public.profiles;
create policy "profiles_select" on public.profiles for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

drop policy if exists "module_permissions_select" on public.module_permissions;
create policy "module_permissions_select" on public.module_permissions for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

drop policy if exists "audit_log_select" on public.audit_log;
create policy "audit_log_select" on public.audit_log for select to authenticated
  using (public.is_admin());

revoke insert, update, delete on public.profiles, public.module_permissions, public.audit_log from anon, authenticated;
grant select on public.profiles, public.module_permissions, public.audit_log to authenticated;

-- 8. Funções usadas pelo painel (todas validam o chamador no servidor e gravam auditoria)
create or replace function public.log_event(p_action text, p_module text default null, p_training text default null,
                                            p_target text default null, p_details jsonb default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Login necessário.'; end if;
  insert into audit_log(user_id, module_key, training_id, action, target, details)
  values (auth.uid(), p_module, p_training, left(p_action, 60), left(p_target, 200), p_details);
  if p_action = 'login' then
    update profiles set last_seen = now() where user_id = auth.uid();
  end if;
end $$;
grant execute on function public.log_event(text, text, text, text, jsonb) to authenticated;

create or replace function public.admin_set_permission(p_user uuid, p_module text, p_action text, p_grant boolean,
                                                       p_training text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Somente admins podem alterar permissões.'; end if;
  if p_module !~ '^[a-z][a-z0-9_]*$' or p_action !~ '^[a-z][a-z0-9_]*$' then raise exception 'Módulo ou ação inválidos.'; end if;
  if p_grant then
    insert into module_permissions(user_id, module_key, action, training_id, granted_by)
    values (p_user, p_module, p_action, p_training, auth.uid())
    on conflict (user_id, module_key, action, (coalesce(training_id, '*'))) do nothing;
  else
    delete from module_permissions
    where user_id = p_user and module_key = p_module and action = p_action
      and coalesce(training_id, '*') = coalesce(p_training, '*');
  end if;
  insert into audit_log(user_id, module_key, training_id, action, target, details)
  values (auth.uid(), p_module, p_training, case when p_grant then 'perm.grant' else 'perm.revoke' end,
          p_user::text, jsonb_build_object('action', p_action));
end $$;
grant execute on function public.admin_set_permission(uuid, text, text, boolean, text) to authenticated;

create or replace function public.admin_update_profile(p_user uuid, p_is_admin boolean default null,
                                                       p_is_active boolean default null, p_full_name text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Somente admins podem alterar usuários.'; end if;
  -- o trigger protect_last_admin impede rebaixar/desativar o último admin ativo
  update profiles set
    is_admin  = coalesce(p_is_admin, is_admin),
    is_active = coalesce(p_is_active, is_active),
    full_name = coalesce(p_full_name, full_name)
  where user_id = p_user;
  insert into audit_log(user_id, action, target, details)
  values (auth.uid(), 'user.update', p_user::text,
          jsonb_strip_nulls(jsonb_build_object('is_admin', p_is_admin, 'is_active', p_is_active, 'full_name', p_full_name)));
end $$;
grant execute on function public.admin_update_profile(uuid, boolean, boolean, text) to authenticated;

-- 9. Atualiza o cache da API
notify pgrst, 'reload schema';

-- ============================================================================
-- Migração 0002b (supabase/migrations/0002b_superadmin.sql)
-- ============================================================================

-- 1. Papel de superadministrador (acima de admin). Só se define por SQL, nunca pela tela.
alter table public.profiles add column if not exists is_superadmin boolean not null default false;

update public.profiles set is_superadmin = true, is_admin = true, is_active = true
where lower(email) = 'morato@ufg.br';

create or replace function public.is_superadmin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where user_id = auth.uid() and is_superadmin and is_admin and is_active);
$$;
grant execute on function public.is_superadmin() to authenticated;

-- 2. O superadministrador não pode ser rebaixado nem desativado pela tela; o papel não muda por update comum
create or replace function public.protect_last_admin() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.is_superadmin and (not new.is_admin or not new.is_active) then
    raise exception 'O superadministrador não pode ser rebaixado nem desativado.';
  end if;
  if new.is_superadmin is distinct from old.is_superadmin and current_user in ('authenticated', 'anon') then
    raise exception 'O papel de superadministrador só pode ser alterado no SQL Editor.';
  end if;
  if old.is_admin and old.is_active and (not new.is_admin or not new.is_active) then
    if not exists (select 1 from profiles where is_admin and is_active and user_id <> old.user_id) then
      raise exception 'Não é possível rebaixar ou desativar o último admin ativo.';
    end if;
  end if;
  return new;
end $$;

-- 3. Alterar nome: só o superadministrador
create or replace function public.admin_update_profile(p_user uuid, p_is_admin boolean default null,
                                                       p_is_active boolean default null, p_full_name text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Somente admins podem alterar usuários.'; end if;
  if p_full_name is not null and not public.is_superadmin() then
    raise exception 'Somente o superadministrador pode alterar o nome de usuários.';
  end if;
  if p_full_name is not null and length(btrim(p_full_name)) = 0 then
    raise exception 'O nome não pode ficar vazio.';
  end if;
  update profiles set
    is_admin  = coalesce(p_is_admin, is_admin),
    is_active = coalesce(p_is_active, is_active),
    full_name = coalesce(regexp_replace(btrim(p_full_name), '\s+', ' ', 'g'), full_name)
  where user_id = p_user;
  insert into audit_log(user_id, action, target, details)
  values (auth.uid(), 'user.update', p_user::text,
          jsonb_strip_nulls(jsonb_build_object('is_admin', p_is_admin, 'is_active', p_is_active, 'full_name', p_full_name)));
end $$;
grant execute on function public.admin_update_profile(uuid, boolean, boolean, text) to authenticated;

-- 4. Excluir usuário: só o superadministrador; não exclui a si mesmo nem outro superadministrador.
--    Remove a conta (auth.users); perfil e permissões saem em cascata. A auditoria guarda o e-mail.
alter table public.module_permissions drop constraint if exists module_permissions_granted_by_fkey;
alter table public.module_permissions add constraint module_permissions_granted_by_fkey
  foreign key (granted_by) references public.profiles(user_id) on delete set null;

create or replace function public.admin_delete_user(p_user uuid) returns void
language plpgsql security definer set search_path = public, auth as $$
declare v_email text; v_super boolean;
begin
  if not public.is_superadmin() then raise exception 'Somente o superadministrador pode excluir usuários.'; end if;
  if p_user = auth.uid() then raise exception 'Você não pode excluir a sua própria conta.'; end if;
  select email, is_superadmin into v_email, v_super from public.profiles where user_id = p_user;
  if v_email is null then raise exception 'Usuário não encontrado.'; end if;
  if v_super then raise exception 'Não é possível excluir um superadministrador.'; end if;
  insert into public.audit_log(user_id, action, target, details)
  values (auth.uid(), 'user.delete', p_user::text, jsonb_build_object('email', v_email));
  delete from auth.users where id = p_user;
end $$;
revoke execute on function public.admin_delete_user(uuid) from public, anon;
grant execute on function public.admin_delete_user(uuid) to authenticated;

notify pgrst, 'reload schema';

-- ============================================================================
-- Migração 0003 (supabase/migrations/0003_pessoas_formularios.sql)
-- ============================================================================

create extension if not exists pgcrypto with schema extensions;

-- 1. Cadastro único de pessoas (chave natural = CPF só com dígitos)
create table if not exists public.people (
  cpf            char(11) primary key check (cpf ~ '^[0-9]{11}$'),
  full_name      text not null,
  email          text,
  birth_date     date,
  phone          text,                 -- somente dígitos: DDD + número
  municipality   text,                 -- nome como exibido
  ibge_code      text,                 -- código IBGE (window.IBGE_DATA)
  uf             char(2),
  category       text check (category in ('CACS-FUNDEB','Gestão municipal')),
  role_gestao    text,                 -- "Que cargo você ocupa na gestão municipal?"
  role_cacs      text,                 -- "Que cargo você ocupa no CACS-FUNDEB?"
  institution    text,
  source         text not null default 'formulario', -- 'formulario' | 'importacao' | 'manual'
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists people_name_idx on public.people using gin (to_tsvector('portuguese', full_name));

-- 2. Instância de formulário por capacitação e módulo (presença: uma por sessão)
create table if not exists public.forms (
  id            uuid primary key default gen_random_uuid(),
  training_id   text not null references public.trainings(id) on delete cascade,
  module_key    text not null check (module_key in ('inscricao','presenca','avaliacao')),
  session_key   text not null default 'unico', -- presença: 'dia1', 'dia1-manha' etc.
  public_token  text not null unique default encode(extensions.gen_random_bytes(12), 'hex'),
  status        text not null default 'rascunho' check (status in ('rascunho','aberto','fechado')),
  opens_at      timestamptz,
  closes_at     timestamptz,
  config        jsonb not null default '{}'::jsonb,  -- título, textos, municípios, perguntas
  created_by    uuid references public.profiles(user_id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (training_id, module_key, session_key)
);

-- 3. Respostas: colunas fixas para o que vira planilha + jsonb para extras.
--    Cada resposta guarda uma cópia dos dados como foram enviados (snapshot); people guarda o mais recente.
create table if not exists public.registrations (
  id            uuid primary key default gen_random_uuid(),
  form_id       uuid not null references public.forms(id) on delete cascade,
  training_id   text not null references public.trainings(id) on delete cascade,
  cpf           char(11) not null references public.people(cpf),
  submitted_at  timestamptz not null default now(),
  email         text, full_name text, birth_date date, phone text,
  municipality  text, ibge_code text, category text,
  role_gestao   text, success_case text, role_cacs text,
  truth_confirmed boolean not null default false,
  answers       jsonb not null default '{}'::jsonb,
  status        text not null default 'valida' check (status in ('valida','cancelada')),
  updated_at    timestamptz not null default now(),
  unique (training_id, cpf)
);

create table if not exists public.attendance (
  id            uuid primary key default gen_random_uuid(),
  form_id       uuid not null references public.forms(id) on delete cascade,
  training_id   text not null references public.trainings(id) on delete cascade,
  session_key   text not null,
  cpf           char(11) not null references public.people(cpf),
  submitted_at  timestamptz not null default now(),
  full_name text, phone text, email text,
  was_registered boolean not null,     -- calculado: existe inscrição válida (não é perguntado)
  birth_date date, phone2 text, municipality text, ibge_code text, category text,
  role_gestao text, success_case text, role_cacs text,
  answers       jsonb not null default '{}'::jsonb,
  updated_at    timestamptz not null default now(),
  unique (training_id, session_key, cpf)
);
alter table public.attendance add column if not exists updated_at timestamptz not null default now();

create table if not exists public.evaluations (
  id            uuid primary key default gen_random_uuid(),
  form_id       uuid not null references public.forms(id) on delete cascade,
  training_id   text not null references public.trainings(id) on delete cascade,
  cpf           char(11) not null references public.people(cpf),
  submitted_at  timestamptz not null default now(),
  full_name text, email text, phone text, municipality text, ibge_code text, category text,
  ratings       jsonb not null,        -- {"inscricao":5,"divulgacao":5,...} (chaves = config)
  liked text, improve text, institution_type text, institution_name text,
  topics_suggestion text, heard_from text[], comments text,
  answers       jsonb not null default '{}'::jsonb,
  updated_at    timestamptz not null default now(),
  unique (training_id, cpf)
);
alter table public.evaluations add column if not exists updated_at timestamptz not null default now();

create index if not exists registrations_training_idx on public.registrations (training_id);
create index if not exists registrations_form_idx on public.registrations (form_id);
create index if not exists attendance_training_idx on public.attendance (training_id);
create index if not exists attendance_form_idx on public.attendance (form_id);
create index if not exists evaluations_training_idx on public.evaluations (training_id);
create index if not exists evaluations_form_idx on public.evaluations (form_id);
create index if not exists forms_training_idx on public.forms (training_id);

-- 4. updated_at automático (função touch_updated_at criada na 0002)
drop trigger if exists people_touch_updated_at on public.people;
create trigger people_touch_updated_at before update on public.people
  for each row execute function public.touch_updated_at();
drop trigger if exists forms_touch_updated_at on public.forms;
create trigger forms_touch_updated_at before update on public.forms
  for each row execute function public.touch_updated_at();
drop trigger if exists registrations_touch_updated_at on public.registrations;
create trigger registrations_touch_updated_at before update on public.registrations
  for each row execute function public.touch_updated_at();
drop trigger if exists attendance_touch_updated_at on public.attendance;
create trigger attendance_touch_updated_at before update on public.attendance
  for each row execute function public.touch_updated_at();
drop trigger if exists evaluations_touch_updated_at on public.evaluations;
create trigger evaluations_touch_updated_at before update on public.evaluations
  for each row execute function public.touch_updated_at();

-- 5. RLS: somente usuários logados com permissão no módulo. Nada para anon.
alter table public.people enable row level security;
alter table public.forms enable row level security;
alter table public.registrations enable row level security;
alter table public.attendance enable row level security;
alter table public.evaluations enable row level security;

-- Pode ver nomes de pessoas quem tem pessoas.view ou view em algum módulo de formulário
create or replace function public.can_view_people() returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_perm('pessoas','view') or public.has_perm('inscricao','view')
      or public.has_perm('presenca','view') or public.has_perm('avaliacao','view');
$$;

drop policy if exists "people_select" on public.people;
create policy "people_select" on public.people for select to authenticated using (public.can_view_people());
drop policy if exists "people_write" on public.people;
create policy "people_write" on public.people for update to authenticated
  using (public.has_perm('pessoas','edit')) with check (public.has_perm('pessoas','edit'));

drop policy if exists "forms_select" on public.forms;
create policy "forms_select" on public.forms for select to authenticated
  using (public.has_perm(module_key, 'view', training_id));
drop policy if exists "forms_insert" on public.forms;
create policy "forms_insert" on public.forms for insert to authenticated
  with check (public.has_perm(module_key, 'edit', training_id));
drop policy if exists "forms_update" on public.forms;
create policy "forms_update" on public.forms for update to authenticated
  using (public.has_perm(module_key, 'edit', training_id)) with check (public.has_perm(module_key, 'edit', training_id));
drop policy if exists "forms_delete" on public.forms;
create policy "forms_delete" on public.forms for delete to authenticated
  using (public.has_perm(module_key, 'edit', training_id));

drop policy if exists "registrations_select" on public.registrations;
create policy "registrations_select" on public.registrations for select to authenticated
  using (public.has_perm('inscricao', 'view', training_id));
drop policy if exists "registrations_update" on public.registrations;
create policy "registrations_update" on public.registrations for update to authenticated
  using (public.has_perm('inscricao', 'edit', training_id)) with check (public.has_perm('inscricao', 'edit', training_id));

drop policy if exists "attendance_select" on public.attendance;
create policy "attendance_select" on public.attendance for select to authenticated
  using (public.has_perm('presenca', 'view', training_id));
drop policy if exists "attendance_delete" on public.attendance;
create policy "attendance_delete" on public.attendance for delete to authenticated
  using (public.has_perm('presenca', 'edit', training_id));

drop policy if exists "evaluations_select" on public.evaluations;
create policy "evaluations_select" on public.evaluations for select to authenticated
  using (public.has_perm('avaliacao', 'view', training_id));
drop policy if exists "evaluations_delete" on public.evaluations;
create policy "evaluations_delete" on public.evaluations for delete to authenticated
  using (public.has_perm('avaliacao', 'edit', training_id));

revoke all on public.people, public.forms, public.registrations, public.attendance, public.evaluations from anon;
grant select, update on public.people to authenticated;
grant select, insert, update, delete on public.forms to authenticated;
grant select, update on public.registrations to authenticated;
grant select, delete on public.attendance, public.evaluations to authenticated;

notify pgrst, 'reload schema';

-- ============================================================================
-- Migração 0004 (supabase/migrations/0004_rpc_publicas.sql)
-- ============================================================================

-- 1. Controle de tentativas (rate limit simples por janela de tempo)
create table if not exists public.public_rate_limit (
  key          text primary key,
  window_start timestamptz not null default now(),
  hits         int not null default 0
);
alter table public.public_rate_limit enable row level security;
revoke all on public.public_rate_limit from anon, authenticated;

-- 2. Auxiliares (internas; não ficam disponíveis para anon)
create or replace function public._digits(p text) returns text
language sql immutable as $$ select regexp_replace(coalesce(p, ''), '\D', '', 'g') $$;

create or replace function public._txt(p jsonb, k text) returns text
language sql immutable as $$ select nullif(regexp_replace(btrim(coalesce(p->>k, '')), '\s+', ' ', 'g'), '') $$;

create or replace function public._cpf_valid(p text) returns boolean
language plpgsql immutable as $$
declare d text := public._digits(p); s int; dv int;
begin
  if length(d) <> 11 or d ~ '^(\d)\1{10}$' then return false; end if;
  for t in 9..10 loop
    s := 0;
    for i in 1..t loop s := s + substr(d, i, 1)::int * (t + 2 - i); end loop;
    dv := (s * 10) % 11 % 10;
    if dv <> substr(d, t + 1, 1)::int then return false; end if;
  end loop;
  return true;
end $$;

-- "Fabiano Dias" → "Fa*** D***s"
create or replace function public._mask_name(p text) returns text
language sql immutable as $$
  select string_agg(case when n = 1 then left(w, 2) || '***' else left(w, 1) || '***' || right(w, 1) end, ' ' order by n)
  from unnest(regexp_split_to_array(btrim(coalesce(p, '')), '\s+')) with ordinality as x(w, n)
  where w <> '';
$$;

-- "fabiano@gmail.com" → "fab***@gmail.com"
create or replace function public._mask_email(p text) returns text
language sql immutable as $$
  select case when p is null or position('@' in p) = 0 then null
              else left(split_part(p, '@', 1), 3) || '***@' || split_part(p, '@', 2) end;
$$;

create or replace function public._when(p timestamptz) returns text
language sql stable as $$ select to_char(p at time zone 'America/Sao_Paulo', 'DD/MM/YYYY "às" HH24:MI') $$;

create or replace function public._client_ip() returns text
language sql stable as $$
  select coalesce(split_part(nullif(current_setting('request.headers', true), '')::json->>'x-forwarded-for', ',', 1), 'desconhecido');
$$;

-- Conta uma tentativa; erro quando passa do limite dentro da janela
create or replace function public._rate_hit(p_key text, p_limit int, p_window interval default interval '15 minutes')
returns void language plpgsql security definer set search_path = public as $$
declare v_hits int;
begin
  insert into public_rate_limit(key, window_start, hits) values (md5(p_key), now(), 1)
  on conflict (key) do update set
    hits = case when public_rate_limit.window_start < now() - p_window then 1 else public_rate_limit.hits + 1 end,
    window_start = case when public_rate_limit.window_start < now() - p_window then now() else public_rate_limit.window_start end
  returning hits into v_hits;
  if v_hits > p_limit then
    raise exception 'Muitas tentativas. Aguarde 15 minutos e tente novamente.';
  end if;
end $$;

-- Situação efetiva do formulário: rascunho | agendado | aberto | encerrado
create or replace function public._form_state(f public.forms) returns text
language sql stable as $$
  select case
    when f.status = 'rascunho' then 'rascunho'
    when f.status = 'fechado' then 'encerrado'
    when f.opens_at is not null and now() < f.opens_at then 'agendado'
    when f.closes_at is not null and now() >= f.closes_at then 'encerrado'
    else 'aberto' end;
$$;

create or replace function public._form_by_token(p_token text) returns public.forms
language plpgsql stable security definer set search_path = public as $$
declare f forms;
begin
  select * into f from forms where public_token = btrim(coalesce(p_token, ''));
  if f.id is null then raise exception 'Formulário não encontrado. Confira o link ou o QR Code.'; end if;
  return f;
end $$;

-- Segundo fator: data de nascimento (preferencial) ou e-mail do cadastro
create or replace function public._second_factor_ok(p public.people, p_birth date, p_email text) returns boolean
language sql immutable as $$
  select case
    when p.cpf is null then true
    when p.birth_date is not null then p_birth is not null and p_birth = p.birth_date
    when p.email is not null then lower(btrim(coalesce(p_email, ''))) = p.email
    else false end;
$$;

-- Cria a pessoa ou, se o segundo fator conferir (ou for a equipe), atualiza só com valores não vazios
create or replace function public._save_person(p_cpf text, d jsonb, p_trusted boolean, p_source text)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into people(cpf, full_name, email, birth_date, phone, municipality, ibge_code, uf, category, role_gestao, role_cacs, institution, source)
  values (p_cpf, coalesce(public._txt(d, 'full_name'), ''), lower(public._txt(d, 'email')), (public._txt(d, 'birth_date'))::date,
          nullif(public._digits(d->>'phone'), ''), public._txt(d, 'municipality'), public._txt(d, 'ibge_code'), public._txt(d, 'uf'),
          public._txt(d, 'category'), public._txt(d, 'role_gestao'), public._txt(d, 'role_cacs'), public._txt(d, 'institution'), p_source)
  on conflict (cpf) do update set
    full_name    = coalesce(nullif(excluded.full_name, ''), people.full_name),
    email        = coalesce(excluded.email, people.email),
    birth_date   = coalesce(excluded.birth_date, people.birth_date),
    phone        = coalesce(excluded.phone, people.phone),
    municipality = coalesce(excluded.municipality, people.municipality),
    ibge_code    = coalesce(excluded.ibge_code, people.ibge_code),
    uf           = coalesce(excluded.uf, people.uf),
    category     = coalesce(excluded.category, people.category),
    role_gestao  = coalesce(excluded.role_gestao, people.role_gestao),
    role_cacs    = coalesce(excluded.role_cacs, people.role_cacs),
    institution  = coalesce(excluded.institution, people.institution)
  where p_trusted;
end $$;

-- Validações comuns dos dados pessoais; devolve o payload normalizado (com ibge e uf do município)
create or replace function public._check_person(f public.forms, d jsonb, p_need_birth boolean, p_need_municipality boolean)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_mun jsonb; v_phone text := public._digits(d->>'phone');
begin
  if public._txt(d, 'full_name') is null or length(public._txt(d, 'full_name')) < 3 then raise exception 'Informe o nome completo.'; end if;
  if coalesce(public._txt(d, 'email'), '') !~* '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'Informe um e-mail válido.'; end if;
  if length(v_phone) not in (10, 11) then raise exception 'Informe o telefone com DDD: (XX)XXXXX-XXXX.'; end if;
  if p_need_birth then
    if public._txt(d, 'birth_date') is null then raise exception 'Informe a data de nascimento.'; end if;
    if (public._txt(d, 'birth_date'))::date not between date '1900-01-01' and current_date - interval '14 years' then
      raise exception 'Data de nascimento inválida.';
    end if;
  end if;
  if p_need_municipality then
    select m.value into v_mun from jsonb_array_elements(coalesce(f.config->'municipalities', '[]'::jsonb)) as m(value)
    where lower(m.value->>'name') = lower(coalesce(public._txt(d, 'municipality'), '')) limit 1;
    if v_mun is null then raise exception 'Escolha um município da lista.'; end if;
    if coalesce(public._txt(d, 'category'), '') not in ('CACS-FUNDEB', 'Gestão municipal') then
      raise exception 'Informe se você faz parte do CACS-FUNDEB ou da Gestão municipal.';
    end if;
    if public._txt(d, 'category') = 'Gestão municipal' and public._txt(d, 'role_gestao') is null then
      raise exception 'Informe o cargo que você ocupa na gestão municipal.';
    end if;
    if public._txt(d, 'category') = 'CACS-FUNDEB' and public._txt(d, 'role_cacs') is null then
      raise exception 'Informe o cargo que você ocupa no CACS-FUNDEB.';
    end if;
    d := d || jsonb_build_object('municipality', v_mun->>'name', 'ibge_code', v_mun->>'ibge', 'uf', v_mun->>'uf');
  end if;
  return d;
end $$;

create or replace function public._audit_submission(f public.forms, p_cpf text, p_action text, p_details jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = public as $$
  insert into audit_log(user_id, module_key, training_id, action, target, details)
  values (auth.uid(), f.module_key, f.training_id, p_action, '***.' || substr(p_cpf, 4, 3) || '.' || substr(p_cpf, 7, 3) || '-**',
          p_details || jsonb_build_object('form', f.id, 'session', f.session_key));
$$;

-- 3. Núcleo das submissões (usado pelo público e pela equipe; p_staff = inclusão manual pelo painel)
create or replace function public._submit_registration(f public.forms, d jsonb, p_staff boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_cpf text := public._digits(d->>'cpf');
  v_person people; v_prev registrations; v_trusted boolean; v_wait boolean := false; v_max int; v_row registrations;
begin
  if f.module_key <> 'inscricao' then raise exception 'Este link não é de inscrição.'; end if;
  if not public._cpf_valid(v_cpf) then raise exception 'CPF inválido.'; end if;
  if not p_staff then
    if public._form_state(f) <> 'aberto' then raise exception 'Este formulário não está recebendo inscrições.'; end if;
    if coalesce((d->>'consent')::boolean, false) is not true then raise exception 'É preciso autorizar o tratamento dos dados (LGPD).'; end if;
    if coalesce((d->>'truth_confirmed')::boolean, false) is not true then raise exception 'Confirme a veracidade dos dados.'; end if;
    if lower(coalesce(public._txt(d, 'email'), '')) <> lower(coalesce(public._txt(d, 'email_confirm'), '')) then
      raise exception 'Os e-mails informados não são iguais.';
    end if;
  end if;
  d := public._check_person(f, d, true, true);

  select * into v_person from people where cpf = v_cpf;
  v_trusted := p_staff or public._second_factor_ok(v_person, (public._txt(d, 'birth_date'))::date, public._txt(d, 'email'));

  select * into v_prev from registrations where training_id = f.training_id and cpf = v_cpf;
  if v_prev.id is not null and v_prev.status = 'valida' and not p_staff then
    if not (coalesce((f.config->>'allowEdit')::boolean, false) and v_trusted) then
      raise exception 'Você já se inscreveu nesta capacitação em %.', public._when(v_prev.submitted_at);
    end if;
  end if;

  v_max := nullif(f.config->>'maxPerMunicipalityPerCategory', '')::int;
  if v_max is not null then
    v_wait := (select count(*) from registrations r where r.training_id = f.training_id and r.status = 'valida'
               and r.cpf <> v_cpf and r.municipality = public._txt(d, 'municipality') and r.category = public._txt(d, 'category')) >= v_max;
  end if;

  perform public._save_person(v_cpf, d, v_trusted, case when p_staff then 'manual' else 'formulario' end);

  insert into registrations(form_id, training_id, cpf, email, full_name, birth_date, phone, municipality, ibge_code, category,
                            role_gestao, success_case, role_cacs, truth_confirmed, answers, status)
  values (f.id, f.training_id, v_cpf, lower(public._txt(d, 'email')), public._txt(d, 'full_name'), (public._txt(d, 'birth_date'))::date,
          public._digits(d->>'phone'), public._txt(d, 'municipality'), public._txt(d, 'ibge_code'), public._txt(d, 'category'),
          case when public._txt(d, 'category') = 'Gestão municipal' then public._txt(d, 'role_gestao') end,
          case when public._txt(d, 'category') = 'Gestão municipal' then public._txt(d, 'success_case') end,
          case when public._txt(d, 'category') = 'CACS-FUNDEB' then public._txt(d, 'role_cacs') end,
          p_staff or coalesce((d->>'truth_confirmed')::boolean, false),
          jsonb_strip_nulls(jsonb_build_object('waitlist', case when v_wait then true end,
                                               'consent_at', case when not p_staff then now() end,
                                               'manual', case when p_staff then true end,
                                               'registered_by', case when p_staff then auth.uid() end)),
          'valida')
  on conflict (training_id, cpf) do update set
    form_id = excluded.form_id, email = excluded.email, full_name = excluded.full_name, birth_date = excluded.birth_date,
    phone = excluded.phone, municipality = excluded.municipality, ibge_code = excluded.ibge_code, category = excluded.category,
    role_gestao = excluded.role_gestao, success_case = excluded.success_case, role_cacs = excluded.role_cacs,
    truth_confirmed = excluded.truth_confirmed, answers = registrations.answers || excluded.answers, status = 'valida'
  returning * into v_row;

  perform public._audit_submission(f, v_cpf, case when v_prev.id is null then 'submission.create' else 'submission.update' end,
                                   jsonb_build_object('waitlist', v_wait, 'manual', p_staff));
  return jsonb_build_object('protocolo', upper(left(replace(v_row.id::text, '-', ''), 8)),
                            'submitted_at', v_row.submitted_at, 'updated', v_prev.id is not null, 'waitlist', v_wait,
                            'full_name', v_row.full_name);
end $$;

create or replace function public._submit_attendance(f public.forms, d jsonb, p_staff boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_cpf text := public._digits(d->>'cpf');
  v_reg registrations; v_person people; v_prev attendance; v_row attendance; v_trusted boolean;
begin
  if f.module_key <> 'presenca' then raise exception 'Este link não é de lista de presença.'; end if;
  if not public._cpf_valid(v_cpf) then raise exception 'CPF inválido.'; end if;
  if not p_staff then
    if public._form_state(f) <> 'aberto' then raise exception 'A lista de presença desta sessão não está aberta.'; end if;
    if coalesce((d->>'consent')::boolean, false) is not true then raise exception 'É preciso autorizar o tratamento dos dados (LGPD).'; end if;
  end if;

  select * into v_prev from attendance where training_id = f.training_id and session_key = f.session_key and cpf = v_cpf;
  if v_prev.id is not null then
    return jsonb_build_object('already', true, 'submitted_at', v_prev.submitted_at, 'full_name', v_prev.full_name,
                              'message', 'Presença já registrada às ' || to_char(v_prev.submitted_at at time zone 'America/Sao_Paulo', 'HH24:MI') || '.');
  end if;

  select * into v_reg from registrations where training_id = f.training_id and cpf = v_cpf and status = 'valida';
  select * into v_person from people where cpf = v_cpf;

  if v_reg.id is not null then
    -- Inscrito: nome, telefone e e-mail vêm da tela (pré-preenchidos) ou, se faltarem, da inscrição
    d := jsonb_build_object('full_name', coalesce(public._txt(d, 'full_name'), v_reg.full_name),
                            'email', coalesce(public._txt(d, 'email'), v_reg.email),
                            'phone', coalesce(nullif(public._digits(d->>'phone'), ''), v_reg.phone),
                            'birth_date', public._txt(d, 'birth_date'), 'cpf', v_cpf);
    d := public._check_person(f, d, false, false);
    v_trusted := p_staff or public._second_factor_ok(v_person, (public._txt(d, 'birth_date'))::date, public._txt(d, 'email'));
  else
    -- Não inscrito: exige também o bloco "Inscrição" (os mesmos campos da seção 1 do formulário de inscrição)
    d := public._check_person(f, d, true, true);
    v_trusted := p_staff or public._second_factor_ok(v_person, (public._txt(d, 'birth_date'))::date, public._txt(d, 'email'));
  end if;

  perform public._save_person(v_cpf, d, v_trusted, case when p_staff then 'manual' else 'formulario' end);

  insert into attendance(form_id, training_id, session_key, cpf, full_name, phone, email, was_registered,
                         birth_date, phone2, municipality, ibge_code, category, role_gestao, success_case, role_cacs, answers)
  values (f.id, f.training_id, f.session_key, v_cpf, public._txt(d, 'full_name'), public._digits(d->>'phone'), lower(public._txt(d, 'email')),
          v_reg.id is not null,
          case when v_reg.id is null then (public._txt(d, 'birth_date'))::date end,
          case when v_reg.id is null then nullif(public._digits(coalesce(d->>'phone2', d->>'phone')), '') end,
          coalesce(v_reg.municipality, public._txt(d, 'municipality')), coalesce(v_reg.ibge_code, public._txt(d, 'ibge_code')),
          coalesce(v_reg.category, public._txt(d, 'category')),
          case when v_reg.id is null and public._txt(d, 'category') = 'Gestão municipal' then public._txt(d, 'role_gestao') end,
          case when v_reg.id is null and public._txt(d, 'category') = 'Gestão municipal' then public._txt(d, 'success_case') end,
          case when v_reg.id is null and public._txt(d, 'category') = 'CACS-FUNDEB' then public._txt(d, 'role_cacs') end,
          jsonb_strip_nulls(jsonb_build_object('consent_at', case when not p_staff then now() end,
                                               'manual', case when p_staff then true end,
                                               'registered_by', case when p_staff then auth.uid() end)))
  returning * into v_row;

  perform public._audit_submission(f, v_cpf, 'submission.create', jsonb_build_object('was_registered', v_row.was_registered, 'manual', p_staff));
  return jsonb_build_object('already', false, 'submitted_at', v_row.submitted_at, 'full_name', v_row.full_name,
                            'was_registered', v_row.was_registered,
                            'protocolo', upper(left(replace(v_row.id::text, '-', ''), 8)));
end $$;

create or replace function public._submit_evaluation(f public.forms, d jsonb, p_staff boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_cpf text := public._digits(d->>'cpf');
  v_person people; v_prev evaluations; v_row evaluations; v_trusted boolean;
  v_item jsonb; v_ratings jsonb := '{}'::jsonb; v_val int; v_heard text[];
begin
  if f.module_key <> 'avaliacao' then raise exception 'Este link não é de avaliação.'; end if;
  if not public._cpf_valid(v_cpf) then raise exception 'CPF inválido.'; end if;
  if not p_staff then
    if public._form_state(f) <> 'aberto' then raise exception 'Esta avaliação não está recebendo respostas.'; end if;
    if coalesce((d->>'consent')::boolean, false) is not true then raise exception 'É preciso autorizar o tratamento dos dados (LGPD).'; end if;
  end if;
  if coalesce((f.config->>'onlyForAttendees')::boolean, false) and not p_staff
     and not exists (select 1 from attendance a where a.training_id = f.training_id and a.cpf = v_cpf) then
    raise exception 'A avaliação é exclusiva para quem registrou presença nesta capacitação.';
  end if;
  d := public._check_person(f, d, false, true);

  -- Notas inteiras de 1 a 5 para todos os itens da config
  for v_item in select * from jsonb_array_elements(coalesce(f.config->'ratingItems', '[]'::jsonb)) loop
    begin
      v_val := (d->'ratings'->>(v_item->>'key'))::int;
    exception when others then v_val := null;
    end;
    if v_val is null or v_val not between 1 and 5 then
      raise exception 'Dê uma nota de 1 a 5 para "%".', v_item->>'label';
    end if;
    v_ratings := v_ratings || jsonb_build_object(v_item->>'key', v_val);
  end loop;
  if public._txt(d, 'liked') is null then raise exception 'Indique os aspectos de que você mais gostou.'; end if;
  if public._txt(d, 'improve') is null then raise exception 'Indique os aspectos que poderiam ser melhorados.'; end if;
  if public._txt(d, 'institution_name') is null then raise exception 'Mencione a instituição vinculada.'; end if;
  select array_agg(btrim(x)) into v_heard from jsonb_array_elements_text(coalesce(d->'heard_from', '[]'::jsonb)) x where btrim(x) <> '';
  if public._txt(d, 'heard_other') is not null then v_heard := coalesce(v_heard, '{}') || public._txt(d, 'heard_other'); end if;
  if coalesce(array_length(v_heard, 1), 0) = 0 then raise exception 'Informe como ficou sabendo da capacitação.'; end if;

  select * into v_person from people where cpf = v_cpf;
  v_trusted := p_staff or public._second_factor_ok(v_person, null, public._txt(d, 'email'));

  select * into v_prev from evaluations where training_id = f.training_id and cpf = v_cpf;
  if v_prev.id is not null and not p_staff and not (coalesce((f.config->>'allowEdit')::boolean, false) and v_trusted) then
    raise exception 'Você já respondeu esta avaliação em %.', public._when(v_prev.submitted_at);
  end if;

  perform public._save_person(v_cpf, d || jsonb_build_object('institution', public._txt(d, 'institution_name')), v_trusted,
                              case when p_staff then 'manual' else 'formulario' end);

  insert into evaluations(form_id, training_id, cpf, full_name, email, phone, municipality, ibge_code, category, ratings,
                          liked, improve, institution_type, institution_name, topics_suggestion, heard_from, comments, answers)
  values (f.id, f.training_id, v_cpf, public._txt(d, 'full_name'), lower(public._txt(d, 'email')), public._digits(d->>'phone'),
          public._txt(d, 'municipality'), public._txt(d, 'ibge_code'), public._txt(d, 'category'), v_ratings,
          public._txt(d, 'liked'), public._txt(d, 'improve'), public._txt(d, 'institution_type'), public._txt(d, 'institution_name'),
          public._txt(d, 'topics_suggestion'), v_heard, public._txt(d, 'comments'),
          jsonb_strip_nulls(jsonb_build_object('consent_at', case when not p_staff then now() end,
                                               'manual', case when p_staff then true end,
                                               'registered_by', case when p_staff then auth.uid() end)))
  on conflict (training_id, cpf) do update set
    form_id = excluded.form_id, full_name = excluded.full_name, email = excluded.email, phone = excluded.phone,
    municipality = excluded.municipality, ibge_code = excluded.ibge_code, category = excluded.category, ratings = excluded.ratings,
    liked = excluded.liked, improve = excluded.improve, institution_type = excluded.institution_type,
    institution_name = excluded.institution_name, topics_suggestion = excluded.topics_suggestion, heard_from = excluded.heard_from,
    comments = excluded.comments, answers = evaluations.answers || excluded.answers
  returning * into v_row;

  perform public._audit_submission(f, v_cpf, case when v_prev.id is null then 'submission.create' else 'submission.update' end,
                                   jsonb_build_object('manual', p_staff));
  return jsonb_build_object('protocolo', upper(left(replace(v_row.id::text, '-', ''), 8)),
                            'submitted_at', v_row.submitted_at, 'updated', v_prev.id is not null, 'full_name', v_row.full_name);
end $$;

-- 4. Funções públicas (anon)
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
      'locationVenue', t.data->>'locationVenue', 'locationAddress', t.data->>'locationAddress'));
end $$;

create or replace function public.public_lookup_cpf(p_token text, p_cpf text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f forms; v_cpf text := public._digits(p_cpf); p people; v_at timestamptz; v_reg boolean;
begin
  f := public._form_by_token(p_token);
  if not public._cpf_valid(v_cpf) then raise exception 'CPF inválido.'; end if;
  perform public._rate_hit('lookup:' || f.public_token || ':' || v_cpf, 10);
  perform public._rate_hit('lookup-ip:' || f.public_token || ':' || public._client_ip(), 120);
  select * into p from people where cpf = v_cpf;
  v_at := case f.module_key
    when 'inscricao' then (select submitted_at from registrations where training_id = f.training_id and cpf = v_cpf and status = 'valida')
    when 'presenca'  then (select submitted_at from attendance where training_id = f.training_id and session_key = f.session_key and cpf = v_cpf)
    when 'avaliacao' then (select submitted_at from evaluations where training_id = f.training_id and cpf = v_cpf) end;
  v_reg := exists (select 1 from registrations where training_id = f.training_id and cpf = v_cpf and status = 'valida');
  return jsonb_build_object(
    'exists', p.cpf is not null,
    'masked_name', public._mask_name(p.full_name),
    'needs_birth_date', p.birth_date is not null,
    'needs_email', p.cpf is not null and p.birth_date is null and p.email is not null,
    'masked_email', case when p.birth_date is null then public._mask_email(p.email) end,
    'already_submitted', v_at is not null,
    'submitted_at', v_at,
    'submitted_when', case when v_at is not null then public._when(v_at) end,
    'has_registration', v_reg,
    'allow_edit', coalesce((f.config->>'allowEdit')::boolean, false));
end $$;

create or replace function public.public_unlock_profile(p_token text, p_cpf text, p_birth_date date default null, p_email text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare f forms; v_cpf text := public._digits(p_cpf); p people; r registrations;
begin
  f := public._form_by_token(p_token);
  if not public._cpf_valid(v_cpf) then raise exception 'CPF inválido.'; end if;
  perform public._rate_hit('unlock:' || v_cpf, 3);
  select * into p from people where cpf = v_cpf;
  if p.cpf is null or (p.birth_date is null and p.email is null) or not public._second_factor_ok(p, p_birth_date, p_email) then
    raise exception 'Os dados não conferem. Confira e tente novamente ou preencha manualmente.';
  end if;
  select * into r from registrations where training_id = f.training_id and cpf = v_cpf and status = 'valida';
  return jsonb_build_object(
    'full_name', p.full_name, 'email', p.email, 'birth_date', p.birth_date, 'phone', p.phone,
    'municipality', coalesce(r.municipality, p.municipality), 'category', coalesce(r.category, p.category),
    'role_gestao', coalesce(r.role_gestao, p.role_gestao), 'role_cacs', coalesce(r.role_cacs, p.role_cacs),
    'institution', p.institution);
end $$;

create or replace function public.public_submit_registration(p_token text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform public._rate_hit('submit-ip:' || btrim(coalesce(p_token, '')) || ':' || public._client_ip(), 60);
  return public._submit_registration(public._form_by_token(p_token), coalesce(p_payload, '{}'::jsonb), false);
end $$;

create or replace function public.public_submit_attendance(p_token text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform public._rate_hit('submit-ip:' || btrim(coalesce(p_token, '')) || ':' || public._client_ip(), 120);
  return public._submit_attendance(public._form_by_token(p_token), coalesce(p_payload, '{}'::jsonb), false);
end $$;

create or replace function public.public_submit_evaluation(p_token text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform public._rate_hit('submit-ip:' || btrim(coalesce(p_token, '')) || ':' || public._client_ip(), 60);
  return public._submit_evaluation(public._form_by_token(p_token), coalesce(p_payload, '{}'::jsonb), false);
end $$;

-- 5. Funções da equipe (painel): inclusão manual e troca do link público
create or replace function public.staff_submit(p_form uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f forms;
begin
  select * into f from forms where id = p_form;
  if f.id is null then raise exception 'Formulário não encontrado.'; end if;
  if not public.has_perm(f.module_key, 'edit', f.training_id) then raise exception 'Você não tem permissão para incluir respostas neste módulo.'; end if;
  return case f.module_key
    when 'inscricao' then public._submit_registration(f, coalesce(p_payload, '{}'::jsonb), true)
    when 'presenca'  then public._submit_attendance(f, coalesce(p_payload, '{}'::jsonb), true)
    else public._submit_evaluation(f, coalesce(p_payload, '{}'::jsonb), true) end;
end $$;

create or replace function public.staff_rotate_token(p_form uuid) returns text
language plpgsql security definer set search_path = public as $$
declare f forms; v_token text := encode(extensions.gen_random_bytes(12), 'hex');
begin
  select * into f from forms where id = p_form;
  if f.id is null then raise exception 'Formulário não encontrado.'; end if;
  if not public.has_perm(f.module_key, 'edit', f.training_id) then raise exception 'Você não tem permissão para trocar o link.'; end if;
  update forms set public_token = v_token where id = p_form;
  insert into audit_log(user_id, module_key, training_id, action, target)
  values (auth.uid(), f.module_key, f.training_id, 'form.token', f.id::text);
  return v_token;
end $$;

-- 6. Permissões de execução: anon só executa public_* e auth_setup_status
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
revoke execute on function public.bootstrap_admin(text) from authenticated;
grant execute on function public.auth_setup_status() to anon;
grant execute on function public.public_get_form(text) to anon;
grant execute on function public.public_lookup_cpf(text, text) to anon;
grant execute on function public.public_unlock_profile(text, text, date, text) to anon;
grant execute on function public.public_submit_registration(text, jsonb) to anon;
grant execute on function public.public_submit_attendance(text, jsonb) to anon;
grant execute on function public.public_submit_evaluation(text, jsonb) to anon;
-- Funções criadas no futuro não ficam disponíveis para anon automaticamente
alter default privileges in schema public revoke execute on functions from anon;

notify pgrst, 'reload schema';

-- ============================================================================
-- Migração 0004b (supabase/migrations/0004b_perfil_e_ajustes.sql)
-- ============================================================================
-- 1. O próprio usuário altera o seu nome (nomes de outras pessoas continuam só com o superadministrador)
create or replace function public.update_my_name(p_full_name text) returns text
language plpgsql security definer set search_path = public as $$
declare v_name text := regexp_replace(btrim(coalesce(p_full_name, '')), '\s+', ' ', 'g');
begin
  if auth.uid() is null then raise exception 'Login necessário.'; end if;
  if length(v_name) < 3 then raise exception 'Informe o nome completo.'; end if;
  update profiles set full_name = v_name where user_id = auth.uid();
  insert into audit_log(user_id, action, target, details)
  values (auth.uid(), 'profile.name', auth.uid()::text, jsonb_build_object('full_name', v_name));
  return v_name;
end $$;
grant execute on function public.update_my_name(text) to authenticated;

-- 2. Foto do perfil: imagem pequena (160x160, JPEG) guardada como data URL; limite de 200 KB
alter table public.profiles add column if not exists avatar text;

create or replace function public.update_my_avatar(p_avatar text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Login necessário.'; end if;
  if p_avatar is not null and (p_avatar !~ '^data:image/(jpeg|png|webp);base64,' or length(p_avatar) > 200000) then
    raise exception 'Foto inválida ou grande demais.';
  end if;
  update profiles set avatar = p_avatar where user_id = auth.uid();
  insert into audit_log(user_id, action, target, details)
  values (auth.uid(), 'profile.avatar', auth.uid()::text, jsonb_build_object('removed', p_avatar is null));
end $$;
grant execute on function public.update_my_avatar(text) to authenticated;

-- 3. Troca de e-mail: feita pelo Supabase Auth (confirmação por link). Quando confirmar, o perfil acompanha.
create or replace function public.handle_auth_user_email_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.email is distinct from old.email then
    update profiles set email = coalesce(new.email, '') where user_id = new.id;
    insert into audit_log(user_id, action, target, details)
    values (new.id, 'profile.email', new.id::text, jsonb_build_object('from', old.email, 'to', new.email));
  end if;
  return new;
end $$;
drop trigger if exists on_auth_user_email_changed on auth.users;
create trigger on_auth_user_email_changed after update of email on auth.users
  for each row execute function public.handle_auth_user_email_change();

-- 4. Limite de tentativas da data de nascimento: a tentativa errada precisa ficar registrada.
--    Antes, o erro desfazia a contagem (rollback) e o limite de 3 tentativas nunca era atingido.
--    Agora a resposta "não confere" volta como {ok:false}, sem erro, e a contagem permanece.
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
    'institution', p.institution);
end $$;
grant execute on function public.public_unlock_profile(text, text, date, text) to anon;

-- 5. Papel exibido como "Administrador Chefe" (a coluna continua is_superadmin)
create or replace function public.protect_last_admin() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.is_superadmin and (not new.is_admin or not new.is_active) then
    raise exception 'O Administrador Chefe não pode ser rebaixado nem desativado.';
  end if;
  if new.is_superadmin is distinct from old.is_superadmin and current_user in ('authenticated', 'anon') then
    raise exception 'O papel de Administrador Chefe só pode ser alterado no SQL Editor.';
  end if;
  if old.is_admin and old.is_active and (not new.is_admin or not new.is_active) then
    if not exists (select 1 from profiles where is_admin and is_active and user_id <> old.user_id) then
      raise exception 'Não é possível rebaixar ou desativar o último admin ativo.';
    end if;
  end if;
  return new;
end $$;

create or replace function public.admin_update_profile(p_user uuid, p_is_admin boolean default null,
                                                       p_is_active boolean default null, p_full_name text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Somente admins podem alterar usuários.'; end if;
  if p_full_name is not null and not public.is_superadmin() then
    raise exception 'Somente o Administrador Chefe pode alterar o nome de usuários.';
  end if;
  if p_full_name is not null and length(btrim(p_full_name)) = 0 then
    raise exception 'O nome não pode ficar vazio.';
  end if;
  update profiles set
    is_admin  = coalesce(p_is_admin, is_admin),
    is_active = coalesce(p_is_active, is_active),
    full_name = coalesce(regexp_replace(btrim(p_full_name), '\s+', ' ', 'g'), full_name)
  where user_id = p_user;
  insert into audit_log(user_id, action, target, details)
  values (auth.uid(), 'user.update', p_user::text,
          jsonb_strip_nulls(jsonb_build_object('is_admin', p_is_admin, 'is_active', p_is_active, 'full_name', p_full_name)));
end $$;
grant execute on function public.admin_update_profile(uuid, boolean, boolean, text) to authenticated;

create or replace function public.admin_delete_user(p_user uuid) returns void
language plpgsql security definer set search_path = public, auth as $$
declare v_email text; v_super boolean;
begin
  if not public.is_superadmin() then raise exception 'Somente o Administrador Chefe pode excluir usuários.'; end if;
  if p_user = auth.uid() then raise exception 'Você não pode excluir a sua própria conta.'; end if;
  select email, is_superadmin into v_email, v_super from public.profiles where user_id = p_user;
  if v_email is null then raise exception 'Usuário não encontrado.'; end if;
  if v_super then raise exception 'Não é possível excluir o Administrador Chefe.'; end if;
  insert into public.audit_log(user_id, action, target, details)
  values (auth.uid(), 'user.delete', p_user::text, jsonb_build_object('email', v_email));
  delete from auth.users where id = p_user;
end $$;
grant execute on function public.admin_delete_user(uuid) to authenticated;

notify pgrst, 'reload schema';

-- ============================================================================
-- Migração 0004c (supabase/migrations/0004c_avaliacao_notas.sql)
-- ============================================================================

-- Itens de nota da avaliação: os da config ou, se faltarem, os 7 itens padrão do Google Forms (seção 10.1)
create or replace function public._rating_items(p_config jsonb) returns jsonb
language sql immutable as $$
  select case when jsonb_typeof(p_config->'ratingItems') = 'array' and jsonb_array_length(p_config->'ratingItems') > 0
              then p_config->'ratingItems'
              else '[{"key":"inscricao","label":"Inscrição"},{"key":"divulgacao","label":"Divulgação"},
                     {"key":"data","label":"Data da Formação"},{"key":"horario","label":"Horário da Formação"},
                     {"key":"local","label":"Local da Formação"},{"key":"duracao","label":"Duração da Formação"},
                     {"key":"geral","label":"Como você avalia a Formação"}]'::jsonb end;
$$;
revoke execute on function public._rating_items(jsonb) from public, anon;

create or replace function public._submit_evaluation(f public.forms, d jsonb, p_staff boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_cpf text := public._digits(d->>'cpf');
  v_person people; v_prev evaluations; v_row evaluations; v_trusted boolean;
  v_item jsonb; v_ratings jsonb := '{}'::jsonb; v_val int; v_heard text[];
begin
  if f.module_key <> 'avaliacao' then raise exception 'Este link não é de avaliação.'; end if;
  if not public._cpf_valid(v_cpf) then raise exception 'CPF inválido.'; end if;
  if not p_staff then
    if public._form_state(f) <> 'aberto' then raise exception 'Esta avaliação não está recebendo respostas.'; end if;
    if coalesce((d->>'consent')::boolean, false) is not true then raise exception 'É preciso autorizar o tratamento dos dados (LGPD).'; end if;
  end if;
  if coalesce((f.config->>'onlyForAttendees')::boolean, false) and not p_staff
     and not exists (select 1 from attendance a where a.training_id = f.training_id and a.cpf = v_cpf) then
    raise exception 'A avaliação é exclusiva para quem registrou presença nesta capacitação.';
  end if;
  d := public._check_person(f, d, false, true);

  -- Notas inteiras de 1 a 5 para todos os itens da config
  for v_item in select * from jsonb_array_elements(public._rating_items(f.config)) loop
    begin
      v_val := (d->'ratings'->>(v_item->>'key'))::int;
    exception when others then v_val := null;
    end;
    if v_val is null or v_val not between 1 and 5 then
      raise exception 'Dê uma nota de 1 a 5 para "%".', v_item->>'label';
    end if;
    v_ratings := v_ratings || jsonb_build_object(v_item->>'key', v_val);
  end loop;
  if public._txt(d, 'liked') is null then raise exception 'Indique os aspectos de que você mais gostou.'; end if;
  if public._txt(d, 'improve') is null then raise exception 'Indique os aspectos que poderiam ser melhorados.'; end if;
  if public._txt(d, 'institution_name') is null then raise exception 'Mencione a instituição vinculada.'; end if;
  select array_agg(btrim(x)) into v_heard from jsonb_array_elements_text(coalesce(d->'heard_from', '[]'::jsonb)) x where btrim(x) <> '';
  if public._txt(d, 'heard_other') is not null then v_heard := coalesce(v_heard, '{}') || public._txt(d, 'heard_other'); end if;
  if coalesce(array_length(v_heard, 1), 0) = 0 then raise exception 'Informe como ficou sabendo da capacitação.'; end if;

  select * into v_person from people where cpf = v_cpf;
  v_trusted := p_staff or public._second_factor_ok(v_person, null, public._txt(d, 'email'));

  select * into v_prev from evaluations where training_id = f.training_id and cpf = v_cpf;
  if v_prev.id is not null and not p_staff and not (coalesce((f.config->>'allowEdit')::boolean, false) and v_trusted) then
    raise exception 'Você já respondeu esta avaliação em %.', public._when(v_prev.submitted_at);
  end if;

  perform public._save_person(v_cpf, d || jsonb_build_object('institution', public._txt(d, 'institution_name')), v_trusted,
                              case when p_staff then 'manual' else 'formulario' end);

  insert into evaluations(form_id, training_id, cpf, full_name, email, phone, municipality, ibge_code, category, ratings,
                          liked, improve, institution_type, institution_name, topics_suggestion, heard_from, comments, answers)
  values (f.id, f.training_id, v_cpf, public._txt(d, 'full_name'), lower(public._txt(d, 'email')), public._digits(d->>'phone'),
          public._txt(d, 'municipality'), public._txt(d, 'ibge_code'), public._txt(d, 'category'), v_ratings,
          public._txt(d, 'liked'), public._txt(d, 'improve'), public._txt(d, 'institution_type'), public._txt(d, 'institution_name'),
          public._txt(d, 'topics_suggestion'), v_heard, public._txt(d, 'comments'),
          jsonb_strip_nulls(jsonb_build_object('consent_at', case when not p_staff then now() end,
                                               'manual', case when p_staff then true end,
                                               'registered_by', case when p_staff then auth.uid() end)))
  on conflict (training_id, cpf) do update set
    form_id = excluded.form_id, full_name = excluded.full_name, email = excluded.email, phone = excluded.phone,
    municipality = excluded.municipality, ibge_code = excluded.ibge_code, category = excluded.category, ratings = excluded.ratings,
    liked = excluded.liked, improve = excluded.improve, institution_type = excluded.institution_type,
    institution_name = excluded.institution_name, topics_suggestion = excluded.topics_suggestion, heard_from = excluded.heard_from,
    comments = excluded.comments, answers = evaluations.answers || excluded.answers
  returning * into v_row;

  perform public._audit_submission(f, v_cpf, case when v_prev.id is null then 'submission.create' else 'submission.update' end,
                                   jsonb_build_object('manual', p_staff));
  return jsonb_build_object('protocolo', upper(left(replace(v_row.id::text, '-', ''), 8)),
                            'submitted_at', v_row.submitted_at, 'updated', v_prev.id is not null, 'full_name', v_row.full_name);
end $$;

revoke execute on function public._submit_evaluation(public.forms, jsonb, boolean) from public, anon;

notify pgrst, 'reload schema';

-- ============================================================================
-- Migração 0004d (supabase/migrations/0004d_presenca_unica.sql)
-- ============================================================================

create or replace function public._attendance_session(f public.forms) returns text
language sql stable as $$
  select case when f.session_key = 'unico' then to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') else f.session_key end;
$$;
revoke execute on function public._attendance_session(public.forms) from public, anon;

create or replace function public._submit_attendance(f public.forms, d jsonb, p_staff boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_cpf text := public._digits(d->>'cpf');
  v_reg registrations; v_person people; v_prev attendance; v_row attendance; v_trusted boolean;
  v_session text := public._attendance_session(f);
begin
  if f.module_key <> 'presenca' then raise exception 'Este link não é de lista de presença.'; end if;
  if not public._cpf_valid(v_cpf) then raise exception 'CPF inválido.'; end if;
  if not p_staff then
    if public._form_state(f) <> 'aberto' then raise exception 'A lista de presença desta sessão não está aberta.'; end if;
    if coalesce((d->>'consent')::boolean, false) is not true then raise exception 'É preciso autorizar o tratamento dos dados (LGPD).'; end if;
  end if;

  select * into v_prev from attendance where training_id = f.training_id and session_key = v_session and cpf = v_cpf;
  if v_prev.id is not null then
    return jsonb_build_object('already', true, 'submitted_at', v_prev.submitted_at, 'full_name', v_prev.full_name,
                              'message', 'Presença já registrada às ' || to_char(v_prev.submitted_at at time zone 'America/Sao_Paulo', 'HH24:MI') || '.');
  end if;

  select * into v_reg from registrations where training_id = f.training_id and cpf = v_cpf and status = 'valida';
  select * into v_person from people where cpf = v_cpf;

  if v_reg.id is not null then
    -- Inscrito: nome, telefone e e-mail vêm da tela (pré-preenchidos) ou, se faltarem, da inscrição
    d := jsonb_build_object('full_name', coalesce(public._txt(d, 'full_name'), v_reg.full_name),
                            'email', coalesce(public._txt(d, 'email'), v_reg.email),
                            'phone', coalesce(nullif(public._digits(d->>'phone'), ''), v_reg.phone),
                            'birth_date', public._txt(d, 'birth_date'), 'cpf', v_cpf);
    d := public._check_person(f, d, false, false);
    v_trusted := p_staff or public._second_factor_ok(v_person, (public._txt(d, 'birth_date'))::date, public._txt(d, 'email'));
  else
    -- Não inscrito: exige também o bloco "Inscrição" (os mesmos campos da seção 1 do formulário de inscrição)
    d := public._check_person(f, d, true, true);
    v_trusted := p_staff or public._second_factor_ok(v_person, (public._txt(d, 'birth_date'))::date, public._txt(d, 'email'));
  end if;

  perform public._save_person(v_cpf, d, v_trusted, case when p_staff then 'manual' else 'formulario' end);

  insert into attendance(form_id, training_id, session_key, cpf, full_name, phone, email, was_registered,
                         birth_date, phone2, municipality, ibge_code, category, role_gestao, success_case, role_cacs, answers)
  values (f.id, f.training_id, v_session, v_cpf, public._txt(d, 'full_name'), public._digits(d->>'phone'), lower(public._txt(d, 'email')),
          v_reg.id is not null,
          case when v_reg.id is null then (public._txt(d, 'birth_date'))::date end,
          case when v_reg.id is null then nullif(public._digits(coalesce(d->>'phone2', d->>'phone')), '') end,
          coalesce(v_reg.municipality, public._txt(d, 'municipality')), coalesce(v_reg.ibge_code, public._txt(d, 'ibge_code')),
          coalesce(v_reg.category, public._txt(d, 'category')),
          case when v_reg.id is null and public._txt(d, 'category') = 'Gestão municipal' then public._txt(d, 'role_gestao') end,
          case when v_reg.id is null and public._txt(d, 'category') = 'Gestão municipal' then public._txt(d, 'success_case') end,
          case when v_reg.id is null and public._txt(d, 'category') = 'CACS-FUNDEB' then public._txt(d, 'role_cacs') end,
          jsonb_strip_nulls(jsonb_build_object('consent_at', case when not p_staff then now() end,
                                               'manual', case when p_staff then true end,
                                               'registered_by', case when p_staff then auth.uid() end)))
  returning * into v_row;

  perform public._audit_submission(f, v_cpf, 'submission.create', jsonb_build_object('was_registered', v_row.was_registered, 'manual', p_staff));
  return jsonb_build_object('already', false, 'submitted_at', v_row.submitted_at, 'full_name', v_row.full_name,
                            'was_registered', v_row.was_registered,
                            'protocolo', upper(left(replace(v_row.id::text, '-', ''), 8)));
end $$;

create or replace function public.public_lookup_cpf(p_token text, p_cpf text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f forms; v_cpf text := public._digits(p_cpf); p people; v_at timestamptz; v_reg boolean;
begin
  f := public._form_by_token(p_token);
  if not public._cpf_valid(v_cpf) then raise exception 'CPF inválido.'; end if;
  perform public._rate_hit('lookup:' || f.public_token || ':' || v_cpf, 10);
  perform public._rate_hit('lookup-ip:' || f.public_token || ':' || public._client_ip(), 120);
  select * into p from people where cpf = v_cpf;
  v_at := case f.module_key
    when 'inscricao' then (select submitted_at from registrations where training_id = f.training_id and cpf = v_cpf and status = 'valida')
    when 'presenca'  then (select submitted_at from attendance where training_id = f.training_id and session_key = public._attendance_session(f) and cpf = v_cpf)
    when 'avaliacao' then (select submitted_at from evaluations where training_id = f.training_id and cpf = v_cpf) end;
  v_reg := exists (select 1 from registrations where training_id = f.training_id and cpf = v_cpf and status = 'valida');
  return jsonb_build_object(
    'exists', p.cpf is not null,
    'masked_name', public._mask_name(p.full_name),
    'needs_birth_date', p.birth_date is not null,
    'needs_email', p.cpf is not null and p.birth_date is null and p.email is not null,
    'masked_email', case when p.birth_date is null then public._mask_email(p.email) end,
    'already_submitted', v_at is not null,
    'submitted_at', v_at,
    'submitted_when', case when v_at is not null then public._when(v_at) end,
    'has_registration', v_reg,
    'allow_edit', coalesce((f.config->>'allowEdit')::boolean, false));
end $$;

revoke execute on function public._submit_attendance(public.forms, jsonb, boolean) from public, anon;
grant execute on function public.public_lookup_cpf(text, text) to anon;

notify pgrst, 'reload schema';

-- ============================================================================
-- Migração 0004e (supabase/migrations/0004e_email_gatilhos.sql)
-- ============================================================================

create extension if not exists pg_net with schema extensions;

-- Configurações simples do servidor (só leitura pelo próprio banco)
create table if not exists public.app_settings (
  key   text primary key,
  value text not null
);
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;

insert into public.app_settings(key, value)
values ('confirmation_function_url', 'https://tjvhbkhttxbjajcznfrp.supabase.co/functions/v1/enviar-confirmacao')
on conflict (key) do nothing;

create or replace function public._request_confirmation_email() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare v_url text;
begin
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

drop trigger if exists registrations_confirmation_email on public.registrations;
create trigger registrations_confirmation_email after insert on public.registrations
  for each row execute function public._request_confirmation_email();

drop trigger if exists attendance_confirmation_email on public.attendance;
create trigger attendance_confirmation_email after insert on public.attendance
  for each row execute function public._request_confirmation_email();

drop trigger if exists evaluations_confirmation_email on public.evaluations;
create trigger evaluations_confirmation_email after insert on public.evaluations
  for each row execute function public._request_confirmation_email();

notify pgrst, 'reload schema';

-- ============================================================================
-- Migração 0004f (supabase/migrations/0004f_regras_formularios.sql)
-- ============================================================================
insert into public.app_settings(key, value) values ('rate_limit_enabled', 'false')
on conflict (key) do nothing;

-- Libera quem estava bloqueado agora
delete from public.public_rate_limit;

create or replace function public._rate_hit(p_key text, p_limit int, p_window interval default interval '15 minutes')
returns void language plpgsql security definer set search_path = public as $$
declare v_hits int;
begin
  if coalesce((select value from app_settings where key = 'rate_limit_enabled'), 'false') <> 'true' then
    return;
  end if;
  insert into public_rate_limit(key, window_start, hits) values (md5(p_key), now(), 1)
  on conflict (key) do update set
    hits = case when public_rate_limit.window_start < now() - p_window then 1 else public_rate_limit.hits + 1 end,
    window_start = case when public_rate_limit.window_start < now() - p_window then now() else public_rate_limit.window_start end
  returning hits into v_hits;
  if v_hits > p_limit then
    raise exception 'Muitas tentativas. Aguarde 15 minutos e tente novamente.';
  end if;
end $$;
revoke execute on function public._rate_hit(text, int, interval) from public, anon;

create or replace function public._check_person(f public.forms, d jsonb, p_need_birth boolean, p_need_municipality boolean)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_mun jsonb; v_phone text := public._digits(d->>'phone');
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
    select m.value into v_mun from jsonb_array_elements(coalesce(f.config->'municipalities', '[]'::jsonb)) as m(value)
    where lower(m.value->>'name') = lower(coalesce(public._txt(d, 'municipality'), '')) limit 1;
    if v_mun is null then raise exception 'Escolha um município da lista.'; end if;
    if coalesce(public._txt(d, 'category'), '') not in ('CACS-FUNDEB', 'Gestão municipal') then
      raise exception 'Informe se você faz parte do CACS-FUNDEB ou da Gestão municipal.';
    end if;
    if public._txt(d, 'category') = 'Gestão municipal' and public._txt(d, 'role_gestao') is null then
      raise exception 'Informe o cargo que você ocupa na gestão municipal.';
    end if;
    if public._txt(d, 'category') = 'CACS-FUNDEB' and public._txt(d, 'role_cacs') is null then
      raise exception 'Informe o cargo que você ocupa no CACS-FUNDEB.';
    end if;
    d := d || jsonb_build_object('municipality', v_mun->>'name', 'ibge_code', v_mun->>'ibge', 'uf', v_mun->>'uf');
  end if;
  return d;
end $$;

revoke execute on function public._check_person(public.forms, jsonb, boolean, boolean) from public, anon;

notify pgrst, 'reload schema';

-- ===== 0004g_lixeira.sql =====
-- CapacitaTE - Migração 0004g: lixeira de respostas (excluir e restaurar inscrições, presenças e avaliações)
-- Execute em: Supabase > SQL Editor > New query > colar este arquivo > Run. Depende da 0003 e da 0004.
-- Idempotente: pode ser executada de novo sem erro e sem perder dados.
--
-- Excluir: a resposta é copiada inteira para public.deleted_responses e removida da tabela original.
-- Restaurar: a cópia volta para a tabela original com o mesmo id e as mesmas datas, e sai da lixeira.
-- Só quem tem permissão de edição no módulo exclui e restaura; tudo vai para a auditoria.
-- Restaurar não reenvia o e-mail de confirmação (answers.email_sent_at volta junto com o registro).

create table if not exists public.deleted_responses (
  id          uuid primary key default gen_random_uuid(),
  table_name  text not null check (table_name in ('registrations', 'attendance', 'evaluations')),
  module_key  text not null,
  record_id   uuid not null,
  training_id text,
  record      jsonb not null,
  deleted_by  uuid,
  deleted_at  timestamptz not null default now()
);
create index if not exists deleted_responses_training_idx on public.deleted_responses (training_id, table_name);

alter table public.deleted_responses enable row level security;
revoke all on public.deleted_responses from anon, authenticated;
grant select on public.deleted_responses to authenticated;
drop policy if exists "deleted_responses_select" on public.deleted_responses;
create policy "deleted_responses_select" on public.deleted_responses for select to authenticated
  using (public.has_perm(module_key, 'view', training_id));

create or replace function public._response_module(p_table text) returns text
language sql immutable as $$
  select case p_table when 'registrations' then 'inscricao' when 'attendance' then 'presenca' when 'evaluations' then 'avaliacao' end;
$$;

-- Exclui uma resposta, guardando a cópia na lixeira
create or replace function public.staff_delete_response(p_table text, p_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_module text := public._response_module(p_table); v_row jsonb; v_training text; v_bin uuid;
begin
  if v_module is null then raise exception 'Tabela inválida.'; end if;
  execute format('select to_jsonb(t) from public.%I t where id = $1', p_table) into v_row using p_id;
  if v_row is null then raise exception 'Resposta não encontrada (talvez já tenha sido excluída).'; end if;
  v_training := v_row->>'training_id';
  if not public.has_perm(v_module, 'edit', v_training) then raise exception 'Você não tem permissão para excluir respostas deste módulo.'; end if;
  insert into deleted_responses(table_name, module_key, record_id, training_id, record, deleted_by)
  values (p_table, v_module, p_id, v_training, v_row, auth.uid())
  returning id into v_bin;
  execute format('delete from public.%I where id = $1', p_table) using p_id;
  insert into audit_log(user_id, module_key, training_id, action, target, details)
  values (auth.uid(), v_module, v_training, 'submission.delete',
          '***.' || substr(v_row->>'cpf', 4, 3) || '.' || substr(v_row->>'cpf', 7, 3) || '-**', jsonb_build_object('lixeira', v_bin));
  return v_bin;
end $$;

-- Restaura uma resposta da lixeira (mesmo id e mesmas datas)
create or replace function public.staff_restore_response(p_deleted uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare d deleted_responses; v_exists boolean;
begin
  select * into d from deleted_responses where id = p_deleted;
  if d.id is null then raise exception 'Item não encontrado na lixeira.'; end if;
  if not public.has_perm(d.module_key, 'edit', d.training_id) then raise exception 'Você não tem permissão para restaurar respostas deste módulo.'; end if;
  -- Uma resposta é única por CPF (inscrição/avaliação) ou por CPF e dia (presença)
  if d.table_name = 'attendance' then
    select exists (select 1 from attendance where training_id = d.training_id and cpf = d.record->>'cpf' and session_key = d.record->>'session_key') into v_exists;
  else
    execute format('select exists (select 1 from public.%I where training_id = $1 and cpf = $2)', d.table_name) into v_exists using d.training_id, d.record->>'cpf';
  end if;
  if v_exists then raise exception 'Já existe uma resposta ativa deste CPF. Exclua-a antes de restaurar esta.'; end if;
  if not exists (select 1 from forms where id = (d.record->>'form_id')::uuid) then
    raise exception 'O formulário desta resposta foi excluído; não é possível restaurar.';
  end if;
  execute format('insert into public.%I select * from jsonb_populate_record(null::public.%I, $1)', d.table_name, d.table_name) using d.record;
  delete from deleted_responses where id = p_deleted;
  insert into audit_log(user_id, module_key, training_id, action, target, details)
  values (auth.uid(), d.module_key, d.training_id, 'submission.restore',
          '***.' || substr(d.record->>'cpf', 4, 3) || '.' || substr(d.record->>'cpf', 7, 3) || '-**', jsonb_build_object('lixeira', p_deleted));
  return d.record_id;
end $$;

revoke execute on function public._response_module(text) from public, anon;
revoke execute on function public.staff_delete_response(text, uuid) from public, anon;
revoke execute on function public.staff_restore_response(uuid) from public, anon;
grant execute on function public.staff_delete_response(text, uuid) to authenticated;
grant execute on function public.staff_restore_response(uuid) to authenticated;

notify pgrst, 'reload schema';

-- ===== 0004h_lixeira_excluir_definitivo.sql =====
-- CapacitaTE - Migração 0004h: excluir permanentemente um item da lixeira (não pode ser desfeito)
-- Execute em: Supabase > SQL Editor > New query > colar > Run. Depende da 0004g. Idempotente.

create or replace function public.staff_purge_response(p_deleted uuid) returns void
language plpgsql security definer set search_path = public as $$
declare d deleted_responses;
begin
  select * into d from deleted_responses where id = p_deleted;
  if d.id is null then raise exception 'Item não encontrado na lixeira.'; end if;
  if not public.has_perm(d.module_key, 'edit', d.training_id) then raise exception 'Você não tem permissão para excluir definitivamente neste módulo.'; end if;
  delete from deleted_responses where id = p_deleted;
  insert into audit_log(user_id, module_key, training_id, action, target, details)
  values (auth.uid(), d.module_key, d.training_id, 'submission.purge',
          '***.' || substr(d.record->>'cpf', 4, 3) || '.' || substr(d.record->>'cpf', 7, 3) || '-**', jsonb_build_object('tabela', d.table_name));
end $$;

revoke execute on function public.staff_purge_response(uuid) from public, anon;
grant execute on function public.staff_purge_response(uuid) to authenticated;
notify pgrst, 'reload schema';

-- ===== 0004i_pessoas_importacao.sql =====
-- CapacitaTE - Migração 0004i: importação da base de pessoas e histórico por pessoa (Admin > Importar base / Pessoas)
-- Execute em: Supabase > SQL Editor > New query > colar > Run. Depende da 0003. Idempotente.

-- Importa pessoas em lote (o front envia no máximo 500 linhas por chamada).
-- p_policy: 'vazios' (preenche só campos vazios) ou 'sobrescrever' (o arquivo vale). Devolve contagens.
create or replace function public.admin_import_people(p_rows jsonb, p_policy text default 'vazios') returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb; v_cpf text; v_new int := 0; v_upd int := 0; v_same int := 0; v_bad int := 0; v_old people; v_n people;
begin
  if not (public.is_admin() or public.has_perm('pessoas', 'edit')) then raise exception 'Sem permissão para importar pessoas.'; end if;
  if p_policy not in ('vazios', 'sobrescrever') then raise exception 'Política inválida.'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 500 then raise exception 'Envie no máximo 500 linhas por vez.'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    v_cpf := regexp_replace(coalesce(r->>'cpf', ''), '\D', '', 'g');
    if v_cpf !~ '^[0-9]{11}$' or coalesce(trim(r->>'full_name'), '') = '' then v_bad := v_bad + 1; continue; end if;
    select * into v_old from people where cpf = v_cpf;
    if v_old.cpf is null then
      insert into people(cpf, full_name, email, birth_date, phone, municipality, uf, category, role_gestao, role_cacs, institution, source)
      values (v_cpf, trim(r->>'full_name'), nullif(trim(r->>'email'), ''), nullif(r->>'birth_date', '')::date,
              nullif(regexp_replace(coalesce(r->>'phone', ''), '\D', '', 'g'), ''), nullif(trim(r->>'municipality'), ''), nullif(upper(trim(r->>'uf')), ''),
              case when r->>'category' in ('CACS-FUNDEB', 'Gestão municipal') then r->>'category' end,
              nullif(trim(r->>'role_gestao'), ''), nullif(trim(r->>'role_cacs'), ''), nullif(trim(r->>'institution'), ''), 'importacao');
      v_new := v_new + 1;
    else
      v_n := v_old;
      if p_policy = 'sobrescrever' then
        v_n.full_name := coalesce(nullif(trim(r->>'full_name'), ''), v_old.full_name);
        v_n.email := coalesce(nullif(trim(r->>'email'), ''), v_old.email);
        v_n.birth_date := coalesce(nullif(r->>'birth_date', '')::date, v_old.birth_date);
        v_n.phone := coalesce(nullif(regexp_replace(coalesce(r->>'phone', ''), '\D', '', 'g'), ''), v_old.phone);
        v_n.municipality := coalesce(nullif(trim(r->>'municipality'), ''), v_old.municipality);
        v_n.uf := coalesce(nullif(upper(trim(r->>'uf')), ''), v_old.uf);
        v_n.category := coalesce(case when r->>'category' in ('CACS-FUNDEB', 'Gestão municipal') then r->>'category' end, v_old.category);
        v_n.role_gestao := coalesce(nullif(trim(r->>'role_gestao'), ''), v_old.role_gestao);
        v_n.role_cacs := coalesce(nullif(trim(r->>'role_cacs'), ''), v_old.role_cacs);
      else
        v_n.email := coalesce(v_old.email, nullif(trim(r->>'email'), ''));
        v_n.birth_date := coalesce(v_old.birth_date, nullif(r->>'birth_date', '')::date);
        v_n.phone := coalesce(v_old.phone, nullif(regexp_replace(coalesce(r->>'phone', ''), '\D', '', 'g'), ''));
        v_n.municipality := coalesce(v_old.municipality, nullif(trim(r->>'municipality'), ''));
        v_n.uf := coalesce(v_old.uf, nullif(upper(trim(r->>'uf')), ''));
        v_n.category := coalesce(v_old.category, case when r->>'category' in ('CACS-FUNDEB', 'Gestão municipal') then r->>'category' end);
        v_n.role_gestao := coalesce(v_old.role_gestao, nullif(trim(r->>'role_gestao'), ''));
        v_n.role_cacs := coalesce(v_old.role_cacs, nullif(trim(r->>'role_cacs'), ''));
      end if;
      if to_jsonb(v_n) = to_jsonb(v_old) then v_same := v_same + 1;
      else
        update people set full_name = v_n.full_name, email = v_n.email, birth_date = v_n.birth_date, phone = v_n.phone, municipality = v_n.municipality,
          uf = v_n.uf, category = v_n.category, role_gestao = v_n.role_gestao, role_cacs = v_n.role_cacs, updated_at = now() where cpf = v_cpf;
        v_upd := v_upd + 1;
      end if;
    end if;
  end loop;
  insert into audit_log(user_id, module_key, action, details)
  values (auth.uid(), 'admin', 'people.import', jsonb_build_object('novos', v_new, 'atualizados', v_upd, 'iguais', v_same, 'invalidos', v_bad, 'politica', p_policy));
  return jsonb_build_object('novos', v_new, 'atualizados', v_upd, 'iguais', v_same, 'invalidos', v_bad);
end $$;

-- Histórico de uma pessoa: capacitações em que se inscreveu, esteve presente e avaliou
create or replace function public.staff_person_history(p_cpf text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_cpf text := regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g');
begin
  if not public.can_view_people() then raise exception 'Sem permissão.'; end if;
  return jsonb_build_object(
    'inscricoes', coalesce((select jsonb_agg(jsonb_build_object('training_id', training_id, 'em', submitted_at, 'status', status) order by submitted_at) from registrations where cpf = v_cpf), '[]'::jsonb),
    'presencas',  coalesce((select jsonb_agg(jsonb_build_object('training_id', training_id, 'dia', session_key, 'em', submitted_at) order by submitted_at) from attendance where cpf = v_cpf), '[]'::jsonb),
    'avaliacoes', coalesce((select jsonb_agg(jsonb_build_object('training_id', training_id, 'em', submitted_at) order by submitted_at) from evaluations where cpf = v_cpf), '[]'::jsonb));
end $$;

revoke execute on function public.admin_import_people(jsonb, text) from public, anon;
revoke execute on function public.staff_person_history(text) from public, anon;
grant execute on function public.admin_import_people(jsonb, text) to authenticated;
grant execute on function public.staff_person_history(text) to authenticated;
notify pgrst, 'reload schema';

-- ===== 0004j_importar_respostas.sql =====
-- CapacitaTE - Migração 0004j: importar respostas históricas (Admin > Importar base > "Importar também como respostas")
-- Execute em: Supabase > SQL Editor > New query > colar > Run. Depende da 0003 e da 0004i. Idempotente.
--
-- Grava inscrições, presenças ou avaliações de capacitações antigas a partir das planilhas do Google Forms, mantendo o
-- carimbo de data/hora original. Quem já tem resposta (mesmo CPF, ou CPF e dia na presença) é contado como "repetida" e
-- não é alterado. A pessoa entra em people (só preenche campos vazios). Não envia e-mail de confirmação.
-- Exige is_admin() ou edição no módulo da capacitação. Máximo de 500 linhas por chamada.

create or replace function public.admin_import_responses(p_form uuid, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  f forms; r jsonb; v_cpf text; v_at timestamptz; v_ok int := 0; v_dup int := 0; v_bad int := 0; v_rows int;
  v_name text; v_day text; v_reg boolean;
begin
  select * into f from forms where id = p_form;
  if f.id is null then raise exception 'Formulário não encontrado.'; end if;
  if not (public.is_admin() or public.has_perm(f.module_key, 'edit', f.training_id)) then raise exception 'Sem permissão para importar respostas deste módulo.'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 500 then raise exception 'Envie no máximo 500 linhas por vez.'; end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    v_cpf := regexp_replace(coalesce(r->>'cpf', ''), '\D', '', 'g');
    v_name := trim(coalesce(r->>'full_name', ''));
    if v_cpf !~ '^[0-9]{11}$' or v_name = '' then v_bad := v_bad + 1; continue; end if;
    v_at := coalesce(nullif(r->>'submitted_at', '')::timestamptz, now());

    insert into people(cpf, full_name, email, birth_date, phone, municipality, category, role_gestao, role_cacs, source)
    values (v_cpf, v_name, nullif(trim(r->>'email'), ''), nullif(r->>'birth_date', '')::date,
            nullif(regexp_replace(coalesce(r->>'phone', ''), '\D', '', 'g'), ''), nullif(trim(r->>'municipality'), ''),
            case when r->>'category' in ('CACS-FUNDEB', 'Gestão municipal') then r->>'category' end,
            nullif(trim(r->>'role_gestao'), ''), nullif(trim(r->>'role_cacs'), ''), 'importacao')
    on conflict (cpf) do update set
      email = coalesce(people.email, excluded.email), birth_date = coalesce(people.birth_date, excluded.birth_date),
      phone = coalesce(people.phone, excluded.phone), municipality = coalesce(people.municipality, excluded.municipality),
      category = coalesce(people.category, excluded.category), role_gestao = coalesce(people.role_gestao, excluded.role_gestao),
      role_cacs = coalesce(people.role_cacs, excluded.role_cacs);

    if f.module_key = 'inscricao' then
      insert into registrations(form_id, training_id, cpf, submitted_at, email, full_name, birth_date, phone, municipality, category,
                                role_gestao, success_case, role_cacs, truth_confirmed, answers)
      values (f.id, f.training_id, v_cpf, v_at, nullif(trim(r->>'email'), ''), v_name, nullif(r->>'birth_date', '')::date,
              nullif(regexp_replace(coalesce(r->>'phone', ''), '\D', '', 'g'), ''), nullif(trim(r->>'municipality'), ''),
              case when r->>'category' in ('CACS-FUNDEB', 'Gestão municipal') then r->>'category' end,
              nullif(trim(r->>'role_gestao'), ''), nullif(trim(r->>'success_case'), ''), nullif(trim(r->>'role_cacs'), ''), true,
              jsonb_build_object('importado', true, 'email_sent_at', now()))
      on conflict (training_id, cpf) do nothing;
    elsif f.module_key = 'presenca' then
      v_day := coalesce(nullif(r->>'session_key', ''), to_char(v_at at time zone 'America/Sao_Paulo', 'YYYY-MM-DD'));
      select exists (select 1 from registrations where training_id = f.training_id and cpf = v_cpf and status = 'valida') into v_reg;
      insert into attendance(form_id, training_id, session_key, cpf, submitted_at, full_name, phone, email, was_registered, birth_date,
                             municipality, category, role_gestao, success_case, role_cacs, answers)
      values (f.id, f.training_id, v_day, v_cpf, v_at, v_name, nullif(regexp_replace(coalesce(r->>'phone', ''), '\D', '', 'g'), ''),
              nullif(trim(r->>'email'), ''), v_reg, nullif(r->>'birth_date', '')::date, nullif(trim(r->>'municipality'), ''),
              case when r->>'category' in ('CACS-FUNDEB', 'Gestão municipal') then r->>'category' end,
              nullif(trim(r->>'role_gestao'), ''), nullif(trim(r->>'success_case'), ''), nullif(trim(r->>'role_cacs'), ''),
              jsonb_build_object('importado', true, 'email_sent_at', now()))
      on conflict (training_id, session_key, cpf) do nothing;
    else
      insert into evaluations(form_id, training_id, cpf, submitted_at, full_name, email, phone, municipality, category, ratings, liked, improve,
                              institution_type, institution_name, topics_suggestion, heard_from, comments, answers)
      values (f.id, f.training_id, v_cpf, v_at, v_name, nullif(trim(r->>'email'), ''),
              nullif(regexp_replace(coalesce(r->>'phone', ''), '\D', '', 'g'), ''), nullif(trim(r->>'municipality'), ''),
              case when r->>'category' in ('CACS-FUNDEB', 'Gestão municipal') then r->>'category' end,
              coalesce(r->'ratings', '{}'::jsonb), nullif(r->>'liked', ''), nullif(r->>'improve', ''), nullif(r->>'institution_type', ''),
              nullif(r->>'institution_name', ''), nullif(r->>'topics_suggestion', ''),
              case when nullif(r->>'heard_from', '') is null then null else string_to_array(r->>'heard_from', ', ') end,
              nullif(r->>'comments', ''), jsonb_build_object('importado', true, 'email_sent_at', now()))
      on conflict (training_id, cpf) do nothing;
    end if;
    get diagnostics v_rows = row_count;
    if v_rows > 0 then v_ok := v_ok + 1; else v_dup := v_dup + 1; end if;
  end loop;

  insert into audit_log(user_id, module_key, training_id, action, details)
  values (auth.uid(), f.module_key, f.training_id, 'responses.import', jsonb_build_object('gravadas', v_ok, 'repetidas', v_dup, 'invalidas', v_bad));
  return jsonb_build_object('gravadas', v_ok, 'repetidas', v_dup, 'invalidas', v_bad);
end $$;

revoke execute on function public.admin_import_responses(uuid, jsonb) from public, anon;
grant execute on function public.admin_import_responses(uuid, jsonb) to authenticated;
notify pgrst, 'reload schema';

-- ===== 0006_limite_90s.sql =====
-- CapacitaTE - Migração 0006: limite de tentativas dos formulários públicos com bloqueio de 90 segundos
-- A mensagem traz os segundos restantes ("Aguarde 73 segundos"), que a página pública usa no contador regressivo.
-- Execute em: Supabase > SQL Editor > New query > colar > Run. Idempotente.

create or replace function public._rate_hit(p_key text, p_limit int, p_window interval default interval '90 seconds')
returns void language plpgsql security definer set search_path = public as $$
declare v_hits int; v_start timestamptz; v_wait int;
begin
  if coalesce((select value from app_settings where key = 'rate_limit_enabled'), 'false') <> 'true' then
    return;
  end if;
  insert into public_rate_limit(key, window_start, hits) values (md5(p_key), now(), 1)
  on conflict (key) do update set
    hits = case when public_rate_limit.window_start < now() - p_window then 1 else public_rate_limit.hits + 1 end,
    window_start = case when public_rate_limit.window_start < now() - p_window then now() else public_rate_limit.window_start end
  returning hits, window_start into v_hits, v_start;
  if v_hits > p_limit then
    v_wait := greatest(1, ceil(extract(epoch from (v_start + p_window - now())))::int);
    raise exception 'Muitas tentativas. Aguarde % segundos e tente novamente.', v_wait;
  end if;
end $$;
revoke execute on function public._rate_hit(text, int, interval) from public, anon;

-- Limite ligado
insert into public.app_settings(key, value) values ('rate_limit_enabled', 'true')
on conflict (key) do update set value = 'true';

notify pgrst, 'reload schema';

-- ===== 0007_certificados.sql =====
-- CapacitaTE - Migração 0007: certificados (modelo com assinaturas, emissão na presença, download por CPF e e-mail)
-- Execute em: Supabase > SQL Editor > New query > colar este arquivo > Run. Depende da 0002, 0003, 0004, 0004e e 0006.
-- Idempotente: pode ser executada de novo sem erro e sem perder dados.
--
-- Regras combinadas com o usuário:
--   1. A presença registrada gera o certificado da pessoa naquela capacitação (gatilho em attendance). A avaliação
--      também gera (gatilho em evaluations): quem avalia participou da capacitação, mesmo sem presença registrada.
--   2. O certificado só é liberado (download) depois que a pessoa responde à avaliação da capacitação.
--   3. Quem avalia recebe o certificado na hora: botão "Gerar meu certificado" no comprovante e link no e-mail de
--      confirmação da avaliação (enviar-confirmacao). A rodada de hora em hora (enviar-certificados) cobre quem ficou
--      sem esse e-mail.
--   3b. Quem tem presença e não avaliou recebe, quando a capacitação termina (18h do último dia previsto), um e-mail
--      com o link da avaliação: é o último passo para liberar o certificado. Um lembrete por pessoa.
--   Capacitações antigas: nada é gerado para as presenças registradas antes desta migração.
--   4. Qualquer pessoa baixa os seus certificados pelo CPF (+ data de nascimento ou e-mail) em publico/certificado.html.
--   5. O modelo (texto, cidade e assinaturas) é editável pelo admin; cada alteração vira uma nova versão.
-- O PDF é montado no navegador (js/core/certificatePdf.js) a partir dos dados devolvidos por public_certificate.

create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_net with schema extensions;

-- 1. Modelos (versões). O mais recente vale para os certificados novos.
create table if not exists public.certificate_templates (
  id          bigint generated by default as identity primary key,
  config      jsonb not null,   -- { body, city, signers: [{ name, lines[], image (data URL PNG), scale, offsetY }] }
  created_by  uuid references public.profiles(user_id) on delete set null,
  created_at  timestamptz not null default now()
);

-- Modelo padrão (texto do certificado do CECATE-CO, já com as assinaturas de Daniela Oshiro Yanaze e Willer Luciano
-- Carvalho; as mesmas imagens de assets/certificado/assinaturas.js). Pode ser trocado no painel.
insert into public.certificate_templates(config)
select jsonb_build_object(
  'body', 'Certificamos que {nome} participou da **Capacitação em Transporte Escolar,** que aconteceu {data}, em {municipio}, oferecida pelo Centro Colaborador de Apoio ao Transporte Escolar do Centro-Oeste (CECATE-CO), com carga horária total de {carga_horaria}',
  'city', 'Aparecida de Goiânia',
  'defaultWorkload', '8 horas',
  'signers', jsonb_build_array(
    jsonb_build_object('name', 'DANIELA OSHIRO YANAZE', 'image', 'data:image/png;base64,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', 'scale', 1, 'offsetY', 0, 'lines', jsonb_build_array(
      'Coordenadora de Monitoramento, Avaliação e Apoio', 'à Gestão do Transporte Escolar – CMATE', 'Fundo Nacional de Desenvolvimento da Educação – FNDE')),
    jsonb_build_object('name', 'WILLER LUCIANO CARVALHO', 'image', 'data:image/png;base64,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', 'scale', 1, 'offsetY', 0, 'lines', jsonb_build_array(
      'Professor do Curso de Engenharia de Transportes', 'Universidade Federal de Goiás – UFG', 'Coordenador do CECATE/Centro-Oeste'))))
where not exists (select 1 from public.certificate_templates);

-- 2. Certificados: um por pessoa e capacitação; o código (32 hex) vai na URL de validação e no QR Code
create table if not exists public.certificates (
  id              uuid primary key default gen_random_uuid(),
  code            text not null unique default encode(extensions.gen_random_bytes(16), 'hex'),
  training_id     text not null references public.trainings(id) on delete cascade,
  cpf             char(11) not null references public.people(cpf),
  full_name       text,
  template_id     bigint references public.certificate_templates(id) on delete set null,
  email_sent_at   timestamptz,
  email_status    text,          -- enviado | erro
  email_attempts  int not null default 0,
  reminder_sent_at   timestamptz, -- lembrete "falta a avaliação" (com o link do formulário)
  reminder_attempts  int not null default 0,
  created_at      timestamptz not null default now(),
  unique (training_id, cpf)
);
alter table public.certificates add column if not exists reminder_sent_at timestamptz;
alter table public.certificates add column if not exists reminder_attempts int not null default 0;
create index if not exists certificates_training_idx on public.certificates (training_id);
create index if not exists certificates_cpf_idx on public.certificates (cpf);

alter table public.certificate_templates enable row level security;
alter table public.certificates enable row level security;

drop policy if exists "certificate_templates_select" on public.certificate_templates;
create policy "certificate_templates_select" on public.certificate_templates for select to authenticated using (true);
drop policy if exists "certificates_select" on public.certificates;
create policy "certificates_select" on public.certificates for select to authenticated
  using (public.has_perm('avaliacao', 'view', training_id) or public.has_perm('presenca', 'view', training_id));

revoke all on public.certificate_templates, public.certificates from anon;
grant select on public.certificate_templates, public.certificates to authenticated;

-- 3. Auxiliares
-- Dia em texto ("2026-06-23" ou "23/06/2026") → date; inválido → null
create or replace function public._parse_day(p text) returns date
language plpgsql immutable as $$
begin
  if p ~ '^\d{4}-\d{2}-\d{2}' then return left(p, 10)::date; end if;
  if p ~ '^\d{2}/\d{2}/\d{4}$' then return to_date(p, 'DD/MM/YYYY'); end if;
  return null;
exception when others then return null;
end $$;

-- Último dia previsto da capacitação
create or replace function public._training_end(t public.trainings) returns date
language sql immutable as $$
  select coalesce(public._parse_day(t.data->>'endDate'), public._parse_day(t.data->>'startDate'));
$$;

create or replace function public._certificate_training(t public.trainings) returns jsonb
language sql immutable as $$
  select jsonb_build_object('number', t.number, 'polo', t.polo, 'uf', t.uf,
    'startDate', t.data->>'startDate', 'endDate', t.data->>'endDate', 'datesFormatted', t.data->>'datesFormatted',
    'workload', t.data->>'workload');
$$;

-- Motivo de o certificado ainda não estar liberado (null = liberado)
create or replace function public._certificate_block_reason(c public.certificates) returns text
language sql stable security definer set search_path = public as $$
  select case
    when not exists (select 1 from evaluations e where e.training_id = c.training_id and e.cpf = c.cpf)
      then 'Responda à avaliação da capacitação para liberar o certificado.'
  end;
$$;

-- 4. A presença ou a avaliação gera o certificado (uma vez por pessoa e capacitação, com o modelo vigente)
create or replace function public._issue_certificate() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into certificates(training_id, cpf, full_name, template_id)
  values (new.training_id, new.cpf, new.full_name, (select max(id) from certificate_templates))
  on conflict (training_id, cpf) do nothing;
  return new;
exception when others then
  return new; -- nunca impede o registro da presença ou da avaliação
end $$;

drop trigger if exists attendance_issue_certificate on public.attendance;
create trigger attendance_issue_certificate after insert on public.attendance
  for each row execute function public._issue_certificate();
drop trigger if exists evaluation_issue_certificate on public.evaluations;
create trigger evaluation_issue_certificate after insert or update on public.evaluations
  for each row execute function public._issue_certificate();

-- Presenças e avaliações registradas antes desta migração (capacitações antigas) não ganham certificado, por decisão do
-- usuário (a não ser que a avaliação seja reenviada/atualizada depois).

-- 5. Funções públicas (anon)
-- Dados completos de um certificado pelo código (download e validação)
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
    'training', public._certificate_training(t), 'template', coalesce(v_tpl, '{}'::jsonb),
    'base_url', (select value from app_settings where key = 'public_base_url'));
end $$;

-- Primeiro passo da consulta por CPF: qual segundo fator pedir
create or replace function public.public_certificate_check(p_cpf text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_cpf text := public._digits(p_cpf); p people;
begin
  if not public._cpf_valid(v_cpf) then raise exception 'CPF inválido.'; end if;
  perform public._rate_hit('cert-check:' || v_cpf, 10);
  perform public._rate_hit('cert-check-ip:' || public._client_ip(), 60);
  select * into p from people where cpf = v_cpf;
  return jsonb_build_object(
    'exists', p.cpf is not null and exists (select 1 from certificates where cpf = v_cpf),
    'needs_birth_date', p.birth_date is not null,
    'needs_email', p.birth_date is null and p.email is not null,
    'masked_email', case when p.birth_date is null then public._mask_email(p.email) end,
    'masked_name', public._mask_name(p.full_name));
end $$;

-- Lista os certificados da pessoa (exige CPF + data de nascimento ou e-mail do cadastro)
create or replace function public.public_certificates_by_cpf(p_cpf text, p_birth_date date default null, p_email text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_cpf text := public._digits(p_cpf); p people;
begin
  if not public._cpf_valid(v_cpf) then raise exception 'CPF inválido.'; end if;
  perform public._rate_hit('cert-unlock:' || v_cpf, 5);
  perform public._rate_hit('cert-unlock-ip:' || public._client_ip(), 30);
  select * into p from people where cpf = v_cpf;
  if p.cpf is null or (p.birth_date is null and p.email is null) or not public._second_factor_ok(p, p_birth_date, p_email) then
    raise exception 'Os dados não conferem. Confira e tente novamente.';
  end if;
  return jsonb_build_object('full_name', p.full_name, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('code', c.code, 'training', public._certificate_training(t),
      'available', public._certificate_block_reason(c) is null, 'reason', public._certificate_block_reason(c))
      order by public._training_end(t) desc nulls last)
    from certificates c join trainings t on t.id = c.training_id
    where c.cpf = v_cpf), '[]'::jsonb));
end $$;

-- Avaliação: devolve também o código do certificado (gerado pelo gatilho da avaliação) para o botão "Gerar meu certificado"
create or replace function public.public_submit_evaluation(p_token text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f forms; v_res jsonb; v_code text;
begin
  perform public._rate_hit('submit-ip:' || btrim(coalesce(p_token, '')) || ':' || public._client_ip(), 60);
  f := public._form_by_token(p_token);
  v_res := public._submit_evaluation(f, coalesce(p_payload, '{}'::jsonb), false);
  select c.code into v_code from certificates c
  where c.training_id = f.training_id and c.cpf = public._digits(p_payload->>'cpf');
  if v_code is not null then v_res := v_res || jsonb_build_object('certificate_code', v_code); end if;
  return v_res;
end $$;

-- 6. Painel: salvar o modelo (somente admin). Vale só para os certificados emitidos daqui em diante: os já emitidos
--    guardam a versão do modelo (template_id) com que foram gerados e não mudam de assinatura.
drop function if exists public.admin_save_certificate_template(jsonb, boolean);
create or replace function public.admin_save_certificate_template(p_config jsonb)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_id bigint;
begin
  if not public.is_admin() then raise exception 'Somente administradores alteram o modelo do certificado.'; end if;
  if p_config is null or jsonb_typeof(p_config) <> 'object' or coalesce(p_config->>'body', '') = '' then
    raise exception 'Modelo inválido: o texto do certificado é obrigatório.';
  end if;
  if octet_length(p_config::text) > 3000000 then raise exception 'As imagens das assinaturas estão grandes demais.'; end if;
  insert into certificate_templates(config, created_by) values (p_config, auth.uid()) returning id into v_id;
  insert into audit_log(user_id, module_key, action, target, details)
  values (auth.uid(), 'admin', 'certificate.template', v_id::text, '{}'::jsonb);
  return v_id;
end $$;

-- 7. E-mails: certificado (quem avaliou e ainda não recebeu) e lembrete da avaliação (quem não avaliou)
insert into public.app_settings(key, value) values
  ('public_base_url', 'https://mathmorato.github.io/CapacitaTE'),
  ('certificates_function_url', 'https://tjvhbkhttxbjajcznfrp.supabase.co/functions/v1/enviar-certificados'),
  ('certificates_cron_secret', encode(extensions.gen_random_bytes(16), 'hex')),
  ('certificates_per_run', '15')
on conflict (key) do nothing;

-- Certificados liberados (avaliação respondida) ainda sem e-mail. Normalmente o link já foi junto com a confirmação
-- da avaliação; aqui entram os casos que ficaram de fora (falha no envio etc.).
-- Espera 15 minutos depois da avaliação para não duplicar com a enviar-confirmacao. Só a enviar-certificados usa.
drop function if exists public._pending_certificate_emails(int);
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
    and coalesce(nullif(btrim(e.email), ''), p.email) is not null
    and e.submitted_at < now() - interval '15 minutes'
    and (public._training_end(t) is null or public._training_end(t) >= (now() at time zone 'America/Sao_Paulo')::date - 30)
  order by c.created_at
  limit greatest(1, least(coalesce(p_limit, 15), 100));
$$;

-- Lembretes: presença registrada, sem avaliação, capacitação terminada (a partir das 18h do último dia previsto)
-- há no máximo 30 dias e formulário de avaliação aberto (o e-mail leva o link dele). Um lembrete por pessoa.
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
    and exists (select 1 from attendance a where a.training_id = c.training_id and a.cpf = c.cpf)
    and not exists (select 1 from evaluations e where e.training_id = c.training_id and e.cpf = c.cpf)
    and public._training_end(t) is not null
    and (now() at time zone 'America/Sao_Paulo') >= (public._training_end(t) + time '18:00')
    and public._training_end(t) >= (now() at time zone 'America/Sao_Paulo')::date - 30
  order by c.created_at
  limit greatest(1, least(coalesce(p_limit, 15), 100));
$$;

-- Chama a Edge Function (pg_cron, a cada hora; e o botão "Enviar agora" do painel)
create or replace function public._request_certificate_emails() returns void
language plpgsql security definer set search_path = public, extensions as $$
declare v_url text; v_secret text;
begin
  select value into v_url from app_settings where key = 'certificates_function_url';
  select value into v_secret from app_settings where key = 'certificates_cron_secret';
  if coalesce(v_url, '') = '' then return; end if;
  perform net.http_post(url := v_url, body := jsonb_build_object('secret', v_secret),
    headers := '{"Content-Type": "application/json"}'::jsonb, timeout_milliseconds := 60000);
end $$;

create or replace function public.staff_send_certificate_emails() returns void
language plpgsql security definer set search_path = public as $$
begin
  if not (public.is_admin() or public.has_perm('avaliacao', 'edit')) then
    raise exception 'Você não tem permissão para enviar os certificados.';
  end if;
  perform public._request_certificate_emails();
end $$;

do $cron$
begin
  create extension if not exists pg_cron with schema pg_catalog;
  if exists (select 1 from cron.job where jobname = 'capacitate-certificados') then
    perform cron.unschedule('capacitate-certificados');
  end if;
  perform cron.schedule('capacitate-certificados', '0 * * * *', 'select public._request_certificate_emails()');
exception when others then
  raise notice 'pg_cron indisponível (%). Ative a extensão pg_cron e rode esta migração de novo para o envio automático.', sqlerrm;
end
$cron$;

-- 8. Permissões de execução
revoke execute on function public._parse_day(text) from public, anon, authenticated;
revoke execute on function public._training_end(public.trainings) from public, anon, authenticated;
revoke execute on function public._certificate_training(public.trainings) from public, anon, authenticated;
revoke execute on function public._certificate_block_reason(public.certificates) from public, anon, authenticated;
revoke execute on function public._issue_certificate() from public, anon, authenticated;
revoke execute on function public._request_certificate_emails() from public, anon, authenticated;
revoke execute on function public._pending_certificate_emails(int) from public, anon, authenticated;
grant execute on function public._pending_certificate_emails(int) to service_role;
revoke execute on function public._pending_certificate_reminders(int) from public, anon, authenticated;
grant execute on function public._pending_certificate_reminders(int) to service_role;
grant execute on function public.public_certificate(text) to anon, authenticated;
grant execute on function public.public_certificate_check(text) to anon, authenticated;
grant execute on function public.public_certificates_by_cpf(text, date, text) to anon, authenticated;
grant execute on function public.public_submit_evaluation(text, jsonb) to anon, authenticated;
revoke execute on function public.admin_save_certificate_template(jsonb) from public, anon;
grant execute on function public.admin_save_certificate_template(jsonb) to authenticated;
revoke execute on function public.staff_send_certificate_emails() from public, anon;
grant execute on function public.staff_send_certificate_emails() to authenticated;

notify pgrst, 'reload schema';

-- ===== 0008_certificados_codigo_storage.sql =====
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

-- ===== 0009_eventos.sql =====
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
