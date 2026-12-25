---
patterns:
  - name: board
    path: ^/[^/?]+/?(\?.*)?$
    expect: ["Open Positions", "Page not found"]
  - name: job
    path: ^/[^/]+/[0-9a-f-]{36}/?(\?.*)?$
    expect: ["Overview", "Job not found"]
  - name: application
    path: ^/[^/]+/[0-9a-f-]{36}/application
    expect: ["Overview", "Autofill from resume", "Submit Application", "Job not found"]
---
Host: `jobs.ashbyhq.com`. The company slug is not case-sensitive.

## Board
`/<company>?departmentId=<uuid>&locationId=<uuid>&employmentType=<type>&workplaceType=<type>`
- Filter ids and counts, one call: execute-js `JSON.stringify([...document.querySelectorAll('select')].map(s=>[s.name,[...s.options].map(o=>o.text+'='+o.value)]))`. Options read "<name> (<count>)=<value>". Do not guess ids.
- `employmentType`: values like `FullTime`, `Contract`, `Intern` (per board).
- `workplaceType`: `Hybrid`, `OnSite`, `Remote` (per board).
- No keyword or page parameter; all jobs load on one page.
- Full job list: execute-js `[...document.querySelectorAll('a h3')].map(h=>h.closest('a').innerText.replace(/\n+/g,' | '))`; each reads "<title> | <department> • <location> • <employment type> • <location type> | <pay range>".

## Job
`/<company>/<job_uuid>`
- Headings "Location", "Employment Type", "Department", "Compensation" (when given), then tabs "Overview" and "Application".

## Application
`/<company>/<job_uuid>/application`
