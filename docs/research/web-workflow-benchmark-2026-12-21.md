# Live web workflow benchmark — 2026-12-21

## Result

The live benchmark recorded **T1, T2 and T5 as passing** and **T3 and T4 as
failing**. T3/T4 were the large-title historical and redline single-provision
reads: both used the versioner full-title XML endpoint, and historical Title
48 returned HTTP 503 after about 40 seconds. The configured retry sequence
extended the observed wait to about 46 seconds.

The section-scoped enhanced renderer provided a bounded alternative:

```text
GET /api/renderer/v1/content/enhanced/{date}/title-{N}?section={citation}
```

The request returned a same-origin 302 to its canonical URL, followed by 200
HTML in about 0.5 seconds. The response contained `div.section` and an
`h4[data-hierarchy-metadata]` with hierarchy path and citation metadata; the
section body included paragraphs, tables and links. The live eCFR HTML probe
was subject to an upstream WAF limit. This record does not claim broader live
HTML access or a live run of the implementation added for this fix.

## Fix and local verification

Historical and redline section reads keep full-title XML as their primary
source and try the renderer only when that fetch fails. The renderer client
opts into at most two same-origin enhanced-content redirects and limits the
request to 8 seconds, 8 MiB and no retries. Full-title 404/archive handling
is unchanged; renderer 404 is treated as section absence for historical
`not_found` and redline `added`/`removed` results. Other fallback failures
retain the original full-title error.

Offline verification uses mocked fetch responses and a synthetic renderer
fixture; the candidate is validated with the repository's `npm run ci` gate
and focused tests before merge. No dependencies were installed, and no live
eCFR request was used to verify the fix. The live HTML WAF limit remains a
separate environment constraint.
