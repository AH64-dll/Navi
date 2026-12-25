---
host: ashbyhq.com
sites: [ashbyhq.com]
summary: "Company job boards on Ashby: job lists, filters by department and location, job pages, application forms."
capabilities: [api:https://developers.ashbyhq.com/docs/public-job-posting-api]
---
Use for: a company's open jobs on Ashby, filtered by department, location, employment or workplace type; one job's details or application form.

## Top workflows
- Board: `https://jobs.ashbyhq.com/<company>?departmentId=<uuid>&locationId=<uuid>&employmentType=<type>&workplaceType=<type>`. Get every id in one execute-js call (see urls.md).

## Judging results
- Reads show only the viewport of a long list; use execute-js for the full job list.

Prefer URLs over the filter dropdowns.
