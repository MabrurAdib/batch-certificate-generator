# 🎓 CertForge Studio — Offline Batch Certificate & ZIP Generator PWA

An offline-first Progressive Web App (PWA) for generating batch renamed PDF, PNG, or JPG certificates (`$id_$name.pdf`) packed into a single `.zip` file from an Excel/CSV participant list.

## Features
- **Tab 1 (Templates):** Upload PNG, JPG, WebP, or SVG certificate templates (stored in `IndexedDB` so high-res artwork never hits the 5MB `localStorage` cap) plus custom `.ttf`/`.otf`/`.woff` calligraphy fonts.
- **Tab 2 (Participants):** Import `.xlsx`, `.xls`, or `.csv` rosters. Every column header automatically converts to a reusable `$variable` (spaces replaced with `_`, e.g., `$id`, `$name`, `$uni_name`).
- **Tab 3 (Certificate Studio):**
  - **Cover Patch Tool (`🩹`):** Covers an existing printed sample name on a flat JPG/PNG certificate by auto-sampling the surrounding parchment color.
  - **Plain Text Form + Live Drag Canvas:** Edit text blocks, insert `$variables`, pick cursive/serif fonts & gold hex colors, and auto-shrink long names so they never overflow borders.
  - **Single Participant Approval Preview:** Inspect any participant (or one-tap **Longest Name**) before generating the full batch ZIP.
