# Opportunity Scout

## Discovery, available on demand

Ask Codex to run `$opportunity-scout` on this Mac with the connected Brave profile. The skill uses the visible LinkedIn Jobs interface. Pikku handles the archive and updates the local Tracker. The scripts alone do not control the browser. No scheduler is installed.

1. Search the preferred roles and markets from the local profile. Review the expanded postings against the current CV.
2. Save an offline HTML file for each opened job, even when it fails screening. Each file contains the posting header, the full expanded job description with formatting, and the original description markup embedded as inert Base64. The signed-in interface, scripts and unrelated page content are excluded. The archive index lists all versions. New posting IDs get separate entries. Changes to substantive text, link destinations or key header details create another version. A repost with a different ID requires review.
3. Rank relevant listings and review the local tracker by LinkedIn ID. Direct company connections earn a capped bonus. Hiring contact mutuals are separate. A missing count earns no bonus and stays blank. Confirm funding from the posting. Read the experience match and caveat together.
4. Review the local Tracker. One direct connection earns ten points. Sort and filter any displayed table with TanStack Table.

## Job Applier

Check Start application in Tracker and ask Codex to prepare selected jobs. The [local catalog](SHEETS.md) keeps requirements, questions and approved evidence. A separate Google Sheet is an optional export. The archive index identifies offline revisions.

Run `$job-applier` on demand for a selected LinkedIn ID. The Pikku workflow prepares documents and logs attempts. Codex handles the live browser and tracker. See [the workflow](job-applier/SKILL.md) for private data paths and the two review steps.

The comparison editor runs with `bun run dev` on this Mac. It reads private templates, fields and history under `local/cv-editor` and saves edits to draft HTML. Edit main résumés changes the regional defaults. While an opportunity is selected, the first changed save creates a private copy for that job ID and region. Additional saves update it. Its main remains available as a read-only comparison. Draft edits never export PDFs or publish website changes automatically. The editor needs the local data to run after cloning.

The installed masters are snapshots under `local/resumes/published/US` and `local/resumes/published/EU`. Each holds index.html, resume.pdf and a manifest.json with the region, source URL, site commit, version, PDF sha256 and html_sha256. Compare the downloaded files with the release before replacing snapshots. Run `bun run job-applier build` to restore the exact installed masters to outputs/job-applier. Preparation uses the saved copy for the selected region, falling back to the current main. An unchanged document reuses its verified PDF. Modified documents render privately and retain the same upload filename.

1. Start from shortlisted IDs. Recheck that each posting is open, compare the live description with its saved copy and check for a prior application. Resolve employer, work location and work authorization questions.
2. Confirm up-to-date US and European résumé masters. Choose the appropriate version for the employer and market. Tailor a separate copy from substantiated experience. Show changes and surface unanswered questions.
3. Use Submission form to capture a page, save answers and request filling in Brave. Return here for each subsequent page. Review the result in Brave. The user handles submission.
4. Save a LinkedIn lead and draft message in LI outreach. Check off the résumé, form and outreach in any order. A cover letter is required only if the captured form offers it.

## Cover letters

Only for an eligible job, open the Cover letter tab or use the local link returned by prepare. The first visit for a role or the prepare command creates a private draft. Select a region when the location is ambiguous. Use Edit for text changes, PDF preview for an in-memory rendering, and Export PDF to save the one-page attachment under outputs/job-applier/ID/output/pdf/ and download a copy. The last job selection is per browser. Edits autosave to local/applications/ID/cover-letter.json. Older versions including replaced drafts go to letter-history in that directory. To recover text, copy the earlier JSON text field into Edit. Switching regions asks before generating a replacement.

The offline generator ranks reviewed experience by role title and saved description. It verifies supporting phrases in the installed regional résumé and selects a complementary example from a dated local LinkedIn snapshot. New roles use the same matching rules. Add a private local/applications/ID/letter-brief.json with archive set to the current jobs.json version path, optional opening, focus (one story keyword), and question for a more specific draft. Regenerate after reviewing changes. A brief is ignored on a different archive version. The generator does not fetch live profiles or employer websites.

On a new Mac, restore local/letter-profile.json alongside the private résumé files and posting archive. Its linkedin field holds the applicant profile URL and checked is the date reviewed. Set facts to a list of LinkedIn examples with keywords and first-person text. Set stories to a list of résumé examples with keywords, topic, text, question and requires (verbatim evidence fragments). Add management and technical objects with text and requires. The examples, applicant data and generated letters stay out of version control. The editor uses the bundled Codex Python with ReportLab, pypdfium2 and Pillow, plus macOS Georgia and Arial fonts. Override LETTER_PYTHON for a compatible interpreter.

The editor calls generated Pikku HTTP clients under /api/editor. Saves compare the base field value or draft revision before writing. A changed revision requires review. Preview renders in memory and export requires an explicit action.

## LinkedIn outreach

Identify relevant hiring contacts and possible introductions. Prepare a specific note about the confirmed submission. Verify recipients and authorization before connecting or sending. Record outreach and responses independently of application status.

## Reviewing requirement coverage

Use Reanalyze to request a Codex review of the exact saved revision. Autosave leaves the score unchanged. The Citations view compares the reviewed letter with the qualification sections of the latest saved posting. It distinguishes core from preferred qualifications. Select the numbered links to highlight the original wording and its supporting passages. The requirements table opens by default so you can see gaps. Use the far-right chevron to collapse it. The score counts each distinct qualification bullet once. A bullet with partial evidence is excluded from the demonstrated count. Duties, benefits and preferred criteria do not increase that count. This is separate from the opportunity ranking.

The local matcher uses heading rules, evidence patterns and text overlap. Unusual headings, compound requirements and paraphrases can be misclassified. Check the original listing alongside the estimate. Use Edit evidence to select a passage and correct a match. Corrections last for the current editing session. A changed paragraph invalidates its evidence selection, and a missing override resets on edit. Annotations are display-only and never enter the exported PDF. Run `bun test apps/app/test` to check the extractor and scorer.

## Local checks

Run `bun test` for offline regression tests. No browser session or Drive credentials are required for tests. The configured checkout has local/profile.json and private SQLite data. A fresh code-only clone needs those private settings and the archive to resume the same search.

