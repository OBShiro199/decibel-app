-- 0050: revealing a lead whose mobile the workspace already has no longer fails.
--
-- people has one row per mobile per workspace (people_ws_mobile_uq). The data has the same person under more
-- than one lead (the same mobile twice), and customers import their own lists, so a reveal could hit that
-- constraint. It then failed with a raw "duplicate key" error, and because reveal_leads works in one statement,
-- every other lead in the batch (up to 500, or an export) failed with it. Now such a lead returns the person
-- the workspace already has, without a charge (the number is already theirs). If that person came from an
-- import, they are linked to the lead so it shows as revealed. Otherwise reveal_lead_one is unchanged from 0017.

create or replace function public.reveal_lead_one(p_workspace_id uuid, p_lead_id uuid, p_list_id uuid, p_user_id uuid)
returns public.people language plpgsql security definer set search_path = public as $$
declare d public.data_list; p public.people; tc uuid; dom text; band public.company_size_band; sen public.seniority;
begin
  select * into p from public.people where workspace_id = p_workspace_id and source_lead_id = p_lead_id;
  if not found then
    select * into d from public.data_list where contact_id = p_lead_id limit 1;
    if not found then raise exception 'lead not found'; end if;

    -- the workspace already has someone with this mobile (the same person listed twice in the data, or added
    -- from the customer's own import): return them instead of failing the whole reveal on people_ws_mobile_uq.
    -- No charge, since the number is already theirs; a person from an import is linked to the lead.
    select * into p from public.people
     where workspace_id = p_workspace_id and mobile_e164 = public.lead_e164(d.mobile_phone);
  end if;
  if not found then

    band := case d.employee_count_range
      when '1 to 10' then '1-10' when '11 to 50' then '11-50' when '51 to 200' then '51-200' when '201 to 500' then '201-500'
      when '501 to 1000' then '501-1000' when '1001 to 5000' then '1001-5000' when '5001 to 10000' then '5001+' when '10001+' then '5001+'
      else null end::public.company_size_band;
    sen := case d.seniority_level when 'c-level' then 'c_level' when 'vp' then 'vp' when 'director' then 'director'
      when 'manager' then 'manager' when 'senior' then 'ic' when 'junior' then 'ic' else null end::public.seniority;

    dom := nullif(lower(coalesce(d.company_domain, d.current_employer_website, '')), '');
    if coalesce(d.company_name, d.current_employer) is not null then
      if dom is not null then
        insert into public.tenant_companies (workspace_id, name, domain, industry, size_band, country_code, city, linkedin_url)
        values (p_workspace_id, coalesce(d.company_name, d.current_employer), dom, coalesce(d.main_industry, d.company_industry), band,
                public.lead_country_iso(d.company_hq_country), d.company_hq_city, d.current_employer_linkedin_url)
        on conflict (workspace_id, domain) do update set name = public.tenant_companies.name
        returning id into tc;
      else
        select id into tc from public.tenant_companies
         where workspace_id = p_workspace_id and lower(name) = lower(coalesce(d.company_name, d.current_employer)) limit 1;
        if tc is null then
          insert into public.tenant_companies (workspace_id, name, industry, size_band, country_code, city, linkedin_url)
          values (p_workspace_id, coalesce(d.company_name, d.current_employer), coalesce(d.main_industry, d.company_industry), band,
                  public.lead_country_iso(d.company_hq_country), d.company_hq_city, d.current_employer_linkedin_url)
          returning id into tc;
        end if;
      end if;
    end if;

    perform set_config('decibel.reveal', 'on', true);
    insert into public.people (workspace_id, source_lead_id, tenant_company_id, first_name, last_name, job_title, seniority,
                               email, mobile_e164, linkedin_url, country_code, city, tps_status, source, created_by, stage_id)
    values (p_workspace_id, d.contact_id, tc, coalesce(nullif(d.first_name, ''), split_part(coalesce(d.full_name, 'Unknown'), ' ', 1)),
            coalesce(d.last_name, ''), d.current_title, sen, nullif(d.work_email, ''), public.lead_e164(d.mobile_phone), d.linkedin_url,
            public.lead_country_iso(d.contact_country), d.contact_city, 'unchecked', 'database', p_user_id,
            (select id from public.pipeline_stages where workspace_id = p_workspace_id and position = 1))
    returning * into p;
    perform set_config('decibel.reveal', 'off', true);

    insert into public.credit_transactions (workspace_id, user_id, delta, reason, reference_id)
    values (p_workspace_id, p_user_id, -1, 'reveal', d.contact_id);

    insert into public.activities (workspace_id, person_id, actor_id, kind, payload)
    values (p_workspace_id, p.id, p_user_id, 'revealed', jsonb_build_object('lead_id', d.contact_id));
  end if;

  if p.source_lead_id is null and d.contact_id is not null then
    perform set_config('decibel.reveal', 'on', true);
    update public.people set source_lead_id = d.contact_id where id = p.id returning * into p;
    perform set_config('decibel.reveal', 'off', true);
  end if;

  if p_list_id is not null then
    insert into public.list_members (list_id, person_id, workspace_id, added_by)
    values (p_list_id, p.id, p_workspace_id, p_user_id) on conflict do nothing;
  end if;
  return p;
end $$;
revoke all on function public.reveal_lead_one(uuid, uuid, uuid, uuid) from public, anon, authenticated;
