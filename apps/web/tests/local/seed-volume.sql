-- Volume fixture for the local test database only (never production): fictional leads in data_list and
-- us_data_list, shaped like the live tables (about 38% with a mobile, about 99% with a work email).
-- Mobiles are made-up numbers; nothing in the test suite ever dials or texts them.
--
--   psql "$LOCAL_DB_URL" -v rows=300000 -f seed-volume.sql
\set ON_ERROR_STOP on
\if :{?rows}
\else
  \set rows 300000
\endif

truncate public.data_list, public.us_data_list;

insert into public.data_list (contact_id, first_name, last_name, full_name, work_email, email_status, personal_emails, mobile_phone,
  current_title, department, seniority_level, role_start_date, current_employer, current_employer_website, company_domain, company_name,
  company_industry, main_industry, employee_count_range, linkedin_employee_count_exact, revenue_range, company_founded_year,
  company_hq_country, contact_country, contact_city, contact_location, linkedin_url, skills, languages, smart_tags, open_to_work,
  is_hiring, company_tech_stack, last_funding_type)
select ('00000000-0000-4000-8000-' || lpad(to_hex(n), 12, '0'))::uuid,
       'First' || n, 'Last' || n, 'First' || n || ' Last' || n,
       case when n % 100 <> 0 then 'person' || n || '@company' || (n % 20000) || '.test' end,
       (array['VALID','VALID','VALID','CATCH_ALL','INVALID'])[1 + n % 5],
       case when n % 4 = 0 then 'p' || n || '@mail.test' end,
       case when n % 100 < 38 then '+44 7700 ' || lpad((n % 1000000)::text, 6, '0') end,
       (array['Chief Executive Officer','Sales Director','Head of Marketing','Operations Manager','Software Engineer','Finance Director','VP Sales','Founder'])[1 + n % 8],
       (array['Sales','Marketing','Engineering','Finance','Operations','Consulting & Strategy'])[1 + n % 6],
       (array['C-Level','VP','Director','Manager','Senior','Entry'])[1 + n % 6],
       date '2015-01-01' + (n % 3500),
       'Company ' || (n % 20000), 'https://company' || (n % 20000) || '.test', 'company' || (n % 20000) || '.test', 'Company ' || (n % 20000),
       (array['Software','Retail','Manufacturing','Financial Services','Healthcare','Construction','Logistics','Education'])[1 + n % 8],
       (array['Technology','Consumer','Industrial','Finance','Health','Property','Transport','Public'])[1 + n % 8],
       (array['1-10','11-50','51-200','201-500','501-1000','1001-5000'])[1 + n % 6],
       5 + n % 4000,
       (array['$1M-$10M','$10M-$50M','$50M-$100M','$100M+'])[1 + n % 4],
       make_timestamptz(1950 + n % 75, 1, 1, 0, 0, 0, 'UTC'),
       (array['United Kingdom','United Kingdom','United Kingdom','Ireland','Germany','France'])[1 + n % 6],
       (array['United Kingdom','United Kingdom','United Kingdom','Ireland','Germany','France'])[1 + (n / 7) % 6],
       (array['London','Manchester','Leeds','Dublin','Berlin','Paris'])[1 + n % 6],
       (array['London, England','Manchester, England','Leeds, England','Dublin, Ireland','Berlin, Germany','Paris, France'])[1 + n % 6],
       case when n % 50 <> 0 then 'https://www.linkedin.com/in/person-' || n end,
       'sales, negotiation, crm', 'English', case when n % 10 = 0 then 'decision maker' end,
       n % 97 = 0, n % 13 = 0, 'salesforce, hubspot',
       (array[null,'Seed','Series A','Series B'])[1 + n % 4]
  from generate_series(1, :rows) n;

-- the US table is a separate project's data: different ids so a mix-up between the two shows in tests
insert into public.us_data_list select * from public.data_list;
update public.us_data_list
   set contact_id = (overlay(contact_id::text placing 'aaaaaaaa' from 1 for 8))::uuid,
       work_email = replace(work_email, '.test', '.us.test'),
       mobile_phone = case when mobile_phone is not null then '+1 555 ' || right(mobile_phone, 6) end,
       company_hq_country = 'United States', contact_country = 'United States', contact_state = 'CA',
       linkedin_url = replace(linkedin_url, 'person-', 'us-person-');

analyze public.data_list;
analyze public.us_data_list;
