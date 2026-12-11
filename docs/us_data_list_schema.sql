-- us_data_list: full schema, copied from the live database. Schema only, no rows.

create table if not exists public.us_data_list (
  contact_id                    uuid default gen_random_uuid(),
  first_name                    text,
  last_name                     text,
  full_name                     text,
  work_email                    text,
  email_status                  text,
  personal_emails               text,
  mobile_phone                  text,
  current_title                 text,
  department                    text,
  seniority_level               text,
  role_start_date               date,
  current_employer              text,
  current_employer_website      text,
  company_website               text,
  company_domain                text,
  company_name                  text,
  current_employer_linkedin_url text,
  company_industry              text,
  employee_count_range          text,
  linkedin_employee_count_exact integer,
  revenue_range                 text,
  company_founded_year          timestamptz,
  company_hq_country            text,
  company_hq_city               text,
  contact_location              text,
  contact_country               text,
  contact_state                 text,
  contact_city                  text,
  linkedin_url                  text,
  linkedin_headline             text,
  about_person                  text,
  skills                        text,
  languages                     text,
  social_media_json             jsonb,
  smart_tags                    text,
  open_to_work                  boolean,
  is_hiring                     boolean,
  company_description           text,
  company_contact_info_json     text,
  company_tech_stack            text,
  last_funding_type             text,
  total_funding_amount          text,
  main_industry                 text,
  employee_count_min            integer,
  employee_count_max            integer
);

create index if not exists us_data_list_contact_id_idx on public.us_data_list (contact_id);
create index if not exists us_data_list_linkedin_idx   on public.us_data_list (linkedin_url);
create index if not exists us_data_list_work_email_idx on public.us_data_list (work_email);

-- Row level security on with no policies: browsers can't read it, only server code with the service role.
alter table public.us_data_list enable row level security;
revoke all on public.us_data_list from anon, authenticated;
grant all on public.us_data_list to service_role;

-- OPTIONAL: search export view (only needed if the new project feeds Typesense).
-- Contains no phone numbers or emails. Set a real password before running; don't commit it.
create schema if not exists search_export;
revoke all on schema search_export from public, anon, authenticated;
create role decibel_search_reader login password 'CHANGE_ME' connection limit 2;
alter role decibel_search_reader set default_transaction_read_only = on;
alter role decibel_search_reader set statement_timeout = '6h';
alter role decibel_search_reader set idle_in_transaction_session_timeout = '10min';

create or replace view search_export.leads_us as
select d.contact_id,
       d.full_name,
       d.current_title,
       coalesce(nullif(d.company_name, ''), d.current_employer) as company,
       d.company_domain,
       d.current_employer_website as website,
       nullif(d.seniority_level, '') as seniority,
       nullif(d.department, '') as department,
       nullif(d.company_industry, '') as company_industry,
       nullif(d.main_industry, '') as main_industry,
       nullif(d.employee_count_range, '') as size,
       d.linkedin_employee_count_exact as employees,
       nullif(d.revenue_range, '') as revenue,
       extract(year from d.company_founded_year)::integer as founded,
       nullif(d.company_hq_country, '') as hq_country,
       nullif(d.contact_country, '') as country,
       d.contact_city as city,
       d.contact_state as state,
       d.contact_location as location,
       coalesce(d.mobile_phone, '') <> '' as has_mobile,
       left(nullif(regexp_replace(coalesce(d.mobile_phone, ''), '[^0-9+]', '', 'g'), ''), 5) as mobile_prefix,
       coalesce(d.work_email, '') <> '' as has_email,
       nullif(d.email_status, '') as email_status,
       coalesce(d.personal_emails, '') <> '' as has_personal_email,
       coalesce(d.linkedin_url, '') <> '' as has_linkedin,
       coalesce(d.open_to_work, false) as open_to_work,
       coalesce(d.is_hiring, false) as is_hiring,
       d.role_start_date as role_start,
       nullif(d.last_funding_type, '') as funding,
       d.smart_tags,
       nullif(d.skills, '') as skills,
       nullif(d.languages, '') as languages,
       nullif(d.company_tech_stack, '') as tech
  from public.us_data_list d
 where d.contact_id is not null;
revoke all on search_export.leads_us from public, anon, authenticated;
grant usage on schema search_export to decibel_search_reader;
grant select on search_export.leads_us to decibel_search_reader;
