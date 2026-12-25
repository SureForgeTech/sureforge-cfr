# All-title corpus measurements — 2026-12-21

This note records two live measurements reported on issue #307. They are
separate runs with different dates and methods; their counts and byte sizes
are not directly comparable.

## 2026-12-19 all-title sync and verification

A non-Sandbox sync/verify covered 49 active titles. Title 35 was reserved and
skipped.

- Parsed: 227,267 sections and 4,096 appendices.
- Sync duration: 208.26 seconds.
- Combined SQLite size: 1,828,347,904 bytes.
- Corpus receipts: all 49 matched.
- Longest title sync: Title 40 at 25.738 seconds.

Provenance: the run was recorded in the #307 issue comment against source
commit `432d88e`.

## 2026-12-21 full-fidelity probe

The full-fidelity probe ran on `main` at `826e1f9` (PR #420):

- Probed: 49 titles; 49 succeeded and 0 failed.
- Duration: 470 seconds.
- Provisions: 231,363 total (227,267 sections + 4,096 appendices).
- XML downloaded: 811,840,178 bytes (774.2 MiB).
- Largest XML: Title 40 at 157,510,202 bytes, with 26,024 provisions.
- Next largest reported: Title 26 at 87,447,806 bytes.

The probe measures the XML documents and parsed provision counts across the 49
active titles reported for the 2026-12-17 catalog; it is not a sync, SQLite
storage, or search-ranking measurement.
