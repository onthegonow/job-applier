# Opportunity Scout

## Discovery, available on demand

Ask Codex to run `$opportunity-scout` on this Mac with the connected Brave profile and Google Drive. The skill uses the visible LinkedIn Jobs interface. Python handles the archive and builds the Google Sheets updates. The scripts alone do not control the browser. No scheduler is installed.

1. Search the preferred roles and markets from the local profile. Review the expanded postings against the current CV.
2. Save an offline HTML file for each opened job, even when it fails screening. Each file contains the posting header, the full expanded job description with formatting, and the original description markup embedded as inert Base64. The signed-in interface, scripts and unrelated page content are excluded. The archive index lists all versions. New posting IDs get separate entries. Changes to substantive text, link destinations or key header details create another version. A repost with a different ID requires review.
3. Rank relevant listings and update Opportunities by LinkedIn ID. Direct company connections earn a capped bonus. Hiring contact mutuals are separate. A missing count earns no bonus and stays blank. Confirm funding from the posting. Read the experience match and caveat together.
4. Review the sorted results. Edit Status, Applied, Notes, Last response and Response in the Sheet. Use Networking for outreach records. The local index opens the saved HTML files. Keep the archive and local configuration when moving Macs. These files are excluded from Git.

### Tracker decisions

The live score supports edits to the weights and connection counts. The same calculation runs locally for cross-checking. Scores recalculate in the Sheet. Refreshing or sorting by Score reorders the rows. The existing progress summary counts discoveries, applications, contacts and latest responses. The template's salary breakdown and daily and weekly goal formulas are absent. Revisit those only when the corresponding features are requested. Preserve original currencies, salary bands and compensation basis in the meantime.

## Applications and outreach, planned only

1. Start from shortlisted IDs. Recheck that each posting is open, compare the live description with its saved copy and check for a prior application. Resolve employer, work location and work authorization questions.
2. Confirm up-to-date US and European résumé masters. Choose the appropriate version for the employer and market. Tailor a separate copy from substantiated experience. Show changes and surface unanswered questions.
3. Prepare the application and review the exact answers, attachments and destination before submission. Record a confirmed receipt and date. If confirmation is ambiguous, check the application portal before retrying.
4. Identify relevant hiring contacts and possible introductions. Prepare a specific note about the confirmed submission. Verify recipients and authorization before connecting or sending. Record outreach and responses independently of application status.

## Local checks

Run `python3 -m unittest -v` for offline regression tests. No browser session or Drive credentials are required for tests. The configured checkout has local/profile.json and local/sheet.json. A fresh code-only clone needs those private settings and the archive to resume the same search.

